@echo off
setlocal
cd /d "%~dp0" || exit /b 1
powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; foreach($name in 'funnel','server'){ $id=[int](Get-Content -LiteralPath ($name+'.pid') -Raw); $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$id); if(!$p){continue}; if(($name -eq 'funnel' -and $p.Name -eq 'tailscale.exe' -and $p.CommandLine.Contains('funnel --https=443 http://127.0.0.1:45871')) -or ($name -eq 'server' -and $p.Name -eq 'node.exe' -and $p.CommandLine.Contains((Resolve-Path 'gate\server.cjs').Path))){Stop-Process -Id $id -ErrorAction Stop; Write-Output ('Stopped '+$name)}else{throw 'Process no longer matches. Stopped without touching it.'} }; Write-Output 'Phone chat stopped.'"
if errorlevel 1 pause
