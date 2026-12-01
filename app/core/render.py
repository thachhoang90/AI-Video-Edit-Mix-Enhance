"""Xuất video: dựng filtergraph ffmpeg từ timeline.

Quy trình: (1) trộn toàn bộ âm thanh ra WAV, (2) chia timeline thành các khúc (giới hạn số input mỗi
lần chạy ffmpeg để không tốn RAM), dựng hình từng khúc, (3) nối các khúc (copy) + ghép tiếng -> MP4.
"""
from __future__ import annotations

import math
import os
import shutil
import struct
import threading

from . import ffmpeg as ff
from .colors import ffmpeg_filter
from .project import (canvas_size, clip_end, clips_on, main_track, normalize, slice_project,
                      timeline_end, track_type, transition_duration)

MAX_MEDIA_INPUTS = 10
MAX_TOTAL_INPUTS = 48
QUALITY = {
    "high": ("fast", 18),
    "standard": ("veryfast", 21),
    "fast": ("ultrafast", 25),
}


def f6(x: float) -> str:
    return f"{x:.6f}".rstrip("0").rstrip(".") if "." in f"{x:.6f}" else str(x)


def png_size(path: str) -> tuple[int, int]:
    with open(path, "rb") as f:
        head = f.read(24)
    w, h = struct.unpack(">II", head[16:24])
    return int(w), int(h)


def resolve_path(workspace: str, rel: str) -> str:
    return rel if os.path.isabs(rel) else os.path.normpath(os.path.join(workspace, rel))


# ---------------------------------------------------------------- hoạt ảnh vào/ra
def ease_expr(p: str) -> str:
    return f"(1-pow(1-{p},3))"


def back_expr(p: str) -> str:
    # easeOutBack
    return f"(1+2.70158*pow({p}-1,3)+1.70158*pow({p}-1,2))"


def anim_parts(c: dict, t0: float, t1: float, W: int, H: int) -> dict:
    """Biểu thức dx, dy, scale (theo biến t) và các mốc mờ dần alpha, khớp với anim.js."""
    dur = max(0.04, t1 - t0)
    ai, ao = c.get("animIn") or {}, c.get("animOut") or {}
    ti, to = ai.get("type", "none"), ao.get("type", "none")
    di = float(ai.get("duration", 0.5)) if ti != "none" else 0.0
    do = float(ao.get("duration", 0.5)) if to != "none" else 0.0
    if di + do > dur:
        k = dur / (di + do)
        di, do = di * k, do * k
    dx, dy, sc = [], [], []
    fades = []
    DX, DY = 0.25 * W, 0.25 * H
    if di > 0.01:
        p = f"clip((t-{f6(t0)})/{f6(di)},0,1)"
        e = ease_expr(p)
        fades.append(("in", t0, di))
        if ti == "slide_left":
            dx.append(f"(1-{e})*{f6(DX)}")
        elif ti == "slide_right":
            dx.append(f"-(1-{e})*{f6(DX)}")
        elif ti == "slide_up":
            dy.append(f"(1-{e})*{f6(DY)}")
        elif ti == "slide_down":
            dy.append(f"-(1-{e})*{f6(DY)}")
        elif ti == "zoom_in":
            sc.append(f"(0.3+0.7*{e})")
        elif ti == "zoom_out":
            sc.append(f"(1.6-0.6*{e})")
        elif ti == "pop":
            sc.append(back_expr(p))
    if do > 0.01:
        p = f"clip(({f6(t1)}-t)/{f6(do)},0,1)"
        e = ease_expr(p)
        fades.append(("out", t1 - do, do))
        if to == "slide_left":
            dx.append(f"-(1-{e})*{f6(DX)}")
        elif to == "slide_right":
            dx.append(f"(1-{e})*{f6(DX)}")
        elif to == "slide_up":
            dy.append(f"-(1-{e})*{f6(DY)}")
        elif to == "slide_down":
            dy.append(f"(1-{e})*{f6(DY)}")
        elif to == "zoom_in":
            sc.append(f"(1+0.6*(1-{e}))")
        elif to == "zoom_out":
            sc.append(f"(0.3+0.7*{e})")
        elif to == "pop":
            sc.append(back_expr(p))
    return {"dx": "+".join(dx) or "0", "dy": "+".join(dy) or "0", "scale": "*".join(sc) if sc else None,
            "fades": fades}


