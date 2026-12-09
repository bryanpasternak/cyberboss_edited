[CmdletBinding()]
param(
    [string]$SourcePath = (Join-Path $PSScriptRoot "..\NagiBridge-main\CompanionDeliveryLedger.cs")
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw $Message }
}

Add-Type -Path (Resolve-Path -LiteralPath $SourcePath).Path
$ledger = [NagiBridge.CompanionDeliveryLedger]::new(20)

Assert-True ($ledger.TryBegin("alpha")) "first begin should claim the key"
Assert-True (-not $ledger.TryBegin("alpha")) "in-flight key should be rejected"
$ledger.Abort("alpha")
Assert-True ($ledger.TryBegin("alpha")) "aborted key should become available"
$ledger.Commit("alpha")
Assert-True ($ledger.IsDelivered("alpha")) "committed key should be delivered"
Assert-True (-not $ledger.TryBegin("alpha")) "delivered key should be rejected"

Assert-True ($ledger.TryBegin("")) "legacy empty keys should remain allowed"
$ledger.Commit("")

for ($index = 0; $index -lt 25; $index += 1) {
    $key = "key-$index"
    Assert-True ($ledger.TryBegin($key)) "fresh bounded key should begin"
    $ledger.Commit($key)
}

Assert-True ($ledger.DeliveredCount -eq 20) "ledger should keep only its bounded window"
Assert-True (-not $ledger.IsDelivered("alpha")) "oldest key should be evicted"
Assert-True ($ledger.IsDelivered("key-24")) "newest key should remain"

[pscustomobject]@{
    ok = $true
    deliveredCount = $ledger.DeliveredCount
    oldestEvicted = -not $ledger.IsDelivered("alpha")
    newestRetained = $ledger.IsDelivered("key-24")
} | ConvertTo-Json -Compress

