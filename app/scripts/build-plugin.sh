#!/usr/bin/env bash
# Build forgeworks-factorio-<version>.zip from app/plugins/forgeworks-factorio.
# Optional first argument: the MCP URL to put in mcp.json (ChatGPT needs your tunnel's https URL;
# the default 127.0.0.1 address only works for an agent on this computer).
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)"
# In the repository the plugin is in app/plugins/; in the release package it sits next to this script.
if [ -d "$dir/../plugins/forgeworks-factorio" ]; then src="$dir/../plugins/forgeworks-factorio"; else src="$dir/forgeworks-factorio"; fi
url="${1:-}"
version="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$src/plugin.json")"
out="${OUT_DIR:-$PWD}/forgeworks-factorio-$version.zip"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
cp -r "$src" "$work/forgeworks-factorio"
if [ -n "$url" ]; then
  case "$url" in https://*|http://127.0.0.1:*|http://localhost:*) ;; *) echo "URL must be https:// (or a local http address)" >&2; exit 2;; esac
  python3 - "$work/forgeworks-factorio/mcp.json" "$url" <<'PY'
import json, sys
p, url = sys.argv[1], sys.argv[2]
d = json.load(open(p)); d["mcpServers"]["local-bridge"]["url"] = url
json.dump(d, open(p, "w"), indent=2); open(p, "a").write("\n")
PY
fi
rm -f "$out"
(cd "$work/forgeworks-factorio" && zip -qr "$out" . -x '.*')
echo "$out"