def anim_tail(parts: dict) -> list[str]:
    """Bộ lọc áp sau khi đã setpts về đúng thời gian của đồ thị."""
    out = []
    if parts["scale"]:
        s = parts["scale"]
        out.append(f"scale=w='max(2,trunc(iw*({s})/2)*2)':h='max(2,trunc(ih*({s})/2)*2)':eval=frame:flags=bilinear")
    for kind, st, d in parts["fades"]:
        out.append(f"fade=t={kind}:st={f6(max(0.0, st))}:d={f6(d)}:alpha=1")
    return out


def even(x: float) -> int:
    return max(2, int(round(x / 2.0)) * 2)


# ---------------------------------------------------------------- dựng hình 1 khúc
class GraphBuilder:
    def __init__(self, workspace: str, W: int, H: int, fps: int):
        self.ws = workspace
        self.W, self.H, self.fps = W, H, fps
        self.inputs: list[list[str]] = []
        self.lines: list[str] = []
        self.n = 0

    def add_input(self, args: list[str]) -> int:
        self.inputs.append(args)
        return len(self.inputs) - 1

    def label(self, prefix: str = "s") -> str:
        self.n += 1
        return f"{prefix}{self.n}"

    def frames(self, sec: float) -> int:
        return max(1, int(round(sec * self.fps)))

    def media_source(self, p: dict, c: dict, nframes: int) -> str | None:
        """Tạo luồng hình đúng nframes khung bắt đầu tại pts 0 cho clip video/ảnh."""
        m = p["media"].get(c.get("media") or "")
        if not m:
            return None
        path = resolve_path(self.ws, m["path"])
        if not os.path.exists(path):
            return None
        dur = nframes / self.fps
        out = self.label("src")
        if m["type"] == "image":
            k = self.add_input(["-loop", "1", "-framerate", str(self.fps), "-t", f6(dur + 0.2), "-i", path])
            self.lines.append(f"[{k}:v]fps={self.fps},trim=end_frame={nframes},setpts=PTS-STARTPTS[{out}]")
        else:
            speed = float(c.get("speed", 1.0)) or 1.0
            src_in = max(0.0, float(c.get("in", 0.0)))
            k = self.add_input(["-threads", "2", "-ss", f6(src_in), "-t", f6(dur * speed + 0.5), "-an", "-i", path])
            self.lines.append(
                f"[{k}:v]setpts=(PTS-STARTPTS)/{f6(speed)},fps={self.fps},"
                f"tpad=stop_mode=clone:stop_duration=2,trim=end_frame={nframes},setpts=PTS-STARTPTS[{out}]")
        return out

    def visual_chain(self, p: dict, c: dict, src: str, W: int, H: int) -> tuple[str, int, int]:
        """Co giãn theo khung (contain) * scale, lọc màu, xoay, độ mờ. Trả về (label, w, h) tĩnh."""
        m = p["media"][c["media"]]
        tr = c.get("transform") or {}
        mw, mh = float(m.get("width") or W), float(m.get("height") or H)
        fit = min(W / mw, H / mh)
        sc = max(0.01, float(tr.get("scale", 1.0)))
        w, h = even(mw * fit * sc), even(mh * fit * sc)
        chain = [f"scale={w}:{h}:flags=bicubic", "setsar=1", "format=rgba"]
        flt = c.get("filter") or {}
        fs = ffmpeg_filter(flt.get("id", "none"), float(flt.get("intensity", 1.0)))
        if fs:
            chain.append(fs)
        rot = float(tr.get("rotation", 0.0)) % 360
        if abs(rot) > 0.01:
            a = math.radians(rot)
            chain.append(f"rotate=a={f6(a)}:c=none:ow=rotw({f6(a)}):oh=roth({f6(a)})")
            w2 = abs(w * math.cos(a)) + abs(h * math.sin(a))
            h2 = abs(w * math.sin(a)) + abs(h * math.cos(a))
            w, h = int(math.ceil(w2)), int(math.ceil(h2))
        op = float(tr.get("opacity", 1.0))
        if op < 0.999:
            chain.append(f"colorchannelmixer=aa={f6(max(0.0, op))}")
        out = self.label("vis")
        self.lines.append(f"[{src}]{','.join(chain)}[{out}]")
        return out, w, h

    def overlay(self, base: str, layer: str, cx: float, cy: float, parts: dict) -> str:
        out = self.label("ov")
        x = f"{f6(cx)}-overlay_w/2+({parts['dx']})"
        y = f"{f6(cy)}-overlay_h/2+({parts['dy']})"
        self.lines.append(f"[{base}][{layer}]overlay=x='{x}':y='{y}':eval=frame:eof_action=pass:format=auto[{out}]")
        return out

    def blur_bg(self, p: dict, c: dict, src: str, nframes: int) -> str:
        W, H = self.W, self.H
        out = self.label("bg")
        sw, sh = even(W / 8), even(H / 8)
        self.lines.append(
            f"[{src}]scale={sw}:{sh}:force_original_aspect_ratio=increase,crop={sw}:{sh},boxblur=6:2,"
            f"scale={W}:{H}:flags=bilinear,eq=brightness=-0.05,setsar=1,format=yuv420p[{out}]")
        return out


