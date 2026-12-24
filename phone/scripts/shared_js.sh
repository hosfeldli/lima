#!/bin/sh
# Copies Lima's own browser-independent JavaScript into the phone app, unchanged.
# The phone runs these files in WebKit; they are never rewritten for it.
# Usage: shared_js.sh <destination folder>
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
exec /usr/bin/python3 -I "$here/shared_js.py" "$here/../../browser/overlay/lima/ui" "$1"
