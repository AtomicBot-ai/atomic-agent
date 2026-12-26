#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
umask 077
unit=forgeworks-grok-mcp.service
base="$HOME/.local/share/forgeworks-local-bridge/0.10.0"
folder="$HOME/.config/systemd/user/$unit.d"
drop="$folder/90-forgeworks-factorio.conf"
marker='# Managed Forgeworks Factorio builder'
managed() {
    [[ -f "$drop" && ! -L "$drop" && -O "$drop" && "$(head -1 "$drop")" == "$marker" ]]
}
restart() {
    systemctl --user daemon-reload && systemctl --user restart "$unit"
}
if [[ ${1:-} == rollback ]]; then
    managed || exit 1
    unlink "$drop"
    restart
    exit
fi
[[ $EUID != 0 && "$HOME" =~ ^/home/[a-zA-Z0-9_-]+$ && -f "$base/bridge.py" ]]
systemctl --user is-active --quiet "$unit"
previous=
if [[ -e "$drop" || -L "$drop" ]]; then
    managed || { echo 'Unrecognised override left intact'; exit 1; }
    previous=$(sha256sum < "$drop")
fi
/usr/bin/python3 -I -B mod_lua.py --preflight
dest=$(mktemp -d "$HOME/.local/share/forgeworks-factorio.XXXXXXXX")
/usr/bin/python3 -I -B stage.py "$base" "$dest"
mkdir -p "$folder"
printf '%s\n[Service]\nBindReadOnlyPaths=%s/bridge.py:%s/bridge.py\nBindReadOnlyPaths=%s/factorio_test.py:%s/factorio_test.py\nBindReadOnlyPaths=%s/factorio_aio.py:%s/factorio_aio.py\n' "$marker" "$dest" "$base" "$dest" "$base" "$dest" "$base" > "$dest/service.conf"
restore() {
    echo "Restoring previous service configuration"
    if [[ -n "$previous" ]]; then
        mv -T "$saved" "$drop"
    else
        unlink "$drop"
    fi
    restart
}
if [[ -n "$previous" ]]; then
    saved=$(mktemp "$folder/.factorio-previous.XXXXXXXX")
    cp "$drop" "$saved"
    tmp=$(mktemp "$folder/.factorio-next.XXXXXXXX")
    cp "$dest/service.conf" "$tmp"
    managed && [[ "$(sha256sum < "$saved")" == "$previous" && "$(sha256sum < "$drop")" == "$previous" ]] || exit 1
    mv -T "$tmp" "$drop"
else
    ln "$dest/service.conf" "$drop"
fi
trap restore EXIT
restart
/usr/bin/python3 -I -B verify.py "$dest/tools.json"
trap - EXIT
if [[ -n "$previous" ]]; then unlink "$saved"; fi
echo 'Factorio MCP builder active. Reopen Forgeworks AI to refresh tool descriptions.'
if [[ -d "$dest/references" ]]; then echo "Local workflow references in $dest/references"; fi
