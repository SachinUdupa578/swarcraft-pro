# SwarCraft Pro — Refined subtle box-edge update

This is a visual-only correction to the previously installed `SWARCRAFT-UNIVERSAL-NEON-BOX-EDGES v1` CSS layer.

## What changes
- Removes the prior broad glow layer from `globals.css`.
- Applies a hairline 1px perimeter with low opacity and a slow 32-second colour cycle to framed panels/cards only.
- Reduces the existing perimeter on the arrangement, inspector, and mixer frames.
- Does not animate borders on timeline clips, waveforms, lane labels, buttons, labels/text, processing bars, banners, or toasts.
- Respects `prefers-reduced-motion`.
- Changes only `frontend/src/app/globals.css`; creates a timestamped backup first.
- Does not change audio, backend, database, project, vocal-processing, or instrument code.

## Apply
Extract the folder into the existing `swarcraft-pro` project root, then run from that root:

```powershell
powershell -ExecutionPolicy Bypass -File ".\swarcraft-pro-box-glow-refined\apply-box-glow-refined.ps1" -ProjectRoot (Get-Location).Path
```

Docker can be stopped while applying it. Start Docker Desktop and run `docker compose up -d frontend` to view the change. No image rebuild is needed when the frontend source is bind-mounted.

The installer requires the previous v1 glow patch to be present and removes only the exact CSS block shipped with that patch. If it detects a modified or unexpected stylesheet, it stops without changing files.