def build_main_track(g: GraphBuilder, p: dict) -> tuple[str | None, int]:
    """Track chính: mỗi đoạn dựng thành khung đầy đủ rồi nối bằng concat/xfade."""
    W, H, fps = g.W, g.H, g.fps
    mt = main_track(p)
    if mt.get("hidden"):
        return None, 0
    clips = [c for c in clips_on(p, mt["id"]) if c.get("type") in ("video", "image")]
    if not clips:
        return None, 0
    # ranh giới khung hình (lượng tử hóa theo frame để không lệch)
    bounds = []
    for c in clips:
        bounds.append((int(round(c["start"] * fps)), int(round(clip_end(c) * fps))))
    tr_frames = [0] * len(clips)  # số frame chuyển cảnh VÀO clip i (chẵn)
    for i in range(1, len(clips)):
        d = transition_duration(clips[i - 1], clips[i])
        if d > 0:
            df = int(round(d * fps / 2)) * 2
            la, lb = bounds[i - 1][1] - bounds[i - 1][0], bounds[i][1] - bounds[i][0]
            df = min(df, 2 * la, 2 * lb)
            if df >= 2:
                tr_frames[i] = df
    bg_mode = (p.get("background") or {}).get("type", "color")
    bg_color = (p.get("background") or {}).get("color", "#000000")
    chain_label, chain_len = None, 0
    for i, c in enumerate(clips):
        nf = max(1, bounds[i][1] - bounds[i][0])
        pre = tr_frames[i] // 2
        post = tr_frames[i + 1] // 2 if i + 1 < len(clips) else 0
        total_f = pre + nf + post
        src = g.media_source(p, c, nf)
        bgl = g.label("pbg")
        if src is None:
            g.lines.append(f"color=c=black:s={W}x{H}:r={fps}:d={f6(total_f / fps)},format=yuv420p,setsar=1[{bgl}]")
            cur = bgl
        else:
            if pre or post:
                padded = g.label("pad")
                g.lines.append(f"[{src}]tpad=start={pre}:start_mode=clone:stop={post}:stop_mode=clone[{padded}]")
                src = padded
            if bg_mode == "blur":
                a, b = g.label("sa"), g.label("sb")
                g.lines.append(f"[{src}]split=2[{a}][{b}]")
                src = a
                bgl = g.blur_bg(p, c, b, total_f)
            else:
                g.lines.append(f"color=c={bg_color}:s={W}x{H}:r={fps}:d={f6(total_f / fps)},format=yuv420p,setsar=1[{bgl}]")
            vis, _, _ = g.visual_chain(p, c, src, W, H)
            ref = c.get("_animRef") or [c["start"], clip_end(c)]
            offset = c["start"] - pre / fps  # thời điểm timeline ứng với t=0 của khúc này
            parts = anim_parts(c, ref[0] - offset, ref[1] - offset, W, H)
            tail = anim_tail(parts)
            lay = g.label("lay")
            g.lines.append(f"[{vis}]setpts=PTS-STARTPTS{(',' + ','.join(tail)) if tail else ''}[{lay}]")
            tr = c.get("transform") or {}
            cx = W / 2 + float(tr.get("x", 0)) * W
            cy = H / 2 + float(tr.get("y", 0)) * H
            ov = g.overlay(bgl, lay, cx, cy, parts)
            cur = g.label("pm")
            g.lines.append(f"[{ov}]trim=end_frame={total_f},setpts=PTS-STARTPTS,format=yuv420p,setsar=1,"
                           f"settb=1/{fps}[{cur}]")
        if chain_label is None:
            chain_label, chain_len = cur, total_f
            continue
        out = g.label("mc")
        if tr_frames[i] >= 2:
            ttype = (c.get("transition") or {}).get("type", "fade")
            df = tr_frames[i]
            offset_s = (chain_len - df) / fps
            g.lines.append(f"[{chain_label}][{cur}]xfade=transition={ttype}:duration={f6(df / fps)}:"
                           f"offset={f6(offset_s)},settb=1/{fps}[{out}]")
            chain_len = chain_len + total_f - df
        else:
            g.lines.append(f"[{chain_label}][{cur}]concat=n=2:v=1:a=0,settb=1/{fps}[{out}]")
            chain_len += total_f
        chain_label = out
    return chain_label, chain_len


