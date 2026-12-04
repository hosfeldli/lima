#!/usr/bin/env bash
# Installs a previous release, updates it to the candidate, and checks the
# update keeps the profile, opens the new version, and that nothing (the
# runtime, its helper) restarts in a loop afterwards.
#
#   test_previous_update.sh <candidate Lima.app>                  the release the update feed serves
#   test_previous_update.sh <candidate Lima.app> --previous 6.0.2 a named GitHub release (gh)
#
# Run on a clean macOS CI runner after building the signed candidate.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
candidate="${1:?candidate app path required}"
previous_version=""
if [[ "${2:-}" == "--previous" ]]; then previous_version="${3:?a version, such as 6.0.2}"; fi
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
if [[ -n "$previous_version" ]]; then
  repository="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["github"]["repository"])' "$root/browser/release.json")"
  gh release download "v$previous_version" -R "$repository" -p "Lima-$previous_version.zip" -p SHA256SUMS -D "$work"
  (cd "$work" && grep " Lima-$previous_version.zip\$" SHA256SUMS | shasum -a 256 -c -)
  mv "$work/Lima-$previous_version.zip" "$work/previous.zip"
else
  readarray_compatible="$(python3 - "$root/browser/release.json" <<'PY'
import json, sys
policy = json.load(open(sys.argv[1]))["updates"]
print(f'{policy["feedURL"]} {policy["publicKey"]}')
PY
)"
  read -r feed key <<< "$readarray_compatible"
  curl --fail --silent --show-error --location "$feed" -o "$work/latest.json"
  curl --fail --silent --show-error --location "$feed.sig" -o "$work/latest.json.sig"
  swift "$root/browser/scripts/release/ed25519.swift" verify "$key" "$work/latest.json" "$work/latest.json.sig"
  read -r archive checksum <<< "$(python3 - "$work/latest.json" <<'PY'
import json, sys
feed = json.load(open(sys.argv[1]))
print(f'{feed["url"]} {feed["sha256"]}')
PY
)"
  curl --fail --silent --show-error --location "$archive" -o "$work/previous.zip"
  echo "$checksum  $work/previous.zip" | shasum -a 256 -c -
fi
mkdir "$work/previous"
ditto -x -k "$work/previous.zip" "$work/previous"
LIMA_TEST_PREVIOUS_APP="$work/previous/Lima.app" LIMA_TEST_CANDIDATE_APP="$candidate" \
  swift test --package-path "$root/native" --filter signedUpgradeFromPreviousRelease
