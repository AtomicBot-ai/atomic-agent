#!/usr/bin/env bash
set -euo pipefail
[[ $EUID -ne 0 && -n ${HOME:-} && $HOME != / ]] || exit 2
[[ $# -eq 0 ]] || { echo 'Usage: bash install.sh' >&2; exit 2; }
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
shopt -s nullglob
images=(Forgeworks-AI-*-x86_64.AppImage)
[[ ${#images[@]} -eq 1 && $(uname -m) == x86_64 ]] || { echo 'Expected one Forgeworks AI x86_64 AppImage on an x86_64 host.' >&2; exit 1; }
image=${images[0]}
[[ -f SHA256SUMS ]] || exit 1
awk -v f="$image" '$2 == f || $2 == "*" f {print; n++} END {if(n!=1) exit 1}' SHA256SUMS | sha256sum --check --strict -
dest="$HOME/.local/opt/forgeworks-ai"
bin="$HOME/.local/bin"
apps="$HOME/.local/share/applications"
mkdir -p -- "$dest" "$bin" "$apps"
exec 9>"$dest/.install.lock"
flock -n 9 || { echo 'Another Forgeworks installation is in progress.' >&2; exit 1; }
tmp=$(mktemp "$dest/.install.XXXXXX")
trap 'rm -f -- "$tmp"' EXIT
install -m 755 -- "$image" "$tmp"
if [[ -f "$dest/Forgeworks-AI.AppImage" ]] && ! cmp -s "$tmp" "$dest/Forgeworks-AI.AppImage"; then
  backup=$(mktemp "$dest/.previous.XXXXXX")
  trap 'rm -f -- "$tmp" "$backup"' EXIT
  install -m 755 "$dest/Forgeworks-AI.AppImage" "$backup"
  mv -fT -- "$backup" "$dest/Forgeworks-AI.previous.AppImage"
  sha256sum "$dest/Forgeworks-AI.previous.AppImage" | cut -d' ' -f1 > "$dest/previous.sha256"
fi
mv -f -- "$tmp" "$dest/Forgeworks-AI.AppImage"
ln -sfn -- "$dest/Forgeworks-AI.AppImage" "$bin/forgeworks-ai"
# Desktop Exec uses double quotes; reject paths requiring additional escaping.
if [[ $HOME != *[\\\"\$\`%]* && $HOME != *$'\n'* ]]; then
  printf '[Desktop Entry]\nType=Application\nName=Forgeworks AI\nExec="%s"\nTerminal=false\nCategories=Utility;\n' "$bin/forgeworks-ai" > "$apps/forgeworks-ai.desktop"
else
  echo 'Desktop shortcut skipped: unsupported characters in home path.' >&2
fi
echo "Installed: $bin/forgeworks-ai"
