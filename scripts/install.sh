#!/usr/bin/env sh
# Install a released atomic-agent CLI (Node SEA) from GitHub Releases.
#
# Usage:
#   curl -fsSL https://atomicagent.io/install | sh
#
# Environment:
#   ATOMIC_AGENT_REPO=owner/atomic-agent   (default: AtomicBot-ai/atomic-agent)
#   ATOMIC_AGENT_VERSION=v0.1.0            (optional: pin a tag; default: latest)
#   ATOMIC_AGENT_INSTALL_DIR=path         (default: $HOME/.local/bin)
#   ATOMIC_AGENT_NO_PATH=1                 (optional: skip rc-file PATH update)
#   ATOMIC_AGENT_VERIFY_TIMEOUT=20         (optional: seconds to allow the macOS
#                                           `codesign --verify`; 0 skips it, the
#                                           Team ID pin below still runs)
#   ATOMIC_AGENT_TEAM_ID=XXXXXXXXXX        (optional: Apple Team ID the macOS
#                                           binary must be signed by; default:
#                                           ours for the default repo, none for a
#                                           fork; set it empty to turn the pin off)
#   ATOMIC_AGENT_EXPECTED_SHA256=<hex>     (set by `atomic-agent update` from the
#                                           release's signed SHA256SUMS; the
#                                           archive must hash to it)
#   ATOMIC_AGENT_INSTALL_FROM=reddit       (optional: where the install link was
#                                           found, for anonymous analytics)
#   ATOMIC_AGENT_INSTALL_PAGE=/blog/<slug>/ (optional: the atomicagent.io article
#                                           the install came from, for anonymous
#                                           analytics)

set -eu

# shellcheck disable=SC3043
# POSIX sh: local may not exist; we avoid local for dash compatibility.

REPO_DEFAULT="AtomicBot-ai/atomic-agent"

# Public half of the release signing key (SPKI PEM), the same value as
# RELEASE_SIGNING_PUBLIC_KEY in src/update/release-signature.ts. Empty until the
# key exists; then the installer checks the release's SHA256SUMS.sig with openssl
# when it can. See scripts/docs/bundling.md, "Release signature".
RELEASE_SIGNING_PUBLIC_KEY=""
# First release tag signed with RELEASE_SIGNING_KEY (e.g. v0.8.0), the same value
# as FIRST_SIGNED_VERSION in src/update/release-signature.ts; set it together with
# the key. From this tag on (and for "latest") a release without SHA256SUMS.sig is
# refused instead of trusting the .sha256 beside the archive. Left empty while a
# key is set, every release must be signed.
FIRST_SIGNED_VERSION=""
REPO="${ATOMIC_AGENT_REPO:-$REPO_DEFAULT}"
# The Apple Team ID the release workflow signs the macOS binary with
# (Developer ID Application: AtomicMail Systems OU). A fork signs with its
# own certificate, so the pin applies to the default repo only unless
# ATOMIC_AGENT_TEAM_ID names one. `-` (not `:-`) on purpose: an explicitly
# empty ATOMIC_AGENT_TEAM_ID turns the pin off instead of falling back to ours.
TEAM_ID_DEFAULT="MU9G7XKJUL"
if [ "$REPO" = "$REPO_DEFAULT" ]; then
  EXPECTED_TEAM_ID="${ATOMIC_AGENT_TEAM_ID-$TEAM_ID_DEFAULT}"
else
  EXPECTED_TEAM_ID="${ATOMIC_AGENT_TEAM_ID:-}"
fi
VERSION="${ATOMIC_AGENT_VERSION:-}"
INSTALL_DIR="${ATOMIC_AGENT_INSTALL_DIR:-$HOME/.local/bin}"

# Where the install link was found, for anonymous analytics
# (`install_source`). `curl ... | sh` cannot see its own URL, so
# atomicagent.io/install?from=<tag> fills in the empty value on the next line
# before serving this script. Keep that line exactly as it is.
INSTALL_FROM_TAG=""
INSTALL_FROM="${ATOMIC_AGENT_INSTALL_FROM:-$INSTALL_FROM_TAG}"

if command -v uname >/dev/null 2>&1; then
  OS_NAME="$(uname -s)"
  MACHINE="$(uname -m)"
else
  echo "this installer requires uname" >&2
  exit 1
fi

case "$OS_NAME" in
  Darwin) ;;
  Linux) ;;
  *)
    echo "unsupported OS: $OS_NAME (this script supports macOS and Linux)" >&2
    echo "on Windows, download the zip from GitHub Releases for this repo." >&2
    exit 1
    ;;
esac

case "$MACHINE" in
  arm64|aarch64) ARCH=arm64 ;;
  x86_64|amd64) ARCH=x64 ;;
  *) echo "unsupported arch: $MACHINE" >&2; exit 1 ;;
esac

if [ "$OS_NAME" = "Darwin" ]; then
  SLUG="darwin-${ARCH}"
  ARCHIVE_EXT="tar.gz"
elif [ "$OS_NAME" = "Linux" ]; then
  SLUG="linux-${ARCH}"
  ARCHIVE_EXT="tar.gz"
fi

have() {
  command -v "$1" >/dev/null 2>&1
}

