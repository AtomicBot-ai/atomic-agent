#!/usr/bin/env bash
set -euo pipefail
[[ $# -eq 0 ]] || { echo 'Usage: bash update.sh (from a new verified release package)' >&2; exit 2; }
exec bash "$(dirname -- "${BASH_SOURCE[0]}")/install.sh"
