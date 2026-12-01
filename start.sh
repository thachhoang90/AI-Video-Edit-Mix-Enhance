#!/usr/bin/env bash
# Edit hết Ê-đít — khởi động trên macOS / Linux
# Prompt thiết kế bởi Tuan Vo @ Nghe Cong So. Chia sẻ miễn phí, không được phép bán lại.
cd "$(dirname "$0")" || exit 1
export PYTHONUTF8=1 PYTHONIOENCODING=utf-8
echo "============================================================"
echo "   Edit hết Ê-đít — phòng dựng video chạy trên máy bạn"
echo "============================================================"
if [ ! -x .venv/bin/python ]; then
  PYBOOT=""
  for c in python3.12 python3.11 python3.10 python3 python; do
    if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' 2>/dev/null; then
      PYBOOT="$c"; break
    fi
  done
  if [ -z "$PYBOOT" ]; then
    echo "[!] Chưa có Python — đang thử tự cài..."
    if [ "$(uname)" = "Darwin" ] && command -v brew >/dev/null 2>&1; then
      brew install python@3.12 && PYBOOT=python3.12
    elif command -v apt-get >/dev/null 2>&1; then
      sudo apt-get update && sudo apt-get install -y python3 python3-venv python3-pip && PYBOOT=python3
    elif command -v dnf >/dev/null 2>&1; then
      sudo dnf install -y python3 && PYBOOT=python3
    fi
  fi
  if [ -z "$PYBOOT" ]; then
    echo "[x] Hãy cài Python 3.10+ tại https://www.python.org/downloads/ rồi chạy lại."
    exit 1
  fi
  echo "Đang tạo môi trường riêng .venv (chỉ làm lần đầu)..."
  "$PYBOOT" -m venv .venv || { echo "[x] Không tạo được .venv (Ubuntu: sudo apt install python3-venv)"; exit 1; }
fi
.venv/bin/python app/setup_env.py
exec .venv/bin/python app/server.py --open "$@"
