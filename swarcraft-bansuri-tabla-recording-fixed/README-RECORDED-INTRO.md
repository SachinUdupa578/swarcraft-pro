# SwarCraft - Complete Sonic Intro + Recorded Bansuri/Tabla

This is a one-step repair package. The previous audio-only patch assumed that `frontend/src/components/swarcraft-brand.tsx` already existed. The uploaded GitHub baseline did not contain the Sonic Intro integration, so that assumption caused the installer to stop.

This package installs the approved 10.2-second Sonic Intro integration when it is missing, preserves the existing black-studio stylesheet by appending only the intro-specific styles, and uses Candidate B from the user's WhatsApp recording as the intro audio directly.

## What it does

- Adds the approved SwarCraft music emblem and 10.2-second Sonic Intro v2 component.
- Integrates it into the existing studio workspace when the integration is absent.
- Uses the selected Candidate B WAV exactly as recorded: Bansuri + Tabla together, with no extra notes, chords, instruments, or percussion.
- Adds the favicon and metadata icon reference.
- Updates only six frontend paths: `studio-workspace.tsx`, `globals.css`, `layout.tsx`, `swarcraft-brand.tsx`, `swarcraft-sonic-logo.wav`, and `favicon.svg`.
- Backs up existing target files and rolls back changes if installation validation fails.
- Supports Windows PowerShell 5.1.

## Install

Extract this ZIP into the existing `swarcraft-pro` project root, then run:

```powershell
powershell -ExecutionPolicy Bypass -File ".\swarcraft-bansuri-tabla-recording-fixed\apply-recorded-intro.ps1" -ProjectRoot (Get-Location).Path
```

After the installer reports success, hard-refresh `http://localhost:3000` using Ctrl+Shift+R. For the development Docker Compose setup, no image rebuild is required.

## Recording

Candidate B from the user's uploaded recording: 10.2 seconds, 48 kHz, stereo, 24-bit PCM. SHA-256:

`6F465BCC47ABF5A8E1853E168473F20FBEA47773AA3FB0EAE441C7FAE45854ED`

No musical additions or processing are applied in this patch.
