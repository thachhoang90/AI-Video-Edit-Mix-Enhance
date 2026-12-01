"""Tự tổng hợp nhạc nền và hiệu ứng âm thanh bằng numpy (do chính chương trình tạo ra nên không vướng bản quyền).

Chạy: python app/core/assets_gen.py  -> ghi vào app/assets/music và app/assets/sfx
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import wave

import numpy as np

SR = 44100
HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(os.path.dirname(HERE), "assets")
rng = np.random.default_rng(20261201)

NOTE = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5, "F#": 6, "Gb": 6, "G": 7, "G#": 8,
        "Ab": 8, "A": 9, "A#": 10, "Bb": 10, "B": 11}


def midi(name: str) -> int:
    n, o = name[:-1], int(name[-1])
    return 12 * (o + 1) + NOTE[n]


def hz(m: float) -> float:
    return 440.0 * 2 ** ((m - 69) / 12)


def tt(dur: float) -> np.ndarray:
    return np.arange(int(dur * SR)) / SR


def adsr(n: int, a: float, d: float, s: float, r: float) -> np.ndarray:
    env = np.ones(n) * s
    na, nd, nr = int(a * SR), int(d * SR), int(r * SR)
    na = min(na, n)
    env[:na] = np.linspace(0, 1, na, endpoint=False) if na else env[:na]
    nd2 = min(nd, max(0, n - na))
    if nd2:
        env[na:na + nd2] = np.linspace(1, s, nd2, endpoint=False)
    if nr and n > nr:
        env[-nr:] *= np.linspace(1, 0, nr)
    return env


def fft_filter(x: np.ndarray, lo: float | None = None, hi: float | None = None, slope: float = 2.0) -> np.ndarray:
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    g = np.ones_like(f)
    if hi:
        g *= 1 / np.sqrt(1 + (f / hi) ** (2 * slope))
    if lo:
        g *= 1 / np.sqrt(1 + (lo / np.maximum(f, 1e-3)) ** (2 * slope))
    return np.fft.irfft(X * g, n=len(x))


def saw(f: float, t: np.ndarray, harmonics: int = 14) -> np.ndarray:
    out = np.zeros_like(t)
    for k in range(1, harmonics + 1):
        if f * k > SR / 2.2:
            break
        out += ((-1) ** (k + 1)) * np.sin(2 * np.pi * f * k * t) / k
    return out * (2 / np.pi)


def epiano(f: float, dur: float, vel: float = 1.0) -> np.ndarray:
    t = tt(dur)
    mod = 1.8 * np.exp(-t * 4) * np.sin(2 * np.pi * f * 1.0 * t)
    x = np.sin(2 * np.pi * f * t + mod) * np.exp(-t * 1.6) + 0.25 * np.sin(2 * np.pi * f * 2 * t) * np.exp(-t * 3)
    return x * adsr(len(t), 0.004, 0.1, 0.9, 0.12) * vel


def pluck(f: float, dur: float, vel: float = 1.0, bright: float = 0.5) -> np.ndarray:
    """Karplus-Strong (vector hóa theo từng chu kỳ)."""
    n = int(dur * SR)
    period = max(2, int(round(SR / f)))
    y = np.zeros(n + period + 1)
    y[:period] = rng.uniform(-1, 1, period)
    y[:period] = fft_filter(y[:period], hi=2000 + 6000 * bright) if period > 16 else y[:period]
    k = period
    while k < n + period:
        seg = min(period, n + period - k)
        y[k:k + seg] = 0.996 * 0.5 * (y[k - period:k - period + seg] + y[k - period - 1:k - period - 1 + seg]
                                      if k - period - 1 >= 0 else y[k - period:k - period + seg] * 2)
        k += seg
    out = y[period:period + n]
    return out * adsr(n, 0.002, 0.05, 1.0, 0.05) * vel


def pad(freqs: list[float], dur: float, vel: float = 0.5, cutoff: float = 1800) -> np.ndarray:
    t = tt(dur)
    x = np.zeros_like(t)
    for f in freqs:
        for det in (-0.12, 0.0, 0.11):
            x += saw(f * 2 ** (det / 12), t + rng.uniform(0, 1), 10)
    x = fft_filter(x, hi=cutoff)
    return x / max(1, len(freqs) * 3) * adsr(len(t), min(0.6, dur / 3), 0.2, 0.85, min(0.8, dur / 3)) * vel


def bell(f: float, dur: float, vel: float = 0.6) -> np.ndarray:
    t = tt(dur)
    parts = [(1, 1.0, 1.2), (2.76, 0.5, 2.2), (5.4, 0.25, 3.5), (8.93, 0.12, 5)]
    x = sum(a * np.sin(2 * np.pi * f * r * t) * np.exp(-t * d) for r, a, d in parts)
    return x * adsr(len(t), 0.002, 0.05, 1, 0.05) * vel


def bass(f: float, dur: float, vel: float = 0.8, kind: str = "sine") -> np.ndarray:
    t = tt(dur)
    if kind == "saw":
        x = fft_filter(saw(f, t, 20), hi=700)
    else:
        x = np.sin(2 * np.pi * f * t) + 0.3 * np.sin(2 * np.pi * 2 * f * t)
    return np.tanh(1.5 * x) * adsr(len(t), 0.005, 0.15, 0.7, 0.06) * vel


def kick(vel: float = 1.0) -> np.ndarray:
    t = tt(0.45)
    f = 45 + 110 * np.exp(-t * 28)
    ph = 2 * np.pi * np.cumsum(f) / SR
    x = np.sin(ph) * np.exp(-t * 7.5)
    x[:200] += rng.uniform(-0.4, 0.4, 200) * np.linspace(1, 0, 200)
    return np.tanh(2 * x) * vel


def snare(vel: float = 0.7) -> np.ndarray:
    t = tt(0.3)
    noise = fft_filter(rng.uniform(-1, 1, len(t)), lo=1200, hi=9000) * np.exp(-t * 16)
    tone = np.sin(2 * np.pi * 185 * t) * np.exp(-t * 25)
    return (noise * 1.3 + tone * 0.6) * vel


def clap(vel: float = 0.6) -> np.ndarray:
    t = tt(0.35)
    env = np.zeros_like(t)
    for off in (0.0, 0.011, 0.022):
        i = int(off * SR)
        env[i:] += np.exp(-(t[: len(t) - i]) * (60 if off < 0.02 else 13))
    return fft_filter(rng.uniform(-1, 1, len(t)), lo=900, hi=5000) * env * vel


def hat(vel: float = 0.25, open_: bool = False) -> np.ndarray:
    t = tt(0.35 if open_ else 0.08)
    return fft_filter(rng.uniform(-1, 1, len(t)), lo=7000) * np.exp(-t * (9 if open_ else 55)) * vel


def reverb(x: np.ndarray, seconds: float = 1.8, mix: float = 0.22) -> np.ndarray:
    n = int(seconds * SR)
    t = np.arange(n) / SR
    ir = rng.normal(0, 1, n) * np.exp(-t * 6.9 / seconds)
    ir = fft_filter(ir, hi=6000)
    ir /= np.sqrt(np.sum(ir ** 2))
    m = len(x) + n
    size = 1 << int(np.ceil(np.log2(m)))
    wet = np.fft.irfft(np.fft.rfft(x, size) * np.fft.rfft(ir, size), size)[: len(x)]
    return x * (1 - mix) + wet * mix * 1.2


class Mix:
    def __init__(self, seconds: float):
        self.L = np.zeros(int(seconds * SR) + SR * 3)
        self.R = np.zeros_like(self.L)

    def add(self, x: np.ndarray, at: float, gain: float = 1.0, pan: float = 0.0) -> None:
        i = int(at * SR)
        if i >= len(self.L):
            return
        x = x[: len(self.L) - i]
        lg, rg = gain * np.sqrt((1 - pan) / 2) * 1.414, gain * np.sqrt((1 + pan) / 2) * 1.414
        self.L[i:i + len(x)] += x * lg
        self.R[i:i + len(x)] += x * rg

    def render(self, seconds: float, rev: float = 0.2, fade: float = 3.0) -> np.ndarray:
        n = int(seconds * SR)
        L, R = self.L[:n], self.R[:n]
        if rev > 0:
            L, R = reverb(L, 1.9, rev), reverb(R, 2.1, rev)
        st = np.stack([L, R], 1)
        st = np.tanh(st * 1.1) / np.tanh(1.1)
        st /= max(1e-6, np.max(np.abs(st))) / 0.89
        nf = int(fade * SR)
        st[-nf:] *= np.linspace(1, 0, nf)[:, None]
        st[: int(0.02 * SR)] *= np.linspace(0, 1, int(0.02 * SR))[:, None]
        return st


def chord_notes(root: str, kind: str, octave: int = 3) -> list[int]:
    r = midi(root + str(octave))
    shapes = {"maj": [0, 4, 7], "min": [0, 3, 7], "maj7": [0, 4, 7, 11], "min7": [0, 3, 7, 10],
              "7": [0, 4, 7, 10], "sus2": [0, 2, 7], "add9": [0, 4, 7, 14]}
    return [r + s for s in shapes[kind]]


def song(name: str, bpm: float, prog: list[tuple[str, str]], seconds: float, style: str) -> np.ndarray:
    beat = 60 / bpm
    bar = beat * 4
    mix = Mix(seconds)
    nbars = int(seconds / bar)
    for b in range(nbars):
        t0 = b * bar
        root, kind = prog[b % len(prog)]
        notes = chord_notes(root, kind, 3)
        section = (b // 8) % 4  # 0 intro/A, 1 B, ...
        intro = b < 2
        outro = b >= nbars - 2
        swing = 0.06 * beat if style == "lofi" else 0.0
        if style == "lofi":
            for i, n in enumerate(notes):
                mix.add(epiano(hz(n + 12), bar * 0.98, 0.33), t0 + i * 0.012, 0.5, -0.2 + 0.15 * i)
            mix.add(bass(hz(notes[0] - 12), beat * 1.8, 0.7), t0, 0.55)
            mix.add(bass(hz(notes[0] - 12), beat * 1.6, 0.6), t0 + beat * 2.5, 0.5)
            if not intro:
                for k in range(4):
                    if k in (0, 2):
                        mix.add(kick(0.9), t0 + k * beat, 0.55)
                    else:
                        mix.add(snare(0.55), t0 + k * beat, 0.35)
                    mix.add(hat(0.25), t0 + k * beat, 0.25, 0.3)
                    mix.add(hat(0.18), t0 + k * beat + beat / 2 + swing, 0.2, 0.3)
            if section % 2 == 1:
                mel = [notes[2] + 12, notes[1] + 12, notes[0] + 24, notes[2] + 12]
                for k, m in enumerate(mel):
                    mix.add(bell(hz(m), beat * 1.5, 0.25), t0 + k * beat + (swing if k % 2 else 0), 0.35, 0.3)
        elif style == "upbeat":
            arp = notes + [notes[0] + 12, notes[1] + 12]
            for k in range(8):
                n = arp[k % len(arp)] + 12
                mix.add(pluck(hz(n), beat * 0.9, 0.5, 0.7), t0 + k * beat / 2, 0.45, -0.3 if k % 2 else 0.3)
            for k in range(4):
                mix.add(bass(hz(notes[0] - 12), beat * 0.45, 0.8), t0 + k * beat, 0.5)
                mix.add(bass(hz(notes[0] - 12), beat * 0.4, 0.6), t0 + k * beat + beat / 2, 0.35)
            if not intro:
                for k in range(4):
                    mix.add(kick(1.0), t0 + k * beat, 0.6)
                    if k in (1, 3):
                        mix.add(clap(0.7), t0 + k * beat, 0.45)
                    mix.add(hat(0.25), t0 + k * beat + beat / 2, 0.3, 0.2)
            if section % 2 == 1 and not outro:
                mix.add(pad([hz(n + 12) for n in notes], bar, 0.4, 2500), t0, 0.35)
        elif style == "inspire":
            for k in range(8):
                n = notes[k % 3] + (12 if k >= 4 else 0) + 12
                mix.add(epiano(hz(n), beat * 1.2, 0.35), t0 + k * beat / 2, 0.4, -0.2 + 0.1 * (k % 4))
            mix.add(pad([hz(n) for n in notes], bar * 1.02, 0.5, 1500), t0, 0.4)
            mix.add(bass(hz(notes[0] - 12), bar * 0.95, 0.6), t0, 0.45)
            if b >= 4 and not outro:
                for k in range(4):
                    if k in (0, 2):
                        mix.add(kick(0.8), t0 + k * beat, 0.45)
                    if k in (1, 3) and b >= 8:
                        mix.add(snare(0.5), t0 + k * beat, 0.3)
                    mix.add(hat(0.2), t0 + k * beat + beat / 2, 0.2, -0.3)
        elif style == "edm":
            for k in range(4):
                if not intro:
                    mix.add(kick(1.0), t0 + k * beat, 0.7)
                mix.add(hat(0.3, True), t0 + k * beat + beat / 2, 0.25, 0.25)
                if k in (1, 3) and not intro:
                    mix.add(clap(0.8), t0 + k * beat, 0.4)
            for k in range(8):
                mix.add(bass(hz(notes[0] - 12), beat * 0.4, 0.9, "saw"), t0 + k * beat / 2 + beat / 4, 0.5)
            if section % 2 == 1 or b % 4 == 3:
                for k in (0, 1.5, 3):
                    mix.add(pad([hz(n + 12) for n in notes], beat * 0.9, 0.7, 4000), t0 + k * beat, 0.4)
            else:
                mix.add(pad([hz(n + 12) for n in notes], bar, 0.4, 1200 + 300 * (b % 4)), t0, 0.35)
        elif style == "ambient":
            mix.add(pad([hz(n) for n in notes] + [hz(notes[0] + 12)], bar * 1.4, 0.6, 1100), t0, 0.55)
            mix.add(bass(hz(notes[0] - 12), bar * 0.98, 0.4), t0, 0.3)
            for k in (0, 1.5, 2.5) if b % 2 == 0 else (0.5, 2):
                m = notes[int(k * 2) % 3] + 24
                mix.add(bell(hz(m), beat * 3, 0.3), t0 + k * beat, 0.3, rng.uniform(-0.5, 0.5))
        elif style == "story":
            pattern = [0, 2, 1, 2, 0, 2, 1, 2]
            for k, idx in enumerate(pattern):
                n = notes[idx] + 12
                mix.add(pluck(hz(n), beat * 1.6, 0.55, 0.35), t0 + k * beat / 2, 0.5, -0.25 + 0.5 * (k % 2))
            mix.add(bass(hz(notes[0] - 12), beat * 1.9, 0.6), t0, 0.45)
            mix.add(bass(hz(notes[0] - 5), beat * 1.9, 0.5), t0 + beat * 2, 0.4)
            if not intro and not outro:
                for k in range(4):
                    mix.add(hat(0.15), t0 + k * beat, 0.2, 0.4)
                    if k == 2:
                        mix.add(snare(0.35), t0 + k * beat, 0.22)
                    if k == 0:
                        mix.add(kick(0.6), t0, 0.35)
    rev = {"lofi": 0.18, "upbeat": 0.12, "inspire": 0.28, "edm": 0.12, "ambient": 0.4, "story": 0.2}[style]
    return mix.render(nbars * bar + 2.0, rev, 4.0)


MUSIC = [
    ("chill-lofi", "Chill Lofi thư giãn", 78, [("F", "maj7"), ("E", "min7"), ("D", "min7"), ("C", "maj7")], 100, "lofi"),
    ("vui-tuoi", "Vui tươi rộn ràng", 118, [("C", "maj"), ("G", "maj"), ("A", "min"), ("F", "maj")], 96, "upbeat"),
    ("truyen-cam-hung", "Truyền cảm hứng", 96, [("D", "maj"), ("A", "maj"), ("B", "min"), ("G", "maj")], 110, "inspire"),
    ("soi-dong", "Sôi động EDM", 126, [("A", "min"), ("F", "maj"), ("C", "maj"), ("G", "maj")], 92, "edm"),
    ("nhe-nhang", "Nhẹ nhàng thư thái", 66, [("C", "add9"), ("A", "min7"), ("F", "maj7"), ("G", "sus2")], 110, "ambient"),
    ("ke-chuyen", "Kể chuyện mộc mạc", 92, [("G", "maj"), ("E", "min"), ("C", "maj"), ("D", "maj")], 100, "story"),
]


def sfx_all() -> dict:
    out = {}
    # Vút
    n = int(0.7 * SR)
    noise = rng.uniform(-1, 1, n)
    y = np.zeros(n)
    seg = 2048
    win = np.hanning(seg)
    for i, s in enumerate(range(0, n - seg, seg // 2)):
        frac = s / n
        c = 300 + 3500 * np.sin(np.pi * frac) ** 2
        y[s:s + seg] += fft_filter(noise[s:s + seg], lo=c * 0.6, hi=c * 1.6) * win
    y *= np.sin(np.pi * np.linspace(0, 1, n)) ** 1.5
    out["vut"] = ("Vút (chuyển cảnh)", y)
    out["ting"] = ("Ting", bell(1318.5, 1.6, 0.9))
    t = tt(0.12)
    f = 200 + 900 * np.exp(-t * 40)
    out["bup"] = ("Bụp", np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 30))
    t = tt(0.05)
    out["tach"] = ("Tách", (rng.uniform(-1, 1, len(t)) * 0.6 + np.sin(2 * np.pi * 3200 * t)) * np.exp(-t * 140))
    t = tt(2.2)
    f = 30 + 50 * np.exp(-t * 3)
    boom = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 2.2)
    boom += fft_filter(rng.uniform(-1, 1, len(t)), hi=300) * np.exp(-t * 3) * 1.5
    out["bum"] = ("Bùm", reverb(np.tanh(boom * 1.5), 1.5, 0.3))
    td = np.zeros(int(1.3 * SR))
    for k, m in enumerate(["C5", "E5", "G5", "C6"]):
        tn = tt(0.9 if k == 3 else 0.18)
        x = fft_filter(saw(hz(midi(m)), tn, 12), hi=3500) * adsr(len(tn), 0.01, 0.05, 0.8, 0.08)
        i = int(k * 0.11 * SR)
        td[i:i + len(x)] += x[: len(td) - i]
    out["tada"] = ("Ta-da", reverb(td, 1.2, 0.25))
    sh = np.zeros(int(0.35 * SR))
    for off in (0.0, 0.12):
        tn = tt(0.08)
        x = fft_filter(rng.uniform(-1, 1, len(tn)), lo=1500, hi=8000) * np.exp(-tn * 60)
        i = int(off * SR)
        sh[i:i + len(x)] += x
    out["chup-anh"] = ("Chụp ảnh", sh)
    nt = np.zeros(int(1.0 * SR))
    for k, f0 in enumerate([1318.5, 1760.0]):
        x = bell(f0, 0.8, 0.7)
        i = int(k * 0.14 * SR)
        nt[i:i + len(x)] += x[: len(nt) - i]
    out["thong-bao"] = ("Thông báo", nt)
    ap = np.zeros(int(3.2 * SR))
    for _ in range(420):
        c = clap(rng.uniform(0.3, 0.8))[: int(0.12 * SR)]
        i = int(rng.uniform(0, 2.9) * SR)
        ap[i:i + len(c)] += c[: len(ap) - i] * rng.uniform(0.4, 1)
    ap *= np.minimum(1, np.linspace(0, 6, len(ap))) * np.minimum(1, np.linspace(5, 0, len(ap)))
    out["vo-tay"] = ("Vỗ tay", reverb(ap, 1.0, 0.2))
    t = tt(0.55)
    sq = np.sign(np.sin(2 * np.pi * (150 + 6 * np.sin(2 * np.pi * 9 * t)) * t))
    out["sai"] = ("Sai rồi (buzz)", fft_filter(sq, hi=2000) * adsr(len(t), 0.01, 0.1, 0.8, 0.08))
    ok = np.zeros(int(0.7 * SR))
    for k, m in enumerate(["E6", "B6"]):
        x = bell(hz(midi(m)), 0.5, 0.7)
        i = int(k * 0.1 * SR)
        ok[i:i + len(x)] += x[: len(ok) - i]
    out["dung"] = ("Đúng rồi", ok)
    ty = np.zeros(int(2.0 * SR))
    tpos = 0.05
    while tpos < 1.9:
        tn = tt(0.03)
        x = (fft_filter(rng.uniform(-1, 1, len(tn)), lo=2000) + 0.5 * np.sin(2 * np.pi * rng.uniform(1500, 2500) * tn)) \
            * np.exp(-tn * 180) * rng.uniform(0.5, 1)
        i = int(tpos * SR)
        ty[i:i + len(x)] += x[: len(ty) - i]
        tpos += rng.uniform(0.07, 0.2)
    out["go-phim"] = ("Gõ phím", ty)
    return out


def write_wav(path: str, x: np.ndarray) -> None:
    if x.ndim == 1:
        x = np.stack([x, x], 1)
    x = np.clip(x, -1, 1)
    with wave.open(path, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((x * 32767).astype("<i2").tobytes())


def encode(wav: str, out: str, br: str = "160k") -> None:
    sys.path.insert(0, os.path.dirname(HERE))
    from core import ffmpeg as ff  # noqa: WPS433

    subprocess.run([ff.ffmpeg_exe(), "-hide_banner", "-loglevel", "error", "-y", "-i", wav, "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "44100", "-c:a", "aac", "-b:a", br,
                    "-movflags", "+faststart", out], check=True, creationflags=ff.NO_WINDOW)


def main() -> None:
    md, sd = os.path.join(ASSETS, "music"), os.path.join(ASSETS, "sfx")
    os.makedirs(md, exist_ok=True)
    os.makedirs(sd, exist_ok=True)
    index = {"music": [], "sfx": []}
    for fid, title, bpm, prog, secs, style in MUSIC:
        x = song(fid, bpm, prog, secs, style)
        wav = os.path.join(md, fid + ".wav")
        write_wav(wav, x)
        encode(wav, os.path.join(md, fid + ".m4a"), "128k")
        os.remove(wav)
        index["music"].append({"id": fid, "name": title, "file": f"music/{fid}.m4a", "duration": round(len(x) / SR, 2),
                               "bpm": bpm})
        print("nhạc:", title, round(len(x) / SR, 1), "s")
    for fid, (title, x) in sfx_all().items():
        x = x / max(1e-6, np.max(np.abs(x))) * 0.85
        wav = os.path.join(sd, fid + ".wav")
        write_wav(wav, x)
        encode(wav, os.path.join(sd, fid + ".m4a"), "128k")
        os.remove(wav)
        index["sfx"].append({"id": fid, "name": title, "file": f"sfx/{fid}.m4a", "duration": round(len(x) / SR, 2)})
        print("sfx:", title)
    with open(os.path.join(ASSETS, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
