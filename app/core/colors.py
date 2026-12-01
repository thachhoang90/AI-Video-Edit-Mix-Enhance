"""Ma trận màu cho bộ lọc (khớp với web/js/presets.js để xem trước = xuất)."""
from __future__ import annotations

import math

from .project import PRESETS

I3 = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]


def _op_matrix(op: list) -> tuple[list[list[float]], list[float]]:
    name = op[0]
    if name == "saturate":
        s = float(op[1])
        m = [[0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s],
             [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s],
             [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s]]
        return m, [0.0, 0.0, 0.0]
    if name == "hue":
        a = math.radians(float(op[1]))
        c, s = math.cos(a), math.sin(a)
        m = [[0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928],
             [0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283],
             [0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072]]
        return m, [0.0, 0.0, 0.0]
    if name == "sepia":
        k = 1 - float(op[1])
        m = [[0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k],
             [0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k],
             [0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k]]
        return m, [0.0, 0.0, 0.0]
    if name == "grayscale":
        k = 1 - float(op[1])
        m = [[0.2126 + 0.7874 * k, 0.7152 - 0.7152 * k, 0.0722 - 0.0722 * k],
             [0.2126 - 0.2126 * k, 0.7152 + 0.2848 * k, 0.0722 - 0.0722 * k],
             [0.2126 - 0.2126 * k, 0.7152 - 0.7152 * k, 0.0722 + 0.9278 * k]]
        return m, [0.0, 0.0, 0.0]
    if name == "brightness":
        b = float(op[1])
        return [[b, 0, 0], [0, b, 0], [0, 0, b]], [0.0, 0.0, 0.0]
    if name == "contrast":
        c = float(op[1])
        o = 0.5 - 0.5 * c
        return [[c, 0, 0], [0, c, 0], [0, 0, c]], [o, o, o]
    if name == "tint":
        r, g, b = float(op[1]), float(op[2]), float(op[3])
        return [[r, 0, 0], [0, g, 0], [0, 0, b]], [0.0, 0.0, 0.0]
    if name == "lift":
        return [row[:] for row in I3], [float(op[1]), float(op[2]), float(op[3])]
    return [row[:] for row in I3], [0.0, 0.0, 0.0]


def _mul(a: list[list[float]], b: list[list[float]]) -> list[list[float]]:
    return [[sum(a[i][k] * b[k][j] for k in range(3)) for j in range(3)] for i in range(3)]


def _mulv(a: list[list[float]], v: list[float]) -> list[float]:
    return [sum(a[i][k] * v[k] for k in range(3)) for i in range(3)]


def filter_matrix(filter_id: str, intensity: float = 1.0) -> tuple[list[list[float]], list[float]] | None:
    f = next((x for x in PRESETS["filters"] if x["id"] == filter_id), None)
    if not f or not f["ops"] or intensity <= 0.001:
        return None
    m = [row[:] for row in I3]
    o = [0.0, 0.0, 0.0]
    for op in f["ops"]:
        om, oo = _op_matrix(op)
        m = _mul(om, m)
        o = [a + b for a, b in zip(_mulv(om, o), oo)]
    k = max(0.0, min(1.0, float(intensity)))
    m = [[I3[i][j] + k * (m[i][j] - I3[i][j]) for j in range(3)] for i in range(3)]
    o = [k * x for x in o]
    return m, o


def ffmpeg_filter(filter_id: str, intensity: float = 1.0) -> str | None:
    """Chuỗi filter ffmpeg (áp lên khung RGBA)."""
    fm = filter_matrix(filter_id, intensity)
    if not fm:
        return None
    m, o = fm
    parts = [
        "colorchannelmixer="
        f"rr={m[0][0]:.5f}:rg={m[0][1]:.5f}:rb={m[0][2]:.5f}:"
        f"gr={m[1][0]:.5f}:gg={m[1][1]:.5f}:gb={m[1][2]:.5f}:"
        f"br={m[2][0]:.5f}:bg={m[2][1]:.5f}:bb={m[2][2]:.5f}"
    ]
    if any(abs(x) > 1e-4 for x in o):
        parts.append(f"lutrgb=r='clip(val+{o[0] * 255:.3f},0,255)':g='clip(val+{o[1] * 255:.3f},0,255)'"
                     f":b='clip(val+{o[2] * 255:.3f},0,255)'")
    return ",".join(parts)
