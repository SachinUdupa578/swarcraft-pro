$ErrorActionPreference = 'Stop'

$ProjectRoot = (Get-Location).Path
$AudioPath = Join-Path $ProjectRoot 'backend\swarcraft\services\audio.py'

if (-not (Test-Path (Join-Path $ProjectRoot 'docker-compose.yml'))) {
    throw 'Run this script from the swarcraft-pro project root (the folder containing docker-compose.yml).'
}
if (-not (Test-Path $AudioPath)) {
    throw "Backend audio service not found: $AudioPath"
}

$Current = [System.IO.File]::ReadAllText($AudioPath)
if ($Current.Contains('resolved: list[Path] = []') -and $Current.Contains('Separator returned an output path that does not exist')) {
    Write-Host 'Stem output-path repair is already installed. No files were changed.' -ForegroundColor Yellow
    exit 0
}

if (-not $Current.Contains('def _separate_stems_from_wav(') -or
    -not $Current.Contains('results = engine.separate(str(audio_path))') -or
    -not $Current.Contains('return [Path(value) for value in results]')) {
    throw 'Unexpected audio.py version. Required separation function markers were not found; no files were changed.'
}

$Pattern = '(?m)^        results = engine\.separate\(str\(audio_path\)\)\r?\n        return \[Path\(value\) for value in results\]'
$Replacement = @'
        # Audio Separator 0.49.x may return only the output basename even though
        # it writes the WAV inside the configured destination directory.
        destination.mkdir(parents=True, exist_ok=True)
        results = engine.separate(str(audio_path))
        resolved: list[Path] = []
        for value in results:
            raw_path = Path(value)
            if raw_path.is_absolute():
                candidate = raw_path
            elif raw_path.is_file():
                candidate = raw_path.resolve()
            else:
                candidate = destination / raw_path
                if not candidate.is_file():
                    matches = list(destination.rglob(raw_path.name)) if destination.is_dir() else []
                    if matches:
                        candidate = matches[0]
            if not candidate.is_file():
                raise FileNotFoundError(
                    f"Separator returned an output path that does not exist: {value!s}; "
                    f"searched output directory: {destination}"
                )
            resolved.append(candidate.resolve())
        return resolved
'@

$Regex = [regex]::new($Pattern)
$Updated = $Regex.Replace($Current, $Replacement.TrimEnd(), 1)
if ($Updated -eq $Current) {
    throw 'Could not safely patch the separator output-path block. No files were changed.'
}

$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$BackupPath = "$AudioPath.pre-stem-path-fix-$Stamp.bak"
Copy-Item -LiteralPath $AudioPath -Destination $BackupPath
[System.IO.File]::WriteAllText($AudioPath, $Updated, [System.Text.UTF8Encoding]::new($false))

$Verified = [System.IO.File]::ReadAllText($AudioPath)
foreach ($Marker in @(
    'destination.mkdir(parents=True, exist_ok=True)',
    'resolved: list[Path] = []',
    'candidate = destination / raw_path',
    'return resolved'
)) {
    if (-not $Verified.Contains($Marker)) {
        Copy-Item -LiteralPath $BackupPath -Destination $AudioPath -Force
        throw "Post-patch verification failed at marker: $Marker. Original file restored."
    }
}

Write-Host 'Stem output-path repair applied successfully.' -ForegroundColor Green
Write-Host "Backup: $BackupPath"
Write-Host 'Next: rebuild and restart backend + worker images.'
