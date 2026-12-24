# SwarCraft Pro — Universal Animated Box Edges

A **visual-only** patch for the existing SwarCraft Pro frontend.

## What it changes

Adds a continuously rotating cyan → violet → magenta → cyan gradient perimeter to the studio's visible cards and boxed controls, including deck tabs, board transport cards, timeline lanes/clips, inspector sections, tool cards, range cards, taal controls, mixer strips, processing bar, and toast. The main arrangement, inspector, and mixer frames keep their existing animated perimeter.

The perimeter is rendered inside each element's existing box using a masked pseudo-element. It does not add padding, change element dimensions, alter grid/flex layout, or intercept pointer input. The effect respects `prefers-reduced-motion`.

## What it does NOT change

No audio/DSP code, vocals, instrument samples, percussion, taal detection, transports, API, database, projects, uploads, or Docker volumes are touched. No backend rebuild is required.

## Install

Extract this folder into the existing project root, then from the project root run:

```powershell
powershell -ExecutionPolicy Bypass -File ".\swarcraft-pro-box-glow-update\apply-box-glow-update.ps1" -ProjectRoot (Get-Location).Path
```

The installer backs up `frontend/src/app/globals.css` before appending the patch. Running it a second time is safe; it detects the marker and makes no duplicate changes.

Start Docker Desktop and run:

```powershell
docker compose up -d frontend
```

Then open http://localhost:3000 and hard-refresh with Ctrl+Shift+R.

## Rollback

Restore `frontend/src/app/globals.css` from the backup folder printed by the installer. No other files were changed.
