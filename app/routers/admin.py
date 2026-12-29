"""管理端 API：分组、卡片、图标、设置、备份、审计。全部需登录 + CSRF。"""
from __future__ import annotations

import io
import re
import urllib.parse
from typing import Optional

from fastapi import APIRouter, File, Request, UploadFile
from fastapi.responses import JSONResponse, StreamingResponse

from .. import config, db, security
from ..rendering import render
from ..services import backup as backup_svc
from ..services import favicon as favicon_svc
from ..services import search as search_svc
from ..services import uploads as upload_svc
from ..services import visits

router = APIRouter()


# 批量上传（壁纸 / 图标）一次可能几十张，用默认的 60 次/分钟会把自己人卡住：
# 前端串行上传，每张解码 0.5~1 秒，90 张正好踩到 60/分钟的线，第 61 张开始 429。
# 上传接口单独给 600/分钟（每秒 10 张，仍远高于实际解码速度），其余写操作保持 60。
UPLOAD_LIMIT_PER_MIN = 600


def _guard(
    request: Request,
    action: Optional[str] = None,
    limit: int = 60,
    bucket: str = "write",
) -> dict:
    """鉴权 + CSRF + 写限流。

    限流桶按用途分开（bucket）：批量上传 90 张会产生 90 次请求，如果和「建分组」
    共用一个桶，传完壁纸后一分钟内所有其它写操作都会被误伤。
    """
    user = security.require_admin(request)
    security.check_csrf(request)
    if action:
        security.rate_limit(f"{bucket}:{user['id']}", limit)
    return user


# ---------- 页面 ----------

@router.get("/admin")
def admin_page(request: Request):
    from fastapi.responses import RedirectResponse

    user = security.session_user(request)
    if not user:
        return RedirectResponse("/login", status_code=303)
    return render("admin.html", request, {"user": user})


# ---------- 总览 ----------

@router.get("/api/admin/overview")
def overview(request: Request):
    security.require_admin(request)
    groups = [dict(r) for r in db.all_rows("SELECT * FROM grp ORDER BY sort, id")]
    items = [dict(r) for r in db.all_rows("SELECT * FROM item ORDER BY sort, id")]
    return {
        "groups": groups,
        "items": items,
        "icons": upload_svc.list_icons(),
        "backgrounds": upload_svc.list_backgrounds(),
        "settings": {r["key"]: r["value"] for r in db.all_rows("SELECT * FROM setting")},
        "audit": [dict(r) for r in db.all_rows("SELECT * FROM audit ORDER BY id DESC LIMIT 50")],
    }


# ---------- 访问统计 ----------

@router.get("/api/admin/visits")
def visit_stats(request: Request, days: int = 14):
    security.require_admin(request)
    days = max(1, min(days, 90))
    return visits.overview(days)


# ---------- 分组 ----------

@router.post("/api/admin/groups")
async def create_group(request: Request):
    user = _guard(request, "write")
    body = await request.json()
    name = (body.get("name") or "").strip()[:40]
    if not name:
        return JSONResponse({"error": "分组名不能为空"}, status_code=400)
    nxt = (db.scalar("SELECT COALESCE(MAX(sort), 0) FROM grp") or 0) + 10
    cur = db.run(
        "INSERT INTO grp(name, icon, sort, created_at) VALUES (?,?,?,?)",
        (name, (body.get("icon") or "")[:40], nxt, db.utcnow()),
    )
    db.audit(user["id"], "group.create", name, security.client_ip(request), "")
    return {"ok": True, "id": cur.lastrowid}


@router.patch("/api/admin/groups/{group_id}")
async def update_group(group_id: int, request: Request):
    user = _guard(request, "write")
    body = await request.json()
    row = db.one("SELECT * FROM grp WHERE id=?", (group_id,))
    if not row:
        return JSONResponse({"error": "分组不存在"}, status_code=404)
    name = (body.get("name") or row["name"]).strip()[:40]
    icon = body.get("icon", row["icon"])[:40]
    visible = int(bool(body.get("visible", row["visible"])))
    db.run(
        "UPDATE grp SET name=?, icon=?, visible=? WHERE id=?",
        (name, icon, visible, group_id),
    )
    db.audit(user["id"], "group.update", name, security.client_ip(request), "")
    return {"ok": True}