def build_chunk_graph(p: dict, workspace: str, W: int, H: int, fps: int, nframes: int,
                      text_pngs: dict) -> GraphBuilder:
    g = GraphBuilder(workspace, W, H, fps)
    total = nframes / fps
    bg = (p.get("background") or {}).get("color", "#000000")
    g.lines.append(f"color=c={bg}:s={W}x{H}:r={fps}:d={f6(total + 0.1)},format=yuv420p,setsar=1[base]")
    cur = "base"
    main_label, _ = build_main_track(g, p)
    if main_label:
        out = g.label("ov")
        g.lines.append(f"[{cur}][{main_label}]overlay=x=0:y=0:eof_action=pass[{out}]")
        cur = out
    order = {t["id"]: i for i, t in enumerate(p["tracks"])}
    zrank = {"overlay": 1, "text": 2, "subtitle": 3}
    layers = [c for c in p["clips"] if track_type(p, c["track"]) in zrank]
    layers.sort(key=lambda c: (zrank[track_type(p, c["track"])], -order[c["track"]], c["start"]))
    hidden = {t["id"] for t in p["tracks"] if t.get("hidden")}
    for c in layers:
        if c["track"] in hidden:
            continue
        s0 = int(round(c["start"] * fps))
        s1 = int(round(clip_end(c) * fps))
        nf = s1 - s0
        if nf <= 0:
            continue
        ref = c.get("_animRef") or [c["start"], clip_end(c)]
        parts = anim_parts(c, ref[0], ref[1], W, H)
        tail = anim_tail(parts)
        start_s = s0 / fps
        tr = c.get("transform") or {}
        if c.get("type") in ("text", "subtitle"):
            info = text_pngs.get(c.get("_srcId") or c["id"])
            if not info or not os.path.exists(info["file"]):
                continue
            k = g.add_input(["-loop", "1", "-framerate", str(fps), "-t", f6(nf / fps + 0.2), "-i", info["file"]])
            lay = g.label("txt")
            g.lines.append(f"[{k}:v]fps={fps},trim=end_frame={nf},setpts=PTS-STARTPTS+{f6(start_s)}/TB,format=rgba"
                           f"{(',' + ','.join(tail)) if tail else ''}[{lay}]")
            cur = g.overlay(cur, lay, info["cx"], info["cy"], parts)
        elif c.get("type") in ("video", "image"):
            src = g.media_source(p, c, nf)
            if not src:
                continue
            vis, _, _ = g.visual_chain(p, c, src, W, H)
            lay = g.label("lay")
            g.lines.append(f"[{vis}]setpts=PTS-STARTPTS+{f6(start_s)}/TB{(',' + ','.join(tail)) if tail else ''}[{lay}]")
            cx = W / 2 + float(tr.get("x", 0)) * W
            cy = H / 2 + float(tr.get("y", 0)) * H
            cur = g.overlay(cur, lay, cx, cy, parts)
    g.lines.append(f"[{cur}]trim=end_frame={nframes},setpts=PTS-STARTPTS,format=yuv420p[vout]")
    return g


# ---------------------------------------------------------------- âm thanh
def duck_expr(regions: list, level: float, attack: float, release: float) -> str | None:
    if not regions:
        return None
    terms = []
    for a, b in regions:
        a0 = a - attack
        b1 = b + release
        terms.append(f"clip(min((t-{f6(a0)})/{f6(attack)},({f6(b1)}-t)/{f6(release)}),0,1)")
    # các vùng đã gộp nên không chồng nhau -> cộng dồn
    s = "+".join(terms)
    return f"1-{f6(1 - level)}*min(1,{s})"


