"""S3 兼容对象存储客户端：手写 SigV4，零第三方依赖。

为什么不用 boto3：HomDeck 的硬约束是「依赖只有 7 个、零 CDN 零构建」，
boto3 会拖进 botocore + urllib3 + jmespath + dateutil 一整套（约 40 MB）。
备份只需要 PUT / GET / DELETE / LIST 四个动词，用标准库
hmac + hashlib + urllib 手写 SigV4 约 200 行就够，而且签名过程完全可审计。

兼容：AWS S3、MinIO、Cloudflare R2、阿里云 OSS（S3 兼容端点）、
腾讯云 COS、七牛 Kodo、Backblaze B2 —— 凡支持 SigV4 的都行。
"""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import socket
import ssl
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from typing import Any

__all__ = ["S3Client", "S3Error"]


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _hmac(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _uri_encode(s: str) -> str:
    """RFC3986 编码：只保留 unreserved 字符，其余全编码。

    注意不能直接用 urllib.parse.quote 的默认 safe='/'，
    S3 的 canonical 请求里 / 也必须编码成 %2F。
    """
    return urllib.parse.quote(str(s), safe="-_.~")


def _is_ip_host(netloc: str) -> bool:
    """netloc 的主机部分是不是 IP / localhost（这类 endpoint 不能走 virtual-host）。"""
    host = netloc.partition(":")[0].strip("[]").strip()
    if host.lower() in ("localhost", "127.0.0.1", "::1"):
        return True
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


def _xml_message(body: str) -> str:
    """从 S3 的错误 XML 里抠出 <Message>，让报错能直接给人看。"""
    try:
        root = ET.fromstring(body)
    except ET.ParseError:
        return body.strip()[:200] or "(无响应体)"
    ns = ""
    if root.tag.startswith("{"):
        ns = root.tag.split("}")[0] + "}"
    for tag in ("Message", "Code"):
        node = root.find(f"{ns}{tag}")
        if node is not None and node.text:
            return node.text.strip()
    return body.strip()[:200]


class S3Error(Exception):
    """带 HTTP 状态与响应摘要，便于在界面上直接显示失败原因。"""

    def __init__(self, message: str, status: int = 0, body: str = ""):
        super().__init__(message)
        self.status = status
        self.body = body


class S3Client:
    """最小可用的 S3 客户端。所有方法同步阻塞，调用方负责放进线程。"""

    def __init__(
        self,
        endpoint: str,
        region: str,
        bucket: str,
        access_key: str,
        secret_key: str,
        path_style: bool = True,
        verify_tls: bool = True,
        timeout: int = 60,
    ):
        endpoint = (endpoint or "").strip()
        if not endpoint:
            raise S3Error("对象存储 Endpoint 未填写")
        if "://" not in endpoint:
            endpoint = "https://" + endpoint
        endpoint = endpoint.rstrip("/")
        parts = urllib.parse.urlsplit(endpoint)
        if parts.scheme not in ("http", "https"):
            raise S3Error("Endpoint 只支持 http/https")
        if not parts.netloc:
            raise S3Error("Endpoint 格式不对，例如 https://s3.us-east-1.amazonaws.com")

        self.scheme = parts.scheme
        self.netloc = parts.netloc  # 可能带端口，签名里 host 必须含端口
        self.base_path = parts.path.rstrip("/")  # 有些厂商端点带路径前缀
        self.region = (region or "us-east-1").strip()
        self.bucket = (bucket or "").strip()
        self.access_key = (access_key or "").strip()
        self.secret_key = (secret_key or "").strip()
        self.path_style = bool(path_style)
        self.path_style_forced = False
        # virtual-host 寻址要求 bucket 能当子域名用。Endpoint 是 IP 时，
        # 拼出来的是 homedeck.192.168.11.8 这种不存在的主机名，必然解析失败。
        # 与其让用户对着 Errno -2 猜，不如直接降级并说明。
        if not self.path_style and _is_ip_host(self.netloc):
            self.path_style = True
            self.path_style_forced = True
        self.timeout = timeout

        if not self.bucket:
            raise S3Error("Bucket 未填写")
        if not self.access_key or not self.secret_key:
            raise S3Error("Access Key / Secret Key 未填写")

        self._ctx: ssl.SSLContext | None = None
        if self.scheme == "https" and not verify_tls:
            # 自签证书的私有 MinIO 很常见，给一个显式开关
            self._ctx = ssl.create_default_context()
            self._ctx.check_hostname = False
            self._ctx.verify_mode = ssl.CERT_NONE

    # ---------- URL 构造 ----------

    def _host(self) -> str:
        if self.path_style:
            return self.netloc
        host, _, port = self.netloc.partition(":")
        return f"{self.bucket}.{host}" + (f":{port}" if port else "")

    def _url(self, key: str) -> str:
        key = (key or "").lstrip("/")
        encoded = "/".join(_uri_encode(seg) for seg in key.split("/")) if key else ""
        if self.path_style:
            path = f"{self.base_path}/{_uri_encode(self.bucket)}"
            if encoded:
                path += "/" + encoded
        else:
            path = self.base_path
            if encoded:
                path += "/" + encoded
        return f"{self.scheme}://{self._host()}{path}"

    # ---------- 错误翻译 ----------

    def _explain(self, reason) -> str:
        """把 socket/ssl 的原始错误翻成「下一步该改什么」。

        这些错在自建对象存储上极高频，原文（Errno -2 / WRONG_VERSION_NUMBER）
        对使用者毫无指向性。
        """
        host = self.netloc.partition(":")[0]
        actual = self._host()  # 真实请求的主机名（virtual-host 时带 bucket 前缀）
        actual_host = actual.partition(":")[0]
        if isinstance(reason, socket.gaierror):
            if host in ("host.docker.internal", "gateway.docker.internal"):
                return (
                    f"连不上对象存储：主机名 {host} 在 Linux 版 Docker 里不存在"
                    "（那是 Docker Desktop for Mac/Windows 的专有名称）。"
                    "请改成宿主机的局域网 IP，例如 http://192.168.1.10:9000"
                )
            if reason.errno in (-2, -3):  # EAI_NONAME / EAI_AGAIN
                hint = ""
                if host in ("localhost", "127.0.0.1", "::1"):
                    hint = (
                        "；注意：容器内的 localhost 指的是容器自己，"
                        "要访问宿主机请填宿主机的局域网 IP"
                    )
                extra = ""
                if actual_host != host:
                    extra = (
                        "（这个主机名是 virtual-host 寻址拼出来的：把 bucket 名当成了子域名。"
                        "自建服务、MinIO、以及任何 IP 地址都要勾选「路径风格寻址」）"
                    )
                return (
                    f"连不上对象存储：主机名 {actual_host} 解析失败，"
                    f"检查 Endpoint 拼写{hint}{extra}"
                )
            return f"连不上对象存储：域名解析失败（{reason}）"
        if isinstance(reason, ConnectionRefusedError):
            return f"连不上对象存储：{self.netloc} 拒绝连接，确认服务在跑、端口没写错"
        if isinstance(reason, ssl.SSLError) or "SSL" in str(reason):
            return (
                f"对象存储 TLS 握手失败：{reason}。"
                "如果服务本身是 http（内网 MinIO 常见），Endpoint 要写 http:// 而不是 https://"
            )
        return f"连不上对象存储：{reason}"

    # ---------- 签名与请求 ----------

    def _request(
        self,
        method: str,
        key: str = "",
        query: dict[str, Any] | None = None,
        body: bytes = b"",
        content_type: str = "",
    ) -> bytes:
        now = datetime.now(timezone.utc)
        amz_date = now.strftime("%Y%m%dT%H%M%SZ")
        datestamp = now.strftime("%Y%m%d")
        payload_hash = _sha256(body)

        url = self._url(key)
        canonical_qs = ""
        if query:
            canonical_qs = "&".join(
                f"{_uri_encode(k)}={_uri_encode(v)}" for k, v in sorted(query.items())
            )
            url = f"{url}?{canonical_qs}"

        parts = urllib.parse.urlsplit(url)
        headers = {
            "host": parts.netloc,
            "x-amz-content-sha256": payload_hash,
            "x-amz-date": amz_date,
        }
        if content_type:
            headers["content-type"] = content_type

        canonical_headers = "".join(f"{k}:{headers[k]}\n" for k in sorted(headers))
        signed_headers = ";".join(sorted(headers))
        canonical_request = "\n".join(
            [
                method,
                parts.path or "/",
                canonical_qs,
                canonical_headers,
                signed_headers,
                payload_hash,
            ]
        )

        scope = f"{datestamp}/{self.region}/s3/aws4_request"
        string_to_sign = "\n".join(
            ["AWS4-HMAC-SHA256", amz_date, scope, _sha256(canonical_request.encode("utf-8"))]
        )
        k = _hmac(("AWS4" + self.secret_key).encode("utf-8"), datestamp)
        k = _hmac(k, self.region)
        k = _hmac(k, "s3")
        k = _hmac(k, "aws4_request")
        signature = hmac.new(k, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

        headers["authorization"] = (
            f"AWS4-HMAC-SHA256 Credential={self.access_key}/{scope}, "
            f"SignedHeaders={signed_headers}, Signature={signature}"
        )

        req = urllib.request.Request(
            url, data=body or None, method=method, headers=headers
        )
        try:
            with urllib.request.urlopen(
                req, timeout=self.timeout, context=self._ctx
            ) as resp:
                return resp.read()
        except urllib.error.HTTPError as exc:
            raw = exc.read()[:2000].decode("utf-8", "replace")
            raise S3Error(
                f"S3 {method} 失败（HTTP {exc.code}）：{_xml_message(raw)}", exc.code, raw
            ) from None
        except urllib.error.URLError as exc:
            raise S3Error(self._explain(exc.reason)) from None
        except TimeoutError:
            raise S3Error(f"对象存储 {self.timeout}s 无响应") from None

    # ---------- 四个动词 ----------

    def put(self, key: str, data: bytes, content_type: str = "application/octet-stream") -> int:
        self._request("PUT", key, body=data, content_type=content_type)
        return len(data)

    def get(self, key: str) -> bytes:
        return self._request("GET", key)

    def delete(self, key: str) -> None:
        self._request("DELETE", key)

    def list(self, prefix: str = "", max_keys: int = 1000) -> list[dict]:
        """返回 [{key, size, last_modified}]，按 last_modified 倒序。"""
        query = {"list-type": "2", "prefix": prefix, "max-keys": str(max_keys)}
        raw = self._request("GET", "", query)
        if not raw:
            return []
        try:
            root = ET.fromstring(raw)
        except ET.ParseError:
            raise S3Error("ListBucket 返回的不是合法 XML") from None
        ns = ""
        if root.tag.startswith("{"):
            ns = root.tag.split("}")[0] + "}"
        out = []
        for node in root.findall(f"{ns}Contents"):
            out.append(
                {
                    "key": node.findtext(f"{ns}Key") or "",
                    "size": int(node.findtext(f"{ns}Size") or 0),
                    "last_modified": node.findtext(f"{ns}LastModified") or "",
                }
            )
        out.sort(key=lambda x: x["last_modified"], reverse=True)
        return out

    def ping(self) -> int:
        """测试连通性：能列出 bucket 就算通。返回对象数量。"""
        return len(self.list(max_keys=1))
