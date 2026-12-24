param(
    [Parameter(Mandatory = $true)]
    [string]$ProjectRoot
)

$ErrorActionPreference = 'Stop'
$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$patchRoot = Join-Path $scriptRoot 'patch'
$projectPath = (Resolve-Path -LiteralPath $ProjectRoot).Path

$brandRelative = 'frontend\src\components\swarcraft-brand.tsx'
$audioRelative = 'frontend\public\swarcraft-sonic-logo.wav'
$brandPath = Join-Path $projectPath $brandRelative
$audioPath = Join-Path $projectPath $audioRelative
$brandSource = Join-Path $patchRoot $brandRelative
$audioSource = Join-Path $patchRoot $audioRelative

foreach ($required in @($brandPath, $audioPath, $brandSource, $audioSource)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
        throw "Required file not found: $required. No project files were changed. Install the SwarCraft Sonic Intro first."
    }
}

$brandText = [System.IO.File]::ReadAllText($brandPath)
if (-not $brandText.Contains('SwarCraftIntro') -or
    -not $brandText.Contains('INTRO_DURATION_MS') -or
    -not $brandText.Contains('const INTRO_AUDIO =')) {
    throw 'The expected sonic intro component was not found. No project files were changed.'
}

$audioBytes = [System.IO.File]::ReadAllBytes($audioSource)
if ($audioBytes.Length -lt 44 -or
    [System.Text.Encoding]::ASCII.GetString($audioBytes, 0, 4) -ne 'RIFF' -or
    [System.Text.Encoding]::ASCII.GetString($audioBytes, 8, 4) -ne 'WAVE') {
    throw 'The replacement recording is not a valid WAV file. No project files were changed.'
}

$sha = [System.Security.Cryptography.SHA256]::Create()
try {
    $hashBytes = $sha.ComputeHash($audioBytes)
    $actualHash = ([System.BitConverter]::ToString($hashBytes)).Replace('-', '').ToUpperInvariant()
}
finally {
    $sha.Dispose()
}
$expectedHash = '6F465BCC47ABF5A8E1853E168473F20FBEA47773AA3FB0EAE441C7FAE45854ED'
if ($actualHash -ne $expectedHash) {
    throw "Recording checksum mismatch. Expected $expectedHash; received $actualHash. No project files were changed."
}

$audioUrl = '/swarcraft-sonic-logo.wav?source=recording-b-20261224'
$audioLinePattern = '(?m)^\s*const INTRO_AUDIO = "[^"]+";\s*$'
if (-not [System.Text.RegularExpressions.Regex]::IsMatch($brandText, $audioLinePattern)) {
    throw 'Could not locate the intro audio URL declaration. No project files were changed.'
}
$updatedBrand = [System.Text.RegularExpressions.Regex]::Replace(
    $brandText,
    $audioLinePattern,
    ('const INTRO_AUDIO = "' + $audioUrl + '";')
)

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupRoot = Join-Path $projectPath ('.swarcraft-recorded-intro-backup-' + $stamp)
New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
$backupBrand = Join-Path $backupRoot $brandRelative
$backupAudio = Join-Path $backupRoot $audioRelative
New-Item -ItemType Directory -Path (Split-Path -Parent $backupBrand) -Force | Out-Null
New-Item -ItemType Directory -Path (Split-Path -Parent $backupAudio) -Force | Out-Null
Copy-Item -LiteralPath $brandPath -Destination $backupBrand -Force
Copy-Item -LiteralPath $audioPath -Destination $backupAudio -Force

try {
    Copy-Item -LiteralPath $audioSource -Destination $audioPath -Force
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($brandPath, $updatedBrand, $utf8NoBom)

    $installedBrand = [System.IO.File]::ReadAllText($brandPath)
    $installedAudio = [System.IO.File]::ReadAllBytes($audioPath)
    if (-not $installedBrand.Contains($audioUrl) -or
        $installedAudio.Length -ne $audioBytes.Length) {
        throw 'Post-install validation failed.'
    }

    $check = [System.Security.Cryptography.SHA256]::Create()
    try {
        $installedHashBytes = $check.ComputeHash($installedAudio)
        $installedHash = ([System.BitConverter]::ToString($installedHashBytes)).Replace('-', '').ToUpperInvariant()
    }
    finally {
        $check.Dispose()
    }
    if ($installedHash -ne $expectedHash) {
        throw 'Installed WAV checksum does not match the supplied recording.'
    }

    Write-Host ''
    Write-Host 'SwarCraft recorded Bansuri + Tabla intro installed successfully.' -ForegroundColor Green
    Write-Host "Backup: $backupRoot"
    Write-Host "Recording: $audioPath"
    Write-Host 'Source: your selected Candidate B recording, used directly without added instruments or notes.'
    Write-Host 'Duration: 10.2 seconds | 48 kHz | stereo | 24-bit PCM'
    Write-Host "SHA-256: $installedHash"
    Write-Host 'Updated files:'
    Write-Host "  $audioRelative"
    Write-Host "  $brandRelative (audio URL cache-busted only)"
    Write-Host 'Logo artwork, ribbon animation, timing, backend, audio engine, vocal editor and project data were not changed.'
    Write-Host 'Next: hard-refresh the browser with Ctrl+Shift+R. No Docker image rebuild is required for the development compose setup.'
}
catch {
    Write-Warning 'Installation failed. Restoring the original intro files.'
    Copy-Item -LiteralPath $backupAudio -Destination $audioPath -Force
    Copy-Item -LiteralPath $backupBrand -Destination $brandPath -Force
    throw "Install rolled back. Original files restored. Details: $($_.Exception.Message)"
}