# Progress UI ---------------------------------------------------------------
#
# curl's default meter paints a three-line table (two header rows plus the
# data row) per transfer, so a plain install scrolls six lines of numbers.
# Both fetchers are silenced below and progress is drawn here instead: a
# single line, redrawn in place, terminated by exactly one newline.
#
# Degrades in this order: no TTY (CI logs, `| tee`) prints one plain line and
# no bar; NO_COLOR or TERM=dumb keeps the bar but drops the colour; a
# non-UTF-8 locale swaps the block glyphs for ASCII.

UI_TTY=0
UI_COLOUR=0
[ -t 1 ] && UI_TTY=1

# Keep a handle on the real stdout. Inside a command substitution fd 1 is the
# capture pipe, so terminal queries made there must go through this instead.
exec 3>&1
if [ "$UI_TTY" = "1" ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != "dumb" ]; then
  UI_COLOUR=1
fi

if [ "$UI_COLOUR" = "1" ]; then
  # Atomic blue (#0b63f6), 24-bit where the terminal advertises it.
  case "${COLORTERM:-}" in
    truecolor|24bit) C_ACCENT="$(printf '\033[38;2;11;99;246m')" ;;
    *) C_ACCENT="$(printf '\033[38;5;33m')" ;;
  esac
  C_TRACK="$(printf '\033[38;5;239m')"
  C_DIM="$(printf '\033[2m')"
  C_OFF="$(printf '\033[0m')"
else
  C_ACCENT=""
  C_TRACK=""
  C_DIM=""
  C_OFF=""
fi

case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in
  *[Uu][Tt][Ff]8* | *[Uu][Tt][Ff]-8*)
    BAR_FULL="█"
    BAR_EMPTY="░"
    ;;
  *)
    BAR_FULL="#"
    BAR_EMPTY="-"
    ;;
esac

# Terminal width. Both obvious approaches are wrong inside the command
# substitution that captures this value: fd 1 is the pipe, not the terminal,
# so `stty size` sees nothing, and `tput cols` falls back to the terminfo
# default of 80 regardless of the real window. fd 3 (duped from stdout above)
# still refers to the terminal, so ask through that.
term_cols() {
  _tc="${COLUMNS:-}"
  case "$_tc" in
    '' | *[!0-9]*) _tc="" ;;
  esac
  if [ -z "$_tc" ] && have stty; then
    _tc="$(stty size <&3 2>/dev/null | awk '{ print $2 }')"
    case "$_tc" in
      '' | *[!0-9]*) _tc="" ;;
    esac
  fi
  if [ -z "$_tc" ] && have tput; then
    _tc="$(tput cols 2>/dev/null || echo '')"
    case "$_tc" in
      '' | *[!0-9]*) _tc="" ;;
    esac
  fi
  [ -n "$_tc" ] || _tc=80
  printf '%s' "$_tc"
}

# Line budget: the label, percentage and byte counter take ~52 columns; the
# bar gets what is left, so a narrow window still renders on one line.
BAR_WIDTH=16
if [ "$UI_TTY" = "1" ]; then
  _cols="$(term_cols)"
  if [ "$_cols" -ge 100 ]; then
    BAR_WIDTH=24
  elif [ "$_cols" -lt 78 ]; then
    BAR_WIDTH=8
  fi
fi

file_size() {
  _fs=0
  if [ -f "$1" ]; then
    _fs="$(wc -c < "$1" 2>/dev/null | tr -d ' \t' || echo 0)"
  fi
  case "$_fs" in
    '' | *[!0-9]*) _fs=0 ;;
  esac
  printf '%s' "$_fs"
}

# Total transfer size, or 0 when the server does not say. Redirects are
# followed so this reports the length of the object, not of the 302.
content_length() {
  have curl || { printf '0'; return 0; }
  curl -fsIL --retry 2 "$1" 2>/dev/null | awk '
    { if (tolower($1) == "content-length:") { v = $2; gsub(/\r/, "", v) } }
    END { print (v == "" ? 0 : v) }
  '
}

render_progress() {
  # $1 label, $2 bytes so far, $3 total bytes (0 when unknown)
  _bar="$(awk -v label="$1" -v got="$2" -v total="$3" -v w="$BAR_WIDTH" \
    -v full="$BAR_FULL" -v empty="$BAR_EMPTY" \
    -v a="$C_ACCENT" -v t="$C_TRACK" -v d="$C_DIM" -v o="$C_OFF" '
    function human(b) {
      if (b < 1024) return sprintf("%d B", b)
      if (b < 1048576) return sprintf("%.0f KB", b / 1024)
      return sprintf("%.1f MB", b / 1048576)
    }
    BEGIN {
      if (total <= 0) {
        printf "%s  %s%s%s", label, d, human(got), o
        exit
      }
      frac = got / total
      if (frac > 1) frac = 1
      n = int(frac * w + 0.5)
      done = ""; left = ""
      for (i = 0; i < n; i++) done = done full
      for (i = n; i < w; i++) left = left empty
      printf "%s  %s%s%s%s%s%s  %3d%%  %s%s of %s%s", \
        label, a, done, o, t, left, o, int(frac * 100 + 0.5), d, human(got), human(total), o
    }
  ')"
  printf '\r%s\033[K' "$_bar"
}

