[CmdletBinding()]
param(
    [switch]$NoBrowserOpen
)

$ErrorActionPreference = 'Stop'
$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectRoot = $scriptRoot
$patchRoot = Join-Path $projectRoot 'patches'
$backupRoot = $null
$patchesApplied = $false
$overlayManifest = @()

function Invoke-Compose {
    param(
        [Parameter(Mandatory = $true)][string]$Description,
        [Parameter(Mandatory = $true)][string[]]$ComposeArguments
    )
    Write-Host "`n== $Description ==" -ForegroundColor Cyan
    & docker compose @ComposeArguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Description failed (docker compose exit code $LASTEXITCODE)."
    }
}

function Invoke-ContainerPython {
    param(
        [Parameter(Mandatory = $true)][string]$Service,
        [Parameter(Mandatory = $true)][string]$PythonCode,
        [Parameter(Mandatory = $true)][string]$Description
    )
    Write-Host "`n== $Description ==" -ForegroundColor Cyan
    $PythonCode | & docker compose exec -T $Service python -
    if ($LASTEXITCODE -ne 0) {
        throw "$Description failed (container Python exit code $LASTEXITCODE)."
    }
}

function Wait-Backend {
    param([int]$TimeoutSeconds = 120)
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $health = Invoke-RestMethod -Uri 'http://localhost:8000/api/health' -TimeoutSec 5
            if ($health.status -in @('healthy', 'degraded')) {
                Write-Host "Backend API responding: $($health.status)" -ForegroundColor Green
                return $health
            }
        } catch {
            Start-Sleep -Seconds 3
        }
    }
    throw "Backend API did not become ready within $TimeoutSeconds seconds."
}

function Rollback-CodeOverlay {
    if (-not $backupRoot -or -not $patchesApplied) { return }
    Write-Host "`nValidation failed. Restoring the previous application source from backup..." -ForegroundColor Yellow
    $codeBackup = Join-Path $backupRoot 'code'
    foreach ($entry in $overlayManifest) {
        $relative = [string]$entry.Path
        $target = Join-Path $projectRoot $relative
        if ($entry.Existed) {
            $saved = Join-Path $codeBackup $relative
            if (Test-Path -LiteralPath $saved) {
                $parent = Split-Path -Parent $target
                if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
                Copy-Item -LiteralPath $saved -Destination $target -Force
            }
        } else {
            if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Force }
        }
    }
    try {
        Invoke-Compose -Description 'Rebuild previous backend and worker source' -ComposeArguments @('build', 'backend', 'worker')
        Invoke-Compose -Description 'Restart previous backend and worker' -ComposeArguments @('up', '-d', 'backend', 'worker')
        Invoke-Compose -Description 'Restart previous frontend' -ComposeArguments @('restart', 'frontend')
        Write-Host 'Previous application code restored.' -ForegroundColor Green
    } catch {
        Write-Host "Automatic code rollback encountered an error: $($_.Exception.Message)" -ForegroundColor Red
        Write-Host "Use the saved code backup at: $codeBackup" -ForegroundColor Yellow
    }
}

try {
    Set-Location $projectRoot
    if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'docker-compose.yml'))) {
        throw 'Run this installer from the extracted project root. docker-compose.yml was not found beside the installer.'
    }
    if (-not (Test-Path -LiteralPath $patchRoot)) {
        throw 'The patches folder is missing. Extract the entire update ZIP into the project root.'
    }

    $patchFiles = @(Get-ChildItem -LiteralPath $patchRoot -File -Recurse)
    if ($patchFiles.Count -lt 20) {
        throw "The update overlay is incomplete ($($patchFiles.Count) files found). Re-extract the full ZIP."
    }

    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        throw 'Docker CLI was not found. Start Docker Desktop and try again.'
    }
    Write-Host 'Checking Docker Desktop...' -ForegroundColor Cyan
    & docker info --format '{{.OSType}}' | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Docker Desktop is not running. Start Docker Desktop before installing.' }

    Invoke-Compose -Description 'Validate Docker Compose configuration' -ComposeArguments @('config', '--quiet')
    Invoke-Compose -Description 'Start the existing SwarCraft services' -ComposeArguments @('up', '-d')
    [void](Wait-Backend -TimeoutSeconds 120)

    # Refuse to restart a worker while it is processing an unrelated live job.
    $activeJobCheck = @'
