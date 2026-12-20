#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
sha256sum --strict -c SHA256SUMS
sha256sum --strict -c ADDON-SHA256SUMS
bash factorio/enable.sh
bash update.sh || { echo 'The bridge was updated, but the desktop update failed. Retry bash update.sh.' >&2; exit 1; }
