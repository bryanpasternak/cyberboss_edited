[CmdletBinding()]
param(
    [string]$ProjectRoot = (Join-Path $PSScriptRoot '..\NagiBridge-main'),
    [string]$OutputDirectory = (Join-Path $PSScriptRoot '..\.tmp\nagibridge-local-compile'),
    [string]$GamePath = 'C:\Program Files (x86)\Steam\steamapps\common\Stardew Valley'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$resolvedProject = (Resolve-Path -LiteralPath $ProjectRoot).Path
$resolvedGame = (Resolve-Path -LiteralPath $GamePath).Path
$resolvedOutput = [IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Path $resolvedOutput -Force | Out-Null

$compilerCandidates = @(
    (Join-Path $PSScriptRoot '..\.tmp\roslyn-toolset-4.8.0\tasks\net472\csc.exe'),
    'C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\MSBuild\Current\Bin\Roslyn\csc.exe'
)
$compiler = $compilerCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $compiler) { throw 'No local Roslyn csc.exe was found' }
$compiler = (Resolve-Path -LiteralPath $compiler).Path

$cecil = Join-Path $resolvedGame 'smapi-internal\Mono.Cecil.dll'
Add-Type -Path $cecil

$referencePaths = [Collections.Generic.List[string]]::new()
$seenAssemblies = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$candidateDlls = @(
    Get-ChildItem -LiteralPath $resolvedGame -File -Filter '*.dll'
    Get-ChildItem -LiteralPath (Join-Path $resolvedGame 'smapi-internal') -File -Filter '*.dll'
)
foreach ($file in $candidateDlls) {
    try {
        $assembly = [Mono.Cecil.AssemblyDefinition]::ReadAssembly($file.FullName)
        $identity = $assembly.Name.FullName
        $assembly.Dispose()
        if ($seenAssemblies.Add($identity)) { $referencePaths.Add($file.FullName) }
    } catch {
        # Native/runtime DLLs are intentionally skipped.
    }
}

$sources = Get-ChildItem -LiteralPath $resolvedProject -Recurse -File -Filter '*.cs' |
    Where-Object {
        $_.FullName -notmatch '\\mods\\NagiCalicoBot\\' -and
        $_.FullName -notmatch '\\mods\\NagiFestivalBots\\FestivalModEntry\.cs$'
    } |
    Select-Object -ExpandProperty FullName

$globalUsings = Join-Path $resolvedOutput 'GlobalUsings.g.cs'
@'
global using System;
global using System.Collections.Generic;
global using System.IO;
global using System.Linq;
global using System.Net.Http;
global using System.Threading;
global using System.Threading.Tasks;
'@ | Set-Content -LiteralPath $globalUsings -Encoding utf8NoBOM

$outputDll = Join-Path $resolvedOutput 'NagiBridge.dll'
$responseFile = Join-Path $resolvedOutput 'compile.rsp'
$arguments = [Collections.Generic.List[string]]::new()
foreach ($argument in @(
    '/nostdlib+', '/target:library', '/optimize+', '/debug:portable',
    '/langversion:latest', '/nullable:enable', '/deterministic+', "/out:$outputDll"
)) { $arguments.Add($argument) }
foreach ($reference in $referencePaths) { $arguments.Add("/reference:$reference") }
$arguments.Add($globalUsings)
foreach ($source in $sources) { $arguments.Add($source) }
$arguments | ForEach-Object { '"' + ($_ -replace '"', '\"') + '"' } |
    Set-Content -LiteralPath $responseFile -Encoding utf8NoBOM

$compilerProcess = Start-Process -FilePath $compiler -ArgumentList "@$responseFile" -Wait -PassThru -NoNewWindow
if ($compilerProcess.ExitCode -ne 0) { exit $compilerProcess.ExitCode }

$item = Get-Item -LiteralPath $outputDll
[ordered]@{
    ok = $true
    output = $item.FullName
    bytes = $item.Length
    sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $item.FullName).Hash
    sourceCount = @($sources).Count + 1
    referenceCount = $referencePaths.Count
} | ConvertTo-Json -Compress
