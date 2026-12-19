#!/usr/bin/env bash
set -euo pipefail
[[ $EUID -ne 0 ]] || { echo 'Run as non-root'; exit 1; }
src=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export HOME="$tmp/home"
mkdir -p "$HOME" "$tmp/package"
cp "$src"/{install,update,uninstall,rollback,trial}.sh "$tmp/package/"
cd "$tmp/package"
for script in *.sh; do bash -n "$script"; done
image=Forgeworks-AI-test-x86_64.AppImage
printf 'fixture one' > "$image"
sha256sum "$image" > SHA256SUMS
bash install.sh
cmp "$image" "$HOME/.local/bin/forgeworks-ai"
mkdir -p "$HOME/.local/share/forgeworks-ai"
touch "$HOME/.local/share/forgeworks-ai/keep"
printf 'fixture two' > "$image"
if bash update.sh; then echo 'Invalid checksum accepted'; exit 1; fi
sha256sum "$image" > SHA256SUMS
bash update.sh
cmp "$image" "$HOME/.local/bin/forgeworks-ai"
test "$(cat "$HOME/.local/opt/forgeworks-ai/Forgeworks-AI.previous.AppImage")" = 'fixture one'
bash update.sh
bash rollback.sh
test "$(cat "$HOME/.local/bin/forgeworks-ai")" = 'fixture one'
test -f "$HOME/.local/share/forgeworks-ai/keep"
bash update.sh
echo bad >> "$HOME/.local/opt/forgeworks-ai/Forgeworks-AI.previous.AppImage"
if bash rollback.sh; then exit 1; fi
cmp "$image" "$HOME/.local/bin/forgeworks-ai"
bash uninstall.sh
test -f "$HOME/.local/share/forgeworks-ai/keep"
test ! -e "$HOME/.local/bin/forgeworks-ai"
printf 'PURGE\n' | bash uninstall.sh --purge
test ! -e "$HOME/.local/share/forgeworks-ai"
echo 'Installer fixture checks passed'
