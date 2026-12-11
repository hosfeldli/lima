#!/usr/bin/env bash
# Signs an assembled Lima.app: provisioning profiles, then every binary
# inside-out with the hardened runtime, then verifies the result. Never runs
# anything from the app. repack.sh calls it at the end of assembly, and
# release.sh sign calls it on a LIMA_SIGN_LATER build in the job that holds
# the keys.
#
#   sign_app.sh <Lima.app> <entitlements capture>
#
#   LIMA_SIGN_IDENTITY      codesign identity (default: ad-hoc "-")
#   LIMA_SIGN_KEYCHAIN      keychain holding that identity
#   LIMA_SIGN_MODE          developer-id or self-signed (empty for ad hoc)
#   LIMA_CERT_SHA256        pinned leaf certificate to verify against (optional)
#   LIMA_PROVISIONING_PROFILE, LIMA_HELPER_PROVISIONING_PROFILE(_BASE64)
#                           profiles for developer-id signing (docs/RELEASING.md)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BROWSER="$ROOT/browser"
APP="${1:?Lima.app}"
ENTITLEMENTS="${2:?entitlements capture}"
IDENTITY="${LIMA_SIGN_IDENTITY:--}"
SIGN_MODE="${LIMA_SIGN_MODE:-}"
CERT_SHA="${LIMA_CERT_SHA256:-}"
C="$APP/Contents"
HELPER="$C/MacOS/lima-helper.app"

fail() { printf 'error: %s\n' "$*" >&2; exit 1; }
[[ -d "$APP" && -f "$ENTITLEMENTS" ]] || fail "usage: sign_app.sh <Lima.app> <entitlements capture>"
[[ "$IDENTITY" != "-" || -z "$SIGN_MODE" ]] || fail "an ad-hoc signature has no signing mode"

# Zen's provisioning profile and signature belong to Zen's team.
rm -f "$C/embedded.provisionprofile"
# Lima's own profile (from Apple, for Lima's App ID) turns on iCloud Keychain
# and phone passkeys. It only fits a Developer ID signature from that team,
# so local ad-hoc builds go without it (security keys still work there).
LIMA_PROFILE="${LIMA_PROVISIONING_PROFILE:-$BROWSER/signing/Lima.provisionprofile}"
if [[ -f "$LIMA_PROFILE" && "$SIGN_MODE" == developer-id ]]; then
  cp "$LIMA_PROFILE" "$C/embedded.provisionprofile"
  echo "    passkeys: signing with $(basename "$LIMA_PROFILE")"
fi
# The helper's own profile (for <bundle ID>.helper, allowing the keychain
# group <team>.dev.lima.keys) lets it keep the store's data key and the
# secrets key in the Data Protection keychain, which only Lima can read and
# which never prompts (docs/architecture/secrets.md). A committed file, a
# path (LIMA_HELPER_PROVISIONING_PROFILE) or base64 from a CI secret
# (LIMA_HELPER_PROVISIONING_PROFILE_BASE64). Without one, or without a
# Developer ID signature, the keys stay in their sealed files.
rm -f "$HELPER/Contents/embedded.provisionprofile"
HELPER_PROFILE="${LIMA_HELPER_PROVISIONING_PROFILE:-$BROWSER/signing/LimaHelper.provisionprofile}"
if [[ -n "${LIMA_HELPER_PROVISIONING_PROFILE_BASE64:-}" ]]; then
  HELPER_PROFILE="$(mktemp -t lima-helper-profile)"
  printf '%s' "$LIMA_HELPER_PROVISIONING_PROFILE_BASE64" | base64 -D > "$HELPER_PROFILE" || fail "LIMA_HELPER_PROVISIONING_PROFILE_BASE64 isn't base64"
fi
if [[ -f "$HELPER_PROFILE" && "$SIGN_MODE" == developer-id ]]; then
  cp "$HELPER_PROFILE" "$HELPER/Contents/embedded.provisionprofile"
  echo "    keys: helper signed for Lima's keychain group"
else
  echo "    keys: no helper profile, so the data key stays in its sealed file"
fi

python3 "$BROWSER/scripts/lima_codesign.py" sign "$APP" "$ENTITLEMENTS" \
  --identity "$IDENTITY" ${LIMA_SIGN_KEYCHAIN:+--keychain "$LIMA_SIGN_KEYCHAIN"} \
  ${SIGN_MODE:+--mode-"$SIGN_MODE"}
python3 "$BROWSER/scripts/identity_check.py" "$APP"
python3 "$BROWSER/scripts/lima_codesign.py" verify "$APP" "$ENTITLEMENTS" ${CERT_SHA:+--certificate-sha256 "$CERT_SHA"}