fetch() {
  # Silent transfer; the caller owns all output.
  if have curl; then
    curl -fsS -L --retry 3 -o "$2" "$1"
  else
    wget -q -O "$2" "$1"
  fi
}

download() {
  # $1 url, $2 destination, $3 label (omit for a silent transfer)
  _url="$1"
  _out="$2"
  _label="${3:-}"

  if ! have curl && ! have wget; then
    echo "install curl or wget" >&2
    exit 1
  fi

  # Small side files (checksums) and non-interactive runs get no bar.
  if [ -z "$_label" ]; then
    fetch "$_url" "$_out"
    return 0
  fi
  if [ "$UI_TTY" != "1" ]; then
    printf '%s\n' "$_label"
    fetch "$_url" "$_out"
    return 0
  fi

  _total="$(content_length "$_url")"
  : > "$_out"

  fetch "$_url" "$_out" &
  _dl_pid=$!

  while kill -0 "$_dl_pid" 2>/dev/null; do
    render_progress "$_label" "$(file_size "$_out")" "$_total"
    sleep 0.2
  done

  if wait "$_dl_pid"; then
    render_progress "$_label" "$(file_size "$_out")" "$_total"
    printf '\n'
  else
    _rc=$?
    printf '\r\033[K'
    echo "download failed: $_url" >&2
    exit "$_rc"
  fi
}

# Signature check -----------------------------------------------------------
#
# macOS runs a first-sight Gatekeeper/XProtect scan of a newly written
# executable the first time anything asks about its signature, and codesign
# blocks -- at ~0% CPU, so it does not even look busy -- until that scan
# lands. On a 140 MB SEA binary that is routinely minutes: measured 4m59s on
# an idle M-series laptop, against 0.2s for a codesign of the very same bytes
# at a path the scanner has already seen.
#
# This check used to run inline and silently, so a perfectly healthy install
# printed the checksum line and then sat there with a bare cursor. People read
# that as a hang and pressed Ctrl-C -- which left them with no atomic-agent at
# all. That is the failure this bounds: show the wait, cap it, and never let
# it be the reason an install ends with nothing installed.
#
# A timeout is not a verification failure. The sha256 compared above already
# proves these bytes are the ones the release published; codesign is a second
# opinion on the same question. So a timeout warns and proceeds, while a
# codesign that actually returns non-zero still aborts -- a binary whose pages
# do not match its signature is SIGKILLed by the kernel on launch, and saying
# so here beats letting the user discover it.
#
# The Team ID pin (verify_team_id) is not part of that budget: it reads the
# signature with `codesign -dv`, which does not wait for the scan, so it runs
# after a pass, after a timeout and with the check switched off alike.
VERIFY_TIMEOUT="${ATOMIC_AGENT_VERIFY_TIMEOUT:-20}"
case "$VERIFY_TIMEOUT" in
  '' | *[!0-9]*) VERIFY_TIMEOUT=20 ;;
esac

render_wait() {
  # $1 label, $2 elapsed seconds, $3 budget seconds
  _wb="$(awk -v label="$1" -v got="$2" -v total="$3" -v w="$BAR_WIDTH" \
    -v full="$BAR_FULL" -v empty="$BAR_EMPTY" \
    -v a="$C_ACCENT" -v t="$C_TRACK" -v d="$C_DIM" -v o="$C_OFF" '
    BEGIN {
      frac = (total <= 0 ? 0 : got / total)
      if (frac > 1) frac = 1
      n = int(frac * w + 0.5)
      done = ""; left = ""
      for (i = 0; i < n; i++) done = done full
      for (i = n; i < w; i++) left = left empty
      printf "%s  %s%s%s%s%s%s  %s%ds%s", \
        label, a, done, o, t, left, o, d, got, o
    }
  ')"
  printf '\r%s\033[K' "$_wb"
}

