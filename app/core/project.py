"""Mô hình dự án .timeline.json và các thao tác chỉnh sửa (dùng chung cho server và CLI)."""
from __future__ import annotations

import copy
import json
import os
import random
import string
import time

APP_NAME = "Edit hết Ê-đít"
SCHEMA_VERSION = 1
HERE = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(os.path.dirname(HERE), "web")

with open(os.path.join(WEB_DIR, "data", "presets.json"), encoding="utf-8") as _f:
    PRESETS = json.load(_f)

TRACK_TYPES = ["video", "overlay", "text", "subtitle", "music", "sfx"]
TRACK_NAMES = {"video": "Video chính", "overlay": "Lớp phủ", "text": "Chữ", "subtitle": "Phụ đề",
               "music": "Nhạc", "sfx": "Hiệu ứng âm thanh"}
VISUAL_TRACKS = {"video", "overlay", "text", "subtitle"}
AUDIO_TRACKS = {"music", "sfx"}
EPS = 1e-6


def uid(prefix: str = "c") -> str:
    return prefix + "_" + "".join(random.choices(string.ascii_lowercase + string.digits, k=8))


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def default_track(ttype: str, idx: int = 1) -> dict:
    name = TRACK_NAMES[ttype] + ("" if idx <= 1 else f" {idx}")
    return {"id": uid("t"), "type": ttype, "name": name, "muted": False, "hidden": False}


def new_project(name: str = "Dự án mới", aspect: str = "9:16") -> dict:
    return {
        "app": APP_NAME,
        "version": SCHEMA_VERSION,
        "name": name,
        "aspect": aspect,
        "fps": 30,
        "background": {"type": "color", "color": "#000000"},
        "media": {},
        "tracks": [default_track(t) for t in TRACK_TYPES],
        "clips": [],
        "duck": {"enabled": False, "level": 0.25, "attack": 0.25, "release": 0.45, "regions": []},
        "ui": {"playhead": 0, "zoom": 60},
        "createdAt": now_iso(),
        "updatedAt": now_iso(),
    }


def default_transform(kind: str, ttype: str, aspect: str = "9:16") -> dict:
    t = {"x": 0.0, "y": 0.0, "scale": 1.0, "rotation": 0.0, "opacity": 1.0}
    if ttype == "overlay":
        t["scale"] = 0.6
    if kind == "subtitle":
        t["y"] = {"9:16": 0.3, "16:9": 0.37, "1:1": 0.36}.get(aspect, 0.33)
    return t


def default_style(kind: str = "text") -> dict:
    if kind == "subtitle":
        return copy.deepcopy(PRESETS["subtitleStyle"])
    return copy.deepcopy(PRESETS["textTemplates"][0]["style"])


def anim(t: str = "none", d: float = 0.5) -> dict:
    return {"type": t, "duration": d}


def clip_end(c: dict) -> float:
    return c["start"] + c["duration"]


def track_by_id(p: dict, tid: str) -> dict | None:
    for t in p["tracks"]:
        if t["id"] == tid:
            return t
    return None


def track_type(p: dict, tid: str) -> str | None:
    t = track_by_id(p, tid)
    return t["type"] if t else None


def tracks_of(p: dict, ttype: str) -> list[dict]:
    return [t for t in p["tracks"] if t["type"] == ttype]


def main_track(p: dict) -> dict:
    ts = tracks_of(p, "video")
    if not ts:
        t = default_track("video")
        p["tracks"].insert(0, t)
        return t
    return ts[0]


def clips_on(p: dict, tid: str) -> list[dict]:
    return sorted([c for c in p["clips"] if c["track"] == tid], key=lambda c: c["start"])


def timeline_end(p: dict) -> float:
    return max([clip_end(c) for c in p["clips"]] + [0.0])


def media_of(p: dict, c: dict) -> dict | None:
    mid = c.get("media")
    return p["media"].get(mid) if mid else None


def max_source_duration(p: dict, c: dict) -> float | None:
    m = media_of(p, c)
    if not m or m.get("type") == "image":
        return None
    return float(m.get("duration") or 0)


