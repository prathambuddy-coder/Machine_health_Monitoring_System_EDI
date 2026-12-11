@echo off
setlocal
cd /d "%~dp0"

if /I "%~1"=="F" goto start_motor
if /I "%~1"=="start" goto start_motor
if /I "%~1"=="S" goto stop_motor
if /I "%~1"=="stop" goto stop_motor

:menu
echo ============================================
echo  ESP32 DC Motor Control
echo ============================================
echo  [1] Start motor (FORWARD)
echo  [2] Stop motor  (OFF)
echo  [3] Exit
echo.
set /p choice="Choose (1/2/3): "
if "%choice%"=="1" goto start_motor
if "%choice%"=="2" goto stop_motor
if "%choice%"=="3" exit /b 0
echo Invalid choice.
goto menu

:start_motor
powershell -NoProfile -ExecutionPolicy Bypass -File "monitor\motor.ps1" -Action F
if "%~1"=="" pause
exit /b %errorlevel%

:stop_motor
powershell -NoProfile -ExecutionPolicy Bypass -File "monitor\motor.ps1" -Action S
if "%~1"=="" pause
exit /b %errorlevel%