@router.delete("/api/admin/groups/{group_id}")
def delete_group(group_id: int, request: Request):
    user = _guard(request, "write")
    row = db.one("SELECT name FROM grp WHERE id=?", (group_id,))
    if not row:
        return JSONResponse({"error": "分组不存在"}, status_code=404)
    db.run("DELETE FROM item WHERE group_id=?", (group_id,))
    db.run("DELETE FROM grp WHERE id=?", (group_id,))
    db.audit(user["id"], "group.delete", row["name"], security.client_ip(request), "")
    return {"ok": True}


@router.post("/api/admin/groups/reorder")
async def reorder_groups(request: Request):
    _guard(request, "write")
    body = await request.json()
    for i, gid in enumerate(body.get("ids") or []):
        db.run("UPDATE grp SET sort=? WHERE id=?", ((i + 1) * 10, gid))
    return {"ok": True}


# ---------- 卡片 ----------

@router.post("/api/admin/items")
async def create_item(request: Request):
    user = _guard(request, "write")
    b = await request.json()
    name = (b.get("name") or "").strip()[:60]
    group_id = int(b.get("group_id") or 0)
    if not name or not group_id:
        return JSONResponse({"error": "卡片名和分组必填"}, status_code=400)
    nxt = (db.scalar(
        "SELECT COALESCE(MAX(sort), 0) FROM item WHERE group_id=?", (group_id,)
    ) or 0) + 10
    now = db.utcnow()
    cur = db.run(
        "INSERT INTO item(group_id, name, url_lan, url_wan, icon, description, target,"
        " sort, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
        (
            group_id,
            name,
            (b.get("url_lan") or "").strip()[:500],
            (b.get("url_wan") or "").strip()[:500],
            (b.get("icon") or "").strip()[:200],
            (b.get("description") or "").strip()[:200],
            b.get("target") if b.get("target") in ("_blank", "_self") else "_blank",
            nxt,
            now,
            now,
        ),
    )
    db.audit(user["id"], "item.create", name, security.client_ip(request), "")
    return {"ok": True, "id": cur.lastrowid}


@router.patch("/api/admin/items/{item_id}")
async def update_item(item_id: int, request: Request):
    user = _guard(request, "write")
    row = db.one("SELECT * FROM item WHERE id=?", (item_id,))
    if not row:
        return JSONResponse({"error": "卡片不存在"}, status_code=404)
    b = await request.json()
    db.run(
        "UPDATE item SET name=?, url_lan=?, url_wan=?, icon=?, description=?,"
        " target=?, updated_at=? WHERE id=?",
        (
            (b.get("name") or row["name"]).strip()[:60],
            str(b.get("url_lan", row["url_lan"]))[:500],
            str(b.get("url_wan", row["url_wan"]))[:500],
            str(b.get("icon", row["icon"]))[:200],
            str(b.get("description", row["description"]))[:200],
            b.get("target") if b.get("target") in ("_blank", "_self") else row["target"],
            db.utcnow(),
            item_id,
        ),
    )
    db.audit(user["id"], "item.update", row["name"], security.client_ip(request), "")
    return {"ok": True}


@router.delete("/api/admin/items/{item_id}")
def delete_item(item_id: int, request: Request):
    user = _guard(request, "write")
    row = db.one("SELECT name FROM item WHERE id=?", (item_id,))
    if not row:
        return JSONResponse({"error": "卡片不存在"}, status_code=404)
    db.run("DELETE FROM item WHERE id=?", (item_id,))
    db.audit(user["id"], "item.delete", row["name"], security.client_ip(request), "")
    return {"ok": True}


@router.post("/api/admin/items/reorder")
async def reorder_items(request: Request):
    _guard(request, "write")
    body = await request.json()
    rows = []
    for gid, ids in (body.get("layout") or {}).items():
        for i, iid in enumerate(ids):
            rows.append(((i + 1) * 10, int(gid), iid))
    db.run_many("UPDATE item SET sort=?, group_id=? WHERE id=?", rows)
    return {"ok": True}


# ---------- 图标：从网址自动抓 ----------

