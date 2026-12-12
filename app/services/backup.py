"""全站备份与恢复：zip 含 app.db + icons/ + bg/，不含密钥以外的任何东西。

两种落地方式：
1. 本地下载（浏览器直接拉 zip）；
2. 对象存储（S3 兼容）：手动上传 + 定时自动上传 + 从远端恢复 + 按份数轮转。
"""
from __future__ import annotations

import io
import re
import shutil
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .. import config, db
from .s3 import S3Client, S3Error

REQUIRED = {"app.db"}

# 远端文件名：homedeck-20261128-063000.zip（UTC）
REMOTE_NAME_RE = re.compile(r"^homedeck-(\d{8}-\d{6})\.zip$")

# 会被写进 setting 表的 S3 键（白名单，防止前端乱塞）
S3_SETTING_KEYS = (
    "s3_endpoint",
    "s3_region",
    "s3_bucket",
    "s3_access_key",
    "s3_secret_key",
    "s3_prefix",
    "s3_path_style",
    "s3_verify_tls",
    "s3_backup_enabled",
    "s3_backup_every_h",
    "s3_keep",
)

S3_DEFAULTS = {
    "s3_endpoint": "",
    "s3_region": "us-east-1",
    "s3_bucket": "",
    "s3_access_key": "",
    "s3_secret_key": "",
    "s3_prefix": "homedeck/",
    "s3_path_style": "1",
    "s3_verify_tls": "1",
    "s3_backup_enabled": "0",
    "s3_backup_every_h": "24",
    "s3_keep": "7",
}


class BackupError(Exception):
    pass


# ---------- 本地 zip ----------


def export_zip() -> bytes:
    buf = io.BytesIO()
    conn = db.connect()
    conn.execute("PRAGMA wal_checkpoint(FULL)")
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.write(config.DB_PATH, "app.db")
        if config.ICON_DIR.exists():
            for f in sorted(config.ICON_DIR.iterdir()):
                if f.is_file():
                    zf.write(f, f"icons/{f.name}")
        # 壁纸库：v0.16 起可能有多张，漏了它们恢复出来的首页就只剩渐变兜底
        if config.BG_DIR.exists():
            for f in sorted(config.BG_DIR.iterdir()):
                if f.is_file():
                    zf.write(f, f"bg/{f.name}")
    buf.seek(0)
    return buf.read()


def restore_zip(raw: bytes) -> int:
    """校验 → 备份旧库 → 原子替换。失败抛异常，旧数据不动。"""
    try:
        zf = zipfile.ZipFile(io.BytesIO(raw))
    except zipfile.BadZipFile:
        raise BackupError("不是有效的 zip 文件")

    names = set(zf.namelist())
    if not REQUIRED.issubset(names):
        raise BackupError("备份包缺少 app.db")
    for n in names:
        if n.startswith("/") or ".." in Path(n).parts:
            raise BackupError("备份包路径非法")

    stamp = db.utcnow().replace(":", "").replace("-", "")[:15]
    backup_path = config.DATA_DIR / f"app.db.bak.{stamp}"
    if config.DB_PATH.exists():
        shutil.copy2(config.DB_PATH, backup_path)

    tmp_db = config.DATA_DIR / "app.db.restoring"
    with zf.open("app.db") as src, open(tmp_db, "wb") as dst:
        shutil.copyfileobj(src, dst)

    # 校验是合法 SQLite 且含 user 表
    import sqlite3

    try:
        probe = sqlite3.connect(tmp_db)
        probe.execute("SELECT COUNT(*) FROM user").fetchone()
        probe.close()
    except sqlite3.DatabaseError:
        tmp_db.unlink(missing_ok=True)
        raise BackupError("备份包里的数据库已损坏")

    from .. import db as dbmod

    dbmod.close()
    shutil.move(str(tmp_db), str(config.DB_PATH))

    if config.ICON_DIR.exists():
        shutil.rmtree(config.ICON_DIR)
    config.ICON_DIR.mkdir(parents=True, exist_ok=True)
    for n in names:
        if n.startswith("icons/") and not n.endswith("/"):
            target = config.ICON_DIR / Path(n).name
            with zf.open(n) as src, open(target, "wb") as dst:
                shutil.copyfileobj(src, dst)

    # 壁纸同理：先清空再落盘，免得旧库里没有的图留在目录里变成孤儿文件
    if config.BG_DIR.exists():
        shutil.rmtree(config.BG_DIR)
    config.BG_DIR.mkdir(parents=True, exist_ok=True)
    for n in names:
        if n.startswith("bg/") and not n.endswith("/"):
            target = config.BG_DIR / Path(n).name
            with zf.open(n) as src, open(target, "wb") as dst:
                shutil.copyfileobj(src, dst)

    dbmod.init_db()
    return 1


# ---------- S3 配置 ----------


def s3_settings(mask_secret: bool = True) -> dict:
    """读 S3 配置。mask_secret=True 时绝不返回 secret 明文（只给 has_secret）。"""
    out = {k: db.get_setting(k, S3_DEFAULTS[k]) for k in S3_SETTING_KEYS}
    out["s3_last_backup_at"] = db.get_setting("s3_last_backup_at", "")
    if mask_secret:
        out["has_secret"] = bool(out.get("s3_secret_key"))
        out["s3_secret_key"] = ""
    return out


def s3_configured() -> bool:
    s = s3_settings(mask_secret=False)
    return bool(s["s3_endpoint"] and s["s3_bucket"] and s["s3_access_key"] and s["s3_secret_key"])


