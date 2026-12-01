"""Tự động: cắt khoảng lặng / ừm ờ, tạo phụ đề tiếng Việt bằng Whisper, tự hạ nhạc khi nói."""
from __future__ import annotations

import os
import re
import threading
import unicodedata

from . import ffmpeg as ff
from .project import (PRESETS, clip_end, clips_on, default_style, default_transform, delete_clips, main_track,
                      merge_ranges, normalize, pick_track, remove_ranges, timeline_end, uid)
from .render import render_audio

FILLERS = {"ừm", "ưm", "ừmm", "ừ m", "ờ", "ơ", "ờm", "ơm", "ầm", "hừm", "hmm", "hm", "um", "umm", "uh", "uhm",
           "ờờ", "ờ ờ", "ừm ừm", "à ờ", "ờ thì", "ừm thì", "mmm", "mm", "ah", "eh", "ầy"}

_models: dict = {}
_model_lock = threading.Lock()


def voice_wav(p: dict, ws: str, out: str, cancel=None, procs=None, on_progress=None) -> float:
    """Trộn tiếng của track Video chính + Lớp phủ (không có nhạc) ra WAV 16kHz mono theo thời gian timeline."""
    total = max(0.1, timeline_end(p))
    render_audio(p, ws, total, out, sr=16000, channels=1, track_types={"video", "overlay"}, use_duck=False,
                 cancel=cancel, procs=procs, on_progress=on_progress)
    return total


def detect_silences(wav: str, noise_db: float = -35, min_dur: float = 0.5) -> list[list[float]]:
    p = ff.run([ff.ffmpeg_exe(), "-hide_banner", "-nostats", "-i", wav, "-af",
                f"silencedetect=noise={noise_db}dB:d={min_dur}", "-f", "null", "-"], check=False)
    txt = p.stderr.decode("utf-8", "replace")
    out, cur = [], None
    for line in txt.splitlines():
        m = re.search(r"silence_start:\s*(-?[\d.]+)", line)
        if m:
            cur = max(0.0, float(m.group(1)))
        m = re.search(r"silence_end:\s*([\d.]+)", line)
        if m and cur is not None:
            out.append([cur, float(m.group(1))])
            cur = None
    if cur is not None:
        out.append([cur, 1e9])
    return out


def speech_regions(total: float, silences: list[list[float]], min_speech: float = 0.15,
                   merge_gap: float = 0.3) -> list[list[float]]:
    regs, t = [], 0.0
    for a, b in sorted(silences):
        if a > t:
            regs.append([t, min(a, total)])
        t = max(t, b)
    if t < total:
        regs.append([t, total])
    regs = merge_ranges([r for r in regs if r[1] - r[0] >= min_speech], gap=merge_gap)
    return [r for r in regs if r[1] - r[0] >= min_speech]


# ---------------------------------------------------------------- Whisper
def models_dir(ws: str) -> str:
    return os.environ.get("EDIT_WHISPER_MODELS") or os.path.join(ws, "models")


def load_model(ws: str, name: str = "small"):
    from faster_whisper import WhisperModel  # type: ignore

    with _model_lock:
        if name in _models:
            return _models[name]
        local = os.path.join(models_dir(ws), f"faster-whisper-{name}")
        src = local if os.path.isfile(os.path.join(local, "model.bin")) else name
        threads = max(1, (os.cpu_count() or 4))
        m = WhisperModel(src, device="cpu", compute_type="int8", cpu_threads=threads,
                         download_root=os.path.join(models_dir(ws), "hf"))
        _models[name] = m
        return m


def whisper_available() -> tuple[bool, str]:
    try:
        import faster_whisper  # type: ignore  # noqa: F401

        return True, "faster-whisper " + getattr(faster_whisper, "__version__", "")
    except Exception as e:  # pragma: no cover
        return False, str(e)


