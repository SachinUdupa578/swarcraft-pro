# SwarCraft Pro — Black Studio UI v2 (PowerShell 5.1 compatible)

This is a CSS/layout-only correction for the existing SwarCraft Pro project.

## What it changes
- True black application canvas and browser theme colour.
- Matte-black workstation panels with neutral separators.
- 1px low-opacity edge colour cycle (36 seconds), confined to framed surfaces.
- Removes the previous packaged universal/subtle glow layer if it is present and matches exactly.
- Constrains the right inspector, slot card, action buttons, sliders, selects and tool cards to the inspector width.
- Removes heavy icon and surface shadows.

No audio, vocal processing, instruments, percussion, backend, database, uploaded recordings, or project state is changed.

## Apply (Windows PowerShell 5.1)
Extract this folder into the existing `swarcraft-pro` project root, then run from that root:

```powershell
powershell -ExecutionPolicy Bypass -File ".\swarcraft-pro-black-studio-ui-fix-v2\apply-black-studio-ui.ps1" -ProjectRoot (Get-Location).Path
```

The installer validates before backup, backs up `globals.css` and `layout.tsx`, writes the two files transactionally, and restores them if a write-time check fails. It is safe to rerun.

After success, refresh the browser with `Ctrl+Shift+R`. No Docker rebuild is required when the frontend source is bind-mounted.

## Rollback
Restore the two files from the timestamped `.swarcraft-black-studio-ui-backup-*` directory printed by the installer.
