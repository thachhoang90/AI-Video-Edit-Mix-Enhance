"""Tự kiểm tra và cài các công cụ còn thiếu: thư viện Python, ffmpeg, Whisper, nhạc/hiệu ứng âm thanh."""
from __future__ import annotations

import importlib
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

NEEDED = [
    ("numpy", "numpy"),
    ("PIL", "pillow"),
    ("imageio_ffmpeg", "imageio-ffmpeg"),
    ("faster_whisper", "faster-whisper"),
]


def has(mod: str) -> bool:
    try:
        importlib.import_module(mod)
        return True
    except Exception:
        return False


def pip_install(pkgs: list[str]) -> bool:
    print(f"  -> Đang cài: {' '.join(pkgs)} (lần đầu có thể mất vài phút)...", flush=True)
    cmd = [sys.executable, "-m", "pip", "install", "--disable-pip-version-check", "--upgrade", *pkgs]
    return subprocess.call(cmd) == 0


def main() -> None:
    print("[1/4] Kiểm tra Python:", sys.version.split()[0])
    if sys.version_info < (3, 9):
        print("  !! Cần Python 3.9 trở lên.")
        sys.exit(1)
    missing = [pkg for mod, pkg in NEEDED if not has(mod)]
    print("[2/4] Thư viện Python:", "đủ" if not missing else "thiếu " + ", ".join(missing))
    if missing:
        ok = pip_install([p for p in missing if p != "faster-whisper"]) if any(p != "faster-whisper" for p in missing) else True
        if "faster-whisper" in missing:
            ok_w = pip_install(["faster-whisper"])
            if not ok_w:
                print("  !! Chưa cài được Whisper. Phòng dựng vẫn chạy, chỉ nút 'Tạo phụ đề' và lọc 'ừm ờ' chưa dùng được.")
        if not ok:
            print("  !! Cài thư viện lỗi. Kiểm tra kết nối mạng rồi chạy lại.")
    importlib.invalidate_caches()
    ff = shutil.which("ffmpeg")
    if not ff:
        try:
            import imageio_ffmpeg  # type: ignore

            ff = imageio_ffmpeg.get_ffmpeg_exe()
        except Exception:
            ff = None
    print("[3/4] ffmpeg:", ff or "CHƯA CÓ")
    if not ff:
        pip_install(["imageio-ffmpeg"])
    idx = os.path.join(HERE, "assets", "index.json")
    print("[4/4] Nhạc nền & hiệu ứng âm thanh:", "có sẵn" if os.path.exists(idx) else "đang tạo...")
    if not os.path.exists(idx):
        subprocess.call([sys.executable, os.path.join(HERE, "core", "assets_gen.py")])
    for d in ("media", "projects", "exports"):
        os.makedirs(os.path.join(ROOT, d), exist_ok=True)
    print("Sẵn sàng!\n", flush=True)


if __name__ == "__main__":
    main()
