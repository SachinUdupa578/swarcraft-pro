param(
    [Parameter(Mandatory=$false)]
    [string]$ProjectRoot = (Get-Location).Path
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path -LiteralPath $ProjectRoot).Path
$ComposePath = Join-Path $Root 'docker-compose.yml'
$CssPath = Join-Path $Root 'frontend\src\app\globals.css'
$PatchCssPath = Join-Path $PSScriptRoot 'patch\frontend\src\app\box-glow.css'
$Marker = 'SWARCRAFT-UNIVERSAL-NEON-BOX-EDGES v1'

if (-not (Test-Path -LiteralPath $ComposePath -PathType Leaf)) {
    throw "Project root not recognised: docker-compose.yml was not found in $Root"
}
if (-not (Test-Path -LiteralPath $CssPath -PathType Leaf)) {
    throw "Frontend stylesheet not found: $CssPath"
}
if (-not (Test-Path -LiteralPath $PatchCssPath -PathType Leaf)) {
    throw "Patch stylesheet not found: $PatchCssPath"
}

$CurrentCss = [System.IO.File]::ReadAllText($CssPath)
if ($CurrentCss.Contains($Marker)) {
    Write-Host 'The universal animated box-edge effect is already installed. No files changed.' -ForegroundColor Yellow
    exit 0
}

# Guard against applying this visual-only patch to an unrelated/older stylesheet.
foreach ($RequiredMarker in @('.sw-shell', '.sw-inspector-section', '.sw-tool-card', '.sw-taal-manual')) {
    if (-not $CurrentCss.Contains($RequiredMarker)) {
        throw "Unexpected globals.css version: missing $RequiredMarker. No files changed."
    }
}

$PatchCss = [System.IO.File]::ReadAllText($PatchCssPath)
if (-not $PatchCss.Contains($Marker)) {
    throw 'Patch stylesheet marker is missing. No files changed.'
}

$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$BackupRoot = Join-Path $Root ".swarcraft-box-glow-backup-$Stamp"
$BackupCss = Join-Path $BackupRoot 'frontend\src\app\globals.css'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $BackupCss) | Out-Null
Copy-Item -LiteralPath $CssPath -Destination $BackupCss -Force

$Utf8NoBom = New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false
try {
    $UpdatedCss = $CurrentCss.TrimEnd() + "`r`n`r`n" + $PatchCss.Trim() + "`r`n"
    [System.IO.File]::WriteAllText($CssPath, $UpdatedCss, $Utf8NoBom)

    $Check = [System.IO.File]::ReadAllText($CssPath)
    if (-not $Check.Contains($Marker) -or -not $Check.Contains('sw-universal-box-edge-cycle')) {
        throw 'Post-write CSS validation failed.'
    }
} catch {
    Copy-Item -LiteralPath $BackupCss -Destination $CssPath -Force
    throw "Box-glow update failed; original globals.css was restored. Details: $($_.Exception.Message)"
}

Write-Host ''
Write-Host 'SwarCraft Pro universal box-edge glow applied.' -ForegroundColor Green
Write-Host "Backup: $BackupRoot"
Write-Host 'Updated file:'
Write-Host '  frontend\src\app\globals.css'
Write-Host 'No audio, backend, database, project, vocal-processing, or instrument files were changed.'
Write-Host 'Next: start Docker Desktop and run: docker compose up -d frontend'
