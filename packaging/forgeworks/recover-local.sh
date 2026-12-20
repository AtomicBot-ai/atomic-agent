#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
[[ $# -le 1 ]] || exit 2
sha256sum --strict -c SHA256SUMS
sha256sum --strict -c ADDON-SHA256SUMS >/dev/null
if [[ -n ${ATOMIC_AGENT_BIN:-} ]]; then
    echo 'ATOMIC_AGENT_BIN overrides the bundled agent. Close the desktop and unset it for this session first.' >&2
    exit 1
fi
image="$HOME/.local/opt/forgeworks-ai/Forgeworks-AI.AppImage"
for exe in /proc/[0-9]*/exe; do
    target=$(readlink "$exe" 2>/dev/null || true)
    case "$target" in
        */forgeworks-ai|*/forgeworks-ai\ \(deleted\)|*/resources/agent/atomic-agent)
            echo 'Close Forgeworks AI including its tray process before recovery.' >&2
            exit 1 ;;
    esac
done
probe() { /usr/bin/python3 -I -B -c 'import runpy,sys; sys.path.insert(0,"factorio"); runpy.run_path("factorio/recover.py",run_name="__main__")' "$@"; }
if ! cmp -s "$image" ./*.AppImage || ! probe; then
    echo 'Refreshing desktop and bridge from the verified package'
    bash update-local.sh
fi
cmp "$image" ./*.AppImage
echo 'Installed AppImage matches package'
probe "$@"
