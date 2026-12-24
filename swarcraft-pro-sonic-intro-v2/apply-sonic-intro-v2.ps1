param(
    [Parameter(Mandatory = $true)]
    [string]$ProjectRoot
)

$ErrorActionPreference = 'Stop'
$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$patchRoot = Join-Path $scriptRoot 'patch'
$projectPath = (Resolve-Path -LiteralPath $ProjectRoot).Path

$relativeFiles = @(
    'frontend\src\components\swarcraft-brand.tsx',
    'frontend\src\app\globals.css',
    'frontend\src\components\studio-workspace.tsx',
    'frontend\public\swarcraft-sonic-logo.wav'
)

$brandPath = Join-Path $projectPath 'frontend\src\components\swarcraft-brand.tsx'
$cssPath = Join-Path $projectPath 'frontend\src\app\globals.css'
$audioPath = Join-Path $projectPath 'frontend\public\swarcraft-sonic-logo.wav'
$workspacePath = Join-Path $projectPath 'frontend\src\components\studio-workspace.tsx'
$cssPatchPath = Join-Path $patchRoot 'sonic-intro-v2.css'

foreach ($required in @($brandPath, $cssPath, $audioPath, $workspacePath, $cssPatchPath)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
        throw "Required file not found: $required. No project files were changed. Install the original SwarCraft sonic intro patch first."
    }
}

$brandText = [System.IO.File]::ReadAllText($brandPath)
$cssText = [System.IO.File]::ReadAllText($cssPath)
$workspaceText = [System.IO.File]::ReadAllText($workspacePath)
$cssPatch = [System.IO.File]::ReadAllText($cssPatchPath)

if (-not $brandText.Contains('SwarCraftIntro') -or (-not $brandText.Contains('PLAY INTRO WITH SOUND') -and -not $brandText.Contains('CLICK TO ENTER'))) {
    throw 'The original sonic intro component was not found. No project files were changed.'
}
if (-not $workspaceText.Contains('SwarCraftIntro') -or -not $workspaceText.Contains('SwarCraftMark') -or (-not $workspaceText.Contains('swarcraft-sonic-intro-seen') -and -not $workspaceText.Contains('swarcraft-sonic-intro-v2-seen'))) {
    throw 'The studio workspace does not contain the expected sonic intro integration. No project files were changed.'
}
if (-not $cssText.Contains('.sw-sonic-intro')) {
    throw 'The original sonic intro CSS was not found. No project files were changed.'
}
if (-not $cssPatch.Contains('SWARCRAFT SONIC INTRO V2 START') -or -not $cssPatch.Contains('SWARCRAFT SONIC INTRO V2 END')) {
    throw 'The v2 CSS patch markers are invalid. No project files were changed.'
}

$brandSource = Join-Path $patchRoot 'frontend\src\components\swarcraft-brand.tsx'
$audioSource = Join-Path $patchRoot 'frontend\public\swarcraft-sonic-logo.wav'
foreach ($source in @($brandSource, $audioSource)) {
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
        throw "Patch asset missing: $source. No project files were changed."
    }
}

# Validate the WAV metadata before creating a backup.
$audioBytes = [System.IO.File]::ReadAllBytes($audioSource)
if ($audioBytes.Length -lt 44 -or [System.Text.Encoding]::ASCII.GetString($audioBytes, 0, 4) -ne 'RIFF' -or [System.Text.Encoding]::ASCII.GetString($audioBytes, 8, 4) -ne 'WAVE') {
    throw 'The replacement sonic logo is not a valid WAV file. No project files were changed.'
}

