#!/bin/sh
# Copies Lima's own browser-independent JavaScript into the phone app, unchanged.
# The phone runs these files in WebKit; they are never rewritten for it.
# Then bundles recipe-detect and its imports as one classic script for web pages.
# Usage: shared_js.sh <destination folder>
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
/usr/bin/python3 -I "$here/shared_js.py" "$here/../../browser/overlay/lima/ui" "$1"
exec /usr/bin/python3 -I "$here/recipe_bundle.py" "$1" "$here/recipe_page.js" "$1/recipe-page.js"
