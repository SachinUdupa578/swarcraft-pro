#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

printf '\n[1/5] Python syntax compilation\n'
python3 -m compileall -q "$ROOT/backend/swarcraft" "$ROOT/backend/scripts" "$ROOT/backend/tests"

printf '\n[2/5] JSON parse checks\n'
python3 - <<'PY' "$ROOT"
import json
import sys
from pathlib import Path
root = Path(sys.argv[1])
for path in sorted(root.rglob("*.json")):
    if any(part in {"node_modules", ".next"} for part in path.parts):
        continue
    with path.open(encoding="utf-8") as handle:
        json.load(handle)
    print(f"OK {path.relative_to(root)}")
PY

printf '\n[3/5] Python unit tests\n'
(cd "$ROOT/backend" && python3 -m pytest -q)

printf '\n[4/5] Stub / placeholder scan\n'
if grep -RInE 'TODO|FIXME|NotImplementedError|fake progress|mock result' \
  --include='*.py' --include='*.ts' --include='*.tsx' --include='*.css' \
  "$ROOT/backend" "$ROOT/frontend/src"; then
  echo "Potential unfinished marker found." >&2
  exit 1
else
  echo "No unfinished markers found in executable source."
fi

printf '\n[5/5] Frontend tool availability\n'
if [[ -x "$ROOT/frontend/node_modules/.bin/next" ]]; then
  (cd "$ROOT/frontend" && npm run build)
else
  echo "BLOCKED: frontend dependencies are not installed (package registry is unavailable in this sandbox)."
fi