verify_signature() {
  # $1 path to the extracted binary. Returns 0 when the install should
  # continue; exits only on a definite signature failure.
  _vs_file="$1"
  if [ "$OS_NAME" != "Darwin" ]; then
    return 0
  fi
  if ! have codesign; then
    return 0
  fi
  if [ "$VERIFY_TIMEOUT" -le 0 ]; then
    verify_team_id "$_vs_file"
    return 0
  fi

  _vs_label="checking signature"
  _vs_rc_file="$WORK/codesign.rc"
  rm -f "$_vs_rc_file"

  # The exit status of a killed background job is not recoverable from
  # `wait`, so the subshell writes codesign's own status where the parent
  # can read it. An absent file therefore means "killed", not "passed".
  #
  # `|| _rc=$?` is load-bearing: the subshell inherits `set -e`, so a bare
  # failing codesign would kill it on the spot and the status line would
  # never be written -- which reads to the parent exactly like a pass.
  (
    _rc=0
    codesign --verify --strict "$_vs_file" >/dev/null 2>&1 || _rc=$?
    echo "$_rc" > "$_vs_rc_file"
  ) &
  _vs_pid=$!

  if [ "$UI_TTY" != "1" ]; then
    printf '%s\n' "$_vs_label"
  fi

  _vs_waited=0
  while kill -0 "$_vs_pid" 2>/dev/null; do
    if [ "$_vs_waited" -ge "$VERIFY_TIMEOUT" ]; then
      kill "$_vs_pid" 2>/dev/null || true
      wait "$_vs_pid" 2>/dev/null || true
      if [ "$UI_TTY" = "1" ]; then
        printf '\r\033[K'
      fi
      echo "signature check exceeded ${VERIFY_TIMEOUT}s and was skipped."
      echo "  (macOS scans a newly written 140 MB executable the first time it is asked;"
      echo "   the sha256 checksum above already verified this download.)"
      verify_team_id "$_vs_file"
      return 0
    fi
    if [ "$UI_TTY" = "1" ]; then
      render_wait "$_vs_label" "$_vs_waited" "$VERIFY_TIMEOUT"
    fi
    sleep 1
    _vs_waited=$((_vs_waited + 1))
  done
  wait "$_vs_pid" 2>/dev/null || true

  _vs_rc="$(cat "$_vs_rc_file" 2>/dev/null || echo 0)"
  case "$_vs_rc" in
    '' | *[!0-9]*) _vs_rc=0 ;;
  esac
  if [ "$UI_TTY" = "1" ]; then
    render_wait "$_vs_label" "$_vs_waited" "$VERIFY_TIMEOUT"
    printf '\n'
  fi
  if [ "$_vs_rc" -ne 0 ]; then
    echo "error: downloaded binary failed 'codesign --verify --strict'; aborting" >&2
    exit 1
  fi
  verify_team_id "$_vs_file"
  return 0
}

verify_team_id() {
  # $1 path to the extracted binary. A valid signature only proves the
  # bytes match SOME certificate: pin the Team ID too, so a binary re-signed
  # with someone else's Developer ID is refused (ATO-760). A binary with no
  # Team ID at all -- ad hoc ("Signature=adhoc", "TeamIdentifier=not set")
  # or unsigned -- is refused as well: anyone can produce one, and every
  # release is signed with our Developer ID. `codesign -dv` only reads the
  # embedded signature, so it does not wait for the first-sight scan.
  if [ -z "$EXPECTED_TEAM_ID" ]; then
    return 0
  fi
  _vt_team="$(codesign -dv "$1" 2>&1 | awk -F= '/^TeamIdentifier=/ { print $2; exit }' || true)"
  case "$_vt_team" in
    '' | 'not set')
      echo "error: downloaded binary has no Apple Team ID (ad-hoc signed or unsigned), expected ${EXPECTED_TEAM_ID}; aborting" >&2
      echo "  (a fork that ships ad-hoc builds can set ATOMIC_AGENT_TEAM_ID='' to skip this check)" >&2
      exit 1
      ;;
  esac
  if [ "$_vt_team" != "$EXPECTED_TEAM_ID" ]; then
    echo "error: downloaded binary is signed by Apple Team ID ${_vt_team}, expected ${EXPECTED_TEAM_ID}; aborting" >&2
    echo "  (set ATOMIC_AGENT_TEAM_ID to the Team ID your fork signs with)" >&2
    exit 1
  fi
  return 0
}

BASE="https://github.com/${REPO}"
if [ -n "$VERSION" ]; then
  TAR_NAME="atomic-agent-${SLUG}.${ARCHIVE_EXT}"
  TAR_URL="${BASE}/releases/download/${VERSION}/${TAR_NAME}"
  SHA_URL="${BASE}/releases/download/${VERSION}/${TAR_NAME}.sha256"
else
  TAR_NAME="atomic-agent-${SLUG}.${ARCHIVE_EXT}"
  TAR_URL="${BASE}/releases/latest/download/${TAR_NAME}"
  SHA_URL="${BASE}/releases/latest/download/${TAR_NAME}.sha256"
fi

# Preflight: is there a build for this platform at all?
#
# Not every release carries every slug the installer can *name*: releases up
# to v0.7.0 have no darwin-x64 build (ATO-682 added it to the release
# matrix), so an Intel Mac pinning one of them with --version used to reach
# `download` and die on a bare "download failed: <url>" with a 404 behind it
# and no hint that the binary had never existed. Say so instead, and say what
# to do about it.
#
# Only a literal 404 counts as "not published". Everything else — offline
# (000), a proxy, a 5xx, no curl at all — falls through to the real
# download, which reports failures as it always has. curl's own exit code
# is no good here: a 404 after -L follows the release redirect surfaces as
# 56, not 22, so read the status directly.
asset_missing() {
  have curl || return 1
  _am_code="$(curl -sIL --retry 2 -o /dev/null -w '%{http_code}' "$1" 2>/dev/null || echo 000)"
  [ "$_am_code" = "404" ]
}

no_build_published() {
  echo "no published build for ${SLUG}." >&2
  echo >&2
  if [ "$SLUG" = "darwin-x64" ]; then
    echo "this release has no macOS Intel binary (older releases were Apple Silicon only)," >&2
    echo "and the Apple Silicon build will not run on this machine. Install the" >&2
    echo "latest release instead (run the installer without --version), or see:" >&2
    echo "  https://github.com/${REPO}/releases" >&2
  else
    echo "${TAR_NAME} is not attached to this release. See what is published:" >&2
    echo "  https://github.com/${REPO}/releases" >&2
  fi
  echo >&2
  echo "to run atomic-agent here, build it from source (needs Node 25.7+):" >&2
  echo "  git clone https://github.com/${REPO}.git" >&2
  echo "  cd atomic-agent && npm install && npm run build" >&2
  echo "  node dist/cli/index.js" >&2
  exit 1
}

