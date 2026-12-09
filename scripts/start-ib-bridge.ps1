[CmdletBinding()]
param(
  [string]$AllowedOrigin = "",
  [int]$Port = 8787,
  [string]$StateDir = "",
  [string]$ApiToken = ""
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
if (-not $StateDir) {
  $StateDir = Join-Path ([Environment]::GetFolderPath("UserProfile")) ".cyberboss-ib"
}
New-Item -ItemType Directory -Path $StateDir -Force | Out-Null

$tokenFile = Join-Path $StateDir "ib-api-token.txt"
if (-not $ApiToken -and (Test-Path -LiteralPath $tokenFile)) {
  $ApiToken = (Get-Content -Raw -LiteralPath $tokenFile).Trim()
}
if (-not $ApiToken) {
  $ApiToken = [Convert]::ToHexString(
    [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
  ).ToLowerInvariant()
  [IO.File]::WriteAllText($tokenFile, $ApiToken)
}

$env:CYBERBOSS_CHANNELS = "ib"
$env:CYBERBOSS_DEFAULT_OUTBOUND_CHANNEL = "ib"
$env:CYBERBOSS_STATE_DIR = $StateDir
$env:CYBERBOSS_WORKSPACE_ROOT = $repoRoot
$env:CYBERBOSS_IB_HOST = "127.0.0.1"
$env:CYBERBOSS_IB_PORT = [string]$Port
$env:CYBERBOSS_IB_API_TOKEN = $ApiToken
$env:CYBERBOSS_IB_ALLOWED_ORIGINS = $AllowedOrigin
$env:CYBERBOSS_IB_MODEL = "cyberboss-ib"
$env:CYBERBOSS_IB_ACCOUNT_ID = "ib:local"
$env:CYBERBOSS_IB_SENDER_ID = "ib:susu"
$env:CYBERBOSS_IB_WORKSPACE_ID = "ib"
$env:CYBERBOSS_RUNTIME = "codex"
$env:CYBERBOSS_CODEX_FORCE_SPAWN = "true"
$env:CYBERBOSS_ENABLE_CHECKIN = "false"
$env:CYBERBOSS_CHAT_MEMORY_ENABLED = "false"
$env:CYBERBOSS_CHAT_MEMORY_CAPTURE_ENABLED = "false"

Write-Host "IB bridge local endpoint: http://127.0.0.1:$Port/v1/chat/completions"
Write-Host "IB model: cyberboss-ib"
Write-Host "IB API key: $ApiToken"
Write-Host "IB streaming: off"
Write-Host "IB state directory: $StateDir"
Write-Host ""
Write-Host "After this bridge is ready, open another PowerShell window and run:"
Write-Host "cloudflared tunnel --url http://127.0.0.1:$Port"
Write-Host ""

Push-Location $repoRoot
try {
  & node .\bin\cyberboss.js start
  if ($LASTEXITCODE -ne 0) {
    throw "Cyberboss IB bridge exited with code $LASTEXITCODE"
  }
} finally {
  Pop-Location
}