$startMarker = '/* SWARCRAFT SONIC INTRO V2 START */'
$endMarker = '/* SWARCRAFT SONIC INTRO V2 END */'
$hasStart = $cssText.Contains($startMarker)
$hasEnd = $cssText.Contains($endMarker)
if ($hasStart -xor $hasEnd) {
    throw 'A partial v2 CSS block was found. No project files were changed; restore globals.css from your latest backup first.'
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupRoot = Join-Path $projectPath ('.swarcraft-sonic-intro-v2-backup-' + $stamp)
New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
$backedUp = New-Object System.Collections.Generic.List[string]
$copied = New-Object System.Collections.Generic.List[string]

try {
    foreach ($relative in $relativeFiles) {
        $destination = Join-Path $projectPath $relative
        $backupPath = Join-Path $backupRoot $relative
        $backupDirectory = Split-Path -Parent $backupPath
        New-Item -ItemType Directory -Path $backupDirectory -Force | Out-Null
        Copy-Item -LiteralPath $destination -Destination $backupPath -Force
        $backedUp.Add($relative)
    }

    Copy-Item -LiteralPath $brandSource -Destination $brandPath -Force
    $copied.Add('frontend\src\components\swarcraft-brand.tsx')

    Copy-Item -LiteralPath $audioSource -Destination $audioPath -Force
    $copied.Add('frontend\public\swarcraft-sonic-logo.wav')

    # Bump the per-tab key so the longer v2 reveal is shown once after this update.
    $workspaceText = [System.IO.File]::ReadAllText($workspacePath)
    $workspaceText = $workspaceText.Replace('swarcraft-sonic-intro-seen', 'swarcraft-sonic-intro-v2-seen')
    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    [System.IO.File]::WriteAllText($workspacePath, $workspaceText, $utf8NoBom)
    $copied.Add('frontend\src\components\studio-workspace.tsx')

    # Replace a prior v2 block if re-running, then append exactly one copy.
    if ($hasStart -and $hasEnd) {
        $pattern = '(?s)\s*/\* SWARCRAFT SONIC INTRO V2 START \*/.*?/\* SWARCRAFT SONIC INTRO V2 END \*/'
        $cssText = [System.Text.RegularExpressions.Regex]::Replace($cssText, $pattern, '')
    }
    $cssText = $cssText.TrimEnd() + [Environment]::NewLine + [Environment]::NewLine + $cssPatch.Trim() + [Environment]::NewLine
    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    [System.IO.File]::WriteAllText($cssPath, $cssText, $utf8NoBom)
    $copied.Add('frontend\src\app\globals.css')

    $installedBrand = [System.IO.File]::ReadAllText($brandPath)
    $installedCss = [System.IO.File]::ReadAllText($cssPath)
    $installedWorkspace = [System.IO.File]::ReadAllText($workspacePath)
    if (-not $installedBrand.Contains('CLICK TO ENTER') -or
        -not $installedBrand.Contains('beginVisualIntro') -or
        -not $installedWorkspace.Contains('swarcraft-sonic-intro-v2-seen') -or
        -not $installedCss.Contains($startMarker) -or
        -not $installedCss.Contains($endMarker)) {
        throw 'Post-install validation failed.'
    }

    Write-Host ''
    Write-Host 'SwarCraft Sonic Intro v2 installed successfully.' -ForegroundColor Green
    Write-Host "Backup: $backupRoot"
    Write-Host 'Updated files:'
    foreach ($relative in $relativeFiles) { Write-Host "  $relative" }
    Write-Host 'Intro: automatic unmuted playback attempt; click-to-enter fallback when blocked.'
    Write-Host 'Animation: 10.2 seconds with longer, visible ribbon convergence.'
    Write-Host 'Logo artwork is unchanged.'
    Write-Host 'Workspace change: only the per-tab intro version key was updated.'
    Write-Host 'No audio engine, backend, worker, database, or vocal-processing source was changed.'
    Write-Host 'Next: hard-refresh the browser. No Docker image rebuild is required for the development compose setup.'
}
catch {
    Write-Warning 'Installation failed. Restoring backed-up files.'
    foreach ($relative in $backedUp) {
        $backupPath = Join-Path $backupRoot $relative
        $destination = Join-Path $projectPath $relative
        if (Test-Path -LiteralPath $backupPath -PathType Leaf) {
            Copy-Item -LiteralPath $backupPath -Destination $destination -Force
        }
    }
    throw "Install rolled back. Original files restored. Details: $($_.Exception.Message)"
}
