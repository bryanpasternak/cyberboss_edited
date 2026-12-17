@echo off
setlocal
cd /d "%~dp0" || exit /b 1
powershell.exe -NoProfile -NonInteractive -File ".\Start-Phone-Chat.ps1"
if errorlevel 1 pause
