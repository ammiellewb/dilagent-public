# Run from a checked-out Dil repository with its Python environment installed.
param(
    [switch]$Approved,
    [ValidateRange(1,65535)][int]$Port = 8128
)
if ($Approved -and -not $PSBoundParameters.ContainsKey('Port')) { $Port = 8130 }
$python = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
if (-not (Test-Path -LiteralPath $python)) {
    throw 'Install the Python environment using the Windows steps in README.md.'
}
$previousMode = $env:SIX_HOURS_MODE
$previousSelection = $env:MODEL_SELECTION
Push-Location -LiteralPath $PSScriptRoot
try {
    if ($Approved) {
        $env:SIX_HOURS_MODE = 'demo'
        $env:MODEL_SELECTION = 'approved'
    } else {
        $env:SIX_HOURS_MODE = 'development'
        $env:MODEL_SELECTION = 'mock'
    }
    Write-Host "Dil ($env:MODEL_SELECTION model) at http://127.0.0.1:$Port"
    & $python -m uvicorn backend.app:app --host 127.0.0.1 --port $Port
    $serverExitCode = $LASTEXITCODE
}
finally {
    $env:SIX_HOURS_MODE = $previousMode
    $env:MODEL_SELECTION = $previousSelection
    Pop-Location
}
exit $serverExitCode
