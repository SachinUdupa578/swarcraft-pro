param(
    [Parameter(Mandatory = $true)]
    [string]$ProjectRoot
)

$ErrorActionPreference = 'Stop'
$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$patchRoot = Join-Path $scriptRoot 'patch'
$projectPath = (Resolve-Path -LiteralPath $ProjectRoot).Path

$relativeFiles = @(
    'frontend/src/components/swarcraft-brand.tsx',
    'frontend/src/components/studio-workspace.tsx',
    'frontend/src/app/globals.css',
    'frontend/src/app/layout.tsx',
    'frontend/public/favicon.svg',
    'frontend/public/swarcraft-sonic-logo.wav'
)

$workspacePath = Join-Path $projectPath 'frontend/src/components/studio-workspace.tsx'
$cssPath = Join-Path $projectPath 'frontend/src/app/globals.css'
$layoutPath = Join-Path $projectPath 'frontend/src/app/layout.tsx'

foreach ($required in @($workspacePath, $cssPath, $layoutPath)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
        throw "Required source file not found: $required. No project files were changed."
    }
}

$workspaceText = [System.IO.File]::ReadAllText($workspacePath)
$cssText = [System.IO.File]::ReadAllText($cssPath)
$layoutText = [System.IO.File]::ReadAllText($layoutPath)

if ($workspaceText.Contains('SwarCraftIntro') -and $workspaceText.Contains('sw-brand-mark-svg')) {
    throw 'The SwarCraft sonic intro patch appears to be already installed. No files were changed.'
}
if (-not $workspaceText.Contains('<span className="sw-brand-mark">S</span>')) {
    throw 'The source does not match the uploaded GitHub main baseline (plain S brand mark not found). No files were changed.'
}
if (-not $cssText.Contains('SWARCRAFT BLACK STUDIO UI v2 END')) {
    throw 'The current black-studio CSS baseline was not found. No files were changed.'
}
if (-not $layoutText.Contains('SwarCraft Pro')) {
    throw 'The application layout does not match the expected SwarCraft source. No files were changed.'
}

foreach ($relative in $relativeFiles) {
    $source = Join-Path $patchRoot $relative
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
        throw "Patch file missing: $source. No project files were changed."
    }
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupRoot = Join-Path $projectPath ('.swarcraft-sonic-intro-backup-' + $stamp)
New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
$backedUp = New-Object System.Collections.Generic.List[string]
$created = New-Object System.Collections.Generic.List[string]
$copied = New-Object System.Collections.Generic.List[string]

try {
    foreach ($relative in $relativeFiles) {
        $destination = Join-Path $projectPath $relative
        $destinationDirectory = Split-Path -Parent $destination
        if (-not (Test-Path -LiteralPath $destinationDirectory -PathType Container)) {
            New-Item -ItemType Directory -Path $destinationDirectory -Force | Out-Null
        }

        if (Test-Path -LiteralPath $destination -PathType Leaf) {
            $backupPath = Join-Path $backupRoot $relative
            $backupDirectory = Split-Path -Parent $backupPath
            New-Item -ItemType Directory -Path $backupDirectory -Force | Out-Null
            Copy-Item -LiteralPath $destination -Destination $backupPath -Force
            $backedUp.Add($relative)
        }
        else {
            $created.Add($relative)
        }
    }

    foreach ($relative in $relativeFiles) {
        $source = Join-Path $patchRoot $relative
        $destination = Join-Path $projectPath $relative
        $copied.Add($relative)
        Copy-Item -LiteralPath $source -Destination $destination -Force
    }

    $installedWorkspace = [System.IO.File]::ReadAllText($workspacePath)
    $installedCss = [System.IO.File]::ReadAllText($cssPath)
    if (-not $installedWorkspace.Contains('SwarCraftIntro') -or
        -not $installedWorkspace.Contains('sw-brand-mark-svg') -or
        -not $installedCss.Contains('.sw-sonic-intro')) {
        throw 'Post-install validation failed.'
    }

    Write-Host ''
    Write-Host 'SwarCraft sonic intro and music emblem installed.' -ForegroundColor Green
    Write-Host "Backup: $backupRoot"
    Write-Host 'Updated files:'
    foreach ($relative in $relativeFiles) { Write-Host "  $relative" }
    Write-Host ''
    Write-Host 'No backend, worker, database, audio-engine, project-data, or vocal-processing files were changed.'
    Write-Host 'Next: refresh the frontend. No Docker image rebuild is required for the development compose setup.'
}
catch {
    Write-Warning 'Installation failed. Rolling back copied files.'
    foreach ($relative in $copied) {
        $destination = Join-Path $projectPath $relative
        if ($created.Contains($relative)) {
            if (Test-Path -LiteralPath $destination -PathType Leaf) {
                Remove-Item -LiteralPath $destination -Force
            }
        }
        elseif ($backedUp.Contains($relative)) {
            $backupPath = Join-Path $backupRoot $relative
            if (Test-Path -LiteralPath $backupPath -PathType Leaf) {
                Copy-Item -LiteralPath $backupPath -Destination $destination -Force
            }
        }
    }
    throw "Install rolled back. Original files restored where applicable. Details: $($_.Exception.Message)"
}
