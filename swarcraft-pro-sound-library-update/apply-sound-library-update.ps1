param(
    [Parameter(Mandatory = $true)]
    [string]$ProjectRoot
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$ProjectRoot = (Resolve-Path -LiteralPath $ProjectRoot).Path
$PatchRoot = Join-Path $PSScriptRoot 'patch'
$SoundfontDirectory = Join-Path $ProjectRoot 'soundfonts'
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$BackupRoot = Join-Path $ProjectRoot ('.swarcraft-sound-library-backup-' + $Stamp)

if (-not (Test-Path -LiteralPath (Join-Path $ProjectRoot 'docker-compose.yml') -PathType Leaf)) {
    throw 'ProjectRoot must be the SwarCraft Pro folder containing docker-compose.yml.'
}
if (-not (Test-Path -LiteralPath $SoundfontDirectory -PathType Container)) {
    throw "Required soundfonts folder is missing: $SoundfontDirectory"
}

$Files = @(
    'backend\swarcraft\services\catalogue.py',
    'backend\swarcraft\services\music.py',
    'backend\swarcraft\data\instruments.json',
    'backend\tests\test_soundfont_library.py',
    'backend\scripts\verify_soundfont_library.py',
    'soundfonts\instruments.json'
)
foreach ($relative in $Files) {
    $source = Join-Path $PatchRoot $relative
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
        throw "Patch file is missing: $source"
    }
    $destination = Join-Path $ProjectRoot $relative
    if (-not (Test-Path -LiteralPath (Split-Path -Parent $destination) -PathType Container)) {
        throw "Expected project folder is missing: $(Split-Path -Parent $destination)"
    }
}

# GeneralUser GS v2.0.3 is pinned to an immutable upstream commit and SHA-256.
$GeneralUserUrl = 'https://raw.githubusercontent.com/HKT0131/audio-assets/main/GeneralUser-GS.sf2'
$GeneralUserLicenseUrl = 'https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/684543d5e5efaef08d02be50dcda8d552478fa60/documentation/LICENSE.txt'
$GeneralUserSha256 = '9575028C7A1F589F5770FCCC8CFF2734566AF40CD26ED836944E9A5152688CFE'
$LicenseSha256 = '7B32EFEFDF95CE38A043799F0659853DDC00FBAA14D8C50F0ACA16B9B8B405BE'
$GeneralUserTarget = Join-Path $SoundfontDirectory 'GeneralUser-GS.sf2'
$GeneralUserLicenseTarget = Join-Path $SoundfontDirectory 'GeneralUser-GS-LICENSE.txt'
$TablaTarget = Join-Path $SoundfontDirectory 'Tabla.sf2'
$GeneralUserTemp = Join-Path $env:TEMP ('swarcraft-generaluser-' + [guid]::NewGuid().ToString('N') + '.sf2')
$LicenseTemp = Join-Path $env:TEMP ('swarcraft-generaluser-license-' + [guid]::NewGuid().ToString('N') + '.txt')

