@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title Edit het E-dit
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
echo ============================================================
echo    Edit het E-dit - phong dung video chay tren may ban
echo    Prompt thiet ke boi Tuan Vo @ Nghe Cong So.
echo    Chia se mien phi, khong duoc phep ban lai.
echo ============================================================

if exist ".venv\Scripts\python.exe" goto RUN

set "PYBOOT="
call :FINDPY
if defined PYBOOT goto MKVENV

echo [!] Chua co Python. Dang tu cai Python 3.12 bang winget...
where winget >nul 2>&1
if errorlevel 1 goto NOPY
winget install -e --id Python.Python.3.12 --scope user --accept-package-agreements --accept-source-agreements
if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" set "PYBOOT=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
if defined PYBOOT goto MKVENV

:NOPY
echo [x] Khong tu cai duoc Python.
echo     Hay cai Python 3.10 tro len tai https://www.python.org/downloads/
echo     Nho tick o "Add python.exe to PATH", roi chay lai file start.bat nay.
pause
exit /b 1

:MKVENV
echo Dang tao moi truong rieng .venv (chi lam lan dau)...
"%PYBOOT%" -m venv .venv
if errorlevel 1 goto NOVENV
goto RUN

:NOVENV
echo [x] Tao .venv that bai. Thu xoa thu muc .venv roi chay lai.
pause
exit /b 1

:RUN
".venv\Scripts\python.exe" app\setup_env.py
".venv\Scripts\python.exe" app\server.py --open %*
pause
exit /b 0

:FINDPY
for %%P in (py python python3) do (
  if not defined PYBOOT (
    %%P -c "import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>&1 && set "PYBOOT=%%P"
  )
)
exit /b 0