@router.post("/api/admin/icon-from-url")
async def icon_from_url(request: Request):
    """给一个网址，自动找出它的图标，转 webp 存进图标库，返回 /i/xxx.webp。

    抓取是本机发出去的请求（内网地址也放行，这正是主场景），
    所以单独限流：一次最多 20 次/分钟，够点错重试，不够刷。
    """
    user = _guard(request, "write")
    security.rate_limit(f"favicon:{user['id']}", 20)
    body = await request.json()
    url = (body.get("url") or "").strip()
    try:
        raw, source = favicon_svc.fetch_icon(url)
        row = upload_svc.save_icon(raw, f"auto-{urllib.parse.urlparse(source).netloc or 'icon'}")
    except favicon_svc.FetchError as exc:
        return JSONResponse({"error": f"抓不到图标：{exc}"}, status_code=400)
    except upload_svc.UploadError as exc:
        return JSONResponse({"error": f"抓到了但用不了：{exc}"}, status_code=400)
    db.audit(user["id"], "icon.fetch", source, security.client_ip(request), "")
    return {
        "ok": True,
        "icon": f"/i/{row['path']}",
        "source": source,
        "bytes": row["bytes"],
        "reused": bool(row.get("reused")),
    }


# ---------- 图标 ----------

@router.post("/api/admin/icons")
async def upload_icon(request: Request, file: UploadFile = File(...)):
    # 批量传图标和批量传壁纸一样会撞上写限流，走同一个放宽后的额度
    user = _guard(request, "write", UPLOAD_LIMIT_PER_MIN, "upload")
    raw = await file.read()
    try:
        meta = upload_svc.save_icon(raw, file.filename or "icon")
    except upload_svc.UploadError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    db.audit(user["id"], "icon.upload", meta["path"], security.client_ip(request), "")
    return {
        "ok": True,
        "id": meta["id"],
        "url": f"/i/{meta['path']}",
        "reused": bool(meta.get("reused")),
    }


@router.patch("/api/admin/icons/{icon_id}")
async def rename_icon(icon_id: int, request: Request):
    user = _guard(request, "write")
    body = await request.json()
    try:
        res = upload_svc.rename_icon(icon_id, body.get("name") or "")
    except upload_svc.UploadError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    db.audit(
        user["id"], "icon.rename",
        f"#{icon_id} {res['old']} → {res['name']}", security.client_ip(request), "",
    )
    return {"ok": True, "name": res["name"]}


@router.delete("/api/admin/icons/{icon_id}")
def delete_icon(icon_id: int, request: Request):
    _guard(request, "write")
    try:
        upload_svc.delete_icon(icon_id)
    except upload_svc.UploadError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    return {"ok": True}


# ---------- 背景图（壁纸库） ----------

@router.get("/api/admin/backgrounds")
def list_backgrounds(request: Request):
    security.require_admin(request)
    return {"backgrounds": upload_svc.list_backgrounds()}


@router.post("/api/admin/background")
async def upload_background(request: Request, file: UploadFile = File(...)):
    """往壁纸库里追加一张（多张时首页按设置轮播）。"""
    # 一次选 90 张要发 90 次请求，用默认 60/分钟会在第 61 张开始 429
    user = _guard(request, "write", UPLOAD_LIMIT_PER_MIN, "upload")
    raw = await file.read()
    try:
        meta = upload_svc.save_background(raw, file.filename or "wallpaper")
    except upload_svc.UploadError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    db.audit(user["id"], "background.upload", meta["background"], security.client_ip(request), "")
    return {"ok": True, **meta}


@router.delete("/api/admin/backgrounds/{bg_id}")
def delete_background(bg_id: int, request: Request):
    user = _guard(request, "write")
    try:
        res = upload_svc.delete_background(bg_id)
    except upload_svc.UploadError as exc:
        return JSONResponse({"error": str(exc)}, status_code=404)
    db.audit(user["id"], "background.delete", res["deleted"], security.client_ip(request), "")
    return {"ok": True, **res}


@router.post("/api/admin/backgrounds/{bg_id}/move")
async def move_background(bg_id: int, request: Request):
    """轮播顺序：delta=-1 上移，+1 下移。"""
    _guard(request, "write")
    body = await request.json()
    try:
        delta = -1 if int(body.get("delta", 0)) < 0 else 1
    except (TypeError, ValueError):
        delta = 1
    try:
        res = upload_svc.move_background(bg_id, delta)
    except upload_svc.UploadError as exc:
        return JSONResponse({"error": str(exc)}, status_code=404)
    return {"ok": True, **res}


@router.delete("/api/admin/background")
def clear_backgrounds(request: Request):
    """清空壁纸库（原来的「清除壁纸」语义，一次删干净）。"""
    user = _guard(request, "write")
    res = upload_svc.clear_backgrounds()
    db.audit(
        user["id"], "background.clear", f"removed={res['removed']}",
        security.client_ip(request), "",
    )
    return {"ok": True, **res}


