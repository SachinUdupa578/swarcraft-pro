# SwarCraft Pro — Clip Selection & Instrument Slot Fix

This is a small frontend-only overlay for the already installed Remix Workstation update.

## Fixes

- A normal click on a timeline clip selects it and keeps it selected, so the Clip Inspector opens. The clip click now stops bubbling to the parent empty-lane click handler.
- Clicking a clip no longer moves/snaps it. A drag only changes position after the pointer moves at least 6 px.
- Clip selection is keyboard accessible with Enter or Space.
- A dedicated `＋ Add <selected instrument> slot` button appears under the melody instrument selector, e.g. `＋ Add Bansuri slot`.

## Install

Extract all files into the existing project root, beside `docker-compose.yml`, then run:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-swarcraft-interaction-fix.ps1
```

The installer backs up two frontend files, applies the patch, runs the actual frontend TypeScript check in Docker, restarts only the frontend, and verifies HTTP 200. On validation failure it restores the original frontend files. It does not rebuild or restart the backend/worker, touch the SQLite database, rerun separation, or delete any Docker volume.