def s3_client(override: dict | None = None) -> S3Client:
    """override 用于「测试连接」：允许用还没保存的表单值试，空值回落已存配置。"""
    s = s3_settings(mask_secret=False)
    for k, v in (override or {}).items():
        if k in S3_SETTING_KEYS and v not in (None, ""):
            s[k] = str(v)
    if not (s["s3_endpoint"] and s["s3_bucket"]):
        raise BackupError("还没配置对象存储（Endpoint / Bucket 为空）")
    if not (s["s3_access_key"] and s["s3_secret_key"]):
        raise BackupError("还没配置对象存储密钥")
    return S3Client(
        endpoint=s["s3_endpoint"],
        region=s["s3_region"] or "us-east-1",
        bucket=s["s3_bucket"],
        access_key=s["s3_access_key"],
        secret_key=s["s3_secret_key"],
        path_style=s["s3_path_style"] == "1",
        verify_tls=s["s3_verify_tls"] == "1",
    )


def _prefix() -> str:
    p = (db.get_setting("s3_prefix", "homedeck/") or "homedeck/").strip()
    if p and not p.endswith("/"):
        p += "/"
    return p.lstrip("/")


def _remote_name() -> str:
    return datetime.now(timezone.utc).strftime("homedeck-%Y%m%d-%H%M%S.zip")


def _is_ours(key: str) -> bool:
    return bool(REMOTE_NAME_RE.match(key.rsplit("/", 1)[-1]))


# ---------- 备份日志 ----------


def log(kind: str, action: str, target: str, size: int, status: str, message: str = "") -> None:
    try:
        db.run(
            "INSERT INTO backup_log(kind, action, target, size, status, message, created_at)"
            " VALUES (?,?,?,?,?,?,?)",
            (kind, action, target[:300], int(size), status, message[:500], db.utcnow()),
        )
    except Exception:  # 日志失败不该影响主流程
        pass


def recent_logs(limit: int = 20) -> list[dict]:
    try:
        rows = db.all_rows(
            "SELECT * FROM backup_log ORDER BY id DESC LIMIT ?", (max(1, min(limit, 200)),)
        )
        return [dict(r) for r in rows]
    except Exception:
        return []


# ---------- 上传 / 列表 / 恢复 ----------


def backup_to_s3(trigger: str = "manual") -> dict:
    """打包 → 上传 → 轮转旧文件 → 记日志。失败抛 BackupError。"""
    client = s3_client()
    prefix = _prefix()
    key = prefix + _remote_name()
    raw = export_zip()
    try:
        client.put(key, raw, content_type="application/zip")
    except S3Error as exc:
        log("s3", "upload", key, len(raw), "fail", str(exc))
        raise BackupError(str(exc)) from None

    deleted: list[str] = []
    try:
        keep = max(1, int(db.get_setting("s3_keep", "7") or 7))
        items = [x for x in client.list(prefix) if _is_ours(x["key"])]
        for old in items[keep:]:
            client.delete(old["key"])
            deleted.append(old["key"])
    except Exception as exc:  # 轮转失败不影响本次备份成功
        log("s3", "rotate", prefix, 0, "fail", str(exc))

    db.set_setting("s3_last_backup_at", db.utcnow())
    log(
        "s3", "upload", key, len(raw), "ok",
        f"触发={trigger}" + (f"，清理 {len(deleted)} 份旧备份" if deleted else ""),
    )
    # 让「上次备份时间」和流水立刻落盘：synchronous=NORMAL 时它们只在 WAL 里，
    # 容器被强杀（docker rm -f / OOM）就丢了，重启后会白跑一次备份
    try:
        db.connect().execute("PRAGMA wal_checkpoint(FULL)")
    except Exception:
        pass
    return {"key": key, "size": len(raw), "deleted": deleted}


def list_s3_backups(limit: int = 50) -> list[dict]:
    client = s3_client()
    items = [x for x in client.list(_prefix()) if _is_ours(x["key"])]
    return items[:limit]


def restore_from_s3(key: str) -> int:
    if not _is_ours(key):
        raise BackupError("只允许恢复本系统生成的备份文件（homedeck-*.zip）")
    client = s3_client()
    try:
        raw = client.get(key)
    except S3Error as exc:
        log("s3", "restore", key, 0, "fail", str(exc))
        raise BackupError(str(exc)) from None
    try:
        n = restore_zip(raw)
    except Exception as exc:
        # 恢复失败也要留痕；成功日志必须写在替换之后，
        # 否则它会被备份包里的旧库一起覆盖掉（这条踩过）
        log("s3", "restore", key, 0, "fail", str(exc))
        raise
    log("s3", "restore", key, len(raw), "ok", "从对象存储恢复")
    return n


def delete_s3_backup(key: str) -> None:
    if not _is_ours(key):
        raise BackupError("只允许删除本系统生成的备份文件")
    s3_client().delete(key)


# ---------- 定时调度 ----------


def due_for_auto_backup() -> bool:
    """到点了吗？纯读设置，不碰网络，供调度器每分钟调用。"""
    if db.get_setting("s3_backup_enabled", "0") != "1":
        return False
    if not s3_configured():
        return False
    try:
        every_h = max(1, min(int(db.get_setting("s3_backup_every_h", "24") or 24), 24 * 30))
    except ValueError:
        every_h = 24
    last = db.get_setting("s3_last_backup_at", "")
    if not last:
        return True
    try:
        last_dt = datetime.fromisoformat(last)
    except ValueError:
        return True
    if last_dt.tzinfo is None:
        last_dt = last_dt.replace(tzinfo=timezone.utc)
    return datetime.now(timezone.utc) - last_dt >= timedelta(hours=every_h)