def merged_duck_regions(p: dict) -> list:
    d = p.get("duck") or {}
    if not d.get("enabled"):
        return []
    att, rel = float(d.get("attack", 0.25)), float(d.get("release", 0.45))
    regs = sorted([list(r) for r in d.get("regions", [])])
    out = []
    for a, b in regs:
        if out and a - att <= out[-1][1] + rel:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return out


def audio_clip_list(p: dict, track_types: set | None = None) -> list[dict]:
    res = []
    muted = {t["id"] for t in p["tracks"] if t.get("muted")}
    for c in p["clips"]:
        tt = track_type(p, c["track"])
        if track_types is not None and tt not in track_types:
            continue
        if c["track"] in muted or c.get("type") not in ("video", "audio"):
            continue
        m = p["media"].get(c.get("media") or "")
        if not m or not m.get("hasAudio") or float(c.get("volume", 1)) <= 0.0001:
            continue
        res.append(c)
    return res


def render_audio(p: dict, workspace: str, total: float, out_wav: str, sr: int = 48000, channels: int = 2,
                 track_types: set | None = None, use_duck: bool = True, on_progress=None, cancel=None,
                 procs=None) -> None:
    clips = audio_clip_list(p, track_types)
    layout = "stereo" if channels == 2 else "mono"
    exe = ff.ffmpeg_exe()
    if not clips:
        ff.run([exe, "-hide_banner", "-y", "-f", "lavfi", "-i", f"anullsrc=r={sr}:cl={layout}", "-t", f6(total),
                "-c:a", "pcm_s16le", out_wav])
        return
    duck_regs = merged_duck_regions(p) if use_duck else []
    d = p.get("duck") or {}
    groups = [clips[i:i + 40] for i in range(0, len(clips), 40)]
    partials = []
    for gi, grp in enumerate(groups):
        inputs, lines, labels = [], [], []
        nin = 0
        for c in grp:
            m = p["media"][c["media"]]
            path = resolve_path(workspace, m["path"])
            if not os.path.exists(path):
                continue
            speed = float(c.get("speed", 1.0)) or 1.0
            dur = float(c["duration"])
            k = nin
            nin += 1
            inputs += ["-ss", f6(max(0.0, float(c.get("in", 0)))), "-t", f6(dur * speed + 0.3), "-vn", "-i", path]
            ch = [f"aformat=sample_fmts=fltp:sample_rates={sr}:channel_layouts={layout}", "asetpts=PTS-STARTPTS"]
            sp = speed
            while sp > 2.0 + 1e-9:
                ch.append("atempo=2.0")
                sp /= 2.0
            while sp < 0.5 - 1e-9:
                ch.append("atempo=0.5")
                sp /= 0.5
            if abs(sp - 1.0) > 1e-6:
                ch.append(f"atempo={f6(sp)}")
            ch.append(f"atrim=end={f6(dur)}")
            ch.append("asetnsamples=n=256")
            vol = float(c.get("volume", 1.0))
            ref = c.get("_animRef") or [c["start"], clip_end(c)]
            a0 = ref[0] - c["start"]
            a1 = ref[1] - c["start"]
            fi, fo = float(c.get("fadeIn", 0) or 0), float(c.get("fadeOut", 0) or 0)
            env = [f6(vol)]
            if fi > 0.01:
                env.append(f"clip((t-{f6(a0)})/{f6(fi)},0,1)")
            if fo > 0.01:
                env.append(f"clip(({f6(a1)}-t)/{f6(fo)},0,1)")
            if len(env) > 1:
                ch.append(f"volume=volume='{'*'.join(env)}':eval=frame")
            elif abs(vol - 1) > 1e-4:
                ch.append(f"volume={f6(vol)}")
            ms = int(round(c["start"] * 1000))
            if ms > 0:
                ch.append(f"adelay=delays={ms}:all=1")
            if duck_regs and track_type(p, c["track"]) == "music":
                de = duck_expr(duck_regs, float(d.get("level", 0.25)), float(d.get("attack", 0.25)),
                               float(d.get("release", 0.45)))
                ch.append(f"volume=volume='{de}':eval=frame")
            lab = f"a{k}"
            lines.append(f"[{k}:a]{','.join(ch)}[{lab}]")
            labels.append(lab)
        if not labels:
            continue
        if len(labels) == 1:
            lines.append(f"[{labels[0]}]apad=whole_dur={f6(total)},atrim=end={f6(total)}[aout]")
        else:
            lines.append(f"{''.join('[' + x + ']' for x in labels)}amix=inputs={len(labels)}:normalize=0:"
                         f"dropout_transition=0:duration=longest,apad=whole_dur={f6(total)},atrim=end={f6(total)}[aout]")
        part = out_wav if len(groups) == 1 else out_wav.replace(".wav", f"_part{gi}.wav")
        script = part + ".filter.txt"
        with open(script, "w", encoding="utf-8") as f:
            f.write(";\n".join(lines))
        args = [exe, "-y", *inputs, *ff.filter_script_args(script), "-map", "[aout]", "-c:a", "pcm_s16le",
                "-ar", str(sr), "-ac", str(channels), part]
        frac0, frac1 = gi / len(groups), (gi + 1) / len(groups)
        ff.run_with_progress(args, total,
                             lambda x: on_progress and on_progress(frac0 + (frac1 - frac0) * x),
                             cancel, procs)
        partials.append(part)
    if not partials:
        ff.run([exe, "-hide_banner", "-y", "-f", "lavfi", "-i", f"anullsrc=r={sr}:cl={layout}", "-t", f6(total),
                "-c:a", "pcm_s16le", out_wav])
    elif len(partials) > 1:
        ins = []
        for x in partials:
            ins += ["-i", x]
        ff.run([exe, "-hide_banner", "-y", *ins, "-filter_complex",
                f"amix=inputs={len(partials)}:normalize=0:duration=longest", "-c:a", "pcm_s16le", out_wav])


