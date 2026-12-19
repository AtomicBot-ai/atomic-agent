#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
umask 077
unit=forgeworks-grok-mcp.service
base="$HOME/.local/share/forgeworks-local-bridge/0.10.0"
folder="$HOME/.config/systemd/user/$unit.d"
drop="$folder/90-forgeworks-factorio.conf"
marker='# Managed Forgeworks Factorio builder'
disable_builder() {
    [[ -f "$drop" && ! -L "$drop" && "$(head -1 "$drop")" == "$marker" ]] || return 1
    unlink "$drop"
    systemctl --user daemon-reload
    systemctl --user restart "$unit"
}
if [[ ${1:-} == rollback ]]; then disable_builder; exit; fi
[[ $EUID != 0 && "$HOME" =~ ^/home/[a-zA-Z0-9_-]+$ && -f "$base/bridge.py" ]]
systemctl --user is-active --quiet "$unit"
[[ ! -e "$drop" && ! -L "$drop" ]] || { echo 'Existing override left intact'; exit 1; }
dest=$(mktemp -d "$HOME/.local/share/forgeworks-factorio.XXXXXXXX")
/usr/bin/python3 -I -B stage.py "$base" "$dest"
mkdir -p "$folder"
printf '%s\n[Service]\nBindReadOnlyPaths=%s/bridge.py:%s/bridge.py\n' "$marker" "$dest" "$base" > "$dest/service.conf"
ln "$dest/service.conf" "$drop"
trap 'echo "Restoring original service"; disable_builder' EXIT
systemctl --user daemon-reload
systemctl --user restart "$unit"
/usr/bin/python3 -I -B verify.py "$dest/tools.json"
trap - EXIT
