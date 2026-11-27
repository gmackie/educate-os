#!/bin/sh
# Run at the repository root with a signed-in cf-os CLI and a direct-mode backend.
set -eu
profile='{"type":"agent","id":"pistache-auto","name":"Pistache Auto (experimental)"}'
ssh -o BatchMode=yes labnuc 'sudo -n python3 -' <<'PY' | pnpm cf-os api "$@" add-model "$profile" -
import json
from pathlib import Path

key = Path("/etc/pistache/schoolos.env").read_text().strip().split("=", 1)[1]
print(json.dumps({
    "provider": "openai",
    "model": "pistache-auto",
    "apiUrl": "https://labnuc.tail1e1a32.ts.net:18891/v1",
    "apiToken": key,
    "contextWindow": 200000,
    "outputLimit": 8192,
}))
PY
