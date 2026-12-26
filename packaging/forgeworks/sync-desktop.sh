#!/usr/bin/env bash
# Fetch official stable desktop releases only. Never check out or run upstream code.
set -euo pipefail
[[ $# == 0 || ( $# == 1 && $1 == --update-mirror ) ]] || exit 2
upstream=https://github.com/AtomicBot-ai/atomic-agent.git
mirror=refs/heads/upstream-desktop-sync
tag=$(git ls-remote --refs --tags "$upstream" 'refs/tags/desktop-v*' |
  awk '$2 ~ /^refs\/tags\/desktop-v[0-9]+\.[0-9]+\.[0-9]+$/ {print $2}' |
  LC_ALL=C sort -V | tail -1)
[[ -n $tag ]] || { echo 'No stable desktop tag found' >&2; exit 1; }
git fetch --no-tags origin "$mirror"
base=$(git rev-parse 'FETCH_HEAD^{commit}')
git fetch --no-tags "$upstream" "$tag"
next=$(git rev-parse 'FETCH_HEAD^{commit}')
echo "Desktop release $tag ($next), mirror $base"
git merge-base --is-ancestor "$base" "$next" || {
  echo 'Mirror would diverge. Review upstream history.' >&2; exit 1;
}
git cat-file -e "$next:desktop/package.json"
if [[ ${1:-} == --update-mirror && $base != "$next" ]]; then
  git push origin "$next:$mirror"
fi
# Check the current Forgeworks checkout even when the mirror is already current.
git diff --name-status HEAD..."$next" -- .github/workflows
git merge-tree --write-tree --name-only HEAD "$next"
