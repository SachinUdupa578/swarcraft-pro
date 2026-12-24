param(
    [Parameter(Mandatory = $true)]
    [string]$ProjectRoot
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $ProjectRoot -PathType Container)) {
    throw "Project folder not found: $ProjectRoot"
}
$resolvedRoot = (Resolve-Path -LiteralPath $ProjectRoot).Path
if (-not (Test-Path -LiteralPath (Join-Path $resolvedRoot 'docker-compose.yml'))) {
    throw "This does not look like the SwarCraft project root. docker-compose.yml was not found in $resolvedRoot"
}

$patchRoot = Join-Path $PSScriptRoot 'patch'
if (-not (Test-Path -LiteralPath $patchRoot -PathType Container)) {
    throw "Patch folder is missing: $patchRoot"
}

$patchFiles = @(Get-ChildItem -LiteralPath $patchRoot -File -Recurse)
if ($patchFiles.Count -ne 7) {
    throw "Expected 7 patch files, found $($patchFiles.Count). The ZIP may be incomplete."
}

# Validate every destination before touching the project.
$operations = @()
foreach ($sourceFile in $patchFiles) {
    $relativePath = $sourceFile.FullName.Substring($patchRoot.Length).TrimStart([char[]]@('\', '/'))
    $destination = Join-Path $resolvedRoot $relativePath
    $operations += [pscustomobject]@{
        Source = $sourceFile.FullName
        Destination = $destination
        Relative = $relativePath
        ExistedBeforePatch = (Test-Path -LiteralPath $destination -PathType Leaf)
    }
}

$newTestPath = 'backend\tests\test_three_requested_fixes.py'
foreach ($operation in $operations) {
    if ($operation.Relative -ne $newTestPath -and -not $operation.ExistedBeforePatch) {
        throw "Expected existing source file is missing: $($operation.Relative). No project files were changed."
    }
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupRoot = Join-Path $resolvedRoot ".swarcraft-three-fixes-backup-$stamp"
New-Item -ItemType Directory -Force -Path $backupRoot | Out-Null

# Back up all existing targets before copying any updated source.
foreach ($operation in $operations) {
    if (Test-Path -LiteralPath $operation.Destination -PathType Leaf) {
        $backupPath = Join-Path $backupRoot $operation.Relative
        $backupParent = Split-Path -Parent $backupPath
        New-Item -ItemType Directory -Force -Path $backupParent | Out-Null
        Copy-Item -LiteralPath $operation.Destination -Destination $backupPath -Force
    }
}

try {
    foreach ($operation in $operations) {
        $destinationParent = Split-Path -Parent $operation.Destination
        New-Item -ItemType Directory -Force -Path $destinationParent | Out-Null
        Copy-Item -LiteralPath $operation.Source -Destination $operation.Destination -Force
    }
} catch {
    Write-Warning "Patch copy failed. Restoring the backed-up files from $backupRoot"
    foreach ($operation in $operations) {
        $backupPath = Join-Path $backupRoot $operation.Relative
        if (Test-Path -LiteralPath $backupPath -PathType Leaf) {
            Copy-Item -LiteralPath $backupPath -Destination $operation.Destination -Force
        } elseif (-not $operation.ExistedBeforePatch -and (Test-Path -LiteralPath $operation.Destination -PathType Leaf)) {
            Remove-Item -LiteralPath $operation.Destination -Force
        }
    }
    throw
}

Write-Host ''
Write-Host 'SwarCraft Pro three-feature patch applied.' -ForegroundColor Green
Write-Host "Backup: $backupRoot" -ForegroundColor Cyan
Write-Host 'Files updated:' -ForegroundColor Cyan
$operations | ForEach-Object { Write-Host "  $($_.Relative)" }
Write-Host ''
Write-Host 'No project database, Docker volume, uploaded recording, generated audio, or vocal-processing file outside this list was changed.' -ForegroundColor Green
Write-Host 'Next: follow README-APPLY.md to rebuild only the backend/worker and type-check the frontend.' -ForegroundColor Yellow
