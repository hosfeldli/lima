#!/usr/bin/env bash
# Resets every privacy permission Lima can hold on this Mac, so each hardware
# run starts the way a new install does: macOS asks again, naming Lima.
# Run before and after each run on the Mac runner (.github/workflows/hardware.yml).
#
#   browser/scripts/hardware/tcc-reset.sh [bundle-id]
#
# tccutil only resets the signed-in user's own decisions for these apps. It
# never touches the runner's Accessibility and Screen Recording grants, which
# belong to the runner process, not to Lima.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
BUNDLE_ID="${1:-$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["lima"]["bundleIdentifier"])' "$ROOT/browser/lima.lock.json")}"
# The app, its helper (Shortcuts actions and Spotlight) and the Share extension.
IDS=("$BUNDLE_ID" "$BUNDLE_ID.helper" "$BUNDLE_ID.share")
# What Lima asks for: calls, screen sharing and Scan Text, location, Today's
# calendar, reminders, contacts for sharing, Apple Events for Music notes,
# and the folders it reads and writes.
SERVICES=(Camera Microphone ScreenCapture Location Calendar Reminders AddressBook AppleEvents Photos SystemPolicyDownloadsFolder MediaLibrary)

for id in "${IDS[@]}"; do
  for service in "${SERVICES[@]}"; do
    # A service an app never asked for prints an error; that's fine.
    tccutil reset "$service" "$id" >/dev/null 2>&1 || true
  done
done

# Notifications aren't in TCC and macOS offers no per-app reset; the runner
# keeps Lima's notification setting as it was (see hardware-runner.md).
echo "Reset ${SERVICES[*]} for ${IDS[*]}."
