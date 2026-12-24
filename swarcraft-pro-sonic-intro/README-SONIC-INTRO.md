# SwarCraft Pro - Sonic Intro and Music Emblem

This is a targeted frontend-only patch for the uploaded `swarcraft-pro-main` baseline.

## What it changes

- Replaces the plain `S` header badge with an original vector mark inspired by an Indian plucked-string instrument and sound waves.
- Uses the same mark in the browser favicon and the opening animation.
- Adds a cinematic black-screen intro with pink, purple and blue ribbons that resolve into the emblem and SWARCRAFT wordmark.
- Adds an original three-second synthesized/plucked-string sonic logo as `frontend/public/swarcraft-sonic-logo.wav`.
- Shows the intro once per browser tab after the studio project finishes loading. Click the brand mark in the header to replay it.
- Keeps audio opt-in. The intro animation runs automatically, but the user must click **PLAY INTRO WITH SOUND** because browsers commonly block unmuted autoplay until a user gesture.

## Installation

Extract this ZIP directly into the existing `swarcraft-pro` project root, then run from PowerShell 5.1 or newer:

```powershell
powershell -ExecutionPolicy Bypass -File ".\swarcraft-pro-sonic-intro\apply-swarcraft-sonic-intro.ps1" -ProjectRoot (Get-Location).Path
```

The installer checks the expected uploaded-source baseline before making changes, backs up overwritten files into `.swarcraft-sonic-intro-backup-<timestamp>`, and rolls back if copying or post-install validation fails.

## After installation

The current Docker Compose development setup bind-mounts `./frontend` into the frontend container. No image rebuild is required. Open `http://localhost:3000` and hard-refresh with `Ctrl+Shift+R`.

If the frontend container is stopped, start the stack with:

```powershell
docker compose up -d
```

## Scope

Only these paths are changed:

- `frontend/src/components/swarcraft-brand.tsx` (new)
- `frontend/src/components/studio-workspace.tsx`
- `frontend/src/app/globals.css`
- `frontend/src/app/layout.tsx`
- `frontend/public/favicon.svg`
- `frontend/public/swarcraft-sonic-logo.wav` (new)

No backend, worker, database, SoundFont, vocal-processing, audio-engine, or project-data files are modified.

## Validation performed

- TypeScript/TSX transpile syntax checks passed for the changed TS/TSX files.
- CSS parsed successfully.
- Favicon SVG parsed as valid XML.
- WAV is 48 kHz, stereo, 16-bit PCM, 3 seconds long.
- ZIP integrity is checked when the patch archive is built.

A full frontend typecheck and playback/browser visual test should be run in the user's Docker environment.
