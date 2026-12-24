# SwarCraft Pro — Instrument and Percussion Repair

This is a targeted patch for the public `main` branch. It changes only the
instrument transcription/render path, tabla/theka generation, percussion
range and destination controls, and low-confidence taal selection/preview.
The vocal-processing functions and vocal UI are not part of this patch.

## What it corrects

- Lead instruments use onset-backed note decoding, instrument pitch limits,
  and a configured polyphony limit. Bansuri, sitar, sarod and other lead
  instruments are treated as monophonic; harmonium and santoor retain chords.
- Notes outside the selected instrument's playable range are rejected rather
  than octave-wrapped into unrelated pitches.
- Tabla uses the dedicated `Tabla.sf2` sample bank, not a GM kick/snare/tom kit.
  Compound bols such as Dha and Dhin trigger their paired sample keys.
- The default theka is no longer thinned by dropping every other matra.
- Percussion has an independent destination-slot selector and timeline IN/OUT
  range. Generated audio is attached to that destination slot at the selected
  range and snapped to the next full taal cycle on the detected beat grid.
- If automatic taal confidence is below 80%, generation pauses and asks for a
  manual taal. Selecting a taal in the dropdown plays a one-cycle tabla sample.

## Important audio limitations

Instrument re-voicing still depends on the selected source phrase containing a
clear, pitched melody. It cannot isolate a bansuri from a dense mixed recording;
the broad `Other` stem is not instrument-specific. GM stand-in instruments
remain approximations unless a dedicated instrument sample bank is available.
The new tabla bank contains recorded tabla strokes, but the automatic taal
classifier remains a beat-accent heuristic, not a trained musicologist model.

## Apply

Extract this ZIP into the existing `swarcraft-pro` project folder. From
PowerShell opened in the project root, run:

```powershell
powershell -ExecutionPolicy Bypass -File .\swarcraft-pro-instrument-percussion-repair\apply-instrument-percussion-repair.ps1 -ProjectRoot (Get-Location).Path
```

The installer backs up every changed source file that already exists, records new files separately for rollback, downloads `Tabla.sf2` from
the upstream project if it is not already present, validates its SoundFont
header, and saves the upstream Artistic License 2.0 file next to it. If you
intend to distribute this public repository with working tabla playback, keep
both `soundfonts/Tabla.sf2` and `soundfonts/Tabla-SOUNDFONT-LICENSE.txt` in the
repository; do not add either to `.gitignore`.

Then, with Docker Desktop running:

```powershell
docker compose build backend worker
docker compose up -d
docker compose exec -T backend python -m compileall -q /app/swarcraft
docker compose exec -T frontend npm run typecheck
```

Do not run `docker compose down -v`. No database or Docker volume is changed.
