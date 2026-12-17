param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$ts = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
$node = (Get-Command node.exe).Source
$file = (Resolve-Path -LiteralPath 'gate\server.cjs').Path
$status = & $ts status --json | ConvertFrom-Json
if ($status.BackendState -ne 'Running') {throw 'Connect Tailscale first.'}
$site = $status.Self.DNSName.TrimEnd('.')
if($site -notmatch '^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$'){throw 'Missing Tailscale DNS name.'}
function Test-ChatPairingPage {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:45871/' -Headers @{Host=$site} -TimeoutSec 4
    return $r.StatusCode -eq 200 -and $r.Content.Contains('action="/auth/pair"')
  } catch {return $false}
}
function Test-ChatFunnel {
  $f = & $ts funnel status --json | ConvertFrom-Json
  foreach ($entry in $f.Foreground.PSObject.Properties.Value) {
    if ($entry.Web."$($site):443".Handlers.'/'.Proxy -eq 'http://127.0.0.1:45871' -and $entry.AllowFunnel."$($site):443") {return $true}
  }
  return $false
}
$listen = Get-NetTCPConnection -State Listen -LocalPort 45871 -ErrorAction SilentlyContinue
if ($listen) {
  $p = Get-CimInstance Win32_Process -Filter ('ProcessId='+$listen.OwningProcess)
  if ($listen.LocalAddress -ne '127.0.0.1' -or $p.Name -ne 'node.exe' -or !$p.CommandLine.Contains($file) -or !(Test-ChatPairingPage)) {throw 'Port 45871 already in use by another service.'}
  if (Test-ChatFunnel) {Write-Output "Already running: https://$site/";exit 0}
}
if ($CheckOnly) {throw 'Not running.'}
$old = & $ts serve status --json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $old.TCP -or $old.Web -or $old.Foreground) {throw 'Existing Tailscale share. Check before starting.'}
if (!$listen) {
  $server = Start-Process -FilePath $node -ArgumentList @('--disable-warning=ExperimentalWarning',('"'+$file+'"')) -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru -RedirectStandardError 'chat-error.log' -RedirectStandardOutput 'chat.log'
  $server.Id | Set-Content -LiteralPath 'server.pid'
  for ($i=0;$i -lt 15;$i++) {
    Start-Sleep -Milliseconds 600
    if ($server.HasExited) {throw 'Chat could not start. See chat-error.log.'}
    if (Test-ChatPairingPage) {break}
  }
  if (!(Test-ChatPairingPage) -or (Get-NetTCPConnection -LocalPort 45871 -State Listen).OwningProcess -ne $server.Id) {throw 'Pairing gate not ready.'}
}
$funnel = Start-Process -FilePath $ts -ArgumentList @('funnel','--https=443','http://127.0.0.1:45871') -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru -RedirectStandardError 'funnel-error.log' -RedirectStandardOutput 'funnel.log'
$funnel.Id | Set-Content -LiteralPath 'funnel.pid'
Start-Sleep -Seconds 3
if ($funnel.HasExited -or !(Test-ChatFunnel)) {throw 'Check Tailscale Funnel status.'}
Write-Output "Ready: https://$site/"