if asset_missing "$TAR_URL"; then
  no_build_published
fi

TMPDIR="${TMPDIR:-/tmp}"
WORK="$(mktemp -d "$TMPDIR/atomic-agent-install.XXXXXX")"
TMP_BIN=""

# Ctrl-C used to leave a 140 MB .atomic-agent.tmp.NNN orphan in the install
# dir, because only the work dir was cleaned and only on a normal exit. POSIX
# sh does not run the EXIT trap for an uncaught signal, so INT/TERM are wired
# up explicitly. cleanup is idempotent; the re-entry from `exit` is harmless.
cleanup() {
  rm -rf "$WORK"
  if [ -n "${TMP_BIN:-}" ]; then
    rm -f "$TMP_BIN"
  fi
}
trap 'cleanup' EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

download "$TAR_URL" "$WORK/${TAR_NAME}" "downloading atomic-agent"
download "$SHA_URL" "$WORK/${TAR_NAME}.sha256"

# The checksum is not optional: an archive that cannot be verified is not
# installed, the same as install.ps1. It used to warn and carry on when
# neither shasum nor sha256sum existed, installing whatever arrived.
if command -v shasum >/dev/null 2>&1; then
  (cd "$WORK" && shasum -a 256 -c "${TAR_NAME}.sha256")
elif command -v sha256sum >/dev/null 2>&1; then
  (cd "$WORK" && sha256sum -c "${TAR_NAME}.sha256")
elif command -v openssl >/dev/null 2>&1; then
  # The .sha256 file is `shasum -a 256` style: "<hex>  <filename>".
  EXPECTED_SHA="$(awk 'NR == 1 { print tolower($1) }' "$WORK/${TAR_NAME}.sha256")"
  ACTUAL_SHA="$(openssl dgst -sha256 -r "$WORK/${TAR_NAME}" | awk '{ print tolower($1) }')"
  if [ -z "$EXPECTED_SHA" ] || [ "$EXPECTED_SHA" != "$ACTUAL_SHA" ]; then
    echo "checksum mismatch for ${TAR_NAME}" >&2
    echo "  expected: ${EXPECTED_SHA:-<none>}" >&2
    echo "  actual:   ${ACTUAL_SHA}" >&2
    exit 1
  fi
  echo "${TAR_NAME}: OK"
else
  echo "error: cannot verify the download: none of shasum, sha256sum or openssl is installed." >&2
  echo "install one of them (for example coreutils, which provides sha256sum) and run the installer again." >&2
  exit 1
fi

sha256_of() {
  if have shasum; then
    shasum -a 256 "$1" | awk '{ print tolower($1) }'
  elif have sha256sum; then
    sha256sum "$1" | awk '{ print tolower($1) }'
  else
    openssl dgst -sha256 -r "$1" | awk '{ print tolower($1) }'
  fi
}

require_sha() {
  # $1 expected digest, $2 where it came from
  _rs_actual="$(sha256_of "$WORK/${TAR_NAME}")"
  _rs_expected="$(printf '%s' "$1" | tr 'A-F' 'a-f')"
  if [ "$_rs_actual" != "$_rs_expected" ]; then
    echo "checksum mismatch for ${TAR_NAME} against $2" >&2
    echo "  expected: ${_rs_expected}" >&2
    echo "  actual:   ${_rs_actual}" >&2
    exit 1
  fi
}

# The .sha256 above lives in the same release as the archive, so whoever can
# replace one can replace both. `atomic-agent update` checks the release's
# signed SHA256SUMS first and passes the archive's digest down here.
if [ -n "${ATOMIC_AGENT_EXPECTED_SHA256:-}" ]; then
  require_sha "$ATOMIC_AGENT_EXPECTED_SHA256" "the signed SHA256SUMS"
  echo "${TAR_NAME}: matches the signed SHA256SUMS"
fi

# Exit 0 when tag $1 (empty = latest) must ship SHA256SUMS.sig: no cutoff set,
# latest, a tag that does not parse, or one at or after FIRST_SIGNED_VERSION.
signature_required() {
  [ -n "$1" ] && [ -n "$FIRST_SIGNED_VERSION" ] || return 0
  printf '%s %s\n' "$1" "$FIRST_SIGNED_VERSION" | awk '
    function core(v, out,   n, p, i) {
      sub(/^[vV]/, "", v); sub(/[-+].*/, "", v)
      n = split(v, p, ".")
      if (n < 3) return 0
      for (i = 1; i <= 3; i++) { if (p[i] !~ /^[0-9]+$/) return 0; out[i] = p[i] + 0 }
      return 1
    }
    {
      if (!core($1, t) || !core($2, f)) exit 0
      for (i = 1; i <= 3; i++) { if (t[i] > f[i]) exit 0; if (t[i] < f[i]) exit 1 }
      exit 0
    }'
}

