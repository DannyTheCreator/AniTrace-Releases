@echo off
cd /d "%~dp0" || exit /b 1
python -B server.py --open
if errorlevel 1 (
    pause
    exit /b 1
)
