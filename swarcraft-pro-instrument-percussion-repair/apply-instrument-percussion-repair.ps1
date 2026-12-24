param(
    [Parameter(Mandatory = $true)]
    [string]$ProjectRoot
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$ProjectRoot = (Resolve-Path -LiteralPath $ProjectRoot).Path
$PatchRoot = Join-Path $PSScriptRoot 'patch'
$BackupRoot = Join-Path $ProjectRoot ('.swarcraft-instrument-percussion-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))

$Files = @(
    'backend\swarcraft\services\audio.py',
    'backend\swarcraft\services\music.py',
    'backend\swarcraft\services\taal.py',
    'backend\swarcraft\core\schemas.py',
    'backend\swarcraft\api\routes.py',
    'backend\swarcraft\worker\tasks.py',
    'backend\swarcraft\data\instruments.json',
    'backend\tests\test_three_requested_fixes.py',
    'backend\tests\test_music_engine.py',
    'frontend\src\components\studio-workspace.tsx',
    'frontend\src\lib\api.ts',
    'frontend\src\lib\types.ts',
    'frontend\src\app\globals.css',
    'soundfonts\instruments.json',
    'soundfonts\TABLA-SOUNDFONT-ATTRIBUTION.md'
)

foreach ($relative in $Files) {
    $source = Join-Path $PatchRoot $relative
    $destination = Join-Path $ProjectRoot $relative
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
        throw "Patch file is missing: $source"
    }
    if (-not (Test-Path -LiteralPath (Split-Path -Parent $destination) -PathType Container)) {
        throw "Expected project folder is missing: $(Split-Path -Parent $destination)"
    }
}

# Download and validate the actual tabla sample bank before touching source files.
$SoundfontDirectory = Join-Path $ProjectRoot 'soundfonts'
$TablaTarget = Join-Path $SoundfontDirectory 'Tabla.sf2'
$LicenseTarget = Join-Path $SoundfontDirectory 'Tabla-SOUNDFONT-LICENSE.txt'
$TablaUrl = 'https://raw.githubusercontent.com/ology/Music-Percussion-Tabla/main/share/Tabla.sf2'
$LicenseUrl = 'https://raw.githubusercontent.com/ology/Music-Percussion-Tabla/main/LICENSE'
$TablaTemp = Join-Path $env:TEMP ('swarcraft-tabla-' + [guid]::NewGuid().ToString('N') + '.sf2')
$LicenseTemp = Join-Path $env:TEMP ('swarcraft-tabla-license-' + [guid]::NewGuid().ToString('N') + '.txt')

function Test-TablaSoundfont([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    $stream = [System.IO.File]::OpenRead($Path)
    try {
        if ($stream.Length -lt 2MB) { return $false }
        $header = New-Object byte[] 12
        if ($stream.Read($header, 0, 12) -ne 12) { return $false }
        $riff = [System.Text.Encoding]::ASCII.GetString($header, 0, 4)
        $form = [System.Text.Encoding]::ASCII.GetString($header, 8, 4)
        return ($riff -eq 'RIFF' -and $form -eq 'sfbk')
    }
    finally { $stream.Dispose() }
}

try {
    if (-not (Test-TablaSoundfont $TablaTarget)) {
        Write-Host 'Downloading the dedicated Tabla.sf2 sample bank...' -ForegroundColor Cyan
        Invoke-WebRequest -UseBasicParsing -Uri $TablaUrl -OutFile $TablaTemp -TimeoutSec 90
        if (-not (Test-TablaSoundfont $TablaTemp)) {
            throw 'The downloaded Tabla.sf2 did not pass its RIFF/SFBK integrity check.'
        }
    }

    if (-not (Test-Path -LiteralPath $LicenseTarget -PathType Leaf)) {
        Write-Host 'Downloading the upstream Artistic License 2.0 text...' -ForegroundColor Cyan
        Invoke-WebRequest -UseBasicParsing -Uri $LicenseUrl -OutFile $LicenseTemp -TimeoutSec 30
        if ((Get-Item -LiteralPath $LicenseTemp).Length -lt 500) {
            throw 'The upstream SoundFont license file appears incomplete.'
        }
    }

    # Back up only files that already exist. New files (for example the
    # SoundFont attribution note and newly-added tests) are tracked separately
    # so rollback can remove them if a later copy fails.
    $ExistingSourceFiles = @()
    $NewSourceFiles = @()
    $ExistingAssets = @()
    $NewAssets = @()

    New-Item -ItemType Directory -Force -Path $BackupRoot | Out-Null
    foreach ($relative in $Files) {
        $destination = Join-Path $ProjectRoot $relative
        if (Test-Path -LiteralPath $destination -PathType Leaf) {
            $backup = Join-Path $BackupRoot $relative
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $backup) | Out-Null
            Copy-Item -LiteralPath $destination -Destination $backup -Force
            $ExistingSourceFiles += $relative
        }
        else {
            $NewSourceFiles += $relative
        }
    }

    foreach ($asset in @($TablaTarget, $LicenseTarget)) {
        $relative = 'soundfonts\' + [System.IO.Path]::GetFileName($asset)
        if (Test-Path -LiteralPath $asset -PathType Leaf) {
            $backup = Join-Path $BackupRoot $relative
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $backup) | Out-Null
            Copy-Item -LiteralPath $asset -Destination $backup -Force
            $ExistingAssets += $asset
        }
        else {
            $NewAssets += $asset
        }
    }

    try {
        foreach ($relative in $Files) {
            $source = Join-Path $PatchRoot $relative
            $destination = Join-Path $ProjectRoot $relative
            $destinationDirectory = Split-Path -Parent $destination
            if (-not (Test-Path -LiteralPath $destinationDirectory -PathType Container)) {
                New-Item -ItemType Directory -Force -Path $destinationDirectory | Out-Null
            }
            Copy-Item -LiteralPath $source -Destination $destination -Force
        }
        if (-not (Test-TablaSoundfont $TablaTarget)) {
            Move-Item -LiteralPath $TablaTemp -Destination $TablaTarget -Force
        }
        if (-not (Test-Path -LiteralPath $LicenseTarget -PathType Leaf)) {
            Move-Item -LiteralPath $LicenseTemp -Destination $LicenseTarget -Force
        }
    }
    catch {
        Write-Warning 'Patch application failed. Restoring the source-file backup.'

        foreach ($relative in $ExistingSourceFiles) {
            $backup = Join-Path $BackupRoot $relative
            $destination = Join-Path $ProjectRoot $relative
            if (Test-Path -LiteralPath $backup -PathType Leaf) {
                Copy-Item -LiteralPath $backup -Destination $destination -Force
            }
        }
        foreach ($relative in $NewSourceFiles) {
            $destination = Join-Path $ProjectRoot $relative
            if (Test-Path -LiteralPath $destination -PathType Leaf) {
                Remove-Item -LiteralPath $destination -Force
            }
        }

        foreach ($asset in $ExistingAssets) {
            $relative = 'soundfonts\' + [System.IO.Path]::GetFileName($asset)
            $backup = Join-Path $BackupRoot $relative
            if (Test-Path -LiteralPath $backup -PathType Leaf) {
                Copy-Item -LiteralPath $backup -Destination $asset -Force
            }
        }
        foreach ($asset in $NewAssets) {
            if (Test-Path -LiteralPath $asset -PathType Leaf) {
                Remove-Item -LiteralPath $asset -Force
            }
        }
        throw
    }

    $sf2Hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $TablaTarget).Hash
    Write-Host ''
    Write-Host 'SwarCraft Pro instrument + percussion repair applied.' -ForegroundColor Green
    Write-Host "Backup: $BackupRoot"
    Write-Host "Tabla SoundFont: $TablaTarget"
    Write-Host "Tabla.sf2 SHA256: $sf2Hash"
    Write-Host 'Updated source files:'
    $Files | ForEach-Object { Write-Host "  $_" }
    Write-Host ''
    Write-Host 'Next: rebuild backend/worker, restart the app, then run the focused tests.' -ForegroundColor Cyan
}
finally {
    if (Test-Path -LiteralPath $TablaTemp) { Remove-Item -LiteralPath $TablaTemp -Force }
    if (Test-Path -LiteralPath $LicenseTemp) { Remove-Item -LiteralPath $LicenseTemp -Force }
}