# Signed SHA256SUMS on a fresh install. Needs an embedded key, a release that
# ships SHA256SUMS.sig, and an openssl with Ed25519 (`pkeyutl -rawin`, OpenSSL
# 3; the LibreSSL in macOS has neither, and is skipped with a note). A missing
# signature is refused from FIRST_SIGNED_VERSION on, so stripping the .sig does
# not fall back to the forgeable .sha256.
if [ -n "$RELEASE_SIGNING_PUBLIC_KEY" ]; then
  SIG_BASE="${TAR_URL%/*}"
  if ! have curl; then
    echo "note: release signature is checked only with curl; sha256 was checked."
  elif ! have openssl || ! openssl pkeyutl -help 2>&1 | grep -q -- '-rawin'; then
    echo "note: openssl with Ed25519 not found; release signature not checked (sha256 was)."
  elif asset_missing "${SIG_BASE}/SHA256SUMS.sig"; then
    if signature_required "$VERSION"; then
      echo "error: release ${VERSION:-latest} ships no SHA256SUMS.sig, but releases from ${FIRST_SIGNED_VERSION:-the embedded key} on must be signed; aborting" >&2
      exit 1
    fi
    echo "note: ${VERSION} predates the first signed release (${FIRST_SIGNED_VERSION}) and ships no SHA256SUMS.sig; release signature not checked."
  else
    download "${SIG_BASE}/SHA256SUMS.sig" "$WORK/SHA256SUMS.sig"
    download "${SIG_BASE}/SHA256SUMS" "$WORK/SHA256SUMS"
    printf '%s\n' "$RELEASE_SIGNING_PUBLIC_KEY" > "$WORK/release-signing.pub.pem"
    if ! openssl pkeyutl -verify -pubin -inkey "$WORK/release-signing.pub.pem" -rawin \
      -in "$WORK/SHA256SUMS" -sigfile "$WORK/SHA256SUMS.sig" >/dev/null 2>&1; then
      echo "error: SHA256SUMS.sig does not verify against the release signing key; aborting" >&2
      exit 1
    fi
    SIGNED_SHA="$(awk -v n="$TAR_NAME" '{ f = $2; sub(/^[*]/, "", f); sub(/^[.][/]/, "", f); if (f == n) { print $1; exit } }' "$WORK/SHA256SUMS")"
    if [ -z "$SIGNED_SHA" ]; then
      echo "error: the signed SHA256SUMS does not list ${TAR_NAME}; aborting" >&2
      exit 1
    fi
    require_sha "$SIGNED_SHA" "the signed SHA256SUMS"
    echo "${TAR_NAME}: release signature OK"
  fi
fi

(cd "$WORK" && tar -xzf "${TAR_NAME}")

# Archive root is a single directory: <slug>/
STAGE="$WORK/${SLUG}"
if [ ! -d "$STAGE" ]; then
  echo "unexpected archive layout (expected top-level $SLUG/); contents:" >&2
  ls -la "$WORK" >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR"

# Sweep orphans left by installs interrupted before the cleanup trap above
# existed. Each one is a full copy of the binary -- 140 MB a piece.
rm -f "$INSTALL_DIR"/.atomic-agent.tmp.* 2>/dev/null || true
rm -f "$INSTALL_DIR"/.atomic-agent.exe.tmp.* 2>/dev/null || true

# Atomically replace a directory next to the binary. Copies the fresh tree
# into a temp sibling, removes the old tree (unlinked inodes survive for any
# running process that still maps them), then rename(2)s the new tree in.
# Never overwrites individual files in place under a live process.
replace_dir() {
  _rd_src="$1"
  _rd_dst="$2"
  [ -d "$_rd_src" ] || return 0
  _rd_tmp="${_rd_dst}.tmp.$$"
  rm -rf "$_rd_tmp"
  cp -R "$_rd_src" "$_rd_tmp"
  rm -rf "$_rd_dst"
  mv -f "$_rd_tmp" "$_rd_dst"
}

# Install binary, grammars, native prebuilds, and vendor/ next to the binary.
#
# The binary is written atomically: copy into a temp sibling, then rename(2)
# the new inode over the old name. An in-place `cp -f` would truncate and
# rewrite the SAME inode the running process is still executing from, which
# corrupts the mmap'd code pages — the kernel then faults a page whose content
# no longer matches the (valid) code signature and kills the process with
# SIGKILL in the CODESIGNING namespace ("invalid signature (code or signature
# have been modified)" / "Invalid Page"). A self-update never restarts the
# process, so the live binary MUST keep its own inode.
if [ -f "$STAGE/atomic-agent" ]; then
  # Verify the archive copy, before a single byte is written into the install
  # dir: a check that fails (or is interrupted) then leaves whatever is
  # already installed exactly as it was.
  verify_signature "$STAGE/atomic-agent"
  TMP_BIN="$INSTALL_DIR/.atomic-agent.tmp.$$"
  cp -f "$STAGE/atomic-agent" "$TMP_BIN"
  chmod 755 "$TMP_BIN" 2>/dev/null || true
  mv -f "$TMP_BIN" "$INSTALL_DIR/atomic-agent"
  TMP_BIN=""
