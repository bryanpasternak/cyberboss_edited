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

function Has-Method {
    param($Type, [string]$Name)
    return $null -ne ($Type.Methods | Where-Object { $_.Name -eq $Name } | Select-Object -First 1)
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
$gameXml = Join-Path $resolvedGamePath "Stardew Valley.xml"
$smapiDll = Join-Path $resolvedGamePath "StardewModdingAPI.dll"
$smapiXml = Join-Path $resolvedGamePath "StardewModdingAPI.xml"
$cecilDll = Join-Path $resolvedGamePath "smapi-internal\Mono.Cecil.dll"

foreach ($required in @($gameDll, $gameXml, $smapiDll, $smapiXml, $cecilDll)) {
    if (-not (Test-Path -LiteralPath $required)) {
        throw "Required local Stardew/SMAPI file is missing: $required"
    }
}

Add-Type -Path $cecilDll
$assembly = [Mono.Cecil.AssemblyDefinition]::ReadAssembly($gameDll)
$allTypes = Get-AllTypes -Types $assembly.MainModule.Types

$farmerTeam = Get-TypeByName -Types $allTypes -FullName "StardewValley.FarmerTeam"
$friendship = Get-TypeByName -Types $allTypes -FullName "StardewValley.Friendship"
$friendshipStatus = Get-TypeByName -Types $allTypes -FullName "StardewValley.FriendshipStatus"
$proposalType = Get-TypeByName -Types $allTypes -FullName "StardewValley.ProposalType"
$utility = Get-TypeByName -Types $allTypes -FullName "StardewValley.Utility"

$statusValues = @{}
foreach ($field in $friendshipStatus.Fields | Where-Object { $_.HasConstant }) {
    $statusValues[$field.Name] = [int]$field.Constant
}

$proposalAcceptance = $null
foreach ($method in $allTypes.Methods) {
    $operands = Get-MethodOperandText -Method $method
    if ((Contains-Operand -Operands $operands -Pattern "Friendship::set_Status") -and
        (Contains-Operand -Operands $operands -Pattern "Friendship::set_Proposer") -and
        (Contains-Operand -Operands $operands -Pattern "Friendship::set_WeddingDate")) {
        $proposalAcceptance = $method
        break
    }
}

$weddingEventMethod = $utility.Methods | Where-Object { $_.Name -eq "getWeddingEvent" } | Select-Object -First 1
$weddingOperands = Get-MethodOperandText -Method $weddingEventMethod
$gameXmlText = Get-Content -Raw -LiteralPath $gameXml
$smapiXmlText = Get-Content -Raw -LiteralPath $smapiXml

$checks = [ordered]@{
    farmerTeamFriendshipData = Has-Field -Type $farmerTeam -Name "friendshipData"
    farmerTeamProposals = Has-Field -Type $farmerTeam -Name "proposals"
    farmerTeamGetSpouse = Has-Method -Type $farmerTeam -Name "GetSpouse"
    farmerTeamIsMarried = Has-Method -Type $farmerTeam -Name "IsMarried"
    farmerTeamSendProposal = Has-Method -Type $farmerTeam -Name "SendProposal"
    proposalTypeMarriage = $null -ne ($proposalType.Fields | Where-Object { $_.Name -eq "Marriage" } | Select-Object -First 1)
    friendshipWeddingDate = Has-Field -Type $friendship -Name "weddingDate"
    friendshipStatusEngaged = $statusValues["Engaged"] -eq 2
    friendshipStatusMarried = $statusValues["Married"] -eq 3
    acceptanceWritesWeddingState = $null -ne $proposalAcceptance
    weddingEventReadsPlayerSpouse = (Contains-Operand -Operands $weddingOperands -Pattern "FarmerTeam::GetSpouse") -and (Contains-Operand -Operands $weddingOperands -Pattern "Game1::GetPlayer")
    playerRelationshipQueryDocumented = $gameXmlText.Contains("PLAYER_PLAYER_RELATIONSHIP") -and $gameXmlText.Contains("'Engaged' or 'Married'")
    playerWeddingDocumented = $gameXmlText.Contains("A wedding between a player and a player/NPC")
    smapiLifecycleEventsDocumented = $smapiXmlText.Contains("IGameLoopEvents.SaveLoaded") -and $smapiXmlText.Contains("IMultiplayerEvents.PeerConnected") -and $smapiXmlText.Contains("IMultiplayerEvents.PeerDisconnected")
}

$failedChecks = @($checks.GetEnumerator() | Where-Object { $_.Value -ne $true } | ForEach-Object { $_.Key })
$gameItem = Get-Item -LiteralPath $gameDll
$smapiItem = Get-Item -LiteralPath $smapiDll
$result = [ordered]@{
    ok = $failedChecks.Count -eq 0
    gamePath = $resolvedGamePath
    versions = [ordered]@{
        stardew = $gameItem.VersionInfo.FileVersion
        smapi = $smapiItem.VersionInfo.FileVersion
    }
    hashes = [ordered]@{
        stardewSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $gameDll).Hash
        smapiSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $smapiDll).Hash
    }
    checks = $checks
    failedChecks = $failedChecks
    facts = [ordered]@{
        nativePlayerMarriageModel = $failedChecks.Count -eq 0
        offlineSpousePresenceVerified = $false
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

