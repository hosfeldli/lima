#!/bin/sh
# Compiles Lima's ad and tracker lists (uBlock Origin's, from the pinned .xpi the
# Mac ships) into WebKit content rules inside the phone app. See content_rules.py.
# Usage: content_rules.sh <destination folder> [<cache folder>]
#
# The .xpi is browser/.cache/<asset> from browser/lima.lock.json, as
# browser/scripts/repack.sh downloads it (or $LIMA_UBO_XPI). A git worktree
# also looks in its main checkout. Without it the app gets starter_filters.txt,
# a small curated set, and the build says so.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
dest="$1"
cache="${2:-${TMPDIR:-/tmp}/lima-phone-content-rules}"
asset="$(/usr/bin/python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["ublockOrigin"]["asset"])' "$repo/browser/lima.lock.json")"
sha="$(/usr/bin/python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["ublockOrigin"]["sha256"])' "$repo/browser/lima.lock.json")"

xpi=""
for candidate in "${LIMA_UBO_XPI:-}" "$repo/browser/.cache/$asset" \
    "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir 2>/dev/null | sed 's#/\.git$##')/browser/.cache/$asset"; do
  if [ -n "$candidate" ] && [ -f "$candidate" ] && [ "$(shasum -a 256 "$candidate" | cut -d' ' -f1)" = "$sha" ]; then
    xpi="$candidate"; break
  fi
done

if [ -n "$xpi" ]; then
  key="$sha-$(cat "$here/content_rules.py" | shasum -a 256 | cut -c1-16)"
  mode=--xpi; src="$xpi"
else
  echo "warning: uBlock Origin's lists ($asset) aren't in browser/.cache, so the phone gets the starter set. Run make browser (or gh release download) to fetch them."
  key="starter-$(cat "$here/content_rules.py" "$here/starter_filters.txt" | shasum -a 256 | cut -c1-16)"
  mode=--filters; src="$here/starter_filters.txt"
fi

if [ ! -f "$cache/$key/manifest.json" ]; then
  rm -rf "$cache"; mkdir -p "$cache/$key"
  /usr/bin/python3 -I "$here/content_rules.py" "$mode" "$src" --out "$cache/$key"
fi
rm -rf "$dest"; mkdir -p "$dest"
cp "$cache/$key"/* "$dest/"
