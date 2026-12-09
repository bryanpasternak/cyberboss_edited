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
    param([System.Collections.IEnumerable]$Types, [string]$FullName)
    return $Types | Where-Object { $_.FullName -eq $FullName } | Select-Object -First 1
}

function Get-MethodByName {
    param($Type, [string]$Name, [int]$ParameterCount = -1)
    return $Type.Methods | Where-Object {
        $_.Name -eq $Name -and ($ParameterCount -lt 0 -or $_.Parameters.Count -eq $ParameterCount)
    } | Select-Object -First 1
}

function Get-MethodOperandText {
    param($Method)
    if ($null -eq $Method -or -not $Method.HasBody) { return @() }
    return @($Method.Body.Instructions | ForEach-Object {
        if ($null -eq $_.Operand) { "" } else { $_.Operand.ToString() }
    })
}

function Contains-Operand {
    param([string[]]$Operands, [string]$Pattern)
    return $null -ne ($Operands | Where-Object { $_ -match $Pattern } | Select-Object -First 1)
}

function Contains-OpCode {
    param($Method, [string]$OpCode)
    if ($null -eq $Method -or -not $Method.HasBody) { return $false }
    return $null -ne ($Method.Body.Instructions | Where-Object { $_.OpCode.ToString() -eq $OpCode } | Select-Object -First 1)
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
$farmHouse = Get-TypeByName -Types $allTypes -FullName "StardewValley.Locations.FarmHouse"
$farmer = Get-TypeByName -Types $allTypes -FullName "StardewValley.Farmer"
$game1 = Get-TypeByName -Types $allTypes -FullName "StardewValley.Game1"
$offlineEnumerator = Get-TypeByName -Types $allTypes -FullName "StardewValley.Game1/<getOfflineFarmhands>d__914"

$hasNpcSpouse = Get-MethodByName -Type $farmHouse -Name "HasNpcSpouseOrRoommate" -ParameterCount 0
$showSpouseRoom = Get-MethodByName -Type $farmHouse -Name "showSpouseRoom"
$loadSpouseRoom = Get-MethodByName -Type $farmHouse -Name "loadSpouseRoom"
$getSpouseBed = Get-MethodByName -Type $farmHouse -Name "GetSpouseBed"
$getFarmerMaybeOffline = Get-MethodByName -Type $game1 -Name "getFarmerMaybeOffline"
$getPlayer = Get-MethodByName -Type $game1 -Name "GetPlayer" -ParameterCount 2
$offlineMoveNext = Get-MethodByName -Type $offlineEnumerator -Name "MoveNext"
$isMarriedOrRoommates = Get-MethodByName -Type $farmer -Name "isMarriedOrRoommates"
$getSpouseFriendship = Get-MethodByName -Type $farmer -Name "GetSpouseFriendship"

$hasNpcOperands = Get-MethodOperandText -Method $hasNpcSpouse
$showRoomOperands = Get-MethodOperandText -Method $showSpouseRoom
$loadRoomOperands = Get-MethodOperandText -Method $loadSpouseRoom
$spouseBedOperands = Get-MethodOperandText -Method $getSpouseBed
$maybeOfflineOperands = Get-MethodOperandText -Method $getFarmerMaybeOffline
$getPlayerOperands = Get-MethodOperandText -Method $getPlayer
$offlineOperands = Get-MethodOperandText -Method $offlineMoveNext
$marriageOperands = Get-MethodOperandText -Method $isMarriedOrRoommates
$friendshipOperands = Get-MethodOperandText -Method $getSpouseFriendship

$checks = [ordered]@{
    playerMarriageUsesTeamRelationship = (Contains-Operand -Operands $marriageOperands -Pattern "FarmerTeam::IsMarried") -and (Contains-Operand -Operands $friendshipOperands -Pattern "FarmerTeam::GetSpouse")
    npcSpouseGateRequiresNamedSpouse = (Contains-Operand -Operands $hasNpcOperands -Pattern "Farmer::get_spouse") -and (Contains-Operand -Operands $hasNpcOperands -Pattern "Farmer::isMarriedOrRoommates")
    spouseRoomUsesNpcGate = Contains-Operand -Operands $showRoomOperands -Pattern "FarmHouse::HasNpcSpouseOrRoommate"
    spouseRoomUsesNpcCharacterData = (Contains-Operand -Operands $showRoomOperands -Pattern "NPC::TryGetData") -and (Contains-Operand -Operands $showRoomOperands -Pattern "CharacterData::SpouseRoom")
    spouseRoomLoaderUsesNpcCharacterData = (Contains-Operand -Operands $loadRoomOperands -Pattern "NPC::TryGetData") -and (Contains-Operand -Operands $loadRoomOperands -Pattern "CharacterData::SpouseRoom")
    spouseBedUsesNpcSpouseLookup = Contains-Operand -Operands $spouseBedOperands -Pattern "Farmer::getSpouse\(\)"
    spouseRoomDoesNotReadPlayerTeamSpouse = (-not (Contains-Operand -Operands $showRoomOperands -Pattern "FarmerTeam::GetSpouse")) -and (-not (Contains-Operand -Operands $loadRoomOperands -Pattern "FarmerTeam::GetSpouse"))
    spouseRoomDoesNotResolveOfflineFarmer = (-not (Contains-Operand -Operands $showRoomOperands -Pattern "getFarmerMaybeOffline")) -and (-not (Contains-Operand -Operands $loadRoomOperands -Pattern "getFarmerMaybeOffline"))
    maybeOfflineCallsGetPlayerWithFalse = (Contains-Operand -Operands $maybeOfflineOperands -Pattern "Game1::GetPlayer") -and (Contains-OpCode -Method $getFarmerMaybeOffline -OpCode "ldc.i4.0")
    getPlayerReadsFarmhandData = Contains-Operand -Operands $getPlayerOperands -Pattern "NetWorldState::farmhandData"
    offlineEnumeratorReadsFarmhandData = Contains-Operand -Operands $offlineOperands -Pattern "NetWorldState::farmhandData"
    offlineEnumeratorFiltersInactiveFarmers = Contains-Operand -Operands $offlineOperands -Pattern "Farmer::isActive"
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
        nativePlayerMarriageRelationshipModel = $checks.playerMarriageUsesTeamRelationship
        offlineFarmhandDataResolvable = $checks.maybeOfflineCallsGetPlayerWithFalse -and $checks.getPlayerReadsFarmhandData
        spouseRoomPathUsesNpcData = $checks.spouseRoomUsesNpcCharacterData -and $checks.spouseRoomLoaderUsesNpcCharacterData
        playerSpouseRoomPathFound = -not ($checks.spouseRoomDoesNotReadPlayerTeamSpouse -and $checks.spouseRoomDoesNotResolveOfflineFarmer)
        offlineSpouseWorldPresenceVerified = $false
        realSaveTouched = $false
    }
}

$json = if ($Pretty) { $result | ConvertTo-Json -Depth 8 } else { $result | ConvertTo-Json -Depth 8 -Compress }
Write-Output $json
if (-not $result.ok) { exit 2 }