def transcribe(ws: str, wav: str, model: str = "small", language: str = "vi", on_progress=None,
               cancel=None) -> list[dict]:
    if on_progress:
        on_progress(0.02, "Đang nạp mô hình Whisper (lần đầu có thể phải tải về)...")
    m = load_model(ws, model)
    audio = read_wav_f32(wav)
    dur = max(1.0, len(audio) / 16000.0)
    segs, _info = m.transcribe(audio, language=language, word_timestamps=True, vad_filter=True, beam_size=5,
                               condition_on_previous_text=False,
                               vad_parameters={"min_silence_duration_ms": 400})
    out = []
    for s in segs:
        if cancel is not None and cancel.is_set():
            raise InterruptedError("Đã hủy")
        words = [{"start": float(w.start), "end": float(w.end), "word": w.word} for w in (s.words or [])]
        out.append({"start": float(s.start), "end": float(s.end), "text": s.text.strip(), "words": words})
        if on_progress:
            on_progress(min(0.99, float(s.end) / dur), f"Đang nhận dạng giọng nói... {int(s.end)}s/{int(dur)}s")
    return out


def read_wav_f32(path: str):
    """Đọc WAV 16kHz mono PCM16 thành mảng float32 (không cần PyAV)."""
    import wave

    import numpy as np

    with wave.open(path, "rb") as w:
        if w.getframerate() != 16000 or w.getnchannels() != 1 or w.getsampwidth() != 2:
            raise RuntimeError("WAV phải là 16kHz mono 16-bit")
        data = w.readframes(w.getnframes())
    return np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0


def norm_word(w: str) -> str:
    w = unicodedata.normalize("NFC", w).lower().strip()
    return re.sub(r"[\s.,!?…:;\"'“”()\-]+", " ", w).strip()


def is_filler(w: str) -> bool:
    return norm_word(w) in FILLERS


def group_subtitles(segments: list[dict], max_chars: int = 42, max_dur: float = 5.5,
                    max_gap: float = 0.7) -> list[dict]:
    """Gom từ thành từng câu phụ đề (ngắt ở dấu câu, câu quá dài hoặc khoảng nghỉ)."""
    words = []
    for s in segments:
        if s.get("words"):
            words += [w for w in s["words"] if w["word"].strip()]
        elif s.get("text"):
            words.append({"start": s["start"], "end": s["end"], "word": " " + s["text"]})
    words = [w for w in words if not is_filler(w["word"])]
    subs, cur = [], []

    def flush():
        if cur:
            text = "".join(w["word"] for w in cur).strip()
            text = re.sub(r"\s+", " ", text)
            if text:
                subs.append({"start": cur[0]["start"], "end": cur[-1]["end"], "text": text})
        cur.clear()

    for i, w in enumerate(words):
        if cur:
            gap = w["start"] - cur[-1]["end"]
            length = len("".join(x["word"] for x in cur).strip()) + len(w["word"])
            if gap > max_gap or length > max_chars or w["end"] - cur[0]["start"] > max_dur:
                flush()
        cur.append(w)
        if re.search(r"[.!?…]$", w["word"].strip()):
            flush()
    flush()
    for i, s in enumerate(subs):
        nxt = subs[i + 1]["start"] if i + 1 < len(subs) else s["end"] + 1.0
        s["end"] = max(s["end"], min(nxt - 0.03, s["end"] + 0.3))
        s["text"] = s["text"][:1].upper() + s["text"][1:]
    return subs


def apply_subtitles(p: dict, subs: list[dict], replace: bool = True, style: dict | None = None) -> int:
    if replace:
        delete_clips(p, [c["id"] for c in p["clips"] if c.get("type") == "subtitle"], ripple=False)
    st = style or default_style("subtitle")
    n = 0
    for s in subs:
        dur = max(0.3, s["end"] - s["start"])
        c = {"id": uid("c"), "type": "subtitle", "start": max(0.0, s["start"]), "duration": dur, "text": s["text"],
             "style": dict(st), "transform": default_transform("subtitle", "subtitle", p["aspect"]),
             "animIn": {"type": "none", "duration": 0.3}, "animOut": {"type": "none", "duration": 0.3}}
        c["track"] = pick_track(p, "subtitle", c["start"], dur)
        p["clips"].append(c)
        n += 1
    return n