# ---------- 设置 / 密码 ----------

@router.put("/api/admin/settings")
async def update_settings(request: Request):
    user = _guard(request, "write")
    body = await request.json()
    allow = {
        "site_name", "site_icon", "theme", "accent", "lan_cidrs", "footer",
        "require_login", "probe_enabled", "background_mask", "background_blur",
        "background_rotate", "background_interval",
        "search_engines",
    }
    for k, v in body.items():
        if k not in allow:
            continue
        # 引擎列表是数组，不能走下面那条 str(v)[:500]：
        # str(list) 出来是 Python 的 repr（单引号），存进去再 json.loads 必炸
        if k == "search_engines":
            db.set_setting(k, search_svc.dump(v))
            continue
        if k == "background_interval":
            try:
                secs = int(float(v))
            except (TypeError, ValueError):
                return JSONResponse({"error": "轮播间隔必须是数字（秒）"}, status_code=400)
            secs = max(config.BG_INTERVAL_MIN, min(config.BG_INTERVAL_MAX, secs))
            db.set_setting(k, str(secs))
            continue
        if k == "background_rotate":
            db.set_setting(k, "1" if str(v) in ("1", "true", "on") else "0")
            continue
        val = str(v)[:500]
        if k == "accent" and val and not re.match(r"^#[0-9a-fA-F]{6}$", val):
            return JSONResponse({"error": "主题色需为 #rrggbb 格式"}, status_code=400)
        db.set_setting(k, val)
    db.audit(user["id"], "settings.update", ",".join(body.keys()), security.client_ip(request), "")
    return {"ok": True}


@router.post("/api/admin/password")
async def change_password(request: Request):
    user = _guard(request, "write")
    # 改密码比普通写操作敏感：单独限流，防止拿着会话反复猜原密码
    security.rate_limit(f"password:{user['id']}", 10)
    body = await request.json()
    old = body.get("old") or ""
    new = body.get("new") or ""
    if len(new) < 8:
        return JSONResponse({"error": "新密码至少 8 位"}, status_code=400)
    if len(new) > 128:
        return JSONResponse({"error": "新密码最多 128 位"}, status_code=400)
    row = db.one("SELECT password_hash FROM user WHERE id=?", (user["id"],))
    if not row or not security.verify_password(row["password_hash"], old):
        return JSONResponse({"error": "原密码错误"}, status_code=400)
    if new == old:
        return JSONResponse({"error": "新密码不能与原密码相同"}, status_code=400)
    db.run(
        "UPDATE user SET password_hash=? WHERE id=?",
        (security.hash_password(new), user["id"]),
    )
    db.audit(user["id"], "password.change", user["username"], security.client_ip(request), "")
    return {"ok": True}


# ---------- 备份 / 恢复 ----------

@router.get("/api/admin/backup")
def export_backup(request: Request):
    user = security.require_admin(request)
    raw = backup_svc.export_zip()
    db.audit(user["id"], "backup.export", "", security.client_ip(request), "")
    stamp = db.utcnow().replace(":", "").replace("-", "")[:13]
    return StreamingResponse(
        io.BytesIO(raw),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="homedeck-{stamp}.zip"'},
    )


@router.post("/api/admin/restore")
async def restore_backup(request: Request, file: UploadFile = File(...)):
    user = _guard(request, "write")
    raw = await file.read()
    try:
        backup_svc.restore_zip(raw)
    except backup_svc.BackupError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    db.audit(user["id"], "backup.restore", "", security.client_ip(request), "")
    return {"ok": True}


# ---------- 对象存储（S3 兼容）备份 ----------


@router.get("/api/admin/backup/s3")
def get_s3_config(request: Request):
    security.require_admin(request)
    return backup_svc.s3_settings(mask_secret=True)


