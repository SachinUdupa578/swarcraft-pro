# SwarCraft - Recorded Bansuri + Tabla Intro

This is a very small, incremental replacement for the intro audio in an already-installed SwarCraft Sonic Intro v2 setup.

## What it does

- Replaces `frontend/public/swarcraft-sonic-logo.wav` with the user's selected Candidate B excerpt from their uploaded WhatsApp recording.
- Uses the selected 10.2-second excerpt exactly as recorded: Bansuri and Tabla remain together in the original mix.
- Does not add another Tabla layer, MIDI notes, chords, effects, or generated accompaniment.
- Changes only the `INTRO_AUDIO` URL in `frontend/src/components/swarcraft-brand.tsx` to add a cache-busting query parameter. Intro duration, visual ribbons, approved logo and animation are unchanged.

## Installation

Extract this ZIP into the existing `swarcraft-pro` project root, then run from PowerShell 5.1 in that root:

```powershell
powershell -ExecutionPolicy Bypass -File ".\swarcraft-bansuri-tabla-recording\apply-recorded-intro.ps1" -ProjectRoot (Get-Location).Path
```

The installer validates the WAV checksum and expected intro component before making a backup. It backs up the original WAV and brand component, applies the two-file update, verifies the installed checksum and restores the originals if the copy/validation fails.

After success, hard-refresh `http://localhost:3000` with `Ctrl+Shift+R`. In the development compose setup, no Docker image rebuild is required.

## Audio provenance and format

The supplied WAV is the Candidate B excerpt selected by the user from their uploaded recording (10.2 seconds, stereo, 48 kHz, 24-bit PCM). No musical arrangement or additional percussion was added.
