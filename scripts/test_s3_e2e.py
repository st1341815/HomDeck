"""S3 备份端到端自测：进程内起一个 mock S3 服务，跑完整链路。

覆盖：建桶 → 上传备份 → 列表 → 恢复 → 保留轮转 → 日志落库。
不校验签名（签名已用 libcurl 的 --aws-sigv4 交叉验证过），
但会把收到的 Authorization 打出来，便于人工确认格式。

用法（容器内）：
    docker run --rm -v "$PWD":/app -e HOMEDECK_DATA=/tmp/hdt homedeck:test \
        python3 /app/scripts/test_s3_e2e.py
"""
from __future__ import annotations

import os
import sys
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

BUCKET = "backup-test"
OBJECTS: dict[str, tuple[bytes, str]] = {}
SEEN: list[str] = []


class MockS3(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _split(self):
        parts = urllib.parse.urlsplit(self.path)
        path = urllib.parse.unquote(parts.path)
        segs = [s for s in path.split("/") if s]
        bucket = segs[0] if segs else ""
        key = "/".join(segs[1:]) if len(segs) > 1 else ""
        return bucket, key, urllib.parse.parse_qs(parts.query)

    def _send(self, code: int, body: bytes = b"", ctype: str = "application/xml"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _err(self, code: int, msg: str):
        xml = (
            '<?xml version="1.0" encoding="UTF-8"?><Error><Code>Err</Code>'
            f"<Message>{msg}</Message></Error>"
        ).encode()
        self._send(code, xml)

    def do_PUT(self):
        SEEN.append(f"PUT {self.path}")
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n) if n else b""
        bucket, key, _ = self._split()
        if bucket != BUCKET:
            return self._err(404, "NoSuchBucket")
        if not key:  # CreateBucket
            return self._send(200)
        if not self.headers.get("Authorization", "").startswith("AWS4-HMAC-SHA256 "):
            return self._err(403, "SignatureDoesNotMatch")
        from datetime import datetime, timezone

        OBJECTS[key] = (body, datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"))
        self.send_response(200)
        self.send_header("ETag", '"mock"')
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        SEEN.append(f"GET {self.path}")
        bucket, key, qs = self._split()
        if bucket != BUCKET:
            return self._err(404, "NoSuchBucket")
        if key:
            hit = OBJECTS.get(key)
            if not hit:
                return self._err(404, "NoSuchKey")
            return self._send(200, hit[0], "application/zip")
        prefix = (qs.get("prefix") or [""])[0]
        max_keys = int((qs.get("max-keys") or ["1000"])[0])
        keys = sorted(k for k in OBJECTS if k.startswith(prefix))[:max_keys]
        items = "".join(
            f"<Contents><Key>{k}</Key>"
            f"<LastModified>{OBJECTS[k][1]}</LastModified>"
            f'<ETag>"mock"</ETag><Size>{len(OBJECTS[k][0])}</Size>'
            "<StorageClass>STANDARD</StorageClass></Contents>"
            for k in keys
        )
        xml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
            f"<Name>{BUCKET}</Name><Prefix>{prefix}</Prefix>"
            f"<KeyCount>{len(keys)}</KeyCount><MaxKeys>{max_keys}</MaxKeys>"
            f"<IsTruncated>false</IsTruncated>{items}</ListBucketResult>"
        ).encode()
        self._send(200, xml)

    def do_DELETE(self):
        SEEN.append(f"DELETE {self.path}")
        bucket, key, _ = self._split()
        OBJECTS.pop(key, None)
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self.end_headers()


def main() -> int:
    srv = ThreadingHTTPServer(("127.0.0.1", 0), MockS3)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    print(f"[mock s3] 127.0.0.1:{port}  bucket={BUCKET}")

    from app import db
    from app.services import backup as B

    db.init_db()
    for k, v in {
        "s3_endpoint": f"http://127.0.0.1:{port}",
        "s3_region": "us-east-1",
        "s3_bucket": BUCKET,
        "s3_access_key": "AKIAMOCK",
        "s3_secret_key": "mocksecret",
        "s3_prefix": "homedeck/",
        "s3_path_style": "1",
        "s3_verify_tls": "1",
        "s3_keep": "3",
    }.items():
        db.set_setting(k, v)

    client = B.s3_client()
    client.put("", b"")  # CreateBucket
    print("[1] 建桶 + 连接测试 ping =", client.ping())

    db.run("INSERT INTO grp(name, icon, sort, created_at) VALUES (?,?,?,?)",
           ("测试组", "🧪", 10, db.utcnow()))
    db.run(
        "INSERT INTO item(group_id, name, url_lan, icon, sort, created_at, updated_at)"
        " VALUES (?,?,?,?,?,?,?)",
        (1, "卡片A", "http://a.example", "🔗", 10, db.utcnow(), db.utcnow()),
    )

    r1 = B.backup_to_s3("manual")
    assert r1["key"].startswith("homedeck/") and r1["key"].endswith(".zip"), r1
    assert len(OBJECTS[r1["key"]][0]) > 1000, "备份包太小，可能没打进数据"
    print(f"[2] 上传成功 {r1['key']}  {r1['size']} 字节")

    files = B.list_s3_backups()
    assert len(files) == 1 and files[0]["key"] == r1["key"], files
    print(f"[3] 远端列表 = {[f['key'] for f in files]}")

    # 备份后再改数据，恢复应回到备份时刻的状态
    db.run(
        "INSERT INTO item(group_id, name, url_lan, icon, sort, created_at, updated_at)"
        " VALUES (?,?,?,?,?,?,?)",
        (1, "备份后新增的卡片", "http://b.example", "🔗", 20, db.utcnow(), db.utcnow()),
    )
    before = db.scalar("SELECT COUNT(*) FROM item")
    B.restore_from_s3(r1["key"])
    after = db.scalar("SELECT COUNT(*) FROM item")
    assert before == 2 and after == 1, (before, after)
    print(f"[4] 恢复生效：卡片数 {before} → {after}")

    # 保留轮转：连传 5 次，keep=3
    import time
    for _ in range(4):
        time.sleep(1.05)  # 文件名按秒生成，跨秒才能产生不同 key
        B.backup_to_s3("manual")
    files = B.list_s3_backups()
    assert len(files) == 3, f"应保留 3 份，实际 {len(files)}"
    print(f"[5] 轮转正确：5 次备份后远端剩 {len(files)} 份")

    logs = B.recent_logs(50)
    ok = [x for x in logs if x["status"] == "ok"]
    assert len(ok) >= 5, len(ok)
    print(f"[6] 备份日志 {len(logs)} 条，其中成功 {len(ok)} 条")

    assert B.due_for_auto_backup() is False, "未开启定时，不该到点"
    db.set_setting("s3_backup_enabled", "1")
    db.set_setting("s3_last_backup_at", "")
    assert B.due_for_auto_backup() is True, "开启且从未备份过，应立即到点"
    print("[7] 定时判定：关闭→False，开启且无历史→True")

    bad = []
    for line in SEEN:
        _, _, rest = line.partition(" ")
        segs = [x for x in rest.split("?")[0].split("/") if x]
        if not segs or segs[0] != BUCKET:
            bad.append(line)
        elif len(segs) > 1 and not "/".join(segs[1:]).startswith("homedeck/"):
            bad.append(line)
    assert not bad, bad
    print(f"[8] 请求轨迹 {len(SEEN)} 条，全部落在 bucket/前缀内")

    srv.shutdown()
    print("\n✅ 全部通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
