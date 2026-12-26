#!/usr/bin/env bash
set -euo pipefail
[[ $EUID -ne 0 && -n ${HOME:-} && $HOME != / && $# -eq 0 ]] || exit 2
cd -- "$HOME/.local/opt/forgeworks-ai"
exec 9>.install.lock
flock -n 9 || { echo 'Another Forgeworks installation is in progress.' >&2; exit 1; }
previous=Forgeworks-AI.previous.AppImage
active=Forgeworks-AI.AppImage
[[ -f $previous && ! -L $previous && -x $previous && -f previous.sha256 ]] || {
  echo 'No verified previous installation is available.' >&2; exit 1;
}
[[ $(sha256sum "$previous" | cut -d' ' -f1) == "$(cat previous.sha256)" ]] || {
  echo 'The saved executable has changed. Keeping the current installation.' >&2; exit 1;
}
tmp=$(mktemp .rollback.XXXXXX)
trap 'rm -f -- "$tmp"' EXIT
install -m 755 "$previous" "$tmp"
mv -fT -- "$tmp" "$active"
echo 'Previous executable restored. Project and profile data were left in place.'