import sqlite3
from swarcraft.core.config import get_settings
settings = get_settings()
con = sqlite3.connect(str(settings.database_path))
try:
    active = con.execute("SELECT id, kind, status FROM jobs WHERE status IN ('queued','running') ORDER BY created_at").fetchall()
    if active:
        for row in active:
            print(f"ACTIVE_JOB|{row[0]}|{row[1]}|{row[2]}")
    else:
        print("NO_ACTIVE_JOBS")
finally:
    con.close()
'@
    Write-Host "`n== Check background jobs ==" -ForegroundColor Cyan
    $activeOutput = @($activeJobCheck | & docker compose exec -T backend python -)
    $activeOutput | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Could not inspect job state (exit code $LASTEXITCODE)." }
    if ($activeOutput -match 'ACTIVE_JOB\|') { throw 'A background job is still queued or running. Let it finish before installing so the worker is not interrupted.' }

    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $backupRoot = Join-Path $projectRoot ".swarcraft-remix-backup-$stamp"
    $codeBackupRoot = Join-Path $backupRoot 'code'
    $databaseBackupRoot = Join-Path $backupRoot 'database'
    New-Item -ItemType Directory -Path $codeBackupRoot -Force | Out-Null
    New-Item -ItemType Directory -Path $databaseBackupRoot -Force | Out-Null

    Write-Host "`n== Back up current source files ==" -ForegroundColor Cyan
    foreach ($file in $patchFiles) {
        $relative = $file.FullName.Substring($patchRoot.Length).TrimStart([char[]]@('\', '/'))
        $target = Join-Path $projectRoot $relative
        $existed = Test-Path -LiteralPath $target -PathType Leaf
        $overlayManifest += [pscustomobject]@{ Path = $relative; Existed = $existed }
        if ($existed) {
            $saved = Join-Path $codeBackupRoot $relative
            $savedParent = Split-Path -Parent $saved
            if (-not (Test-Path -LiteralPath $savedParent)) { New-Item -ItemType Directory -Path $savedParent -Force | Out-Null }
            Copy-Item -LiteralPath $target -Destination $saved -Force
        }
    }
    $overlayManifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $backupRoot 'overlay-manifest.json') -Encoding UTF8
    Write-Host "Saved $($overlayManifest.Count) code-file backup records." -ForegroundColor Green

    $dbBackupName = "swarcraft-before-remix-$stamp.sqlite3"
    $dbBackupCodeTemplate = @'
import sqlite3
from pathlib import Path
from swarcraft.core.config import get_settings
settings = get_settings()
source_path = Path(settings.database_path)
if not source_path.is_file():
    raise SystemExit(f"Database file not found: {source_path}")
backup_path = Path("/app/data") / "__DB_BACKUP_NAME__"
source = sqlite3.connect(str(source_path), timeout=30)
destination = sqlite3.connect(str(backup_path))
try:
    source.backup(destination)
    destination.commit()
finally:
    destination.close()
    source.close()
print(f"SQLite backup created: {backup_path}")
print(f"Backup size: {backup_path.stat().st_size} bytes")
'@
    $dbBackupCode = $dbBackupCodeTemplate.Replace('__DB_BACKUP_NAME__', $dbBackupName)
    Invoke-ContainerPython -Service 'backend' -PythonCode $dbBackupCode -Description 'Create a consistent SQLite database backup'
    & docker compose cp "backend:/app/data/$dbBackupName" (Join-Path $databaseBackupRoot $dbBackupName)
    if ($LASTEXITCODE -ne 0) { throw 'Could not copy the SQLite backup out of the backend container.' }
    if (-not (Test-Path -LiteralPath (Join-Path $databaseBackupRoot $dbBackupName))) {
        throw 'The SQLite backup copy could not be verified on the host.'
    }

    Write-Host "`n== Apply remix workstation update ==" -ForegroundColor Cyan
    $patchesApplied = $true
    foreach ($file in $patchFiles) {
        $relative = $file.FullName.Substring($patchRoot.Length).TrimStart([char[]]@('\', '/'))
        $target = Join-Path $projectRoot $relative
        $parent = Split-Path -Parent $target
        if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
        Copy-Item -LiteralPath $file.FullName -Destination $target -Force
    }
    Write-Host "Applied $($patchFiles.Count) update files." -ForegroundColor Green

    Invoke-Compose -Description 'Build repaired backend and worker images' -ComposeArguments @('build', 'backend', 'worker')
    Invoke-Compose -Description 'Restart repaired backend and worker' -ComposeArguments @('up', '-d', 'backend', 'worker')
    Invoke-Compose -Description 'Restart updated frontend' -ComposeArguments @('restart', 'frontend')

    [void](Wait-Backend -TimeoutSeconds 150)

    $backendSmoke = @'
import compileall
from swarcraft.api.main import app
from swarcraft.services.audio import separate_stems, inspect_stem_separation
# FastAPI's newer router implementation may expose lazy _IncludedRouter
# objects in app.routes. The generated OpenAPI schema is the stable public
# route registry and works across both eager and lazy router implementations.
paths = set(app.openapi().get("paths", {}))
required = {
    "/api/projects/{project_id}/stem-audit",
    "/api/assets/{asset_id}/waveform",
    "/api/ai/separate-stems",
    "/api/ai/melody-to-instrument",
}
missing = required - paths
if missing:
    raise SystemExit(f"Missing API routes: {sorted(missing)}")
if not compileall.compile_dir("/app/swarcraft", quiet=1):
    raise SystemExit("Backend compileall failed")
print("Backend compileall passed; remix, stem-audit, waveform and instrument-render routes are registered.")
'@
    Invoke-ContainerPython -Service 'backend' -PythonCode $backendSmoke -Description 'Verify backend compilation and remix API routes'

    $workerSmoke = @'
from swarcraft.services.audio import separate_stems, inspect_stem_separation
from swarcraft.worker.tasks import separate_stems_task, melody_to_instrument_task
print("Worker imports passed: separation, stem audit and phrase-to-instrument jobs.")
'@
    Invoke-ContainerPython -Service 'worker' -PythonCode $workerSmoke -Description 'Verify worker task imports'

    Write-Host "`n== Type-check frontend inside Docker ==" -ForegroundColor Cyan
    & docker compose exec -T frontend npm run typecheck
    if ($LASTEXITCODE -ne 0) { throw "Frontend TypeScript typecheck failed (exit code $LASTEXITCODE)." }

    Write-Host "`n== Check frontend HTTP response ==" -ForegroundColor Cyan
    $pageOk = $false
    $pageDeadline = (Get-Date).AddSeconds(90)
    while ((Get-Date) -lt $pageDeadline) {
        try {
            $page = Invoke-WebRequest -Uri 'http://localhost:3000' -UseBasicParsing -TimeoutSec 8
            if ($page.StatusCode -eq 200) { $pageOk = $true; break }
        } catch {
            Start-Sleep -Seconds 3
        }
    }
    if (-not $pageOk) {
        Write-Host 'Recent frontend logs:' -ForegroundColor Yellow
        & docker compose logs --tail 100 frontend
        throw 'The frontend did not return HTTP 200. The previous source will be restored automatically.'
    }

    Write-Host "`n==================================================" -ForegroundColor Green
    Write-Host 'SWARCRAFT REMIX UPDATE INSTALLED AND SMOKE-CHECKED' -ForegroundColor Green
    Write-Host 'Backend routes and worker imports: PASS' -ForegroundColor Green
    Write-Host 'Frontend TypeScript typecheck: PASS' -ForegroundColor Green
    Write-Host 'Frontend HTTP response: 200' -ForegroundColor Green
    Write-Host "Code backup: $codeBackupRoot" -ForegroundColor Cyan
    Write-Host "Database backup: $(Join-Path $databaseBackupRoot $dbBackupName)" -ForegroundColor Cyan
    Write-Host 'No projects, uploaded audio, generated stems, or Docker volumes were deleted.' -ForegroundColor Green

    if (-not $NoBrowserOpen) {
        Start-Process 'http://localhost:3000'
    }
} catch {
    Write-Host "`nINSTALLATION FAILED: $($_.Exception.Message)" -ForegroundColor Red
    if ($patchesApplied) { Rollback-CodeOverlay }
    if ($backupRoot) {
        Write-Host "Backup folder: $backupRoot" -ForegroundColor Yellow
    }
    exit 1
}
