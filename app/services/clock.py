"""时钟卡的参数：默认值、白名单、规范化。

前端是原生 JS，没有类型系统，管理台提交上来的东西只能在这里挡一道。
原则和别处一致：**脏数据一律静默回退到默认值**，不抛异常——
一张配坏的时钟卡不该让整个首页 500。
"""
from __future__ import annotations

import json
import math
import re

# 数字时钟的字体风格 / 时钟的整体形态
VARIANTS = ("pixel", "handwritten", "jetbrains")
MODES = ("digital", "analog")

DEFAULTS: dict = {
    "mode": "digital",
    # 数字钟：pixel（像素）/ handwritten（手写）/ jetbrains（等宽）
    "variant": "pixel",
    "show_seconds": False,
    "show_date": True,
    "hour24": True,
    # 表盘钟
    "smooth_seconds": False,
    "show_numbers": False,
    "bg_opacity": 100,
    # 强调色（表盘秒针 / 数字钟文字），空 = 跟随卡片文字色
    "accent": "",
}

_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")


def _color(value) -> str:
    if not isinstance(value, str):
        return ""
    v = value.strip()
    return v.lower() if _HEX.match(v) else ""


def _bool(value, default: bool) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "on")
    if isinstance(value, (int, float)):
        return bool(value)
    return default


def _int(value, default: int, lo: int, hi: int) -> int:
    try:
        num = int(float(value))
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, num))


def normalize(raw) -> dict:
    """把任意输入压成一份合法的配置。缺字段用默认值补齐。"""
    cfg = dict(DEFAULTS)
    if not isinstance(raw, dict):
        return cfg

    mode = raw.get("mode")
    if mode in MODES:
        cfg["mode"] = mode

    variant = raw.get("variant")
    if variant in VARIANTS:
        cfg["variant"] = variant

    for key in ("show_seconds", "show_date", "hour24", "smooth_seconds", "show_numbers"):
        if key in raw:
            cfg[key] = _bool(raw[key], DEFAULTS[key])

    cfg["bg_opacity"] = _int(raw.get("bg_opacity"), DEFAULTS["bg_opacity"], 0, 100)
    cfg["accent"] = _color(raw.get("accent"))

    # 表盘没有「字体风格」，数字钟没有「秒针平滑」——交叉污染的字段归位，
    # 免得管理台来回切换形态后残留一堆互相矛盾的配置
    if cfg["mode"] == "analog":
        cfg["smooth_seconds"] = cfg["smooth_seconds"] and cfg["show_seconds"]
    return cfg


def parse(text) -> dict:
    """解析数据库里存的 JSON 字符串。坏数据静默回默认。"""
    try:
        raw = json.loads(text or "{}")
    except (TypeError, ValueError):
        raw = {}
    return normalize(raw)


def dump(raw) -> str:
    """规范化后写回数据库。"""
    return json.dumps(normalize(raw), ensure_ascii=False, separators=(",", ":"))


def is_clock(kind) -> bool:
    return kind == "clock"


# 表盘数字的半径（SVG viewBox 0 0 100 100），12 点在正上方
DIAL_RADIUS = 33


def dial_numbers() -> list[dict]:
    """表盘 1–12 的坐标。

    为什么在 Python 算而不是干脆用 CSS 旋转：Jinja 里没有 sin/cos，
    而用 SVG 的 `rotate(θ 50 50) rotate(-θ 50 17)` 组合会把数字本身也转歪——
    两个 rotate 的旋转中心不同，方向回正了位置又跑了。直接给坐标最省心。
    """
    out = []
    for value in range(1, 13):
        angle = math.radians(value * 30)
        out.append(
            {
                "value": value,
                "x": round(50 + DIAL_RADIUS * math.sin(angle), 2),
                "y": round(50 - DIAL_RADIUS * math.cos(angle), 2),
            }
        )
    return out
