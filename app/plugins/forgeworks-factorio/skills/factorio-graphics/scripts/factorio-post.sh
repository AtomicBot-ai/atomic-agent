#!/usr/bin/env bash
# Post-process Blender renders for Factorio 2.x (pipeline from Malcolm Riley's unused-renders wiki).
#   factorio-post.sh icon  <render.png> <out.png> [size=64] [levels=4]   trimmed, padded icon + mipmap strip
#   factorio-post.sh sheet <out.png> <cols> <frame1.png> <frame2.png> ...  frames → one sheet (row-major)
#   factorio-post.sh slim  <file.png>...                                   8-bit RGBA + optipng -strip all
#   factorio-post.sh gray  <in.png> <out.png>                              grayscale (glow/mask/tint)
# Needs ImageMagick 7 (`magick`) or 6 (`convert`, `montage`, `identify`); optipng is used when present.
set -euo pipefail
if command -v magick >/dev/null; then IM=(magick); MONTAGE=(magick montage); IDENT=(magick identify)
else IM=(convert); MONTAGE=(montage); IDENT=(identify); fi
cmd="${1:-}"; shift || true
slim() { for f in "$@"; do "${IM[@]}" "$f" -depth 8 "PNG32:$f"; command -v optipng >/dev/null && optipng -quiet -o2 -strip all "$f" || true; done; }
case "$cmd" in
  icon)
    in="$1"; out="$2"; size="${3:-64}"; levels="${4:-4}"
    tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
    "${IM[@]}" "$in" -trim -filter triangle -resize "${size}x${size}" -resize 80% -gravity center -background none -extent "${size}x${size}" "PNG32:$tmp/0.png"
    parts=("$tmp/0.png"); s=$size
    for ((i = 1; i < levels; i++)); do s=$((s / 2)); "${IM[@]}" "$tmp/0.png" -filter triangle -resize "${s}x${s}" "PNG32:$tmp/$i.png"; parts+=("$tmp/$i.png"); done
    "${IM[@]}" "${parts[@]}" -background none -gravity north +append "PNG32:$out"
    slim "$out"; "${IDENT[@]}" -format '%f %wx%h\n' "$out" ;;
  sheet)
    out="$1"; cols="$2"; shift 2
    "${MONTAGE[@]}" "$@" -background none -geometry +0+0 -tile "${cols}x" "PNG32:$out"
    slim "$out"; "${IDENT[@]}" -format '%f %wx%h\n' "$out" ;;
  slim) slim "$@" ;;
  gray) "${IM[@]}" "$1" -colorspace gray "$2"; command -v optipng >/dev/null && optipng -quiet -strip all "$2" || true ;;
  *) sed -n '2,7p' "$0"; exit 2 ;;
esac
