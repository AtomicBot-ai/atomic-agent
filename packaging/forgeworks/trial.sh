#!/usr/bin/env bash
set -euo pipefail
[[ $EUID -ne 0 && $# -eq 0 ]] || exit 2
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
shopt -s nullglob
images=(Forgeworks-AI-*-x86_64.AppImage)
[[ ${#images[@]} -eq 1 ]] || exit 1
image=$PWD/${images[0]}
sha256sum -c --strict SHA256SUMS
[[ $(sha256sum "${images[0]}") == "$(cat SHA256SUMS)" ]] || exit 1
chmod u+x "$image"
if [[ -z ${XAUTHORITY:-} && -f "$HOME/.Xauthority" ]]; then export XAUTHORITY="$HOME/.Xauthority"; fi
trial_home=$(mktemp -d)
export HOME="$trial_home"
trap 'rm -rf -- "$trial_home"' EXIT
export XDG_CONFIG_HOME="$HOME/.config" XDG_CACHE_HOME="$HOME/.cache" XDG_DATA_HOME="$HOME/.local/share"
export ATOMIC_AGENT_STATE_DIR="$HOME/.local/share/forgeworks-ai"
unset ATOMIC_AGENT_DESKTOP_STATE_DIR
cd "$HOME"
"$image" --appimage-extract-and-run
