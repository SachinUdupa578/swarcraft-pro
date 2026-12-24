# SwarCraft Pro - Sonic Intro v2

This is an incremental frontend patch for a project that already has the original SwarCraft sonic-intro patch installed.

## User experience

- On each first application entry in a browser tab, the intro immediately attempts unmuted audio playback.
- If the browser allows autoplay, the sound and animation begin automatically.
- If the browser blocks autoplay, the screen shows a black **CLICK TO ENTER** gate. The user's click starts the audio and the full animation together.
- The former **PLAY INTRO WITH SOUND** option is removed.
- The visual reveal lasts 10.2 seconds. Pink, purple and blue ribbons draw in from the edges, bright tracer segments travel along them, smaller particles converge, and the existing approved emblem appears before the wordmark and tagline.
- The same approved emblem artwork is retained.
- Clicking the brand in the studio header still replays the intro. If autoplay is blocked, the click-to-enter gate appears.

## Installation

Extract this ZIP into the existing `swarcraft-pro` project root, then run:

```powershell
powershell -ExecutionPolicy Bypass -File ".\swarcraft-pro-sonic-intro-v2\apply-sonic-intro-v2.ps1" -ProjectRoot (Get-Location).Path
```

The installer requires the original sonic intro already to be installed. It backs up the brand component, global CSS, the workspace intro-version key, and the existing sonic WAV, and restores them if the install validation fails. It replaces its own marked CSS block if the patch is applied again.

## After installation

The current development Docker Compose setup bind-mounts `./frontend` into the frontend container. No Docker image rebuild is needed. Hard-refresh `http://localhost:3000` with `Ctrl+Shift+R`.

## Scope

Only these existing paths are modified:

- `frontend/src/components/swarcraft-brand.tsx`
- `frontend/src/app/globals.css`
- `frontend/src/components/studio-workspace.tsx` (only bumps the one-time-per-tab intro key so v2 is shown after installation)
- `frontend/public/swarcraft-sonic-logo.wav`

No audio engine, backend, worker, database, vocal-processing or project-data source is modified. The workspace receives only the intro-version sessionStorage key update.

## Validation

- WAV: RIFF/WAVE, stereo, 48 kHz, 16-bit PCM, 10.2 seconds.
- TSX transpile syntax checked with TypeScript.
- CSS parsed with PostCSS.
- Installer and package file hashes generated; ZIP integrity checked.
- Full app typecheck and real-browser autoplay behavior should still be verified on the user's machine because browser autoplay policies vary by browser/profile.
