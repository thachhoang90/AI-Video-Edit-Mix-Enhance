"""Tìm và chạy ffmpeg/ffprobe, đọc thông tin media."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading

VIDEO_EXT = {".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi", ".mts", ".m2ts", ".3gp", ".flv", ".wmv", ".mpg", ".mpeg", ".ts"}
AUDIO_EXT = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".flac", ".wma", ".aiff", ".aif"}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif"}

BROWSER_VIDEO_CODECS = {"h264", "vp8", "vp9", "av1"}
BROWSER_AUDIO_CODECS = {"aac", "mp3", "opus", "vorbis", "flac"}
BROWSER_VIDEO_EXT = {".mp4", ".m4v", ".mov", ".webm", ".mkv"}
BROWSER_AUDIO_EXT = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".flac"}

_lock = threading.Lock()
_cache: dict = {}

NO_WINDOW = 0x08000000 if sys.platform == "win32" else 0


def media_kind(path: str) -> str | None:
    ext = os.path.splitext(path)[1].lower()
    if ext in VIDEO_EXT:
        return "video"
    if ext in AUDIO_EXT:
        return "audio"
    if ext in IMAGE_EXT:
        return "image"
    return None


def ffmpeg_exe() -> str:
    with _lock:
        if "ffmpeg" in _cache:
            return _cache["ffmpeg"]
        exe = os.environ.get("EDIT_FFMPEG") or shutil.which("ffmpeg")
        if not exe:
            try:
                import imageio_ffmpeg  # type: ignore

                exe = imageio_ffmpeg.get_ffmpeg_exe()
            except Exception:
                exe = None
        if not exe:
            raise RuntimeError("Không tìm thấy ffmpeg. Hãy chạy lại file start để tự cài.")
        _cache["ffmpeg"] = exe
        return exe


def ffprobe_exe() -> str | None:
    with _lock:
        if "ffprobe" in _cache:
            return _cache["ffprobe"]
    ff = ffmpeg_exe()
    cand = os.environ.get("EDIT_FFPROBE")
    if not cand:
        d = os.path.dirname(ff)
        for name in ("ffprobe", "ffprobe.exe"):
            p = os.path.join(d, name)
            if os.path.isfile(p):
                cand = p
                break
    if not cand and not os.environ.get("EDIT_FFMPEG"):
        cand = shutil.which("ffprobe")
    with _lock:
        _cache["ffprobe"] = cand
    return cand


def run(args: list[str], timeout: float | None = None, check: bool = True) -> subprocess.CompletedProcess:
    p = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout,
                       creationflags=NO_WINDOW)
    if check and p.returncode != 0:
        err = p.stderr.decode("utf-8", "replace")[-3000:]
        raise RuntimeError(f"Lệnh ffmpeg lỗi ({p.returncode}):\n{err}")
    return p


def version() -> str:
    p = run([ffmpeg_exe(), "-hide_banner", "-version"], check=False)
    line = p.stdout.decode("utf-8", "replace").splitlines()[0] if p.stdout else ""
    return line


def filter_script_args(path: str) -> list[str]:
    """ffmpeg >= 7 dùng '-/filter_complex file', bản cũ dùng '-filter_complex_script'."""
    with _lock:
        mode = _cache.get("fscript")
    if mode is None:
        tmp = tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False, encoding="utf-8")
        tmp.write("[0:v]scale=16:16[v]")
        tmp.close()
        mode = "script"
        try:
            for cand in ("slash", "script"):
                opt = ["-/filter_complex", tmp.name] if cand == "slash" else ["-filter_complex_script", tmp.name]
                p = run([ffmpeg_exe(), "-v", "error", "-f", "lavfi", "-i", "color=s=16x16:d=0.1", *opt,
                         "-map", "[v]", "-f", "null", "-"], check=False)
                if p.returncode == 0:
                    mode = cand
                    break
        finally:
            os.unlink(tmp.name)
        with _lock:
            _cache["fscript"] = mode
    return ["-/filter_complex", path] if mode == "slash" else ["-filter_complex_script", path]


def _fps(s: str | None) -> float:
    if not s or s in ("0/0", "N/A"):
        return 0.0
    try:
        if "/" in s:
            a, b = s.split("/")
            return float(a) / float(b) if float(b) else 0.0
        return float(s)
    except Exception:
        return 0.0


def probe(path: str) -> dict:
    """Trả về thông tin media: type, duration, width, height, fps, hasAudio, hasVideo, codecs."""
    kind = media_kind(path) or "video"
    info = {"type": kind, "duration": 0.0, "width": 0, "height": 0, "fps": 0.0, "hasAudio": False,
            "hasVideo": False, "vcodec": None, "acodec": None, "pixfmt": None, "rotation": 0}
    fp = ffprobe_exe()
    if fp:
        p = run([fp, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path], check=False)
        if p.returncode == 0:
            data = json.loads(p.stdout.decode("utf-8", "replace") or "{}")
            fmt = data.get("format", {})
            try:
                info["duration"] = float(fmt.get("duration") or 0)
            except ValueError:
                pass
            for st in data.get("streams", []):
                if st.get("codec_type") == "video" and not info["hasVideo"]:
                    disp = st.get("disposition", {}) or {}
                    if disp.get("attached_pic"):
                        continue
                    info["hasVideo"] = True
                    info["vcodec"] = st.get("codec_name")
                    info["pixfmt"] = st.get("pix_fmt")
                    info["width"] = int(st.get("width") or 0)
                    info["height"] = int(st.get("height") or 0)
                    info["fps"] = _fps(st.get("avg_frame_rate")) or _fps(st.get("r_frame_rate"))
                    rot = 0
                    tags = st.get("tags", {}) or {}
                    if "rotate" in tags:
                        try:
                            rot = int(float(tags["rotate"]))
                        except ValueError:
                            pass
                    for sd in st.get("side_data_list", []) or []:
                        if "rotation" in sd:
                            try:
                                rot = int(float(sd["rotation"]))
                            except (TypeError, ValueError):
                                pass
                    info["rotation"] = rot
                    if not info["duration"]:
                        try:
                            info["duration"] = float(st.get("duration") or 0)
                        except ValueError:
                            pass
                elif st.get("codec_type") == "audio" and not info["hasAudio"]:
                    info["hasAudio"] = True
                    info["acodec"] = st.get("codec_name")
                    if not info["duration"]:
                        try:
                            info["duration"] = float(st.get("duration") or 0)
                        except ValueError:
                            pass
        else:
            fp = None
    if not fp:
        p = run([ffmpeg_exe(), "-hide_banner", "-i", path], check=False)
        txt = p.stderr.decode("utf-8", "replace")
        m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", txt)
        if m:
            info["duration"] = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
        for line in txt.splitlines():
            if "Stream #" in line and "Video:" in line and not info["hasVideo"] and "attached pic" not in line:
                info["hasVideo"] = True
                mc = re.search(r"Video:\s*([\w]+)", line)
                info["vcodec"] = mc.group(1) if mc else None
                ms = re.search(r"\b(\d{2,5})x(\d{2,5})\b", line)
                if ms:
                    info["width"], info["height"] = int(ms.group(1)), int(ms.group(2))
                mf = re.search(r"([\d.]+)\s*fps", line)
                if mf:
                    info["fps"] = float(mf.group(1))
                mp = re.search(r"Video:\s*[\w]+[^,]*,\s*([\w]+)", line)
                info["pixfmt"] = mp.group(1) if mp else None
            elif "Stream #" in line and "Audio:" in line and not info["hasAudio"]:
                info["hasAudio"] = True
                mc = re.search(r"Audio:\s*([\w]+)", line)
                info["acodec"] = mc.group(1) if mc else None
        mr = re.search(r"rotation of (-?[\d.]+) degrees", txt)
        if mr:
            info["rotation"] = int(float(mr.group(1)))
    if abs(info["rotation"]) % 180 == 90:
        info["width"], info["height"] = info["height"], info["width"]
    if kind == "image":
        info["duration"] = 0.0
        info["hasAudio"] = False
        info["hasVideo"] = True
    elif kind == "video" and not info["hasVideo"] and info["hasAudio"]:
        info["type"] = kind = "audio"
    elif kind == "audio":
        info["hasVideo"] = False
    if not info["fps"] or info["fps"] > 240:
        info["fps"] = 30.0
    return info


def needs_proxy(path: str, info: dict) -> bool:
    ext = os.path.splitext(path)[1].lower()
    if info["type"] == "video":
        if ext not in BROWSER_VIDEO_EXT:
            return True
        if info.get("vcodec") not in BROWSER_VIDEO_CODECS:
            return True
        pf = info.get("pixfmt") or ""
        if info.get("vcodec") == "h264" and ("10" in pf or "422" in pf or "444" in pf):
            return True
        if info.get("hasAudio") and info.get("acodec") not in BROWSER_AUDIO_CODECS:
            return True
        return False
    if info["type"] == "audio":
        return ext not in BROWSER_AUDIO_EXT
    if info["type"] == "image":
        return ext not in {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"}
    return False


def run_with_progress(args: list[str], total: float, on_progress, cancel_event=None, proc_holder=None) -> None:
    """Chạy ffmpeg có '-progress pipe:1', gọi on_progress(0..1)."""
    full = [args[0], "-hide_banner", "-nostats", "-progress", "pipe:1", *args[1:]]
    proc = subprocess.Popen(full, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NO_WINDOW)
    if proc_holder is not None:
        proc_holder.append(proc)
    err_chunks: list[bytes] = []

    def _drain():
        for chunk in iter(lambda: proc.stderr.read(4096), b""):
            err_chunks.append(chunk)
            if len(err_chunks) > 200:
                del err_chunks[:100]

    th = threading.Thread(target=_drain, daemon=True)
    th.start()
    try:
        for raw in proc.stdout:
            if cancel_event is not None and cancel_event.is_set():
                proc.kill()
                break
            line = raw.decode("utf-8", "replace").strip()
            if line.startswith("out_time_us=") or line.startswith("out_time_ms="):
                try:
                    us = int(line.split("=", 1)[1])
                    if total > 0:
                        on_progress(max(0.0, min(1.0, us / 1e6 / total)))
                except ValueError:
                    pass
        proc.wait()
    finally:
        th.join(timeout=2)
        if proc_holder is not None and proc in proc_holder:
            proc_holder.remove(proc)
    if cancel_event is not None and cancel_event.is_set():
        raise InterruptedError("Đã hủy")
    if proc.returncode != 0:
        err = b"".join(err_chunks).decode("utf-8", "replace")[-4000:]
        raise RuntimeError(f"ffmpeg lỗi ({proc.returncode}):\n{err}")