elif [ -f "$STAGE/atomic-agent.exe" ]; then
  TMP_BIN="$INSTALL_DIR/.atomic-agent.exe.tmp.$$"
  cp -f "$STAGE/atomic-agent.exe" "$TMP_BIN"
  mv -f "$TMP_BIN" "$INSTALL_DIR/atomic-agent.exe"
  TMP_BIN=""
else
  echo "binary not found in archive under $STAGE" >&2
  exit 1
fi

# Short alias: `atag` is the same binary under a shorter name. A relative
# symlink keeps the install dir movable, and because it points at a sibling
# the runtime still resolves grammars/, starter-skills/, vendor/ and
# node_modules/ next to the binary (dirname(process.execPath)) — execPath
# reports the resolved target, not the link. Falls back to a copy on
# filesystems without symlinks.
link_alias() {
  # $1 target file name (sibling), $2 alias path
  ln -sfn "$1" "$2" 2>/dev/null || cp -f "$INSTALL_DIR/$1" "$2"
}

if [ -f "$INSTALL_DIR/atomic-agent" ]; then
  link_alias atomic-agent "$INSTALL_DIR/atag"
elif [ -f "$INSTALL_DIR/atomic-agent.exe" ]; then
  link_alias atomic-agent.exe "$INSTALL_DIR/atag.exe"
fi

replace_dir "$STAGE/grammars" "$INSTALL_DIR/grammars"
# Built-in starter skills. The runtime resolves them next to the binary
# (see resolveStarterSkillsSourceDir / seedStarterSkillsIfMissing) and
# copies them into the stateDir on each boot. Without this the skills
# folder is never created on first launch.
replace_dir "$STAGE/starter-skills" "$INSTALL_DIR/starter-skills"
replace_dir "$STAGE/assets" "$INSTALL_DIR/assets"
replace_dir "$STAGE/vendor" "$INSTALL_DIR/vendor"
replace_dir "$STAGE/prebuilds" "$INSTALL_DIR/prebuilds"
# better-sqlite3 (+ bindings + file-uri-to-path) runtime tree. The SEA
# binary's `createRequire` resolver (see src/native/load-better-sqlite3.ts)
# looks these up under `node_modules/` next to the binary.
replace_dir "$STAGE/node_modules" "$INSTALL_DIR/node_modules"

add_to_path() {
  _dir="$1"

  PATH_STATUS="added"
  RC_FILE=""

  case ":${PATH:-}:" in
    *":${_dir}:"*)
      PATH_STATUS="present"
      return 0
      ;;
  esac

  if [ "${ATOMIC_AGENT_NO_PATH:-0}" = "1" ]; then
    PATH_STATUS="manual"
    echo "add to PATH: export PATH=\"${_dir}:\$PATH\""
    return 0
  fi

  _shell_name=""
  if [ -n "${SHELL:-}" ]; then
    _shell_name="$(basename "$SHELL")"
  fi

  # Prefer literal $HOME in the rc line for portability when using the default dir.
  if [ "$_dir" = "$HOME/.local/bin" ]; then
    _path_expr='$HOME/.local/bin'
  else
    _path_expr="$_dir"
  fi

  case "$_shell_name" in
    zsh)
      _rc="$HOME/.zshrc"
      _line="export PATH=\"${_path_expr}:\$PATH\""
      ;;
    bash)
      if [ "$OS_NAME" = "Darwin" ]; then
        _rc="$HOME/.bash_profile"
      else
        _rc="$HOME/.bashrc"
      fi
      _line="export PATH=\"${_path_expr}:\$PATH\""
      ;;
    fish)
      _rc="$HOME/.config/fish/config.fish"
      _line="set -gx PATH ${_path_expr} \$PATH"
      ;;
    *)
      _rc="$HOME/.profile"
      _line="export PATH=\"${_path_expr}:\$PATH\""
      ;;
  esac

  _marker="# added by atomic-agent installer"
  RC_FILE="$_rc"

  mkdir -p "$(dirname "$_rc")"
  [ -f "$_rc" ] || : > "$_rc"

  if grep -qsF "$_marker" "$_rc" 2>/dev/null; then
    echo "PATH entry already present in $_rc"
    return 0
  fi

  {
    printf '\n%s\n%s\n' "$_marker" "$_line"
  } >> "$_rc"

  echo "added ${_dir} to PATH via ${_rc}"
}

# Install channel marker for anonymous analytics (`install_channel`). The
# file holds one fixed word and nothing else. Only an empty marker or one
# of the two install-script words is overwritten; any other value is left
# alone.
record_install_channel() {
  _state_dir="${ATOMIC_AGENT_STATE_DIR:-$HOME/.atomic-agent}"
  _channel_file="$_state_dir/install-channel"
  if [ -f "$_channel_file" ]; then
    _existing="$(head -n 1 "$_channel_file" 2>/dev/null || true)"
    case "$_existing" in
      ""|curl_sh|curl_ps1) ;;
      *) return 0 ;;
    esac
  fi
  mkdir -p "$_state_dir" 2>/dev/null || return 0
  printf 'curl_sh\n' > "$_channel_file" 2>/dev/null || true
}

record_install_channel