# ---------------------------------------------------------------- tác vụ cấp cao
def auto_subtitles(p: dict, ws: str, tmp: str, model: str = "small", language: str = "vi", replace: bool = True,
                   style: dict | None = None, on_progress=None, cancel=None, procs=None) -> tuple[dict, dict]:
    p = normalize(p)
    os.makedirs(tmp, exist_ok=True)
    wav = os.path.join(tmp, "voice.wav")
    if on_progress:
        on_progress(0.0, "Đang tách tiếng nói từ timeline...")
    voice_wav(p, ws, wav, cancel, procs)
    segs = transcribe(ws, wav, model, language,
                      on_progress=lambda x, msg: on_progress and on_progress(0.05 + 0.9 * x, msg), cancel=cancel)
    subs = group_subtitles(segs, max_chars=34 if p["aspect"] == "9:16" else 48)
    n = apply_subtitles(p, subs, replace, style)
    return p, {"count": n, "segments": len(segs)}


def silence_cut(p: dict, ws: str, tmp: str, noise_db: float = -35, min_silence: float = 0.5,
                padding: float = 0.12, fillers: bool = False, model: str = "small", on_progress=None,
                cancel=None, procs=None) -> tuple[dict, dict]:
    p = normalize(p)
    os.makedirs(tmp, exist_ok=True)
    mt = main_track(p)
    mains = clips_on(p, mt["id"])
    if not mains:
        raise RuntimeError("Track Video chính đang trống.")
    main_end = clip_end(mains[-1])
    wav = os.path.join(tmp, "voice.wav")
    if on_progress:
        on_progress(0.02, "Đang phân tích âm thanh...")
    voice_wav(p, ws, wav, cancel, procs)
    sil = detect_silences(wav, noise_db, min_silence)
    ranges = []
    for a, b in sil:
        a2, b2 = a + padding, min(b, main_end + 10) - padding
        if a <= 0.01:
            a2 = 0.0
        if b >= main_end - 0.01:
            b2 = main_end
        if b2 - a2 >= 0.15:
            ranges.append([max(0.0, a2), min(main_end, b2)])
    n_fill = 0
    if fillers:
        segs = transcribe(ws, wav, model, "vi",
                          on_progress=lambda x, msg: on_progress and on_progress(0.1 + 0.8 * x, msg), cancel=cancel)
        for s in segs:
            for w in s.get("words", []):
                if is_filler(w["word"]):
                    ranges.append([max(0.0, w["start"] - 0.06), min(main_end, w["end"] + 0.06)])
                    n_fill += 1
    ranges = merge_ranges([r for r in ranges if r[1] > r[0]])
    cut = sum(b - a for a, b in ranges)
    removed = remove_ranges(p, ranges)
    if on_progress:
        on_progress(1.0, "Xong")
    return p, {"ranges": len(ranges), "seconds": round(cut, 2), "fillers": n_fill, "clips": removed}


def auto_duck(p: dict, ws: str, tmp: str, level: float = 0.25, noise_db: float = -38, on_progress=None,
              cancel=None, procs=None) -> tuple[dict, dict]:
    p = normalize(p)
    os.makedirs(tmp, exist_ok=True)
    wav = os.path.join(tmp, "voice.wav")
    if on_progress:
        on_progress(0.05, "Đang tìm đoạn có tiếng nói...")
    total = voice_wav(p, ws, wav, cancel, procs)
    sil = detect_silences(wav, noise_db, 0.35)
    regs = speech_regions(total, sil, min_speech=0.2, merge_gap=0.5)
    p["duck"].update({"enabled": True, "level": float(level), "regions": [[round(a, 3), round(b, 3)] for a, b in regs]})
    if on_progress:
        on_progress(1.0, "Xong")
    return p, {"regions": len(regs), "speech": round(sum(b - a for a, b in regs), 2)}


def to_srt(p: dict) -> str:
    def ts(t: float) -> str:
        ms = int(round(t * 1000))
        h, ms = divmod(ms, 3600000)
        m, ms = divmod(ms, 60000)
        s, ms = divmod(ms, 1000)
        return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"

    subs = sorted([c for c in p["clips"] if c.get("type") == "subtitle"], key=lambda c: c["start"])
    out = []
    for i, c in enumerate(subs, 1):
        out.append(f"{i}\n{ts(c['start'])} --> {ts(clip_end(c))}\n{c['text']}\n")
    return "\n".join(out)


__all__ = ["auto_subtitles", "silence_cut", "auto_duck", "to_srt", "whisper_available", "transcribe",
           "group_subtitles", "PRESETS"]
