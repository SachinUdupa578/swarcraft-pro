# Phase 0 verification record

This record distinguishes checks that were actually run in the current sandbox from checks that require unavailable infrastructure. The source foundation is present, but this checkpoint is **not yet commit-ready**: the registry-resolved npm and Python lockfiles and container integration checks remain outstanding.

## Environment detected

| Tool | Detected result |
|---|---|
| Node.js | 22.16.0 |
| npm | 10.9.2 |
| Python | 3.13.5 (project containers target Python 3.11.18) |
| `uv` | 0.10.0 |
| FFmpeg | 7.1.5 |
| Docker | Not installed (`docker` command unavailable) |
| Docker Compose | Not installed (Docker command unavailable) |
| FluidSynth | Not installed (`fluidsynth` command unavailable) |
| npm registry DNS | `registry.npmjs.org` could not be resolved |
| Global TypeScript parser | 5.8.3 (syntax parsing only; project-pinned TypeScript is 5.9.3) |

## Checks actually run

Commands were run from the repository root unless stated otherwise.

### Python compilation

Command:

```bash
python3 -m compileall -q backend/swarcraft backend/scripts backend/tests
```

Result: exit code `0`; no syntax errors reported.

### Backend tests

Command:

```bash
cd backend && python3 -m pytest -q
```

Actual output:

```text
........                                                                 [100%]
8 passed in 0.04s
```

The tests cover strict CORS configuration, model-quality and limit validation, SQLite WAL mode, foreign-key enforcement, migration-ledger creation, and per-connection busy-timeout configuration.

### API health route

A FastAPI `TestClient` check was run with temporary data/model paths and the host's installed FastAPI/Pydantic packages. It called `GET /api/health` without Redis or FluidSynth available.

Actual output:

```text
GET /api/health: HTTP 200
health status: degraded (expected: degraded without Redis/FluidSynth/SoundFont)
limits: {'source_upload_bytes': 100000000, 'export_upload_bytes': 536870912, 'audio_duration_seconds': 900}
service checks: ffmpeg, fluidsynth, gpu, redis, soundfont, soundfonts
```

This verifies the route and response shape in the available sandbox only. It does not verify the pinned container dependency set or a healthy four-service deployment.

### JSON, YAML, and TOML parsing

Actual output:

```text
OK frontend/package.json
OK frontend/tsconfig.json
YAML OK docker-compose.yml; services=4
YAML OK docker-compose.gpu.yml; services=2
TOML OK backend/pyproject.toml
```

### Frontend TSX syntax parsing

The four project TSX files were parsed using the globally available TypeScript 5.8.3 parser. This is syntax parsing only, not a TypeScript typecheck.

Actual output:

```text
Syntax OK: frontend/src/app/layout.tsx
Syntax OK: frontend/src/app/page.tsx
Syntax OK: frontend/src/components/studio-client-only.tsx
Syntax OK: frontend/src/components/studio-workspace.tsx
```

### Unfinished-source scan

Actual output:

```text
No unfinished markers found in executable source.
```

### Phase check script

Command:

```bash
bash scripts/phase0_check.sh
```

The script completed its local Python, JSON, test, and source-scan checks. Its frontend build stage reported:

```text
BLOCKED: frontend dependencies are not installed (package registry is unavailable in this sandbox).
```

## Commands attempted but blocked

### Docker Compose startup

Command attempted:

```bash
docker compose up --build
```

Actual result:

```text
bash: line 1: docker: command not found
```

Exit code: `127`. No container was built or started.

### Next.js production build

Command attempted:

```bash
cd frontend && npm run build
```

Actual result:

```text
sh: 1: next: not found
```

Exit code: `127`. Frontend dependencies are not installed; this is not a failed application compilation, but the build remains unverified.

### npm lockfile resolution

Command attempted:

```bash
npm install --package-lock-only --ignore-scripts --offline --no-audit --no-fund
```

Actual result:

```text
npm error code ENOTCACHED
npm error request to https://registry.npmjs.org/@tailwindcss%2fpostcss failed: cache mode is 'only-if-cached' but no cached response is available.
```

No `package-lock.json` was generated. Do not fabricate one.

### Python lockfile resolution

`uv lock --offline` was attempted. It could not resolve the requested Python 3.11 interpreter because this sandbox only has Python 3.13.5 and has no network access to download another interpreter. No `uv.lock` was generated. Do not fabricate one.

### AI worker imports and FluidSynth render

The worker runtime verification script was run. Available imports included `librosa 0.11.0`, `mir_eval 0.8.2`, `pretty_midi 0.2.11`, `scipy 1.17.0`, `torch 2.10.0+cpu`, and `torchaudio 2.10.0+cpu`. The following required imports were missing: `audio_separator`, `basic_pitch`, `onnxruntime`, `resampy`, `scikit_learn`, and `torchcrepe`. FluidSynth is also not installed, so the MIDI-to-WAV validation could not be reached. The worker runtime check did **not** pass.

## Checks still required in a Docker-enabled, network-enabled environment

- Generate and commit a real `frontend/package-lock.json`, then switch the frontend Dockerfile from `npm install` to `npm ci`.
- Generate and commit a fully resolved Python lockfile compatible with the Python 3.11.18 container runtime.
- Run `docker compose config --quiet` and `docker compose up --build`.
- Confirm `/api/health` reports Redis, FFmpeg, FluidSynth, and the default GM SoundFont available in the running backend container.
- Run the worker runtime verifier inside the built worker image; it must import all pinned AI/audio libraries without TensorFlow and render a non-silent 48 kHz MIDI note through FluidSynth.
- Run the full Next.js production build and project-pinned TypeScript typecheck.

A blocked check must not be described as passed. Phase 1 must not start until this Phase 0 checkpoint has been reviewed and its external integration gates have been satisfied.