def normalize(p: dict) -> dict:
    """Bổ sung giá trị mặc định để file cũ/thiếu trường vẫn mở được."""
    base = new_project(p.get("name") or "Dự án", p.get("aspect") or "9:16")
    for k, v in base.items():
        if k not in p:
            p[k] = v
    if p["aspect"] not in PRESETS["aspects"]:
        p["aspect"] = "9:16"
    if not p.get("tracks"):
        p["tracks"] = base["tracks"]
    have = {t["type"] for t in p["tracks"]}
    for t in TRACK_TYPES:
        if t not in have:
            p["tracks"].append(default_track(t))
    for t in p["tracks"]:
        t.setdefault("id", uid("t"))
        t.setdefault("name", TRACK_NAMES.get(t.get("type"), "Track"))
        t.setdefault("muted", False)
        t.setdefault("hidden", False)
    for k, v in base["duck"].items():
        p["duck"].setdefault(k, v)
    tids = {t["id"]: t["type"] for t in p["tracks"]}
    clips = []
    for c in p.get("clips", []):
        if c.get("track") not in tids:
            continue
        ttype = tids[c["track"]]
        c.setdefault("id", uid("c"))
        kind = c.get("type")
        if not kind:
            m = p["media"].get(c.get("media") or "")
            kind = (m or {}).get("type") or ("subtitle" if ttype == "subtitle" else "text")
            c["type"] = kind
        c["start"] = max(0.0, float(c.get("start", 0)))
        c["duration"] = max(0.04, float(c.get("duration", 3)))
        if kind in ("video", "audio"):
            c.setdefault("in", 0.0)
            c.setdefault("speed", 1.0)
            c.setdefault("volume", 1.0)
            c.setdefault("fadeIn", 0.0)
            c.setdefault("fadeOut", 0.0)
        if kind in ("video", "image", "text", "subtitle"):
            tr = default_transform(kind, ttype, p["aspect"])
            tr.update(c.get("transform") or {})
            c["transform"] = tr
            c.setdefault("animIn", anim())
            c.setdefault("animOut", anim())
        if kind in ("video", "image"):
            c.setdefault("filter", {"id": "none", "intensity": 1.0})
            c.setdefault("transition", {"type": "none", "duration": 0.5})
        if kind in ("text", "subtitle"):
            st = default_style(kind)
            st.update(c.get("style") or {})
            for sub in ("stroke", "bg", "shadow"):
                d = default_style(kind)[sub]
                d.update(st.get(sub) or {})
                st[sub] = d
            c["style"] = st
            c.setdefault("text", "Chữ")
        clips.append(c)
    p["clips"] = clips
    pack_main(p)
    return p


def add_media(p: dict, info: dict, relpath: str) -> str:
    for mid, m in p["media"].items():
        if m.get("path") == relpath:
            m.update({k: v for k, v in info.items() if k not in ("id", "path")})
            return mid
    mid = uid("m")
    m = dict(info)
    m["id"] = mid
    m["path"] = relpath
    m.setdefault("name", os.path.basename(relpath))
    p["media"][mid] = m
    return mid


def pick_track(p: dict, ttype: str, start: float, duration: float, prefer: str | None = None) -> str:
    """Tìm track loại ttype còn trống trong [start, start+duration]; nếu không có thì tạo track mới."""
    cands = tracks_of(p, ttype)
    if prefer:
        cands = sorted(cands, key=lambda t: 0 if t["id"] == prefer else 1)
    for t in cands:
        if ttype == "video":
            return t["id"]
        ok = all(clip_end(c) <= start + EPS or c["start"] >= start + duration - EPS for c in clips_on(p, t["id"]))
        if ok:
            return t["id"]
    nt = default_track(ttype, len(cands) + 1)
    # chèn ngay sau track cùng loại cuối cùng
    idx = max([i for i, t in enumerate(p["tracks"]) if t["type"] == ttype] + [len(p["tracks"]) - 1])
    p["tracks"].insert(idx + 1, nt)
    return nt["id"]


def make_media_clip(p: dict, mid: str, ttype: str, start: float, duration: float | None = None,
                    src_in: float = 0.0) -> dict:
    m = p["media"][mid]
    kind = m["type"]
    if kind == "image":
        dur = duration or 5.0
    else:
        dur = duration or max(0.1, float(m.get("duration") or 1) - src_in)
    c = {"id": uid("c"), "type": kind, "media": mid, "start": start, "duration": dur, "name": m.get("name")}
    if kind in ("video", "audio"):
        c.update({"in": src_in, "speed": 1.0, "volume": 1.0, "fadeIn": 0.0, "fadeOut": 0.0})
    if kind in ("video", "image"):
        c["transform"] = default_transform(kind, ttype, p["aspect"])
        c["animIn"] = anim()
        c["animOut"] = anim()
        c["filter"] = {"id": "none", "intensity": 1.0}
        c["transition"] = {"type": "none", "duration": 0.5}
    return c


