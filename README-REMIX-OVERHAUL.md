# SwarCraft Pro — Remix Workstation Overhaul

This is a coordinated source update for the existing local SwarCraft Pro project. It is an **overlay**, not a replacement project ZIP. Extract the complete update into the folder that already contains `docker-compose.yml`.

## Install

1. Make sure Docker Desktop is running.
2. Extract every file in this ZIP into the existing `swarcraft-pro` project root. Allow the `patches` folder to be created beside `docker-compose.yml`.
3. Open PowerShell in that project root and run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-swarcraft-remix-update.ps1
   ```

The installer checks for running jobs, creates a timestamped backup of every source file it will replace, takes a consistent SQLite backup using SQLite's backup API, applies the overlay, rebuilds only backend/worker images, restarts the frontend, checks API routes through the generated OpenAPI path registry (compatible with FastAPI lazy router entries) and worker imports, runs the frontend TypeScript typecheck inside Docker, and checks that the web page returns HTTP 200. It opens `http://localhost:3000` only if those checks pass. It does not delete volumes or rerun audio separation. If a post-install validation fails, it attempts to restore the previous source files and restart the previous application code.

Backups are stored in `.swarcraft-remix-backup-<timestamp>` inside the project folder. The SQLite backup is a file copy, not a database reset.


## Corrections in this package revision

The prior installation reached the frontend TypeScript check and surfaced two concrete errors. This revision fixes both against the compiler diagnostics reported by the user's Docker environment: (1) the autosave timer ref now uses the browser `number` handle returned by `window.setTimeout`, with `window.clearTimeout` used consistently; and (2) the Tone.js `Meter` constructor now receives only the supported `smoothing` option, removing the unsupported `channels` field. The installer still runs the full TypeScript check in the actual Docker frontend container; this environment does not have access to that container's mounted `node_modules`, so no claim is made that the full local typecheck was independently rerun here.

## What's in this update

- **Remix-first studio UI:** a reorganized timeline, transport, lane inspector, channel mixer, visible section markers, waveform lanes, animated transitions and more readable spacing.
- **Multiple slots in every lane family:** vocals/voices, melody/instruments, percussion, bass, drone/pads, and other layers. Add additional independent tracks; import or record additional takes; rename, remove, mute, solo, copy/move and replace clips.
- **Voice arrangements:** duplicate an existing vocal clip into another voice lane and create high/low pitch-shifted layers. These are pitch-shifted copies, not new AI-generated singer performances or voice cloning.
- **Phrase re-voicing:** select a clean melody phrase, transcribe notes and render the phrase with a selected SoundFont instrument into a chosen/new melodic lane. This works best on isolated, monophonic or clearly dominant phrases. It is not a promise that an individual sitar can be extracted from a dense full mix.
- **Stem workflow:** FFmpeg decoding for M4A/AAC inputs, robust separator-output path resolution, required-four-stem checks, sample alignment, a signal-level stem audit, atomic project attachment, source-reference muting, job-stage updates and aligned-stem ZIP export.
- **Explicit stem audition:** the sidebar exposes one-click buttons to hear Vocals, Percussion, Bass or Other by itself, plus a control to restore the full stem mix. `A` on an individual lane is also exclusive audition. `S` can solo multiple lanes together; `M` mutes a lane.
- **Playback:** browser audio context capability check, live graph rebuild on mute/solo and clip edits, pitch-shift-aware playback/export, and waveform peak loading that does not require decoding every full-length asset before the editor opens.
- **MIDI rendering boundary fix:** bend timestamps are clamped for small note-boundary floating-point drift and actual out-of-range bends still fail clearly.

## Important audio limitations

1. HTDemucs returns broad categories: **Vocals, Drums/Percussion, Bass and Other**. The `Other` stem is a mixed residual, not an individual sitar, bansuri, veena, sarangi, guitar or piano track. Indian instruments can overlap acoustically and can leak between broad stems.
2. All four aligned stems have the same duration and start time by design. **Playing all four together should reconstruct the source song.** Use the new explicit `Hear one stem by itself` buttons to audition an isolated lane. The full-mix reference is muted automatically after separation.
3. The audit checks that files exist, are readable, non-silent, not identical, and not obvious near-exact full-mix copies. It is not a perceptual separation score and cannot certify that every sound was assigned to its musically ideal stem.
4. The `Best · two-stage` mode can take substantially longer on a CPU-only machine. The fast mode is retained as the initial selection. A high-quality isolated phrase gives better phrase-to-instrument transcription than a dense mix.
5. The standard soundfont's Indian instrument patches may be approximations/stand-ins, depending on the installed SoundFont. The UI marks stand-in instruments where the catalogue provides that information.

## Data safety

The installer does not execute `docker compose down -v`, delete Docker volumes, remove project data, remove generated audio, or submit a new separation job. It first refuses to restart the worker if the project database contains any queued/running job. Existing completed stems remain in place.
