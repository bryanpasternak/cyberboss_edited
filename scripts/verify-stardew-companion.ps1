[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$testRoot = Join-Path $repoRoot 'test'
$compileScript = Join-Path $PSScriptRoot 'compile-nagibridge-local.ps1'

$testFiles = Get-ChildItem -LiteralPath $testRoot -File -Filter 'stardew*.test.js' |
    Sort-Object Name |
    Select-Object -ExpandProperty FullName
if (@($testFiles).Count -eq 0) {
    throw 'No Stardew test files were found'
}
if (-not (Test-Path -LiteralPath $compileScript)) {
    throw "Compile script not found: $compileScript"
}

Push-Location $repoRoot
try {
    & node --test --test-reporter=dot @testFiles
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }

    $compileOutput = @(& $compileScript 2>&1)
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
    $compileJson = $compileOutput | Select-Object -Last 1
    $compileResult = $compileJson | ConvertFrom-Json
    if ($compileResult.ok -ne $true) {
        throw 'NagiBridge compile result did not report success'
    }

    [ordered]@{
        ok = $true
        testFiles = @($testFiles).Count
        compiledDll = $compileResult.output
        compiledBytes = $compileResult.bytes
        compiledSha256 = $compileResult.sha256
        sourceCount = $compileResult.sourceCount
        referenceCount = $compileResult.referenceCount
    } | ConvertTo-Json -Compress
}
finally {
    Pop-Location
}

