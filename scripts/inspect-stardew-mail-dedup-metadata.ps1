[CmdletBinding()]
param(
    [string]$GamePath = "C:\Program Files (x86)\Steam\steamapps\common\Stardew Valley",
    [switch]$Pretty
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Get-AllTypes {
    param([System.Collections.IEnumerable]$Types)

    $result = [System.Collections.Generic.List[object]]::new()
    foreach ($type in $Types) {
        $result.Add($type)
        if ($type.HasNestedTypes) {
            foreach ($nested in Get-AllTypes -Types $type.NestedTypes) {
                $result.Add($nested)
            }
        }
    }
    return $result
}

function Get-TypeByName {
    param(
        [System.Collections.IEnumerable]$Types,
        [string]$FullName
    )

    return $Types | Where-Object { $_.FullName -eq $FullName } | Select-Object -First 1
}

function Get-MethodByName {
    param($Type, [string]$Name)
    return $Type.Methods | Where-Object { $_.Name -eq $Name } | Select-Object -First 1
}

function Has-Field {
    param($Type, [string]$Name)
    return $null -ne ($Type.Fields | Where-Object { $_.Name -eq $Name } | Select-Object -First 1)
}

function Get-MethodOperandText {
    param($Method)

    if ($null -eq $Method -or -not $Method.HasBody) {
        return @()
    }
    return @($Method.Body.Instructions | ForEach-Object {
        if ($null -eq $_.Operand) { "" } else { $_.Operand.ToString() }
    })
}

function Contains-Operand {
    param([string[]]$Operands, [string]$Pattern)
    return $null -ne ($Operands | Where-Object { $_ -match $Pattern } | Select-Object -First 1)
}

$resolvedGamePath = (Resolve-Path -LiteralPath $GamePath).Path
$gameDll = Join-Path $resolvedGamePath "Stardew Valley.dll"
$cecilDll = Join-Path $resolvedGamePath "smapi-internal\Mono.Cecil.dll"

foreach ($required in @($gameDll, $cecilDll)) {
    if (-not (Test-Path -LiteralPath $required)) {
        throw "Required local Stardew file is missing: $required"
    }
}

Add-Type -Path $cecilDll
$assembly = [Mono.Cecil.AssemblyDefinition]::ReadAssembly($gameDll)
$allTypes = Get-AllTypes -Types $assembly.MainModule.Types
$farmer = Get-TypeByName -Types $allTypes -FullName "StardewValley.Farmer"
$game1 = Get-TypeByName -Types $allTypes -FullName "StardewValley.Game1"

$hasOrWillReceiveMail = Get-MethodByName -Type $farmer -Name "hasOrWillReceiveMail"
$addMail = Get-MethodByName -Type $game1 -Name "addMail"
$addMailForTomorrow = Get-MethodByName -Type $game1 -Name "addMailForTomorrow"
$hasOrWillOperands = Get-MethodOperandText -Method $hasOrWillReceiveMail
$addMailOperands = Get-MethodOperandText -Method $addMail
$addMailForTomorrowOperands = Get-MethodOperandText -Method $addMailForTomorrow

$checks = [ordered]@{
    farmerMailReceived = Has-Field -Type $farmer -Name "mailReceived"
    farmerMailForTomorrow = Has-Field -Type $farmer -Name "mailForTomorrow"
    farmerMailbox = Has-Field -Type $farmer -Name "mailbox"
    farmerHasOrWillReceiveMail = $null -ne $hasOrWillReceiveMail
    hasOrWillChecksReceived = Contains-Operand -Operands $hasOrWillOperands -Pattern "Farmer::mailReceived"
    hasOrWillChecksTomorrow = Contains-Operand -Operands $hasOrWillOperands -Pattern "Farmer::mailForTomorrow"
    hasOrWillChecksMailbox = Contains-Operand -Operands $hasOrWillOperands -Pattern "Farmer::mailbox"
    gameAddMail = $null -ne $addMail
    gameAddMailForTomorrow = $null -ne $addMailForTomorrow
    addMailChecksExistingKey = Contains-Operand -Operands $addMailOperands -Pattern "Farmer::hasOrWillReceiveMail"
    addMailForTomorrowChecksExistingKey = Contains-Operand -Operands $addMailForTomorrowOperands -Pattern "Farmer::hasOrWillReceiveMail"
    addMailStoresReceivedKey = Contains-Operand -Operands $addMailOperands -Pattern "Farmer::mailReceived"
    addMailQueuesMailboxKey = Contains-Operand -Operands $addMailOperands -Pattern "Farmer::mailbox"
    addMailForTomorrowStoresKey = Contains-Operand -Operands $addMailForTomorrowOperands -Pattern "Farmer::mailForTomorrow"
}

$failedChecks = @($checks.GetEnumerator() | Where-Object { $_.Value -ne $true } | ForEach-Object { $_.Key })
$gameItem = Get-Item -LiteralPath $gameDll
$result = [ordered]@{
    ok = $failedChecks.Count -eq 0
    gamePath = $resolvedGamePath
    version = $gameItem.VersionInfo.FileVersion
    stardewSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $gameDll).Hash
    checks = $checks
    failedChecks = $failedChecks
    facts = [ordered]@{
        nativeMailIdempotencyCandidate = $failedChecks.Count -eq 0
        customMailContentRegistered = $false
        liveMailDeliveryVerified = $false
        realSaveTouched = $false
    }
}

$json = if ($Pretty) {
    $result | ConvertTo-Json -Depth 8
} else {
    $result | ConvertTo-Json -Depth 8 -Compress
}
Write-Output $json

if (-not $result.ok) {
    exit 2
}
