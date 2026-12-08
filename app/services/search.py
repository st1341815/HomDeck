"""搜索栏可选的搜索引擎：默认值、白名单、规范化。

「本站过滤」不在这里——它是面板自己的行为（过滤当前页面），不是可配置项，
永远排在第一位。这里只管外部引擎：名字、前缀地址、菜单里的一句提示。
"""
from __future__ import annotations

import json
import re

# 最多几个：真实用起来三五个就够，多了下拉菜单能拉出屏幕
MAX_ENGINES = 8
MAX_NAME = 20
MAX_HINT = 20
MAX_URL = 500

DEFAULTS: list[dict] = [
    {"name": "百度", "url": "https://www.baidu.com/s?wd=", "hint": "回车搜索"},
    {"name": "谷歌", "url": "https://www.google.com/search?q=", "hint": "需能访问"},
]

_URL = re.compile(r"^https?://", re.I)


def normalize(raw) -> list[dict]:
    """压成一份合法的引擎列表。脏数据丢掉而不是抛异常——一个配坏的引擎
    不该让整个设置页保存失败，更不该让首页打不开。"""
    if not isinstance(raw, (list, tuple)):
        return [dict(e) for e in DEFAULTS]

    out: list[dict] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()[:MAX_NAME]
        url = str(item.get("url") or "").strip()[:MAX_URL]
        hint = str(item.get("hint") or "").strip()[:MAX_HINT]
        # 名字和地址缺一个这条就没法用：菜单里点不着，或者点下去拼不出地址
        if not name or not _URL.match(url):
            continue
        out.append({"name": name, "url": url, "hint": hint})
        if len(out) >= MAX_ENGINES:
            break

    return out


def parse(text) -> list[dict]:
    """从数据库里的 JSON 字符串解析。解析不了就回默认值。

    注意空列表是合法值：用户可能就想只留「本站」、把外部引擎全删了。
    所以只有「字符串本身坏了 / 根本不是数组」才回退，[] 原样返回。
    """
    try:
        raw = json.loads(text or "")
    except (TypeError, ValueError):
        return [dict(e) for e in DEFAULTS]
    if not isinstance(raw, list):
        return [dict(e) for e in DEFAULTS]
    return normalize(raw)


def dump(items) -> str:
    return json.dumps(normalize(items), ensure_ascii=False, separators=(",", ":"))