def add_media_clip(p: dict, mid: str, ttype: str = "video", start: float | None = None,
                   duration: float | None = None, src_in: float = 0.0) -> dict:
    if start is None:
        start = timeline_end_of_type(p, ttype) if ttype == "video" else float(p.get("ui", {}).get("playhead", 0))
    c = make_media_clip(p, mid, ttype, start, duration, src_in)
    if ttype == "video":
        c["track"] = main_track(p)["id"]
        c["start"] = start - 0.0005  # chèn trước clip đang ở vị trí start
    else:
        c["track"] = pick_track(p, ttype, start, c["duration"])
    p["clips"].append(c)
    pack_main(p)
    return c


def timeline_end_of_type(p: dict, ttype: str) -> float:
    ends = [clip_end(c) for c in p["clips"] if track_type(p, c["track"]) == ttype]
    return max(ends + [0.0])


def add_text_clip(p: dict, text: str, start: float, duration: float = 3.0, template: str | None = None,
                  kind: str = "text") -> dict:
    style = default_style(kind)
    if template:
        for tp in PRESETS["textTemplates"]:
            if tp["id"] == template:
                style = copy.deepcopy(tp["style"])
    c = {"id": uid("c"), "type": kind, "start": start, "duration": duration, "text": text, "style": style,
         "transform": default_transform(kind, kind, p["aspect"]), "animIn": anim(), "animOut": anim(),
         "template": template}
    c["track"] = pick_track(p, kind, start, duration)
    p["clips"].append(c)
    return c


def pack_main(p: dict) -> None:
    """Track chính có nam châm: các đoạn nối liền nhau từ 0."""
    mt = main_track(p)
    t = 0.0
    for c in clips_on(p, mt["id"]):
        c["start"] = round(t, 6)
        t += c["duration"]


def split_clip(p: dict, cid: str, t: float) -> dict | None:
    c = next((x for x in p["clips"] if x["id"] == cid), None)
    if not c or not (c["start"] + 0.02 < t < clip_end(c) - 0.02):
        return None
    left = t - c["start"]
    nc = copy.deepcopy(c)
    nc["id"] = uid("c")
    nc["start"] = t
    nc["duration"] = c["duration"] - left
    if "in" in nc:
        nc["in"] = c["in"] + left * c.get("speed", 1.0)
    if "transition" in nc:
        nc["transition"] = {"type": "none", "duration": 0.5}
    if "animIn" in nc:
        nc["animIn"] = anim()
    if "animOut" in c:
        c["animOut"] = anim()
    if "fadeIn" in nc:
        nc["fadeIn"] = 0.0
        c["fadeOut"] = 0.0
    c["duration"] = left
    p["clips"].append(nc)
    return nc


def delete_clips(p: dict, ids: list[str], ripple: bool = True) -> None:
    idset = set(ids)
    dels = sorted([c for c in p["clips"] if c["id"] in idset], key=lambda c: -c["start"])
    for d in dels:
        p["clips"] = [c for c in p["clips"] if c["id"] != d["id"]]
        tt = track_type(p, d["track"])
        if ripple and tt not in ("video", "subtitle"):
            for c in p["clips"]:
                if c["track"] == d["track"] and c["start"] >= clip_end(d) - EPS:
                    c["start"] = max(0.0, c["start"] - d["duration"])
    pack_main(p)


def merge_ranges(ranges: list[list[float]], gap: float = 0.0) -> list[list[float]]:
    rs = sorted([list(r) for r in ranges if r[1] > r[0]])
    out: list[list[float]] = []
    for a, b in rs:
        if out and a <= out[-1][1] + gap:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return out


def map_time(t: float, ranges: list[list[float]]) -> float:
    shift = 0.0
    for a, b in ranges:
        if t >= b:
            shift += b - a
        elif t > a:
            shift += t - a
    return t - shift


