"""公开面板：内网免登录可看，可选要求登录。"""
from __future__ import annotations

import random

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse

from .. import config, db, security
from ..rendering import render
from ..services import probe, uploads as upload_svc, visits
from ..services import search as search_svc

router = APIRouter()


def _pick_url(item: dict, lan: bool) -> str:
    if lan:
        return item.get("url_lan") or item.get("url_wan") or ""
    return item.get("url_wan") or item.get("url_lan") or ""


def _visible_items(lan: bool) -> list[dict]:
    """面板上真正会显示的卡片，带上按来源选好的 URL。

    渲染和探活共用这一份：探活只针对看得见的卡片，接口也不接受外部传入地址。
    """
    items = [dict(r) for r in db.all_rows("SELECT * FROM item ORDER BY sort, id")]
    out: list[dict] = []
    for it in items:
        url = _pick_url(it, lan)
        if not url:
            continue
        name = it["name"]
        out.append(
            {
                "id": it["id"],
                "group_id": it["group_id"],
                "name": name,
                "url": url,
                # 双地址都下发，前端可手动切换内网/外网而不必刷新页面
                "url_lan": it.get("url_lan") or "",
                "url_wan": it.get("url_wan") or "",
                "icon": it["icon"],
                "initial": (name.strip()[:1] or "?").upper(),
                "description": it["description"],
                "target": it["target"],
            }
        )
    return out


def _clamp(value: str, default: float, lo: float, hi: float) -> float:
    """设置值是字符串，直接拼进 style 前先夹到合法区间——避免有人把 CSS 塞进来。"""
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, num))


def build_panel(ip: str) -> dict:
    lan = security.is_lan(ip)
    groups = [dict(r) for r in db.all_rows("SELECT * FROM grp WHERE visible=1 ORDER BY sort, id")]
    by_group: dict[int, list] = {}
    for it in _visible_items(lan):
        by_group.setdefault(it["group_id"], []).append(it)
    out = []
    for g in groups:
        cards = by_group.get(g["id"], [])
        out.append({"id": g["id"], "name": g["name"], "icon": g["icon"], "items": cards})

    # 壁纸库：按轮播顺序下发全部文件名，首页由 panel.js 交叉淡入。
    # 只认本程序产出的文件名，防止把 setting/表里塞进来的路径当成图片发出去。
    backgrounds: list[str] = []
    for b in upload_svc.list_backgrounds():
        path = b["path"]
        if "/" in path or ".." in path or not path.startswith("wall-"):
            continue
        backgrounds.append(path)
    # 每次打开随机挑一张当起点，之后按库顺序往后轮播（顺序 = 管理台里的序号）。
    # 随机放在服务端而不是前端「先显示第一张再淡入到随机那张」，是为了首屏不闪一下第一张；
    # rotate 关掉时固定第一张——关轮播本来就是为了固定看同一张。
    rotate = db.get_setting("background_rotate", "1") == "1"
    if rotate and len(backgrounds) > 1:
        start = random.randrange(len(backgrounds))
        backgrounds = backgrounds[start:] + backgrounds[:start]
    bg_name = backgrounds[0] if backgrounds else ""

    return {
        "site": {
            "name": db.get_setting("site_name", "HomDeck"),
            "icon": db.get_setting("site_icon", "🧭"),
            "footer": db.get_setting("footer", ""),
            "theme": db.get_setting("theme", "auto"),
            "accent": db.get_setting("accent", ""),
            "probe": db.get_setting("probe_enabled", "1") == "1",
            "background": bg_name,
            "backgrounds": backgrounds,
            "rotate": rotate,
            "interval": int(
                _clamp(
                    db.get_setting("background_interval", str(config.BG_INTERVAL_DEFAULT)),
                    float(config.BG_INTERVAL_DEFAULT),
                    float(config.BG_INTERVAL_MIN),
                    float(config.BG_INTERVAL_MAX),
                )
            ),
            "engines": search_svc.parse(db.get_setting("search_engines", "")),
            "mask": _clamp(
                db.get_setting("background_mask", config.BG_MASK_DEFAULT), 0.35, 0.0, 0.9
            ),
            "blur": _clamp(
                db.get_setting("background_blur", config.BG_BLUR_DEFAULT), 10.0, 0.0, 40.0
            ),
        },
        "is_lan": lan,
        "groups": out,
    }


def _blocked_by_login(request: Request) -> bool:
    user = security.session_user(request)
    return not user and db.get_setting("require_login", "0") == "1"


@router.get("/")
def index(request: Request):
    if _blocked_by_login(request):
        return RedirectResponse("/login", status_code=303)
    data = build_panel(security.client_ip(request))
    return render("panel.html", request, {"data": data, "user": security.session_user(request)})


@router.get("/api/panel")
def panel_api(request: Request):
    if _blocked_by_login(request):
        return JSONResponse({"error": "请先登录"}, status_code=401)
    return build_panel(security.client_ip(request))


@router.get("/api/probe")
async def probe_api(request: Request):
    """首页卡片连通性，前端在首屏渲染完之后才来问。

    返回 {"enabled": bool, "results": {"<item_id>": {"state": ..., "latency_ms"/"reason"}}}
    enabled=false 时前端什么也不画（设置里关掉了探活）。
    """
    if _blocked_by_login(request):
        return JSONResponse({"error": "请先登录"}, status_code=401)
    if db.get_setting("probe_enabled", "1") != "1":
        return {"enabled": False, "results": {}}
    ip = security.client_ip(request)
    # 探活是主动发起的连接，按 IP 限流，防止有人写脚本反复触发
    security.rate_limit(f"probe:{ip}", 120)
    items = _visible_items(security.is_lan(ip))
    results = await probe.probe_items(items)
    return {"enabled": True, "results": results}


@router.post("/api/visit")
async def record_visit(request: Request):
    """卡片被打开时前端 sendBeacon 过来的一条记录。

    公开端点（面板本身可以免登录），所以不校验 CSRF、不要求登录。
    代价是别人可以伪造点击刷统计——只影响自己看的数字，不做过度防御；
    但价格必须低：不存在的 id 静默丢弃，限流宽松到不会咬到正常用户。
    """
    ip = security.client_ip(request)
    security.rate_limit(f"visit:{ip}", 240)
    try:
        body = await request.json()
        item_id = int(body.get("id") or 0)
    except (ValueError, TypeError, AttributeError):
        return JSONResponse({"ok": False}, status_code=204)
    if item_id > 0:
        visits.record(item_id, ip, request.headers.get("user-agent", ""))
    # 204：sendBeacon 不读响应体，少传字节
    return Response(status_code=204)
