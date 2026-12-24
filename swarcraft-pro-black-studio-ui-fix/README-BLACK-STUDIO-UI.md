# SwarCraft Pro — Black Studio UI Update

This is a CSS/layout-only patch for the current SwarCraft Pro studio.

## Changes

- Uses a true black (`#000000`) application canvas and removes ambient purple/blue haze.
- Changes the arrangement, inspector, mixer, timeline and chrome surfaces to matte black / near-black.
- Keeps a 1px, slow, low-contrast colour-shifting perimeter on framed panels and cards only.
- Removes strong glow from the selected vocal slot icon and button surfaces.
- Constrains the inspector slot card, actions and controls to the panel width.
- Removes paint containment from the main panels to avoid clipping child controls and focus effects.
- Sets the browser theme colour to black.

No audio processing, vocal editing, instruments, percussion, backend, database, uploaded files or project data are changed.

## Apply (Windows PowerShell 5.1)

From the existing `swarcraft-pro` project root:

```powershell
powershell -ExecutionPolicy Bypass -File ".\swarcraft-pro-black-studio-ui-fix\apply-black-studio-ui.ps1" -ProjectRoot (Get-Location).Path
```

The installer makes timestamped backups of the two modified files and is safe to rerun. It does not stop or rebuild Docker. Refresh the browser with `Ctrl+Shift+R` after applying.

## Rollback

Copy the backed-up files from the `.swarcraft-black-studio-ui-backup-*` directory back to:

- `frontend\src\app\globals.css`
- `frontend\src\app\layout.tsx`

The installer reports the exact backup path.
