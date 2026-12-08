"""服务探活：从面板所在设备发一条 TCP 连接，判断卡片背后的服务「起没起来」。

刻意不引 httpx / requests / aiohttp：依赖白名单只有 7 个，多一个包就要在
requirements、Dockerfile、文档三处同步。而对「这个服务活着吗」这个问题，
TCP 握手已经足够——比发 HTTP 请求快一个数量级，也不会在别人的访问日志里
留下一堆 404 噪声。

安全边界（这是它敢对任意内网地址建连的前提）：
- 只探测面板里已经配置好的卡片地址，接口不接受任何 URL 参数，没有 SSRF 面；
- 只允许 http / https，file:// ftp:// 之类直接跳过；
- 结果缓存 20 秒，反复刷首页不会把内网设备当成靶子打。
"""
from __future__ import annotations

import asyncio
import time
from urllib.parse import urlsplit

# 单目标超时：家用内网里 1.5 秒连不上，基本就是没起来
TIMEOUT = 1.5
# 同时最多开 12 条连接：够快，又不至于把老路由器的 NAT 表打满
CONCURRENCY = 12
# 缓存 20 秒：首页刷新、多端同时打开都命中同一份结果
CACHE_TTL = 20.0
# 缓存条目上限，防止长期运行后 url 不断变化把内存撑大
CACHE_MAX = 500

_DEFAULT_PORTS = {"http": 80, "https": 443}

# url -> (写入时刻, 结果)
_cache: dict[str, tuple[float, dict]] = {}


def _parse(url: str) -> tuple[str, int] | None:
    """从卡片地址里取出 (host, port)。取不到就返回 None，表示这个地址不该被探测。"""
    try:
        parts = urlsplit(url)
        scheme = (parts.scheme or "").lower()
        if scheme not in _DEFAULT_PORTS:
            return None
        host = parts.hostname
        if not host:
            return None
        port = parts.port or _DEFAULT_PORTS[scheme]
        if not 0 < port < 65536:
            return None
        return host, port
    except ValueError:  # 端口写成字符串、IPv6 方括号缺失等
        return None


async def _probe_one(url: str) -> dict:
    target = _parse(url)
    if target is None:
        return {"state": "skip"}
    host, port = target
    started = time.perf_counter()

    try:
        # 显式 timeout 而不是 asyncio.timeout()：3.11 才有后者，镜像里是 3.12 但
        # 本地开发环境不一定，wait_for 到处都能跑。
        _, writer = await asyncio.wait_for(
            asyncio.open_connection(host, port), timeout=TIMEOUT
        )
    except asyncio.TimeoutError:
        return {"state": "offline", "reason": "timeout"}
    except (OSError, UnicodeError):
        # OSError 覆盖 ConnectionRefused / DNS 失败 / 网络不可达；
        # UnicodeError 来自超长或畸形主机名
        return {"state": "offline", "reason": "unreachable"}

    latency = int((time.perf_counter() - started) * 1000)
    writer.close()
    try:
        await writer.wait_closed()
    except Exception:  # 对端已经关了，关不干净不影响结论
        pass
    return {"state": "online", "latency_ms": latency}


async def probe_items(items: list[dict]) -> dict[str, dict]:
    """并发探测一批卡片，返回 {item_id(str): 结果}。

    items 的每个元素只需要两个键：id、url。
    """
    now = time.monotonic()
    results: dict[str, dict] = {}
    todo: list[dict] = []

    for it in items:
        url = it.get("url") or ""
        # 时钟卡没有地址，不参与探活——否则它会顶着一颗永远红的离线角标
        if not url:
            continue
        cached = _cache.get(url)
        if cached and now - cached[0] < CACHE_TTL:
            results[str(it["id"])] = cached[1]
        else:
            todo.append(it)

    if not todo:
        return results

    if len(_cache) > CACHE_MAX:
        _cache.clear()

    sem = asyncio.Semaphore(CONCURRENCY)

    async def run(it: dict) -> tuple[dict, dict]:
        async with sem:
            return it, await _probe_one(it.get("url") or "")

    for it, res in await asyncio.gather(*(run(it) for it in todo)):
        _cache[it.get("url") or ""] = (time.monotonic(), res)
        results[str(it["id"])] = res

    return results
