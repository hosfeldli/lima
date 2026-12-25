#!/bin/sh
# Copies Lima's own browser-independent JavaScript into the phone app, unchanged.
# The phone runs these files in WebKit; they are never rewritten for it.
# Then bundles recipe-detect and its imports as one classic script for web pages,
# and tab-elsewhere for live pages (Browse/LivePages.swift).
# Usage: shared_js.sh <destination folder>
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
/usr/bin/python3 -I "$here/shared_js.py" "$here/../../browser/overlay/lima/ui" "$1"
/usr/bin/python3 -I "$here/recipe_bundle.py" "$1" "$here/recipe_page.js" "$1/recipe-page.js"
# And tab-elsewhere's rules (which fields may follow, what a view-only page keeps out) for live pages.
exec /usr/bin/python3 -I "$here/recipe_bundle.py" "$1" "$here/live_page.js" "$1/live-page.js" tab-elsewhere.sys.mjs
