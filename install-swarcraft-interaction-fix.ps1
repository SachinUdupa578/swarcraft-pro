[CmdletBinding()]
param([switch]$NoBrowserOpen)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$patchRoot = Join-Path $projectRoot 'patches'
$targets = @(
    'frontend/src/components/studio-workspace.tsx',
    'frontend/src/app/globals.css'
)
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupRoot = Join-Path $projectRoot ".swarcraft-interaction-backup-$stamp"
$backupMade = $false
$patchApplied = $false

function Invoke-Compose {
    param([string]$Description, [string[]]$Arguments)
    Write-Host "`n== $Description ==" -ForegroundColor Cyan
    & docker compose @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Description failed (exit code $LASTEXITCODE)." }
}

try {
    Set-Location $projectRoot
    if (-not (Test-Path (Join-Path $projectRoot 'docker-compose.yml'))) {
        throw 'docker-compose.yml was not found. Extract this update beside docker-compose.yml.'
    }
    foreach ($relative in $targets) {
        if (-not (Test-Path (Join-Path $patchRoot $relative))) { throw "Patch file missing: patches/$relative" }
        if (-not (Test-Path (Join-Path $projectRoot $relative))) { throw "Existing application file missing: $relative" }
    }

    Write-Host 'Checking Docker Desktop...' -ForegroundColor Cyan
    & docker info --format '{{.OSType}}' | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Docker Desktop is not running.' }

    # This is a frontend-only interaction fix. It does not restart the worker,
    # rebuild images, touch SQLite, or modify generated audio assets.
    New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
    foreach ($relative in $targets) {
        $source = Join-Path $projectRoot $relative
        $backup = Join-Path $backupRoot $relative
        New-Item -ItemType Directory -Path (Split-Path -Parent $backup) -Force | Out-Null
        Copy-Item -LiteralPath $source -Destination $backup -Force
    }
    $backupMade = $true
    Write-Host "Backed up 2 frontend files to: $backupRoot" -ForegroundColor Green

    Write-Host "`n== Apply click-selection and instrument-slot fix ==" -ForegroundColor Cyan
    foreach ($relative in $targets) {
        $source = Join-Path $patchRoot $relative
        $destination = Join-Path $projectRoot $relative
        Copy-Item -LiteralPath $source -Destination $destination -Force
    }
    $patchApplied = $true

    Write-Host "`n== Type-check frontend in Docker ==" -ForegroundColor Cyan
    & docker compose exec -T frontend npm run typecheck
    if ($LASTEXITCODE -ne 0) { throw "Frontend TypeScript typecheck failed (exit code $LASTEXITCODE)." }

    Invoke-Compose -Description 'Restart updated frontend' -Arguments @('restart', 'frontend')

    Write-Host "`n== Verify frontend HTTP response ==" -ForegroundColor Cyan
    $deadline = (Get-Date).AddSeconds(90)
    $healthy = $false
    while ((Get-Date) -lt $deadline) {
        try {
            $response = Invoke-WebRequest -Uri 'http://localhost:3000' -UseBasicParsing -TimeoutSec 8
            if ($response.StatusCode -eq 200) { $healthy = $true; break }
        } catch { Start-Sleep -Seconds 3 }
    }
    if (-not $healthy) { throw 'Frontend did not return HTTP 200 after restart.' }

    Write-Host "`n==================================================" -ForegroundColor Green
    Write-Host 'SWARCRAFT INTERACTION FIX INSTALLED' -ForegroundColor Green
    Write-Host 'Clip selection: click selects; drag moves only after pointer movement.' -ForegroundColor Green
    Write-Host 'Instrument slots: selected melody instrument has a dedicated Add Slot button.' -ForegroundColor Green
    Write-Host 'Frontend TypeScript: PASS | HTTP: 200' -ForegroundColor Green
    Write-Host "Backup: $backupRoot" -ForegroundColor Cyan
    Write-Host 'No backend, worker, database, projects, stems, or Docker volumes were changed.' -ForegroundColor Green

    if (-not $NoBrowserOpen) { Start-Process 'http://localhost:3000' }
}
catch {
    Write-Host "`nINSTALLATION FAILED: $($_.Exception.Message)" -ForegroundColor Red
    if ($backupMade -and $patchApplied) {
        Write-Host 'Restoring previous frontend files...' -ForegroundColor Yellow
        foreach ($relative in $targets) {
            $saved = Join-Path $backupRoot $relative
            $destination = Join-Path $projectRoot $relative
            if (Test-Path $saved) { Copy-Item -LiteralPath $saved -Destination $destination -Force }
        }
        try { Invoke-Compose -Description 'Restart restored frontend' -Arguments @('restart', 'frontend') }
        catch { Write-Host "Rollback restart failed: $($_.Exception.Message)" -ForegroundColor Red }
        Write-Host "Previous frontend files restored. Backup: $backupRoot" -ForegroundColor Yellow
    }
    exit 1
}