# ---------------------------------------------------------------- chia khúc
def plan_chunks(p: dict, total: float) -> list[tuple[float, float]]:
    mt = main_track(p)
    mains = clips_on(p, mt["id"])
    forbidden = []
    for i in range(1, len(mains)):
        d = transition_duration(mains[i - 1], mains[i])
        if d > 0:
            j = mains[i]["start"]
            forbidden.append((j - d / 2 - 0.05, j + d / 2 + 0.05))
    visual = [c for c in p["clips"] if track_type(p, c["track"]) in ("video", "overlay", "text", "subtitle")]
    for c in visual:
        for key, at_start in (("animIn", True), ("animOut", False)):
            an = c.get(key) or {}
            if an.get("type", "none") != "none":
                d = float(an.get("duration", 0.5))
                if at_start:
                    forbidden.append((c["start"] - 0.02, c["start"] + d + 0.05))
                else:
                    forbidden.append((clip_end(c) - d - 0.05, clip_end(c) + 0.02))
    cands = set()
    for c in visual:
        cands.add(round(c["start"], 4))
        cands.add(round(clip_end(c), 4))
        cands.add(round(c["start"] + c["duration"] / 2, 4))
    t = 10.0
    while t < total:
        cands.add(round(t, 4))
        t += 10.0
    cands = sorted(x for x in cands if 0.5 < x < total - 0.5 and not any(a < x < b for a, b in forbidden))

    def cost(a: float, b: float) -> tuple[int, int]:
        media = tot = 0
        for c in visual:
            if clip_end(c) > a + 1e-4 and c["start"] < b - 1e-4:
                tot += 1
                if c.get("type") in ("video", "image"):
                    media += 1
        return media, tot

    chunks = []
    a = 0.0
    last_ok = None
    for x in cands + [total]:
        if x <= a + 0.5 and x != total:
            continue
        m, tt = cost(a, x)
        if m <= MAX_MEDIA_INPUTS and tt <= MAX_TOTAL_INPUTS:
            last_ok = x
            continue
        cut = last_ok if last_ok and last_ok > a else x
        if cut >= total:
            break
        chunks.append((a, cut))
        a = cut
        last_ok = None
        m, tt = cost(a, x)
        if m <= MAX_MEDIA_INPUTS and tt <= MAX_TOTAL_INPUTS:
            last_ok = x
    chunks.append((a, total))
    return [c for c in chunks if c[1] - c[0] > 1e-3]