@router.put("/api/admin/backup/s3")
async def save_s3_config(request: Request):
    user = _guard(request, "write")
    body = await request.json()

    def pick(key: str) -> str:
        return str(body.get(key, "") or "").strip()

    endpoint = pick("s3_endpoint")
    if endpoint and "://" not in endpoint:
        endpoint = "https://" + endpoint
    if endpoint and not re.match(r"^https?://[^/\s]+", endpoint):
        return JSONResponse({"error": "Endpoint 格式应为 https://主机[:端口]"}, status_code=400)

    try:
        every_h = max(1, min(int(pick("s3_backup_every_h") or 24), 720))
        keep = max(1, min(int(pick("s3_keep") or 7), 100))
    except ValueError:
        return JSONResponse({"error": "备份频率与保留份数必须是整数"}, status_code=400)

    prefix = pick("s3_prefix").lstrip("/")
    if prefix and not prefix.endswith("/"):
        prefix += "/"

    values = {
        "s3_endpoint": endpoint[:300],
        "s3_region": (pick("s3_region") or "us-east-1")[:64],
        "s3_bucket": pick("s3_bucket")[:128],
        "s3_access_key": pick("s3_access_key")[:256],
        "s3_prefix": prefix[:200],
        "s3_path_style": "1" if body.get("s3_path_style", True) else "0",
        "s3_verify_tls": "1" if body.get("s3_verify_tls", True) else "0",
        "s3_backup_enabled": "1" if body.get("s3_backup_enabled") else "0",
        "s3_backup_every_h": str(every_h),
        "s3_keep": str(keep),
    }
    # Secret 留空 = 保持原值（前端永远拿不到明文，也就不可能回填）
    secret = pick("s3_secret_key")
    if secret:
        values["s3_secret_key"] = secret[:512]
    for k, v in values.items():
        db.set_setting(k, v)
    db.audit(
        user["id"], "backup.s3.config",
        values["s3_endpoint"] + "/" + values["s3_bucket"], security.client_ip(request), "",
    )
    return {"ok": True, **backup_svc.s3_settings(mask_secret=True)}


@router.post("/api/admin/backup/s3/test")
async def test_s3(request: Request):
    import asyncio

    _guard(request, "write")
    try:
        body = await request.json()
    except Exception:
        body = {}
    override = {k: v for k, v in (body or {}).items() if k.startswith("s3_")}
    try:
        n = await asyncio.to_thread(lambda: backup_svc.s3_client(override).ping())
    except backup_svc.BackupError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except Exception as exc:
        return JSONResponse({"error": f"连接失败：{exc}"}, status_code=400)
    return {"ok": True, "message": f"连接正常，Bucket 可读（前缀下现有 {n} 个对象）"}


@router.post("/api/admin/backup/s3/run")
async def run_s3_backup(request: Request):
    import asyncio

    from ..services import scheduler

    user = _guard(request, "write")
    try:
        result = await asyncio.to_thread(scheduler.run_backup, "manual")
    except backup_svc.BackupError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except Exception as exc:
        return JSONResponse({"error": f"备份失败：{exc}"}, status_code=400)
    if result is None:
        return JSONResponse({"error": "已有备份正在进行，请稍后再试"}, status_code=409)
    db.audit(user["id"], "backup.s3.upload", result["key"], security.client_ip(request), "")
    return {"ok": True, **result}


@router.get("/api/admin/backup/s3/files")
async def list_s3_files(request: Request):
    import asyncio

    security.require_admin(request)
    try:
        files = await asyncio.to_thread(backup_svc.list_s3_backups)
    except backup_svc.BackupError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except Exception as exc:
        return JSONResponse({"error": f"读取远端列表失败：{exc}"}, status_code=400)
    return {"files": files, "config": backup_svc.s3_settings(mask_secret=True)}


@router.post("/api/admin/backup/s3/restore")
async def restore_s3(request: Request):
    import asyncio

    user = _guard(request, "write")
    body = await request.json()
    key = (body.get("key") or "").strip()
    if not key:
        return JSONResponse({"error": "未指定要恢复的文件"}, status_code=400)
    try:
        await asyncio.to_thread(backup_svc.restore_from_s3, key)
    except backup_svc.BackupError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except Exception as exc:
        return JSONResponse({"error": f"恢复失败：{exc}"}, status_code=400)
    db.audit(user["id"], "backup.s3.restore", key, security.client_ip(request), "")
    return {"ok": True}


@router.delete("/api/admin/backup/s3/files")
async def delete_s3_file(request: Request):
    import asyncio

    user = _guard(request, "write")
    body = await request.json()
    key = (body.get("key") or "").strip()
    try:
        await asyncio.to_thread(backup_svc.delete_s3_backup, key)
    except backup_svc.BackupError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except Exception as exc:
        return JSONResponse({"error": f"删除失败：{exc}"}, status_code=400)
    db.audit(user["id"], "backup.s3.delete", key, security.client_ip(request), "")
    return {"ok": True}


@router.get("/api/admin/backup/log")
def backup_logs(request: Request, limit: int = 20):
    security.require_admin(request)
    return {"rows": backup_svc.recent_logs(limit)}
