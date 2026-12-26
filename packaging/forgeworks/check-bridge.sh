#!/usr/bin/env bash
set -eu
cd -- "$(dirname -- "$0")"
systemctl --user is-active forgeworks-grok-mcp.service
/usr/bin/python3 -I -B - <<'PY'
import sys, pathlib
sys.path.insert(0,str(pathlib.Path('factorio').resolve()))
import verify
_,catalog=verify.connect()
print('Port 8001 tool count',len(catalog))
verify.validate_catalog(catalog,[])
PY
