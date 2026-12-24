# SwarCraft Pro — three requested fixes

This is a **targeted overlay patch** for the exact `swarcraft-pro-main` source archive supplied for this conversation. It is not a replacement project. It changes only the instrument phrase transcription path, timeline seeking, and automatic taal estimation/display.

## What changes

### 1. Instrument phrase conversion
- The existing IN/OUT controls and `renderSelectedClipSource()` already export only the selected clip range.
- The worker previously used `argmax` on each Basic Pitch frame, which retained only one pitch at a time and discarded simultaneous notes/chords.
- The updated decoder consumes both Basic Pitch note activations and onset activations and emits overlapping MIDI notes, with short gap cleanup and note-duration bounds.
- The correct ONNX output mapping is note `StatefulPartitionedCall:1` and onset `StatefulPartitionedCall:2`, as used by Basic Pitch's own inference implementation.
- Important limitation: this transcribes pitched notes from the selected audio region. It does not isolate one named instrument (such as bansuri) from a dense mixed recording. Use a clean/isolated melody phrase for best results. Bundled instrument sounds may still be General MIDI stand-ins.

### 2. Forward/backward navigation
- Adds `‹ 10s` and `10s ›` buttons beside Rewind.
- Buttons seek the currently edited deck only.
- If that deck was playing, it resumes from the new position. The other deck is not stopped or repositioned.

### 3. Automatic taal estimate for tabla
- The audio analysis endpoint now estimates a taal from beat-aligned onset accents and catalogue cycle/grouping patterns.
- The import flow stores the detected taal, source and heuristic match score on the soundboard.
- Older sessions are re-analysed automatically the first time tabla is generated.
- The manual taal dropdown is replaced with an automatic estimate display. Tabla generation no longer asks the user to select a taal.
- When the analysis service fails or the audio is too short, the app uses a visibly low-confidence Keherva fallback rather than silently claiming certainty.

Taal estimation is a heuristic, not a trained tabla/taal recognition model. Similar cycles (notably Keherva and Adi, both eight matras) can be ambiguous; low match estimates are labelled as such. Listen-check the generated result.

## Safe installation on Windows PowerShell

1. Stop SwarCraft first (`docker compose stop`) or keep Docker Desktop closed while applying the source patch.
2. Extract this ZIP into a temporary folder, for example:
   `C:\Users\<you>\Downloads\swarcraft-pro-three-fixes`
3. Open PowerShell in that extracted folder and run:

```powershell
powershell -ExecutionPolicy Bypass -File .\apply-three-fixes.ps1 -ProjectRoot "C:\Personal Files\GitHub (SachinUdupa578)\SwarCraft\swarcraft-pro"
```

The script validates the project root, backs up all seven target files under `.swarcraft-three-fixes-backup-<timestamp>`, then copies the patch. It does not delete or migrate your data.

## Rebuild and verify

Start Docker Desktop, wait for the engine to be running, then open PowerShell in your project root:

```powershell
docker compose build backend worker
docker compose up -d
```

When the containers are healthy, run:

```powershell
docker compose exec -T backend python -m compileall -q /app/swarcraft
docker compose exec -T frontend npm run typecheck
```

The `backend/tests/test_three_requested_fixes.py` file contains focused tests for overlapping notes/chords, repeating Keherva/Dadra/Teentaal patterns, low-confidence fallback, and saved soundboard taal metadata. The runtime Docker image does not install pytest, so run the tests in a Python development environment with the backend test dependencies installed.

Do **not** run `docker compose down -v`; this patch does not require removing any volume.

## Files in this patch

- `backend/swarcraft/services/audio.py`
- `backend/swarcraft/core/schemas.py`
- `backend/tests/test_three_requested_fixes.py` (new)
- `frontend/src/components/studio-workspace.tsx`
- `frontend/src/lib/api.ts`
- `frontend/src/lib/types.ts`
- `frontend/src/app/globals.css`

No vocal-processing code, stem-separation code, database files, Docker Compose configuration, or unrelated interface panels are changed.
