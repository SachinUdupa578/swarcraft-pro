#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

printf '\n== Python syntax ==\n'
python3 -m compileall -q backend/swarcraft backend/scripts backend/tests
printf 'Python compileall: PASS\n'

printf '\n== Backend tests ==\n'
PYTHONPATH=backend python3 -m pytest -q backend/tests

printf '\n== JSON/YAML/TOML validation ==\n'
python3 - <<'PY'
import json
import tomllib
from pathlib import Path
import yaml
root = Path('.')
json_files = [*root.glob('frontend/*.json'), *root.glob('backend/swarcraft/data/*.json'), root / 'soundfonts/instruments.json']
for path in sorted(set(json_files)):
    json.loads(path.read_text(encoding='utf-8'))
    print(f'JSON OK {path}')
for path in (root / 'docker-compose.yml', root / 'docker-compose.gpu.yml'):
    parsed = yaml.safe_load(path.read_text(encoding='utf-8'))
    print(f'YAML OK {path}: {len(parsed.get("services", {}))} services')
tomllib.loads((root / 'backend/pyproject.toml').read_text(encoding='utf-8'))
print('TOML OK backend/pyproject.toml')
PY

printf '\n== Frontend syntax and timeline tests ==\n'
if [[ -d /opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript ]]; then
  export NODE_PATH="/opt/nvm/versions/node/v22.16.0/lib/node_modules${NODE_PATH:+:$NODE_PATH}"
fi
node scripts/verify_frontend.cjs

printf '\n== Zero-stub scan ==\n'
if grep -RInE '\b(TODO|FIXME|NotImplemented)\b|pass[[:space:]]*$|mock progress|fake progress|placeholder handler' frontend/src backend/swarcraft; then
  printf 'Zero-stub scan: FAIL (matches above)\n' >&2
  exit 1
else
  printf 'Zero-stub scan: PASS (no unfinished markers in frontend/src or backend/swarcraft)\n'
fi

printf '\n== External runtime availability ==\n'
for executable in docker fluidsynth; do
  if command -v "$executable" >/dev/null 2>&1; then
    printf '%s: available\n' "$executable"
  else
    printf '%s: BLOCKED (not installed)\n' "$executable"
  fi
done
if [[ -x frontend/node_modules/.bin/next ]]; then
  printf 'Next.js: available\n'
else
  printf 'Next.js: BLOCKED (frontend dependencies not installed)\n'
fi
