param(
    [Parameter(Mandatory=$false)]
    [string]$ProjectRoot = (Get-Location).Path
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path -LiteralPath $ProjectRoot).Path
$ComposePath = Join-Path $Root 'docker-compose.yml'
$CssPath = Join-Path $Root 'frontend\src\app\globals.css'
$NewPatchPath = Join-Path $PSScriptRoot 'patch\frontend\src\app\box-glow.css'
$OldPatchPath = Join-Path $PSScriptRoot 'migration\box-glow-v1.css'
$OldMarker = 'SWARCRAFT-UNIVERSAL-NEON-BOX-EDGES v1'
$NewMarker = 'SWARCRAFT-SUBTLE-BOX-EDGES v2'

if (-not (Test-Path -LiteralPath $ComposePath -PathType Leaf)) {
    throw "Project root not recognised: docker-compose.yml was not found in $Root"
}
foreach ($path in @($CssPath, $NewPatchPath, $OldPatchPath)) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        throw "Required file not found: $path. No project files were changed."
    }
}

$CurrentCss = [System.IO.File]::ReadAllText($CssPath)
if ($CurrentCss.Contains($NewMarker)) {
    Write-Host 'The refined subtle box-edge effect is already installed. No files changed.' -ForegroundColor Yellow
    exit 0
}
if (-not $CurrentCss.Contains($OldMarker)) {
    throw 'The previous universal glow layer was not found in globals.css. No files changed. Make sure the earlier box-glow update was installed before applying this refinement.'
}

# The earlier installer appended the exact trimmed stylesheet. Normalize line
# endings before matching so Windows PowerShell 5.1 and VS Code are both safe.
$NormalizedCurrent = $CurrentCss.Replace("`r`n", "`n").Replace("`r", "`n")
$OldPatch = [System.IO.File]::ReadAllText($OldPatchPath).Trim().Replace("`r`n", "`n").Replace("`r", "`n")
$NewPatch = [System.IO.File]::ReadAllText($NewPatchPath).Trim().Replace("`r`n", "`n").Replace("`r", "`n")

$OldCount = ([regex]::Matches($NormalizedCurrent, [regex]::Escape($OldMarker))).Count
if ($OldCount -ne 1) {
    throw "Expected one previous glow layer, found $OldCount. No project files were changed."
}
if (-not $NormalizedCurrent.Contains($OldPatch)) {
    throw 'The previous glow CSS differs from the packaged version. No project files were changed to avoid removing unrelated custom CSS.'
}

$UpdatedCss = $NormalizedCurrent.Replace($OldPatch, $NewPatch)
if (-not $UpdatedCss.Contains($NewMarker) -or $UpdatedCss.Contains($OldMarker)) {
    throw 'Refined stylesheet validation failed before backup. No project files were changed.'
}

$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$BackupRoot = Join-Path $Root ".swarcraft-box-glow-refined-backup-$Stamp"
$BackupCss = Join-Path $BackupRoot 'frontend\src\app\globals.css'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $BackupCss) | Out-Null
Copy-Item -LiteralPath $CssPath -Destination $BackupCss -Force

$Utf8NoBom = New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false
try {
    [System.IO.File]::WriteAllText($CssPath, $UpdatedCss, $Utf8NoBom)
    $Check = [System.IO.File]::ReadAllText($CssPath)
    if (-not $Check.Contains($NewMarker) -or $Check.Contains($OldMarker)) {
        throw 'Post-write validation failed.'
    }
} catch {
    Copy-Item -LiteralPath $BackupCss -Destination $CssPath -Force
    throw "Refined box-edge update failed; original globals.css was restored. Details: $($_.Exception.Message)"
}

Write-Host ''
Write-Host 'SwarCraft Pro refined subtle box-edge effect applied.' -ForegroundColor Green
Write-Host "Backup: $BackupRoot"
Write-Host 'Updated file: frontend\src\app\globals.css'
Write-Host 'The previous broad glow layer was removed and replaced with a 1px low-opacity, 32-second edge cycle.'
Write-Host 'Timeline clips, waveforms, lane labels, buttons, progress bars, toasts, and text elements are not given animated borders.'
Write-Host 'No audio, backend, database, project, vocal-processing, or instrument files were changed.'
Write-Host 'Next: start Docker Desktop and run: docker compose up -d frontend'
