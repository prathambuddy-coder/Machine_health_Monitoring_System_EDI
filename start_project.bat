@echo off
setlocal
cd /d "%~dp0"

echo ============================================================
echo  Relay Machine Health Monitoring System
echo  Starting: Von AI + Zen Circuit + Demo + Hardware + Motor
echo  Dashboard: http://127.0.0.1:8765
echo  Press Ctrl+C or close this window to stop all services.
echo ============================================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "monitor\start.ps1" -FreshSession -BindHost 0.0.0.0 -StartMotor -OpenBrowser
if errorlevel 1 (
    echo.
    echo Failed to start the project. Check the error message above.
    pause
)
