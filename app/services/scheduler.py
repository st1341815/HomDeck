"""定时备份调度器：一个 asyncio 后台任务，每分钟 tick 一次。

为什么不引 APScheduler：只需要「每隔 N 小时跑一次」这一种语义，
APScheduler 会多出 3 个依赖 + 一套 jobstore 概念。60 行够用。

并发保护：定时备份和手动备份共用一把非阻塞锁，
同一时刻只允许一个备份在跑（SQLite checkpoint + 上传都怕撞车）。
"""
from __future__ import annotations

import asyncio
import logging
import threading
from datetime import datetime, timedelta, timezone

from . import backup

log = logging.getLogger("homedeck.scheduler")

TICK_SECONDS = 60
RETRY_AFTER_FAILURE = timedelta(minutes=30)

_lock = threading.Lock()
_task: asyncio.Task | None = None
_retry_after: datetime | None = None


def run_backup(trigger: str) -> dict | None:
    """串行化入口。已有备份在跑时返回 None（不排队，直接放弃这一次）。"""
    if not _lock.acquire(blocking=False):
        log.info("已有备份在进行，跳过本次触发（%s）", trigger)
        return None
    try:
        return backup.backup_to_s3(trigger)
    finally:
        _lock.release()


def tick() -> None:
    global _retry_after
    now = datetime.now(timezone.utc)
    if _retry_after and now < _retry_after:
        return
    if not backup.due_for_auto_backup():
        return
    try:
        result = run_backup("auto")
    except Exception as exc:
        _retry_after = now + RETRY_AFTER_FAILURE
        log.warning("自动备份失败，%s 分钟后重试：%s", RETRY_AFTER_FAILURE.seconds // 60, exc)
        return
    if result:
        _retry_after = None
        log.info(
            "自动备份完成：%s（%.1f KB，清理 %d 份旧备份）",
            result["key"], result["size"] / 1024, len(result["deleted"]),
        )


async def _loop() -> None:
    # 启动后先等 15 秒，让应用把迁移/去重这些启动活儿干完
    await asyncio.sleep(15)
    while True:
        try:
            await asyncio.to_thread(tick)
        except Exception:
            log.exception("备份调度器异常，继续下一轮")
        await asyncio.sleep(TICK_SECONDS)


def start() -> None:
    global _task
    if _task is None or _task.done():
        _task = asyncio.create_task(_loop())
        log.info("备份调度器已启动（每 %d 秒检查一次）", TICK_SECONDS)


async def stop() -> None:
    global _task
    if _task and not _task.done():
        _task.cancel()
        try:
            await _task
        except asyncio.CancelledError:
            pass
    _task = None
