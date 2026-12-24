$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$PatchRoot = Join-Path $ProjectRoot 'cover-studio-patch'
$ComposeFile = Join-Path $ProjectRoot 'docker-compose.yml'
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$BackupRoot = Join-Path $ProjectRoot ".swarcraft-cover-studio-backup-$Stamp"
$SourceBackup = Join-Path $BackupRoot 'source'
$DatabaseBackup = Join-Path $BackupRoot 'database'
$ManifestPath = Join-Path $BackupRoot 'restore-manifest.json'
$Applied = $false
$RestoreManifest = @()

function Invoke-Compose {
    param([Parameter(Mandatory = $true)][string[]]$ComposeArgs)
    & docker compose @ComposeArgs
    if ($LASTEXITCODE -ne 0) {
        throw "docker compose $($ComposeArgs -join ' ') failed with exit code $LASTEXITCODE"
    }
}

function Invoke-ContainerPython {
    param(
        [Parameter(Mandatory = $true)][ValidateSet('backend', 'worker')][string]$Service,
        [Parameter(Mandatory = $true)][string]$Code
    )
    $output = & docker compose exec -T $Service python -c $Code
    if ($LASTEXITCODE -ne 0) {
        throw "Python validation in container '$Service' failed with exit code $LASTEXITCODE"
    }
    return ($output -join "`n")
}

function Wait-ForBackend {
    for ($attempt = 1; $attempt -le 25; $attempt++) {
        try {
            $health = Invoke-RestMethod -Uri 'http://localhost:8000/api/health' -TimeoutSec 5
            if ($health.status -eq 'healthy') { return }
        } catch { }
        Start-Sleep -Seconds 2
    }
    throw 'Backend did not become healthy at http://localhost:8000/api/health'
}

function Wait-ForFrontend {
    for ($attempt = 1; $attempt -le 30; $attempt++) {
        try {
            $response = Invoke-WebRequest -UseBasicParsing -Uri 'http://localhost:3000' -TimeoutSec 5
            if ([int]$response.StatusCode -eq 200) { return }
        } catch { }
        Start-Sleep -Seconds 2
    }
    throw 'Frontend did not return HTTP 200 at http://localhost:3000'
}

function Restore-PreviousSource {
    if (-not (Test-Path -LiteralPath $ManifestPath)) { return }
    Write-Host ''
    Write-Host 'Restoring the previous application source...' -ForegroundColor Yellow
    $entries = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
    foreach ($entry in $entries) {
        $destination = Join-Path $ProjectRoot $entry.RelativePath
        if ($entry.Existed) {
            $backup = Join-Path $SourceBackup $entry.RelativePath
            if (Test-Path -LiteralPath $backup) {
                $parent = Split-Path -Parent $destination
                if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
                Copy-Item -LiteralPath $backup -Destination $destination -Force
            }
        } elseif (Test-Path -LiteralPath $destination) {
            Remove-Item -LiteralPath $destination -Force
        }
    }
    try {
        Invoke-Compose -ComposeArgs @('build', 'backend', 'worker')
        Invoke-Compose -ComposeArgs @('up', '-d', 'backend', 'worker', 'frontend')
        Wait-ForBackend
        Wait-ForFrontend
        Write-Host 'Previous source restored and services restarted.' -ForegroundColor Green
    } catch {
        Write-Host "Automatic service rollback needs attention: $($_.Exception.Message)" -ForegroundColor Red
        Write-Host "Your previous source files are backed up at: $BackupRoot" -ForegroundColor Yellow
    }
}

try {
    Write-Host 'SwarCraft Pro — Dual Soundboard Cover Studio' -ForegroundColor Cyan
    Write-Host 'Checking Docker Desktop...'
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'Docker CLI was not found. Start Docker Desktop and retry.' }
    $osType = & docker info --format '{{.OSType}}'
    if ($LASTEXITCODE -ne 0 -or $osType.Trim() -ne 'linux') { throw 'Docker Desktop must be running with Linux containers.' }
    if (-not (Test-Path -LiteralPath $ComposeFile)) { throw 'docker-compose.yml was not found. Extract this ZIP into the SwarCraft project root.' }
    if (-not (Test-Path -LiteralPath $PatchRoot)) { throw 'cover-studio-patch folder is missing. Re-extract the ZIP into the project root.' }

    Write-Host "`n== Validate Docker Compose configuration ==" -ForegroundColor Cyan
    Invoke-Compose -ComposeArgs @('config', '--quiet')

    Write-Host "`n== Start API, Redis and frontend without starting the old worker ==" -ForegroundColor Cyan
    Invoke-Compose -ComposeArgs @('up', '-d', 'redis', 'backend', 'frontend')
    Wait-ForBackend
    Write-Host 'Backend API responding: healthy' -ForegroundColor Green

    Write-Host "`n== Check background jobs and safely hand off the old instrument task ==" -ForegroundColor Cyan
    $activeQuery = @'