def remove_ranges(p: dict, ranges: list[list[float]], min_piece: float = 0.2) -> int:
    """Xóa các khoảng thời gian (theo timeline) khỏi track chính rồi dồn lại; các track khác dịch theo."""
    ranges = merge_ranges(ranges)
    if not ranges:
        return 0
    mt = main_track(p)
    new_main = []
    removed = 0
    for c in clips_on(p, mt["id"]):
        s, e = c["start"], clip_end(c)
        pieces = [[s, e]]
        for a, b in ranges:
            nxt = []
            for x, y in pieces:
                if b <= x or a >= y:
                    nxt.append([x, y])
                    continue
                if a > x:
                    nxt.append([x, a])
                if b < y:
                    nxt.append([b, y])
            pieces = nxt
        pieces = [pc for pc in pieces if pc[1] - pc[0] >= min_piece]
        if len(pieces) != 1 or abs(pieces[0][0] - s) > EPS or abs(pieces[0][1] - e) > EPS:
            removed += 1
        for i, (x, y) in enumerate(pieces):
            nc = copy.deepcopy(c)
            if i > 0 or abs(x - s) > EPS:
                nc["id"] = uid("c")
                if "transition" in nc and i > 0:
                    nc["transition"] = {"type": "none", "duration": 0.5}
            nc["start"] = x
            nc["duration"] = y - x
            if "in" in nc:
                nc["in"] = c["in"] + (x - s) * c.get("speed", 1.0)
            new_main.append(nc)
    others = []
    for c in p["clips"]:
        if c["track"] == mt["id"]:
            continue
        tt = track_type(p, c["track"])
        ns = map_time(c["start"], ranges)
        if tt == "music":
            c["start"] = ns
            others.append(c)
            continue
        ne = map_time(clip_end(c), ranges)
        if ne - ns < 0.05:
            continue
        if c.get("type") == "video":
            c["duration"] = ne - ns
        else:
            c["duration"] = ne - ns
        c["start"] = ns
        others.append(c)
    # sắp lại track chính theo vị trí mới
    for c in new_main:
        c["start"] = map_time(c["start"], ranges)
    p["clips"] = new_main + others
    regs = []
    for a, b in p.get("duck", {}).get("regions", []):
        na, nb = map_time(a, ranges), map_time(b, ranges)
        if nb - na > 0.05:
            regs.append([na, nb])
    p.setdefault("duck", {})["regions"] = regs
    pack_main(p)
    return removed


def transition_duration(prev: dict | None, c: dict) -> float:
    """Độ dài chuyển cảnh hiệu dụng giữa prev và c (0 nếu không có)."""
    tr = c.get("transition") or {}
    if not prev or tr.get("type", "none") == "none":
        return 0.0
    d = min(float(tr.get("duration", 0.5)), prev.get("_fullDur", prev["duration"]),
            c.get("_fullDur", c["duration"]))
    return d if d >= 0.1 else 0.0


def slice_project(p: dict, S: float, E: float) -> dict:
    """Cắt dự án theo khoảng [S, E] và dời về 0 (dùng khi xuất một đoạn hoặc chia khúc)."""
    q = copy.deepcopy(p)
    out = []
    mt = main_track(q)["id"]
    mains = clips_on(q, mt)
    for i in range(1, len(mains)):
        d = transition_duration(mains[i - 1], mains[i])
        j = mains[i]["start"]
        if d > 0 and S - EPS <= j <= E + EPS and (S > j - d / 2 + EPS or E < j + d / 2 - EPS):
            mains[i]["transition"] = {"type": "none", "duration": 0.5}
    for c in q["clips"]:
        c.setdefault("_fullDur", c["duration"])
        s, e = c["start"], clip_end(c)
        if e <= S + EPS or s >= E - EPS:
            continue
        ns, ne = max(s, S), min(e, E)
        ref = c.get("_animRef") or [s, e]
        c["_animRef"] = [ref[0] - S, ref[1] - S]
        c["_srcId"] = c.get("_srcId") or c["id"]
        if "in" in c:
            c["in"] = c["in"] + (ns - s) * c.get("speed", 1.0)
        if c["track"] == mt and ns > s + EPS and "transition" in c:
            c["transition"] = {"type": "none", "duration": 0.5}
        c["start"] = ns - S
        c["duration"] = ne - ns
        out.append(c)
    q["clips"] = out
    regs = []
    for a, b in q.get("duck", {}).get("regions", []):
        if b > S and a < E:
            regs.append([max(a, S) - S, min(b, E) - S])
    q["duck"]["regions"] = regs
    return q


def save_project(p: dict, path: str) -> None:
    p["updatedAt"] = now_iso()
    p["app"] = APP_NAME
    p["version"] = SCHEMA_VERSION
    tmp = path + ".tmp"
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(p, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def load_project(path: str) -> dict:
    with open(path, encoding="utf-8") as f:
        return normalize(json.load(f))


def canvas_size(aspect: str, res: str | int) -> tuple[int, int]:
    short = PRESETS["resolutions"].get(res, res) if isinstance(res, str) else int(res)
    bw, bh = PRESETS["aspects"].get(aspect, PRESETS["aspects"]["9:16"])["base"]
    k = short / min(bw, bh)
    w, h = int(round(bw * k / 2) * 2), int(round(bh * k / 2) * 2)
    return w, h


def safe_name(name: str) -> str:
    bad = '<>:"/\\|?*\n\r\t'
    s = "".join("_" if ch in bad else ch for ch in (name or "").strip()).strip(". ")
    return s[:80] or "Du-an"
