@echo off
setlocal
cd /d "%~dp0" || exit /b 1
chcp 65001 >nul
title CyberBoss - Phone Pairing
node --disable-warning=ExperimentalWarning gate\control.cjs
if errorlevel 1 pause
