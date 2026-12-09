[CmdletBinding()]
param(
    [string]$SourcePath = (Join-Path $PSScriptRoot "..\NagiBridge-main\CompanionMailRegistry.cs")
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw $Message }
}

Add-Type -Path (Resolve-Path -LiteralPath $SourcePath).Path
$registry = [NagiBridge.CompanionMailRegistry]::new()

$first = $registry.Register("cyberboss_marriage_alpha", "阿星", "早安", "第一行`n第二行", "surprise:day:1")
Assert-True (-not $first.Duplicate) "first registration should be new"
Assert-True ($registry.RegisteredIds().Count -eq 1) "registry should contain one ID"
$duplicate = $registry.Register("cyberboss_marriage_alpha", "阿星", "早安", "第一行`n第二行", "surprise:day:1")
Assert-True $duplicate.Duplicate "same registration should be idempotent"
Assert-True ($registry.RegisteredIds().Count -eq 1) "duplicate should not add another entry"

$rendered = [NagiBridge.CompanionMailRegistry]::RenderGameMail($first.Entry)
Assert-True ($rendered -eq "第一行^第二行^^-阿星[#]早安") "mail rendering should preserve body, sender, and title"

$loadedAsset = [System.Collections.Generic.Dictionary[string,string]]::new([System.StringComparer]::Ordinal)
$loadedAsset.Add("vanilla_mail", "keep me")
$projected = $registry.ProjectInto($loadedAsset)
Assert-True ($projected -eq 1) "first asset projection should add one registered mail body"
Assert-True ($loadedAsset["cyberboss_marriage_alpha"] -eq $rendered) "projection should render the registered body"
Assert-True ($loadedAsset["vanilla_mail"] -eq "keep me") "projection should preserve unrelated mail entries"
$projectedAgain = $registry.ProjectInto($loadedAsset)
Assert-True ($projectedAgain -eq 1) "re-projecting the same registry should remain idempotent"
Assert-True ($loadedAsset.Count -eq 2) "re-projecting should not duplicate dictionary entries"

$mismatchRejected = $false
try {
    [void]$registry.Register("cyberboss_marriage_alpha", "阿星", "改过", "different", "surprise:day:1")
} catch {
    $mismatchRejected = $_.Exception.Message -match "different content"
}
Assert-True $mismatchRejected "same ID with different content should be rejected"

$invalidIdRejected = $false
try {
    [void]$registry.Register("bad mail id", "阿星", "", "body", "key")
} catch {
    $invalidIdRejected = $_.Exception.Message -match "letters, numbers"
}
Assert-True $invalidIdRejected "invalid mail IDs should be rejected"

$cleared = $registry.Clear()
Assert-True $cleared "clear should report removed entries"
Assert-True ($registry.RegisteredIds().Count -eq 0) "clear should empty the registry"
Assert-True (-not $registry.Clear()) "clearing an empty registry should be a no-op"

$reloadedAsset = [System.Collections.Generic.Dictionary[string,string]]::new([System.StringComparer]::Ordinal)
$reloadedAsset.Add("vanilla_mail", "keep me")
$projectedAfterClear = $registry.ProjectInto($reloadedAsset)
Assert-True ($projectedAfterClear -eq 0) "a fresh asset projection after clear should contain no private mail"
Assert-True (-not $reloadedAsset.ContainsKey("cyberboss_marriage_alpha")) "cleared registrations must not leak into the next asset load"
Assert-True ($loadedAsset.ContainsKey("cyberboss_marriage_alpha")) "already loaded assets remain stale until cache invalidation reloads them"

[pscustomobject]@{
    ok = $true
    duplicate = $duplicate.Duplicate
    rendered = $rendered
    mismatchRejected = $mismatchRejected
    invalidIdRejected = $invalidIdRejected
    cleared = $cleared
    projected = $projected
    projectedAgain = $projectedAgain
    projectedAfterClear = $projectedAfterClear
    unrelatedMailPreserved = $reloadedAsset["vanilla_mail"] -eq "keep me"
    staleAssetRequiresReload = $loadedAsset.ContainsKey("cyberboss_marriage_alpha")
} | ConvertTo-Json -Compress