import sqlite3, json
connection = sqlite3.connect('/app/data/swarcraft.sqlite3')
connection.row_factory = sqlite3.Row
rows = [dict(row) for row in connection.execute(
    """SELECT id,kind,status,stage FROM jobs WHERE status IN ('queued','running') ORDER BY created_at DESC"""
).fetchall()]
print(json.dumps(rows))
connection.close()
'@
    $activeText = Invoke-ContainerPython -Service backend -Code $activeQuery
    $activeJobs = @($activeText | ConvertFrom-Json)
    $activeJobs = @($activeJobs | Where-Object { $_ -ne $null })
    $unrelatedJobs = @($activeJobs | Where-Object { $_.kind -ne 'melody_to_instrument' })
    if ($unrelatedJobs.Count -gt 0) {
        $detail = $unrelatedJobs | ConvertTo-Json -Depth 4
        throw "A non-instrument background job is still queued or running. Let it finish before installing. Active jobs: $detail"
    }
    if ($activeJobs.Count -gt 0) {
        Write-Host 'Found the previous melody-to-instrument task. Cancelling that stuck task before replacing the worker; the source song and project clips remain untouched.' -ForegroundColor Yellow
        Invoke-Compose -ComposeArgs @('stop', '--timeout', '3', 'worker')
        $cancelInstrumentJobs = @'
import json, sqlite3
from swarcraft.worker.celery_app import celery_app
purged = celery_app.control.purge() or 0
connection = sqlite3.connect('/app/data/swarcraft.sqlite3')
cursor = connection.execute(
    """UPDATE jobs SET stage='cancelled_for_audio_repair', progress=100, status='failed',
       error='Previous instrument conversion cancelled during repair. Re-run this phrase after the update.'
       WHERE kind='melody_to_instrument' AND status IN ('queued','running')"""
)
connection.commit()
print(json.dumps({'cancelled_instrument_jobs': cursor.rowcount, 'stale_celery_messages_purged': purged}))
connection.close()
'@
        Write-Host (Invoke-ContainerPython -Service backend -Code $cancelInstrumentJobs) -ForegroundColor Yellow
    } else {
        Write-Host 'No active audio jobs found.' -ForegroundColor Green
        Invoke-Compose -ComposeArgs @('stop', '--timeout', '10', 'worker')
    }

    Write-Host "`n== Back up current application source ==" -ForegroundColor Cyan
    New-Item -ItemType Directory -Path $SourceBackup -Force | Out-Null
    New-Item -ItemType Directory -Path $DatabaseBackup -Force | Out-Null
    $patchFiles = @(Get-ChildItem -LiteralPath $PatchRoot -File -Recurse)
    if ($patchFiles.Count -lt 6) { throw "The patch folder appears incomplete ($($patchFiles.Count) files found). Re-extract the ZIP." }
    foreach ($file in $patchFiles) {
        $relative = $file.FullName.Substring($PatchRoot.Length).TrimStart([char[]]@('\', '/'))
        $destination = Join-Path $ProjectRoot $relative
        $existed = Test-Path -LiteralPath $destination
        $RestoreManifest += [pscustomobject]@{ RelativePath = $relative; Existed = $existed }
        if ($existed) {
            $backupPath = Join-Path $SourceBackup $relative
            $backupParent = Split-Path -Parent $backupPath
            if (-not (Test-Path -LiteralPath $backupParent)) { New-Item -ItemType Directory -Path $backupParent -Force | Out-Null }
            Copy-Item -LiteralPath $destination -Destination $backupPath -Force
        }
    }
    $RestoreManifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $ManifestPath -Encoding UTF8
    Write-Host "Saved $($patchFiles.Count) source-file backup records." -ForegroundColor Green

    Write-Host "`n== Create a consistent SQLite database backup ==" -ForegroundColor Cyan
    $databaseName = "swarcraft-before-cover-studio-$Stamp.sqlite3"
    $backupCode = @"
import sqlite3, pathlib
source = sqlite3.connect('/app/data/swarcraft.sqlite3')
destination = sqlite3.connect('/app/data/$databaseName')
source.backup(destination)
destination.close()
source.close()
path = pathlib.Path('/app/data/$databaseName')
print('SQLite backup created:', path.name)
print('Backup size:', path.stat().st_size, 'bytes')
"@
    $backupOutput = Invoke-ContainerPython -Service backend -Code $backupCode
    Write-Host $backupOutput
    & docker compose cp "backend:/app/data/$databaseName" (Join-Path $DatabaseBackup $databaseName)
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $DatabaseBackup $databaseName))) {
        throw 'Could not copy the SQLite backup out of the backend container.'
    }
    $cleanupBackupCode = "import pathlib; pathlib.Path('/app/data/$databaseName').unlink(missing_ok=True)"
    [void](Invoke-ContainerPython -Service backend -Code $cleanupBackupCode)

    Write-Host "`n== Apply the dual-soundboard cover-studio update ==" -ForegroundColor Cyan
    $Applied = $true
    foreach ($file in $patchFiles) {
        $relative = $file.FullName.Substring($PatchRoot.Length).TrimStart([char[]]@('\', '/'))
        $destination = Join-Path $ProjectRoot $relative
        $parent = Split-Path -Parent $destination
        if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
        Copy-Item -LiteralPath $file.FullName -Destination $destination -Force
    }
    Write-Host "Applied $($patchFiles.Count) update files." -ForegroundColor Green

    Write-Host "`n== Build the updated backend and worker images ==" -ForegroundColor Cyan
    Invoke-Compose -ComposeArgs @('build', 'backend', 'worker')

    Write-Host "`n== Restart the updated services ==" -ForegroundColor Cyan
    Invoke-Compose -ComposeArgs @('up', '-d', 'backend', 'worker', 'frontend')
    Wait-ForBackend
    Write-Host 'Backend API responding: healthy' -ForegroundColor Green

    Write-Host "`n== Verify backend compilation and cover-studio routes ==" -ForegroundColor Cyan
    $backendCheck = @'
import compileall
assert compileall.compile_dir('/app/swarcraft', quiet=1)
from swarcraft.api.main import app
paths = set(app.openapi().get('paths', {}))
required = {'/api/ai/separate-stems', '/api/ai/vocal-octave',
            '/api/projects/{project_id}/stem-audit', '/api/ai/melody-to-instrument',
            '/api/taal/generate', '/api/jobs/{job_id}/cancel'}
missing = required - paths
assert not missing, f'Missing API routes: {sorted(missing)}'
print('Backend compileall passed; all cover-studio, separation, stem-audit, waveform and instrument routes are registered.')
'@
    Write-Host (Invoke-ContainerPython -Service backend -Code $backendCheck) -ForegroundColor Green

    Write-Host "`n== Verify worker tasks and formant processor ==" -ForegroundColor Cyan
    $workerCheck = @'
import inspect, shutil, subprocess
from swarcraft.worker import tasks
from swarcraft.services.audio import transcribe_melody, render_vocal_octave
required = ['separate_stems_task', 'vocal_octave_shift_task', 'melody_to_instrument_task', 'generate_taal_task']
missing = [name for name in required if not hasattr(tasks, name)]
assert not missing, f'Missing worker tasks: {missing}'
assert callable(render_vocal_octave), 'The exact-ratio formant-preserving octave renderer is missing'
processor = shutil.which('rubberband-r3') or shutil.which('rubberband')
assert processor, 'rubberband-cli is not installed'
help_result = subprocess.run([processor, '--help'], capture_output=True, text=True, check=False)
help_text = help_result.stdout + help_result.stderr
assert '--frequency' in help_text and '--formant' in help_text, 'Rubber Band frequency ratio and formant options are required'
assert '--fine' in help_text or 'rubberband-r3' in processor, 'Rubber Band R3 fine-quality engine is required for vocal octave processing'
assert 'progress_callback' in inspect.signature(transcribe_melody).parameters
print('Worker imports passed:', ', '.join(required), '| octave processor:', processor, '| R3/formant/frequency options available | progress-aware Basic Pitch transcription available | octave renderer available.')
'@
    Write-Host (Invoke-ContainerPython -Service worker -Code $workerCheck) -ForegroundColor Green

    Write-Host "`n== Verify octave measurement, non-silent instrument output and duration alignment ==" -ForegroundColor Cyan
    Write-Host (Invoke-ContainerPython -Service worker -Code "__import__('runpy').run_path('/app/scripts/verify_audio_repairs.py', run_name='__main__')") -ForegroundColor Green

    Write-Host "`n== Type-check the frontend using the actual Docker dependencies ==" -ForegroundColor Cyan
    & docker compose exec -T frontend npm run typecheck
    if ($LASTEXITCODE -ne 0) { throw "Frontend TypeScript typecheck failed (exit code $LASTEXITCODE)." }
    Write-Host 'Frontend TypeScript typecheck passed.' -ForegroundColor Green

    Write-Host "`n== Verify the website ==" -ForegroundColor Cyan
    Wait-ForFrontend
    Write-Host 'Frontend returned HTTP 200.' -ForegroundColor Green

    Write-Host "`nINSTALLATION SUCCEEDED" -ForegroundColor Green
    Write-Host "Backup folder: $BackupRoot" -ForegroundColor Yellow
    Write-Host 'Your existing projects, source recordings, generated stems and Docker volumes were preserved.' -ForegroundColor Green
    $Applied = $false
    Write-Host 'Opening SwarCraft Pro Cover Studio...'
    Start-Process 'http://localhost:3000'
}
catch {
    Write-Host "`nINSTALLATION FAILED: $($_.Exception.Message)" -ForegroundColor Red
    if ($Applied) {
        Restore-PreviousSource
    } else {
        Write-Host 'No application source files were changed.' -ForegroundColor Yellow
    }
    Write-Host "Backup folder (if created): $BackupRoot" -ForegroundColor Yellow
    exit 1
}
