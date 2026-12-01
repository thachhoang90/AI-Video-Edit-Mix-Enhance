"""Vẽ chữ ra PNG bằng Pillow (dùng khi xuất từ dòng lệnh; trình duyệt có bộ vẽ riêng trong textdraw.js).

Quy ước bố cục giống textdraw.js: cỡ chữ theo cạnh ngắn 1080, tâm khối chữ tại (W/2 + x*W, H/2 + y*H).
"""
from __future__ import annotations

import os
import unicodedata

from .project import PRESETS, WEB_DIR

FONT_DIR = os.path.join(WEB_DIR, "fonts")
_font_cache: dict = {}


def font_file(family: str, weight: int, italic: bool) -> str:
    fam = PRESETS["fonts"].get(family) or PRESETS["fonts"]["Be Vietnam Pro"]
    weights = sorted({int(k.rstrip("i")) for k in fam})
    best = min(weights, key=lambda w: (abs(w - int(weight)), -w))
    key = f"{best}i" if italic and f"{best}i" in fam else str(best)
    return os.path.join(FONT_DIR, fam[key])


def get_font(family: str, weight: int, italic: bool, size: int):
    from PIL import ImageFont

    path = font_file(family, weight, italic)
    k = (path, size)
    if k not in _font_cache:
        _font_cache[k] = ImageFont.truetype(path, max(1, size))
    return _font_cache[k]


def hex_rgba(h: str, alpha: float = 1.0) -> tuple[int, int, int, int]:
    h = (h or "#ffffff").lstrip("#")
    if len(h) == 3:
        h = "".join(ch * 2 for ch in h)
    r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    return r, g, b, int(round(max(0.0, min(1.0, alpha)) * 255))


def wrap_lines(text: str, font, max_w: float) -> list[str]:
    out = []
    for para in text.split("\n"):
        words = para.split(" ")
        line = ""
        for w in words:
            cand = (line + " " + w) if line else w
            if line and font.getlength(cand) > max_w:
                out.append(line)
                line = w
            else:
                line = cand
        out.append(line)
    return out


def render_text_png(c: dict, W: int, H: int, out_path: str) -> tuple[float, float]:
    from PIL import Image, ImageDraw, ImageFilter

    st = c.get("style") or {}
    tr = c.get("transform") or {}
    k = min(W, H) / 1080.0 * float(tr.get("scale", 1.0))
    text = unicodedata.normalize("NFC", str(c.get("text", "")))
    if st.get("uppercase"):
        text = text.upper()
    size = max(4, int(round(float(st.get("size", 72)) * k)))
    font = get_font(st.get("font", "Be Vietnam Pro"), int(st.get("weight", 700)), bool(st.get("italic")), size)
    lines = wrap_lines(text, font, W * 0.9)
    asc, desc = font.getmetrics()
    lh = size * float(st.get("lineHeight", 1.2))
    widths = [font.getlength(ln) for ln in lines]
    bw = max(widths + [1.0])
    bh = lh * len(lines)
    stroke = st.get("stroke") or {}
    sw = float(stroke.get("width", 0)) * k
    bg = st.get("bg") or {}
    pad = float(bg.get("padding", 0.3)) * size if float(bg.get("opacity", 0)) > 0 else 0.0
    sh = st.get("shadow") or {}
    sh_on = float(sh.get("opacity", 0)) > 0
    sblur = float(sh.get("blur", 0)) * k if sh_on else 0
    sx, sy = (float(sh.get("x", 0)) * k, float(sh.get("y", 0)) * k) if sh_on else (0, 0)
    margin = int(sw + sblur * 2 + max(abs(sx), abs(sy)) + pad + 6)
    iw, ih = int(bw + 2 * margin), int(bh + 2 * margin)
    img = Image.new("RGBA", (iw, ih), (0, 0, 0, 0))
    ox, oy = margin, margin  # góc trên trái khối chữ
    align = st.get("align", "center")

    def line_x(i: int) -> float:
        if align == "left":
            return ox
        if align == "right":
            return ox + bw - widths[i]
        return ox + (bw - widths[i]) / 2

    def baseline(i: int) -> float:
        return oy + i * lh + (lh - (asc + desc)) / 2 + asc

    if pad > 0:
        d = ImageDraw.Draw(img)
        rad = float(bg.get("radius", 0.2)) * size
        d.rounded_rectangle([ox - pad, oy - pad * 0.6, ox + bw + pad, oy + bh + pad * 0.6], radius=rad,
                            fill=hex_rgba(bg.get("color", "#000000"), float(bg.get("opacity", 0))))

    def draw_text(target, fill, stroke_w=0, stroke_fill=None, dx=0.0, dy=0.0):
        d = ImageDraw.Draw(target)
        for i, ln in enumerate(lines):
            d.text((line_x(i) + dx, baseline(i) + dy), ln, font=font, fill=fill, anchor="ls",
                   stroke_width=int(round(stroke_w)), stroke_fill=stroke_fill)

    if sh_on:
        layer = Image.new("RGBA", (iw, ih), (0, 0, 0, 0))
        col = hex_rgba(sh.get("color", "#000000"), float(sh.get("opacity", 0.5)))
        draw_text(layer, col, sw, col, sx, sy)
        if sblur > 0.5:
            layer = layer.filter(ImageFilter.GaussianBlur(sblur / 2))
        img = Image.alpha_composite(img, layer)
    if sw > 0.3:
        col = hex_rgba(stroke.get("color", "#000000"))
        draw_text(img, col, sw, col)
    grad = st.get("gradient")
    if grad and len(grad) >= 2:
        mask = Image.new("L", (iw, ih), 0)
        draw_text(mask, 255)
        g = Image.new("RGBA", (iw, ih))
        c1, c2 = hex_rgba(grad[0]), hex_rgba(grad[1])
        gd = ImageDraw.Draw(g)
        for yy in range(ih):
            tt = min(1.0, max(0.0, (yy - oy) / max(1.0, bh)))
            gd.line([(0, yy), (iw, yy)], fill=tuple(int(c1[j] + (c2[j] - c1[j]) * tt) for j in range(4)))
        img.paste(g, (0, 0), mask)
    else:
        draw_text(img, hex_rgba(st.get("color", "#ffffff")))
    rot = float(tr.get("rotation", 0))
    if abs(rot) > 0.01:
        img = img.rotate(-rot, resample=Image.BICUBIC, expand=True)
    op = float(tr.get("opacity", 1.0))
    if op < 0.999:
        a = img.getchannel("A").point(lambda v: int(v * max(0.0, op)))
        img.putalpha(a)
    img.save(out_path)
    cx = W / 2 + float(tr.get("x", 0)) * W
    cy = H / 2 + float(tr.get("y", 0)) * H
    return cx, cy