# Install source marker for anonymous analytics (`install_source`). The file
# holds one word from the fixed list below and nothing else; any other value
# is never written. The first recorded source is kept, so an update or a
# reinstall from another link does not move the install to a new source.
record_install_source() {
  _from="$(printf '%s' "$INSTALL_FROM" | tr '[:upper:]' '[:lower:]')"
  case "$_from" in
    x|reddit|github|email|site|discord|hn|youtube|other) ;;
    *) return 0 ;;
  esac
  _state_dir="${ATOMIC_AGENT_STATE_DIR:-$HOME/.atomic-agent}"
  _source_file="$_state_dir/install-source"
  if [ -f "$_source_file" ]; then
    _existing="$(head -n 1 "$_source_file" 2>/dev/null || true)"
    case "$_existing" in
      x|reddit|github|email|site|discord|hn|youtube|other) return 0 ;;
    esac
  fi
  mkdir -p "$_state_dir" 2>/dev/null || return 0
  printf '%s\n' "$_from" > "$_source_file" 2>/dev/null || true
}

record_install_source

# Install page marker for anonymous analytics (`install_page`, sent on
# `app_installed` only): which atomicagent.io article the install came from.
# The file holds one path of the form /blog/<slug>/ or /compare/<slug>/ and
# nothing else (the rule in src/analytics/resolve-install-page.ts); any other
# value is never written. The first recorded page is kept.
record_install_page() {
  _page="$(printf '%s' "${ATOMIC_AGENT_INSTALL_PAGE:-}" | tr '[:upper:]' '[:lower:]')"
  _page="$(printf '%s' "$_page" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  _page="${_page%%[?#]*}"
  _page="${_page#https://atomicagent.io}"
  case "$_page" in
    */) ;;
    *) _page="$_page/" ;;
  esac
  case "$_page" in
    *[!a-z0-9/-]*) return 0 ;;
  esac
  printf '%s\n' "$_page" | grep -Eq '^/(blog|compare)/[a-z0-9-]{1,80}/$' || return 0
  _state_dir="${ATOMIC_AGENT_STATE_DIR:-$HOME/.atomic-agent}"
  _page_file="$_state_dir/install-page"
  if [ -f "$_page_file" ]; then
    if head -n 1 "$_page_file" 2>/dev/null | grep -Eq '^/(blog|compare)/[a-z0-9-]{1,80}/$'; then
      return 0
    fi
  fi
  mkdir -p "$_state_dir" 2>/dev/null || return 0
  printf '%s\n' "$_page" > "$_page_file" 2>/dev/null || true
}

record_install_page

add_to_path "$INSTALL_DIR"

if [ "$OS_NAME" = "Darwin" ]; then
  echo
  echo "on first launch, macOS may verify the notarized binary (network). grant Accessibility and Screen"
  echo "Recording if prompted for full os.window/keyboard support."
fi

# The linux-arm64 Node runtime links libatomic.so.1, which minimal images
# (Ubuntu/Debian containers, cloud base images) do not ship. Without it the
# binary dies in the dynamic loader on first run, so say so now.
if [ "$OS_NAME" = "Linux" ] && command -v ldd >/dev/null 2>&1; then
  _missing="$(ldd "$INSTALL_DIR/atomic-agent" 2>/dev/null | awk '/not found/ {print $1}')"
  if [ -n "$_missing" ]; then
    echo
    echo "warning: atomic-agent needs shared libraries this system does not have:"
    printf '  %s\n' $_missing
    case "$_missing" in
      *libatomic.so.1*)
        echo "install them first, e.g. Debian/Ubuntu: sudo apt install libatomic1"
        echo "                            Fedora/RHEL: sudo dnf install libatomic"
        ;;
    esac
  fi
fi

echo
echo "installed atomic-agent to ${INSTALL_DIR}/atomic-agent"
echo "(plus the short alias 'atag' next to it)"
# Left by a deb, rpm or AUR package (src/update/install-source.ts). Two copies: whichever comes
# first on PATH runs, and only the package's follows system updates.
PACKAGE_MARKER="${ATOMIC_AGENT_PACKAGE_MARKER:-/usr/lib/atomic-agent/install-source}"
if [ -f "$PACKAGE_MARKER" ]; then
  echo "note: a $(cat "$PACKAGE_MARKER") package also installed atomic-agent in /usr/bin; with ${INSTALL_DIR}"
  echo "      first on PATH this copy shadows it. Keep one: remove the package, or ${INSTALL_DIR}/atomic-agent."
fi
case "${PATH_STATUS:-added}" in
  present)
    echo "to run:"
    echo "  atomic-agent"
    echo "  atag           # same thing, shorter"
    ;;
  manual)
    echo "atomic-agent is NOT on your PATH yet."
    echo "add ${INSTALL_DIR} to your PATH, then run:"
    echo "  atomic-agent"
    echo "  atag           # same thing, shorter"
    ;;
  *)
    echo "atomic-agent was added to your PATH."
    echo "open a NEW terminal, then run:"
    echo "  atomic-agent"
    echo "  atag           # same thing, shorter"
    if [ -n "${RC_FILE:-}" ]; then
      echo "(to use it in THIS terminal, first reload your shell config: ${RC_FILE})"
    fi
    ;;
esac