# ---------------------------------------------------------------- xuất
def export(project: dict, workspace: str, out_path: str, settings: dict, text_pngs: dict, tmpdir: str,
           on_progress=None, cancel: threading.Event | None = None, procs: list | None = None) -> dict:
    p = normalize(project)
    fps = int(settings.get("fps") or p.get("fps") or 30)
    res = settings.get("resolution", "1080p")
    W, H = canvas_size(p["aspect"], res)
    rng = settings.get("range")
    end = timeline_end(p)
    if end <= 0:
        raise RuntimeError("Timeline đang trống, chưa có gì để xuất.")
    if rng:
        S = max(0.0, float(rng[0]))
        E = min(end, float(rng[1]))
        if E - S < 0.1:
            raise RuntimeError("Khoảng xuất không hợp lệ.")
        p = slice_project(p, S, E)
        total = E - S
    else:
        total = end
    nframes_total = int(round(total * fps))
    total = nframes_total / fps
    preset, crf = QUALITY.get(settings.get("quality", "standard"), QUALITY["standard"])
    os.makedirs(tmpdir, exist_ok=True)

    def prog(stage: str, x: float):
        if on_progress:
            on_progress(stage, max(0.0, min(1.0, x)))

    # 0) chữ: nếu trình duyệt không gửi ảnh chữ thì tự vẽ bằng Pillow
    from .textrender import render_text_png  # noqa: WPS433
    for c in p["clips"]:
        if c.get("type") in ("text", "subtitle"):
            sid = c.get("_srcId") or c["id"]
            if sid not in text_pngs:
                fn = os.path.join(tmpdir, f"text_{sid}.png")
                cx, cy = render_text_png(c, W, H, fn)
                text_pngs[sid] = {"file": fn, "cx": cx, "cy": cy}

    # 1) âm thanh
    prog("Đang trộn âm thanh", 0)
    wav = os.path.join(tmpdir, "audio.wav")
    render_audio(p, workspace, total, wav, on_progress=lambda x: prog("Đang trộn âm thanh", x * 0.1),
                 cancel=cancel, procs=procs)

    # 2) hình theo khúc
    chunks = plan_chunks(p, total)
    exe = ff.ffmpeg_exe()
    files = []
    done_frames = 0
    for ci, (a, b) in enumerate(chunks):
        fa, fb = int(round(a * fps)), int(round(b * fps))
        if ci == len(chunks) - 1:
            fb = nframes_total
        nf = fb - fa
        if nf <= 0:
            continue
        sub = slice_project(p, fa / fps, fb / fps) if len(chunks) > 1 else p
        g = build_chunk_graph(sub, workspace, W, H, fps, nf, text_pngs)
        script = os.path.join(tmpdir, f"chunk_{ci:03d}.filter.txt")
        with open(script, "w", encoding="utf-8") as f:
            f.write(";\n".join(g.lines))
        out = os.path.join(tmpdir, f"chunk_{ci:03d}.mp4")
        args = [exe, "-y"]
        for inp in g.inputs:
            args += inp
        args += [*ff.filter_script_args(script), "-map", "[vout]", "-an", "-c:v", "libx264", "-preset", preset,
                 "-crf", str(crf), "-pix_fmt", "yuv420p", "-r", str(fps), "-g", str(fps * 2),
                 "-frames:v", str(nf), "-video_track_timescale", str(fps * 1000), out]
        base = done_frames

        def cb(x, base=base, nf=nf):
            prog(f"Đang dựng hình (khúc {ci + 1}/{len(chunks)})",
                 0.1 + 0.85 * (base + x * nf) / max(1, nframes_total))

        ff.run_with_progress(args, nf / fps, cb, cancel, procs)
        files.append(out)
        done_frames += nf

    # 3) ghép
    prog("Đang đóng gói MP4", 0.96)
    lst = os.path.join(tmpdir, "chunks.txt")
    with open(lst, "w", encoding="utf-8") as f:
        for x in files:
            f.write("file '" + x.replace("\\", "/").replace("'", "'\\''") + "'\n")
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    ab = {"high": "256k"}.get(settings.get("quality"), "192k")
    ff.run([exe, "-hide_banner", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-i", wav, "-map", "0:v", "-map",
            "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", ab, "-t", f6(total), "-movflags", "+faststart",
            out_path])
    prog("Hoàn tất", 1.0)
    return {"path": out_path, "duration": total, "width": W, "height": H, "fps": fps, "chunks": len(files)}


def cleanup(tmpdir: str) -> None:
    shutil.rmtree(tmpdir, ignore_errors=True)