function Test-Soundfont([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    $stream = [System.IO.File]::OpenRead($Path)
    try {
        if ($stream.Length -lt 1MB) { return $false }
        $header = New-Object byte[] 12
        if ($stream.Read($header, 0, 12) -ne 12) { return $false }
        $riff = [System.Text.Encoding]::ASCII.GetString($header, 0, 4)
        $form = [System.Text.Encoding]::ASCII.GetString($header, 8, 4)
        return ($riff -eq 'RIFF' -and $form -eq 'sfbk')
    }
    finally { $stream.Dispose() }
}

try {
    # The dedicated Tabla bank is from the previous successfully-applied patch.
    if (-not (Test-Soundfont $TablaTarget)) {
        throw "The previously installed dedicated Tabla.sf2 is missing or invalid: $TablaTarget. Re-apply the earlier instrument/percussion repair before this library update."
    }

    $existingGeneralUserHash = $null
    if (Test-Soundfont $GeneralUserTarget) {
        $existingGeneralUserHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $GeneralUserTarget).Hash.ToUpperInvariant()
    }
    if ($existingGeneralUserHash -ne $GeneralUserSha256) {
        Write-Host 'Downloading pinned GeneralUser GS v2.0.3 (about 32 MB)...' -ForegroundColor Cyan
        Invoke-WebRequest -UseBasicParsing -Uri $GeneralUserUrl -OutFile $GeneralUserTemp -TimeoutSec 240
        if (-not (Test-Soundfont $GeneralUserTemp)) {
            throw 'The downloaded GeneralUser GS file failed its RIFF/SFBK check.'
        }
        $downloadHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $GeneralUserTemp).Hash.ToUpperInvariant()
        if ($downloadHash -ne $GeneralUserSha256) {
            throw "GeneralUser GS SHA-256 mismatch. Expected $GeneralUserSha256; received $downloadHash. No source files were changed."
        }
    }

    $existingLicenseHash = $null
    if (Test-Path -LiteralPath $GeneralUserLicenseTarget -PathType Leaf) {
        $existingLicenseHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $GeneralUserLicenseTarget).Hash.ToUpperInvariant()
    }
    if ($existingLicenseHash -ne $LicenseSha256) {
        Write-Host 'Downloading GeneralUser GS licence...' -ForegroundColor Cyan
        Invoke-WebRequest -UseBasicParsing -Uri $GeneralUserLicenseUrl -OutFile $LicenseTemp -TimeoutSec 30
        if ((Get-Item -LiteralPath $LicenseTemp).Length -lt 500) {
            throw 'The downloaded SoundFont licence file appears incomplete.'
        }
        $licenseHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $LicenseTemp).Hash.ToUpperInvariant()
        if ($licenseHash -ne $LicenseSha256) {
            throw "GeneralUser GS licence SHA-256 mismatch. Expected $LicenseSha256; received $licenseHash. No source files were changed."
        }
    }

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

    foreach ($asset in @($GeneralUserTarget, $GeneralUserLicenseTarget)) {
        if (Test-Path -LiteralPath $asset -PathType Leaf) {
            $relative = 'soundfonts\' + [System.IO.Path]::GetFileName($asset)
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
            Copy-Item -LiteralPath $source -Destination $destination -Force
        }

        if ($existingGeneralUserHash -ne $GeneralUserSha256) {
            Move-Item -LiteralPath $GeneralUserTemp -Destination $GeneralUserTarget -Force
        }
        if ($existingLicenseHash -ne $LicenseSha256) {
            Move-Item -LiteralPath $LicenseTemp -Destination $GeneralUserLicenseTarget -Force
        }
    }
    catch {
        Write-Warning 'Sound-library update failed. Restoring the source and asset backups.'
        foreach ($relative in $ExistingSourceFiles) {
            $backup = Join-Path $BackupRoot $relative
            $destination = Join-Path $ProjectRoot $relative
            if (Test-Path -LiteralPath $backup -PathType Leaf) {
                Copy-Item -LiteralPath $backup -Destination $destination -Force
            }
        }
        foreach ($relative in $NewSourceFiles) {
            $destination = Join-Path $ProjectRoot $relative
            if (Test-Path -LiteralPath $destination -PathType Leaf) { Remove-Item -LiteralPath $destination -Force }
        }
        foreach ($asset in $ExistingAssets) {
            $relative = 'soundfonts\' + [System.IO.Path]::GetFileName($asset)
            $backup = Join-Path $BackupRoot $relative
            if (Test-Path -LiteralPath $backup -PathType Leaf) { Copy-Item -LiteralPath $backup -Destination $asset -Force }
        }
        foreach ($asset in $NewAssets) {
            if (Test-Path -LiteralPath $asset -PathType Leaf) { Remove-Item -LiteralPath $asset -Force }
        }
        throw
    }

    $finalHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $GeneralUserTarget).Hash.ToUpperInvariant()
    if ($finalHash -ne $GeneralUserSha256) { throw 'Installed GeneralUser GS failed its post-install SHA-256 check.' }

    Write-Host ''
    Write-Host 'SwarCraft Pro sound-library update applied.' -ForegroundColor Green
    Write-Host "Backup: $BackupRoot"
    Write-Host "GeneralUser GS: $GeneralUserTarget"
    Write-Host "GeneralUser GS SHA256: $finalHash"
    Write-Host "Tabla SoundFont preserved: $TablaTarget"
    if (Test-Path -LiteralPath (Join-Path $SoundfontDirectory 'Indian Ensemble.sf2')) {
        Write-Host 'Optional Indian Ensemble.sf2 detected; the dedicated Sitar/Sarod/Sarangi/Tamboura presets will be used.' -ForegroundColor Green
    }
    else {
        Write-Host 'Optional Indian Ensemble.sf2 not present; GeneralUser GS remains the fallback for those instruments.' -ForegroundColor Yellow
    }
    Write-Host 'Updated files:'
    $Files | ForEach-Object { Write-Host "  $_" }
    Write-Host ''
    Write-Host 'Next: rebuild backend/worker, restart, and run /app/scripts/verify_soundfont_library.py.' -ForegroundColor Cyan
}
finally {
    if (Test-Path -LiteralPath $GeneralUserTemp) { Remove-Item -LiteralPath $GeneralUserTemp -Force }
    if (Test-Path -LiteralPath $LicenseTemp) { Remove-Item -LiteralPath $LicenseTemp -Force }
}
