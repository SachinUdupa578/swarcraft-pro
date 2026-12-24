# SwarCraft Pro — combined Phase 1–4 verification

This report records commands actually run in the current sandbox. It separates source-level checks from browser/container/audio-runtime checks that this environment cannot execute.

## Environment detected

| Tool/runtime | Result |
|---|---|
| Node.js | 22.16.0 |
| npm | 10.9.2 |
| Python | 3.13.5 (containers target Python 3.11.18) |
| Global TypeScript | 5.8.3 (syntax parse only; project pin is 5.9.3) |
| FFmpeg / ffprobe | Available |
| Docker / Docker Compose | Not installed |
| FluidSynth / default SF2 | Not installed / not present |
| Local Next.js / Vitest / Playwright | Not installed |
| Package registry | DNS/network resolution unavailable |

## Checks executed

### Backend

Command:

```bash
python3 -m compileall -q backend/swarcraft backend/scripts backend/tests
PYTHONPATH=backend python3 -m pytest -q backend/tests
```

Actual output:

```text
.................................................................        [100%]
65 passed in 7.07s
```

The backend tests cover SQLite WAL/busy timeout, configuration, project CRUD and schema validation, upload validation/range serving, health/catalogue routes, job/API contracts, pitch-bend arithmetic and MIDI controller events, instrument bend support, taal cycles/subdivisions, tihai placement, stem alignment and audio normalization.

### Configuration/catalogues

Command run as part of `bash scripts/verify_all.sh`:

```text
JSON OK backend/swarcraft/data/instruments.json
JSON OK backend/swarcraft/data/ragas.json
JSON OK backend/swarcraft/data/taals.json
JSON OK frontend/package.json
JSON OK frontend/tsconfig.json
JSON OK soundfonts/instruments.json
YAML OK docker-compose.yml: 4 services
YAML OK docker-compose.gpu.yml: 2 services
TOML OK backend/pyproject.toml
```

### Frontend syntax and pure timeline tests

Command:

```bash
NODE_PATH=/opt/nvm/versions/node/v22.16.0/lib/node_modules node scripts/verify_frontend.cjs
```

Actual output:

```text
TS/TSX syntax: 12 files parsed without diagnostics (TypeScript 5.8.3)
PASS split preserves audio source offsets and fade shape
PASS split carries MIDI notes, bends and expression into relative clip coordinates
PASS head trim adjusts source offset, note start and bend-relative times
PASS tail trim clips notes, bends and expression at the clip boundary
PASS glue merges contiguous regions of the same audio asset
PASS fade handles remain bounded and do not overlap
PASS crossfade envelopes are added for overlapping, unmuted clips
PASS project timeline respects the 15-minute maximum and five-minute default
PASS snap modes respect bar, beat, quarter-beat and off grids
Timeline operation tests: 9 passed
```

This validates TS/TSX syntax and executes the pure timeline module in Node. It is not a full project `tsc --noEmit`, Next.js production build, Vitest run, browser test or live Tone.js playback.

### Zero-stub scan

Command run as part of `bash scripts/verify_all.sh`:

```text
Zero-stub scan: PASS (no unfinished markers in frontend/src or backend/swarcraft)
```

### Full verification script summary

`bash scripts/verify_all.sh` completed successfully after correcting one missing pytest import in the API-schema tests and aligning the 100-bar/16-matra timeline expectation with its mathematically correct 800-second duration at 120 BPM.

## Runtime checks blocked by this sandbox

| Check | Status | Reason |
|---|---|---|
| `docker compose config --quiet` / `docker compose up --build` | Blocked | Docker executable absent |
| `npm run typecheck` | Blocked | Frontend dependencies not installed |
| `npm run lint` | Blocked | ESLint dependencies not installed |
| `npm run build` | Blocked | Next.js not installed |
| `npm run test:unit` | Blocked | Vitest not installed |
| `npm run test:e2e` | Blocked | Playwright/browser not installed |
| Celery/Redis worker runtime | Blocked | Docker, Celery and Redis client are unavailable locally |
| Audio Separator model inference | Blocked | Model runtime/weights unavailable |
| Basic Pitch ONNX inference | Blocked | Basic Pitch and ONNX runtime unavailable |
| torchcrepe pitch contour | Blocked | torchcrepe/PyTorch unavailable |
| FluidSynth MIDI-to-WAV | Blocked | FluidSynth binary and GM SoundFont unavailable |
| Real 30-second 4-stem separation | Not run | Model runtime/weights unavailable |
| GPU inference | Not run | No GPU container runtime |
| Reproducible frontend/Python transitive lockfiles | Not generated | Package-registry DNS unavailable; no fabricated lockfiles included |

## Required workstation validation

1. With package-registry access, generate and commit a real `frontend/package-lock.json`; use `npm ci` in the frontend image and run typecheck, lint, build, Vitest and Playwright.
2. Resolve and commit a Python 3.11-compatible transitive lockfile, build backend/worker images and run `pip check`.
3. Run `docker compose config --quiet` and `docker compose up --build`, then verify frontend/backend/worker/Redis health.
4. Run `python backend/scripts/verify_worker_runtime.py` inside the worker container. Confirm all AI imports work without TensorFlow and a MIDI note renders to a non-silent WAV through FluidSynth.
5. Test short and five-minute uploads, fast/best stem separation, equal-length stem alignment, ONNX transcription, torchcrepe meend, MIDI/Taal re-render, WebSocket and polling updates, autosave/reload, recording with zero download events, and WAV/MP3/stems ZIP exports.
6. On a supported NVIDIA host, run the GPU Compose override and verify the worker can see the GPU.

The project archive is a source-complete implementation checkpoint, not a claim that the blocked deployment/audio integrations have been executed successfully.
