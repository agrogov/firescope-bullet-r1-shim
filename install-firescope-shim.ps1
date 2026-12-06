# Installs the Bullet R1 fw 668 serial driver into Firescope 1.0.3. See README.md.
#   powershell -ExecutionPolicy Bypass -File .\install-firescope-shim.ps1          install or update
#   powershell -ExecutionPolicy Bypass -File .\install-firescope-shim.ps1 -Undo    back to the original
param(
    [string]$Resources,
    [switch]$Undo,
    [switch]$Force   # skip the Firescope version check
)
$ErrorActionPreference = 'Stop'
$testedVersion = '1.0.3'

if (-not $Resources) {
    $places = "$env:LOCALAPPDATA\Programs\desktop", "$env:LOCALAPPDATA\Programs\Firescope", "$env:ProgramFiles\Firescope"
    $found = $places | Where-Object { (Test-Path "$_\Firescope.exe") -and (Test-Path "$_\resources") } | Select-Object -First 1
    if (-not $found) { throw 'Firescope not found. Pass -Resources <path to Firescope\resources>' }
    $Resources = "$found\resources"
}
if (Get-Process Firescope -ErrorAction SilentlyContinue) { throw 'Firescope is running. Close it first (not during a roast).' }

$asar = "$Resources\app.asar"
$bak = "$Resources\app.asar.bak"
$app = "$Resources\app"
$new = "$Resources\app.new"
$driver = "$PSScriptRoot\bullet-r1.driver.js"
$target = 'out-tsc\app\driver\drivers\bullet-r1.driver.js'

if ($Undo) {
    if (Test-Path $asar) { Write-Host 'app.asar is already in place. Nothing to undo.'; return }
    if (-not (Test-Path $bak)) { throw "app.asar.bak not found in $Resources. Reinstall Firescope." }
    Rename-Item $bak 'app.asar'
    Write-Host 'Done. Firescope uses its original driver again.'
    return
}

if (-not (Test-Path $driver)) { throw "bullet-r1.driver.js must be in the same folder as this script ($PSScriptRoot)" }

function Assert-Firescope([string]$folder) {
    if (-not (Test-Path "$folder\$target")) { throw "Bullet R1 driver not found in $folder. Nothing was changed." }
    $version = (Get-Content "$folder\package.json" -Raw | ConvertFrom-Json).version
    if ($version -ne $testedVersion -and -not $Force) {
        throw "This is Firescope $version, but the driver was only tested with $testedVersion. Nothing was changed. Use -Force to install anyway."
    }
}

if (Test-Path $asar) {
    # First install, or Firescope was updated: unpack next to the app, check it, then switch over.
    if (Test-Path $new) { Remove-Item $new -Recurse -Force }
    try {
        & npx.cmd --yes '@electron/asar' extract $asar $new
        if ($LASTEXITCODE -ne 0) { throw "Unpacking app.asar failed (exit code $LASTEXITCODE). Nothing was changed." }
        Assert-Firescope $new
        Copy-Item $driver "$new\$target" -Force
    } catch {
        if (Test-Path $new) { Remove-Item $new -Recurse -Force }
        throw
    }
    if (Test-Path $app) { Remove-Item $app -Recurse -Force }
    Rename-Item $new 'app'
    Move-Item $asar $bak -Force
} elseif (Test-Path $app) {
    # Already installed: only replace the driver.
    Assert-Firescope $app
    Copy-Item $driver "$app\$target" -Force
} else {
    throw "Neither app.asar nor an app folder found in $Resources"
}
Write-Host 'Done. Start Firescope and connect to the Bullet R1. To undo, run this script with -Undo.'
