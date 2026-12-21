#!/usr/bin/env bash
# Install Forgeworks AI Next beside Forgeworks AI, for this user only.
#
#   ./install.sh            install or update (the newest AppImage next to this script)
#   ./install.sh uninstall  remove the app; chats, projects and settings are kept
#
# Installs to ~/.local/opt/forgeworks-ai-next, adds `forgeworks-ai-next` to
# ~/.local/bin and a menu entry. It never touches Forgeworks AI or the shared
# data folder (~/.local/share/forgeworks-ai).
set -euo pipefail
umask 022
here=$(cd -- "$(dirname -- "$0")" && pwd)
[[ $EUID -ne 0 || -n ${FORGEWORKS_INSTALL_AS_ROOT:-} ]] || { echo "Run this as your own user, not root." >&2; exit 1; }

opt="$HOME/.local/opt/forgeworks-ai-next"
bin="$HOME/.local/bin/forgeworks-ai-next"
desktop="$HOME/.local/share/applications/forgeworks-ai-next.desktop"
icon="$HOME/.local/share/icons/hicolor/128x128/apps/forgeworks-ai-next.png"

refresh_menu() {
  command -v update-desktop-database >/dev/null && update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
  command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -q "$HOME/.local/share/icons/hicolor" >/dev/null 2>&1 || true
}

if [[ ${1:-install} == uninstall ]]; then
  rm -f -- "$bin" "$desktop" "$icon" "$opt/Forgeworks-AI-Next.AppImage"
  rmdir -- "$opt" 2>/dev/null || true
  refresh_menu
  echo "Removed Forgeworks AI Next. Chats, projects and settings in ~/.local/share/forgeworks-ai are kept."
  exit 0
fi

shopt -s nullglob
images=("$here"/Forgeworks-AI-Next-*-x86_64.AppImage)
(( ${#images[@]} )) || { echo "No Forgeworks-AI-Next-*-x86_64.AppImage next to this script." >&2; exit 1; }
src=$(printf '%s\n' "${images[@]}" | sort -V | tail -n1)

mkdir -p -- "$opt" "$(dirname -- "$bin")" "$(dirname -- "$desktop")" "$(dirname -- "$icon")"
install -m 0755 -- "$src" "$opt/Forgeworks-AI-Next.AppImage.new"
mv -f -- "$opt/Forgeworks-AI-Next.AppImage.new" "$opt/Forgeworks-AI-Next.AppImage"
[[ -f "$here/forgeworks-ai-next.png" ]] && install -m 0644 -- "$here/forgeworks-ai-next.png" "$icon"

cat > "$bin.new" <<'LAUNCH'
#!/usr/bin/env bash
# Without FUSE an AppImage cannot mount itself; it can still run unpacked.
if ! command -v fusermount3 >/dev/null && ! command -v fusermount >/dev/null; then export APPIMAGE_EXTRACT_AND_RUN=1; fi
exec "$HOME/.local/opt/forgeworks-ai-next/Forgeworks-AI-Next.AppImage" "$@"
LAUNCH
chmod 0755 "$bin.new" && mv -f -- "$bin.new" "$bin"

cat > "$desktop.new" <<DESK
[Desktop Entry]
Type=Application
Name=Forgeworks AI Next
GenericName=AI development assistant
Comment=Forgeworks AI chats, projects and Factorio tools in a new window
Exec=$bin
Icon=forgeworks-ai-next
Terminal=false
Categories=Development;
StartupWMClass=Forgeworks-app
DESK
mv -f -- "$desktop.new" "$desktop"
refresh_menu

version=$(basename -- "$src"); version=${version#Forgeworks-AI-Next-}; version=${version%-x86_64.AppImage}
echo "Installed Forgeworks AI Next $version."
echo "  Start it from the menu, or run: forgeworks-ai-next"
[[ ":$PATH:" == *":$HOME/.local/bin:"* ]] || echo "  (~/.local/bin is not on your PATH; the menu entry still works.)"
if [[ ! -f "$HOME/.local/opt/forgeworks-ai/Forgeworks-AI.AppImage" ]]; then
  echo "  Note: Forgeworks AI is not installed at ~/.local/opt/forgeworks-ai. This app uses its agent;"
  echo "  install Forgeworks AI first, or set FORGEWORKS_APPIMAGE to where its AppImage is."
fi
