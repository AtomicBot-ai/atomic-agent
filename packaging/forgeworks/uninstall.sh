#!/usr/bin/env bash
set -euo pipefail
[[ $# -eq 0 || ( $# -eq 1 && $1 == --purge ) ]] || { echo 'Usage: bash uninstall.sh [--purge]' >&2; exit 2; }
[[ $EUID -ne 0 && -n ${HOME:-} && $HOME != / ]] || exit 2
if [[ ${1:-} == --purge ]]; then
  read -r -p 'Delete Forgeworks AI models, settings and conversations? Type PURGE: ' answer
  [[ $answer == PURGE ]] || exit 1
fi
rm -rf -- "$HOME/.local/opt/forgeworks-ai"
rm -f -- "$HOME/.local/bin/forgeworks-ai" "$HOME/.local/share/applications/forgeworks-ai.desktop"
if [[ ${1:-} == --purge ]]; then
  rm -rf -- "$HOME/.local/share/forgeworks-ai" "$HOME/.config/forgeworks-ai" "$HOME/.cache/forgeworks-ai"
fi
 echo 'Forgeworks AI removed.'
