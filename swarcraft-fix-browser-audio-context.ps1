$ErrorActionPreference = 'Stop'

$projectRoot = (Get-Location).Path
$target = Join-Path $projectRoot 'frontend/src/lib/audio-engine.ts'

if (-not (Test-Path -LiteralPath $target -PathType Leaf)) {
    throw "Could not find frontend/src/lib/audio-engine.ts. Run this script from the SwarCraft project root: $projectRoot"
}

$source = [System.IO.File]::ReadAllText($target)
# Normalize line endings so the patch works with both Windows CRLF and Unix LF files.
$source = $source -replace "`r`n", "`n"
$old = @'
  const rawContext = Tone.getContext().rawContext;
  if (!(rawContext instanceof AudioContext)) throw new Error("The active audio context cannot decode audio");
  const buffer = await rawContext.decodeAudioData(bytes.slice(0));
'@
$old = $old -replace "`r`n", "`n"
$new = @'
  const rawContext = Tone.getContext().rawContext;
  // Tone.js may expose a valid Web Audio context from a different realm or
  // implementation, so instanceof AudioContext is not a reliable capability check.
  if (typeof rawContext.decodeAudioData !== "function") {
    throw new Error("The active audio context does not expose decodeAudioData");
  }
  let buffer: AudioBuffer;
  try {
    buffer = await rawContext.decodeAudioData(bytes.slice(0));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`The browser could not decode this audio file: ${reason}`);
  }
'@
$new = $new -replace "`r`n", "`n"

if ($source -notmatch 'rawContext instanceof AudioContext') {
    if ($source -match 'typeof rawContext\.decodeAudioData') {
        Write-Host 'Audio-context fix is already applied. No files changed.' -ForegroundColor Yellow
        exit 0
    }
    throw 'The expected audio-context code was not found. No files changed; inspect audio-engine.ts before applying a different patch.'
}
if (-not $source.Contains($old)) {
    throw 'The expected original audio-context check was not found. No files changed; inspect audio-engine.ts before applying a different patch.'
}

$backup = "$target.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
[System.IO.File]::Copy($target, $backup, $false)
$updated = $source.Replace($old, $new)
$updated = $updated -replace "`n", [Environment]::NewLine
[System.IO.File]::WriteAllText($target, $updated, [System.Text.UTF8Encoding]::new($false))

Write-Host 'Applied browser audio-context fix.' -ForegroundColor Green
Write-Host "Backup: $backup"
Write-Host 'Next.js should hot-reload the frontend. No Docker image rebuild is required.'
