"""Chuẩn bị media cho trình duyệt: hình thu nhỏ, sóng âm, bản proxy (khi codec trình duyệt không phát được)."""
from __future__ import annotations

import hashlib
import json
import math
import os
import threading
from concurrent.futures import ThreadPoolExecutor

from . import ffmpeg as ff

_pool = ThreadPoolExecutor(max_workers=2)
_lock = threading.Lock()
_state: dict = {}
_probe_cache: dict = {}

THUMB_H = 80


def cache_dir(ws: str) -> str:
    d = os.path.join(ws, ".cache")
    os.makedirs(d, exist_ok=True)
    return d


def key_for(path: str) -> str:
    st = os.stat(path)
    raw = f"{os.path.abspath(path)}|{st.st_size}|{int(st.st_mtime)}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


def probe_cached(path: str) -> dict:
    k = key_for(path)
    with _lock:
        if k in _probe_cache:
            return dict(_probe_cache[k])
    info = ff.probe(path)
    with _lock:
        _probe_cache[k] = info
    return dict(info)


def _thumbs(ws: str, path: str, info: dict, key: str) -> dict:
    out_img = os.path.join(cache_dir(ws), f"{key}.thumbs.jpg")
    out_js = os.path.join(cache_dir(ws), f"{key}.thumbs.json")
    if os.path.exists(out_js) and os.path.exists(out_img):
        with open(out_js, encoding="utf-8") as f:
            return json.load(f)
    dur = max(0.1, float(info.get("duration") or 0.1))
    w, h = int(info.get("width") or 16), int(info.get("height") or 9)
    tw = max(16, int(round(THUMB_H * w / max(1, h) / 2) * 2))
    step = max(0.5, dur / 100.0)
    count = max(1, int(math.ceil(dur / step - 1e-6)))
    while count * tw > 15000:
        step *= 1.25
        count = max(1, int(math.ceil(dur / step - 1e-6)))
    args = [ff.ffmpeg_exe(), "-hide_banner", "-loglevel", "error", "-y"]
    if dur > 180:
        args += ["-skip_frame", "nokey"]
    args += ["-i", path, "-an", "-vf", f"fps=1/{step:.4f}:round=down,scale={tw}:{THUMB_H},tile={count}x1",
             "-frames:v", "1", "-q:v", "6", out_img]
    ff.run(args)
    meta = {"url": f"/cache/{key}.thumbs.jpg", "step": step, "count": count, "tw": tw, "th": THUMB_H}
    with open(out_js, "w", encoding="utf-8") as f:
        json.dump(meta, f)
    return meta


def _wave(ws: str, path: str, key: str) -> dict:
    out_js = os.path.join(cache_dir(ws), f"{key}.wave.json")
    if os.path.exists(out_js):
        with open(out_js, encoding="utf-8") as f:
            return json.load(f)
    p = ff.run([ff.ffmpeg_exe(), "-hide_banner", "-loglevel", "error", "-i", path, "-vn", "-ac", "1", "-ar", "8000",
                "-f", "s16le", "-"])
    rate = 50
    hop = 8000 // rate
    try:
        import numpy as np

        a = np.frombuffer(p.stdout, dtype=np.int16).astype(np.float32)
        n = len(a) // hop
        if n:
            peaks = np.abs(a[: n * hop]).reshape(n, hop).max(axis=1)
        else:
            peaks = np.zeros(0)
        mx = float(peaks.max()) if len(peaks) else 1.0
        vals = (np.sqrt(peaks / max(1.0, mx)) * 255).astype(int).tolist()
    except ImportError:  # pragma: no cover
        import array

        a = array.array("h")
        a.frombytes(p.stdout[: len(p.stdout) // 2 * 2])
        n = len(a) // hop
        peaks = [max(abs(v) for v in a[i * hop:(i + 1) * hop]) for i in range(n)]
        mx = max(peaks + [1])
        vals = [int(math.sqrt(v / mx) * 255) for v in peaks]
    meta = {"rate": rate, "peaks": vals}
    with open(out_js, "w", encoding="utf-8") as f:
        json.dump(meta, f, separators=(",", ":"))
    return meta


def _proxy(ws: str, path: str, info: dict, key: str) -> str:
    if info["type"] == "audio":
        out = os.path.join(cache_dir(ws), f"{key}.proxy.m4a")
        if not os.path.exists(out):
            ff.run([ff.ffmpeg_exe(), "-hide_banner", "-loglevel", "error", "-y", "-i", path, "-vn", "-c:a", "aac",
                    "-b:a", "160k", out + ".tmp.m4a"])
            os.replace(out + ".tmp.m4a", out)
        return out
    out = os.path.join(cache_dir(ws), f"{key}.proxy.mp4")
    if not os.path.exists(out):
        args = [ff.ffmpeg_exe(), "-hide_banner", "-loglevel", "error", "-y", "-i", path, "-vf",
                "scale=-2:'min(720,ih)'", "-c:v", "libx264", "-preset", "veryfast", "-crf", "25", "-g", "30",
                "-pix_fmt", "yuv420p"]
        args += (["-c:a", "aac", "-b:a", "128k"] if info.get("hasAudio") else ["-an"])
        args += ["-movflags", "+faststart", out + ".tmp.mp4"]
        ff.run(args)
        os.replace(out + ".tmp.mp4", out)
    return out


def prepare(ws: str, path: str) -> dict:
    """Bắt đầu (nếu chưa) tạo thumbs/wave/proxy và trả về trạng thái hiện tại."""
    key = key_for(path)
    info = probe_cached(path)
    with _lock:
        st = _state.get(key)
        if st is None:
            st = {"key": key, "thumbs": None, "wave": None, "proxy": None, "errors": [],
                  "needsProxy": ff.needs_proxy(path, info), "pending": set()}
            _state[key] = st
            todo = []
            if info["type"] == "video" and info.get("hasVideo"):
                todo.append("thumbs")
            if info.get("hasAudio"):
                todo.append("wave")
            if st["needsProxy"]:
                todo.append("proxy")
            st["pending"] = set(todo)
            for job in todo:
                _pool.submit(_run, ws, path, info, key, job)
    return status(key)


def _run(ws: str, path: str, info: dict, key: str, job: str) -> None:
    try:
        if job == "thumbs":
            res = _thumbs(ws, path, info, key)
        elif job == "wave":
            res = _wave(ws, path, key)
        else:
            res = "/cache/" + os.path.basename(_proxy(ws, path, info, key))
        with _lock:
            _state[key][job] = res
    except Exception as e:  # pragma: no cover
        with _lock:
            _state[key]["errors"].append(f"{job}: {str(e)[-400:]}")
    finally:
        with _lock:
            _state[key]["pending"].discard(job)


def status(key: str) -> dict:
    with _lock:
        st = _state.get(key)
        if not st:
            return {"key": key, "ready": False}
        return {"key": key, "thumbs": st["thumbs"], "wave": st["wave"], "proxy": st["proxy"],
                "needsProxy": st["needsProxy"], "errors": list(st["errors"]), "pending": sorted(st["pending"]),
                "ready": not st["pending"]}
