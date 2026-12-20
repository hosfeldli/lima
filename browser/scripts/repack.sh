#!/usr/bin/env bash
# Builds Lima.app by repacking the pinned Zen release.
#
# Repacks the pinned Zen release (verified by SHA-256 *and* by Zen's
# notarized Developer ID signature) with Lima's identity, chrome overlay,
# launcher and native host, then signs every binary inside-out with the
# hardened runtime. Development and release builds run the same code; a
# release (LIMA_RELEASE=1) adds the pinned signing identity, the update feed
# and locked-down debugging prefs. See docs/architecture/build.md.
#
#   LIMA_RELEASE=1          release build (requires LIMA_SIGN_IDENTITY)
#   LIMA_SIGN_LATER=1       with LIMA_RELEASE=1: a release-shaped build signed
#                           ad hoc, for tests in a job without keys; release.sh
#                           sign re-signs it (browser/scripts/sign_app.sh)
#   LIMA_SIGN_IDENTITY      codesign identity (default: ad-hoc "-")
#   LIMA_SIGN_KEYCHAIN      keychain holding that identity
#   LIMA_BUILD_DIR          output directory (default: build/)
#   LIMA_SOURCE_APP         source mode: a compiled engine (Lima.app from
#                           engine.yml) instead of Zen's DMG
#   LIMA_SOURCE_MANIFEST    its engine.json, checked against the lock's engine block
#   LIMA_SOURCE_ARCHIVE     source mode, required: the archive it came from, checked
#                           by SHA-256 against the manifest
#   LIMA_SAFEBROWSING_KEY   Lima's Safe Browsing API key, added to lima.cfg (never
#                           printed); release builds without any key fail
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BROWSER="$ROOT/browser"
LOCK="$BROWSER/lima.lock.json"
POLICY="${LIMA_RELEASE_POLICY:-$BROWSER/release.json}"
CACHE="$BROWSER/.cache"
OUT="${LIMA_BUILD_DIR:-$ROOT/build}"
APP="$OUT/Lima.app"
RELEASE="${LIMA_RELEASE:-0}"
IDENTITY="${LIMA_SIGN_IDENTITY:--}"
SOURCE_APP="${LIMA_SOURCE_APP:-}"

json() { python3 -c "import json,sys; d=json.load(open(sys.argv[1])); print(eval('d'+sys.argv[2]))" "$1" "$2"; }
step() { printf '\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf 'error: %s\n' "$*" >&2; exit 1; }

ZEN_TAG="$(json "$LOCK" "['zen']['tag']")"
ZEN_TEAM="$(json "$LOCK" "['zen']['signingTeam']")"
DMG_NAME="$(json "$LOCK" "['zen']['macosDmg']['asset']")"
DMG_SHA="$(json "$LOCK" "['zen']['macosDmg']['sha256']")"
GECKO_VERSION="$(json "$LOCK" "['zen']['firefoxVersion']")"
BUNDLE_ID="$(json "$LOCK" "['lima']['bundleIdentifier']")"
DISPLAY_NAME="$(json "$LOCK" "['lima']['displayName']")"
VERSION="$(tr -d '[:space:]' < "$ROOT/VERSION")"
[[ "$VERSION" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || fail "VERSION must be X.Y.Z (got $VERSION)"
BUILD_NUMBER="$(printf '%d%03d%03d' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}")"
SOURCE_STAMP="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
BUILD_ID="$(date -u +%Y%m%d%H%M%S)"

SIGN_LATER="${LIMA_SIGN_LATER:-0}"
if [[ "$RELEASE" == 1 && "$SIGN_LATER" == 1 ]]; then
  [[ "$IDENTITY" == "-" ]] || fail "LIMA_SIGN_LATER builds are signed ad hoc; release.sh sign applies the release identity"
elif [[ "$RELEASE" == 1 ]]; then
  [[ "$IDENTITY" != "-" ]] || fail "release builds need LIMA_SIGN_IDENTITY"
  [[ "$IDENTITY" == "$(json "$POLICY" "['signing']['identity']")" ]] || fail "LIMA_SIGN_IDENTITY is not the pinned release identity"
fi
if [[ "$RELEASE" == 1 ]]; then
  CERT_SHA="$(json "$POLICY" "['signing']['certificateSHA256']")"
  SIGN_MODE="$(json "$POLICY" "['signing']['mode']")"
  TEAM="$(json "$POLICY" "['signing'].get('developerTeam', '')")"
  [[ -z "$TEAM" || "$TEAM" =~ ^[A-Z0-9]{10}$ ]] || fail "browser/release.json signing.developerTeam must be a 10-character Team ID"
  [[ "$SIGN_MODE" != developer-id || -n "$TEAM" ]] || fail "developer-id signing needs signing.developerTeam"
  FEED_URL="$(json "$POLICY" "['updates']['feedURL']")"
  UPDATE_KEY="$(json "$POLICY" "['updates']['publicKey']")"
  [[ "$FEED_URL" == https://* ]] || fail "browser/release.json updates.feedURL must be an https URL"
  [[ -n "$UPDATE_KEY" ]] || fail "browser/release.json updates.publicKey is empty (run browser/scripts/release/setup_update_key.sh)"
  APP_VERSION="$VERSION"
else
  APP_VERSION="$VERSION-dev+zen.$ZEN_TAG"
fi

# 1. Fetch the pinned Zen release and prove where it came from.
mkdir -p "$CACHE"
DMG="$CACHE/zen-${ZEN_TAG}.dmg"
if [[ -z "$SOURCE_APP" ]]; then
if [[ ! -f "$DMG" ]] || [[ "$(shasum -a 256 "$DMG" | cut -d' ' -f1)" != "$DMG_SHA" ]]; then
  step "Downloading Zen $ZEN_TAG"
  rm -f "$DMG"
  gh release download "$ZEN_TAG" -R zen-browser/desktop -p "$DMG_NAME" -O "$DMG"
fi
ACTUAL_SHA="$(shasum -a 256 "$DMG" | cut -d' ' -f1)"
[[ "$ACTUAL_SHA" == "$DMG_SHA" ]] || fail "$DMG_NAME checksum mismatch (expected $DMG_SHA, got $ACTUAL_SHA)"
fi

# uBlock Origin, Lima's built-in ad blocker: the Mozilla-signed release,
# unmodified, pinned by version and SHA-256 (browser/lima.lock.json).
UBO_VERSION="$(json "$LOCK" "['ublockOrigin']['version']")"
UBO_ASSET="$(json "$LOCK" "['ublockOrigin']['asset']")"
UBO_SHA="$(json "$LOCK" "['ublockOrigin']['sha256']")"
UBO_REPO="$(json "$LOCK" "['ublockOrigin']['repository']")"
UBO_XPI="$CACHE/$UBO_ASSET"
if [[ ! -f "$UBO_XPI" ]] || [[ "$(shasum -a 256 "$UBO_XPI" | cut -d' ' -f1)" != "$UBO_SHA" ]]; then
  step "Downloading uBlock Origin $UBO_VERSION"
  rm -f "$UBO_XPI"
  gh release download "$UBO_VERSION" -R "$UBO_REPO" -p "$UBO_ASSET" -O "$UBO_XPI"
fi
UBO_ACTUAL="$(shasum -a 256 "$UBO_XPI" | cut -d' ' -f1)"
[[ "$UBO_ACTUAL" == "$UBO_SHA" ]] || fail "$UBO_ASSET checksum mismatch (expected $UBO_SHA, got $UBO_ACTUAL)"

# 2. Verify third-party files Lima copies into the bundle.
step "Verifying vendored assets"
python3 - "$ROOT" "$BROWSER/vendor-assets.json" <<'PY'
import hashlib, json, os, sys
root, manifest = sys.argv[1], json.load(open(sys.argv[2]))
assert manifest.get("schemaVersion") == 1, "unsupported vendor manifest"
bad = []
for name, asset in manifest["assets"].items():
    path = os.path.join(root, asset["path"])
    if os.path.islink(path) or not os.path.isfile(path):
        bad.append(f"{name}: missing or a symlink ({asset['path']})")
        continue
    digest = hashlib.sha256(open(path, "rb").read()).hexdigest()
    if digest != asset["sha256"]:
        bad.append(f"{name}: sha256 {digest} != pinned {asset['sha256']}")
if bad:
    sys.exit("error: vendored assets changed:\n  " + "\n  ".join(bad))
print(f"    {len(manifest['assets'])} assets match their pins")
PY

# 3. Build native components.
step "Building lima-host"
# Inside an agent's sandbox SwiftPM can't sandbox its own manifest build:
# LIMA_SWIFT_FLAGS=--disable-sandbox make browser.
read -r -a SWIFT_FLAGS <<< "${LIMA_SWIFT_FLAGS:-}"
swift build -c release ${SWIFT_FLAGS[@]+"${SWIFT_FLAGS[@]}"} --package-path "$ROOT/native" --product lima-host
HOST_BIN="$(swift build -c release ${SWIFT_FLAGS[@]+"${SWIFT_FLAGS[@]}"} --package-path "$ROOT/native" --show-bin-path)/lima-host"

mkdir -p "$OUT"
# A compiled engine carries Lima's name, profile and remoting identity
# itself; only the repacked Zen engine needs the -app launcher.
if [[ -z "$SOURCE_APP" ]]; then
  step "Building launcher"
  clang -O2 -Wall -Werror -arch arm64 -arch x86_64 -mmacosx-version-min=12.0 \
    -o "$OUT/lima-launcher" "$BROWSER/launcher/lima-launcher.c"
fi

# 4. Extract the engine after checking Zen's own signature and notarization.
ENTITLEMENTS="$OUT/zen-entitlements.json"
if [[ -n "$SOURCE_APP" ]]; then
  step "Verifying the compiled Gecko input"
  python3 "$BROWSER/scripts/verify_source_bundle.py" "$SOURCE_APP" "${LIMA_SOURCE_MANIFEST:?}" "$RELEASE" \
    --archive "${LIMA_SOURCE_ARCHIVE:?source mode needs LIMA_SOURCE_ARCHIVE (the engine archive, checked by SHA-256)}"
  python3 "$BROWSER/scripts/lima_codesign.py" capture "$SOURCE_APP" "$ENTITLEMENTS"
  rm -rf "$APP"
  ditto "$SOURCE_APP" "$APP"
else
step "Verifying and extracting Zen.app"
rm -rf "$APP"
MOUNT="$(mktemp -d)"
cleanup_mount() { hdiutil detach -quiet "$MOUNT" 2>/dev/null || true; rmdir "$MOUNT" 2>/dev/null || true; }
trap cleanup_mount EXIT
hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$MOUNT" "$DMG" >/dev/null
# (Not --strict: Zen's DMG carries Finder metadata; Lima's own output is verified strictly below.)
codesign --verify --deep \
  -R="anchor apple generic and certificate leaf[subject.OU] = \"$ZEN_TEAM\"" "$MOUNT/Zen.app" \
  || fail "Zen.app is not signed by Zen's Developer ID team $ZEN_TEAM"
if ASSESSMENT="$(spctl --assess --type execute -vv "$MOUNT/Zen.app" 2>&1)" && grep -q "source=Notarized Developer ID" <<<"$ASSESSMENT"; then
  echo "    Zen.app: Developer ID $ZEN_TEAM, notarized"
elif [[ "$RELEASE" == 1 ]]; then
  fail "Zen.app notarization could not be confirmed: $ASSESSMENT"
else
  echo "    warning: notarization not confirmed (offline?): $ASSESSMENT"
fi
python3 "$BROWSER/scripts/lima_codesign.py" capture "$MOUNT/Zen.app" "$ENTITLEMENTS"
ditto "$MOUNT/Zen.app" "$APP"
cleanup_mount
trap - EXIT
# Zen's name, logos, links and default URLs live in its omni.ja archives.
step "Rebranding the engine's strings and assets"
python3 "$BROWSER/scripts/rebrand_omni.py" "$APP"
fi

C="$APP/Contents"
R="$C/Resources"

# 5. Apply Lima identity and overlay.
step "Applying Lima overlay"
mkdir -p "$R/defaults/pref" "$R/distribution"
if [[ -z "$SOURCE_APP" ]]; then
sed -e "s/@BUILD_ID@/$BUILD_ID/" \
    -e "s/@SOURCE_STAMP@/$SOURCE_STAMP/" -e "s/@GECKO_VERSION@/$GECKO_VERSION/g" \
    "$BROWSER/overlay/application.ini" > "$R/browser/application.ini"
cp "$BROWSER/overlay/defaults/pref/lima-autoconfig.js" "$R/defaults/pref/"
cp "$BROWSER/overlay/lima.cfg" "$R/lima.cfg"
if [[ "$RELEASE" == 1 ]]; then
  cat "$BROWSER/source/hardened.js" >> "$R/lima.cfg"
fi
else
  # The engine is the same for every Lima release and reports Gecko's
  # version and its own build ID (compiled in); Lima's version goes in
  # Info.plist and lima.cfg. Its compiled bootstrap reads lima.cfg from here
  # (there is no autoconfig, so a profile can't point it elsewhere).
  python3 "$BROWSER/scripts/app_ini.py" "$APP"
  cp "$BROWSER/overlay/lima.cfg" "$R/lima.cfg"
  if [[ "$RELEASE" == 1 ]]; then
    cat "$BROWSER/source/hardened.js" >> "$R/lima.cfg"
  fi
  rm -f "$R/defaults/pref/lima-autoconfig.js"
  cp "$LIMA_SOURCE_MANIFEST" "$R/lima-source.json"
fi
# Lima's version and build for chrome code; lima.cfg drops Gecko's startup
# caches when the build changes.
sed -i '' -e "s/@LIMA_VERSION@/$APP_VERSION/" -e "s/@LIMA_BUILD_ID@/$BUILD_ID/" "$R/lima.cfg"
grep -q '@LIMA_' "$R/lima.cfg" && fail "lima.cfg still has an assembly placeholder"
if [[ -n "${LIMA_SAFEBROWSING_KEY:-}" ]]; then
  # Lima's Safe Browsing key (restricted to the Safe Browsing API) goes into
  # the packaged prefs here, so the engine is compiled with no keys at all.
  # Read from the environment and never printed.
  python3 - "$R/lima.cfg" <<'PY'
import json, os, re, sys
key = os.environ["LIMA_SAFEBROWSING_KEY"].strip()
if not re.fullmatch(r"[A-Za-z0-9_-]{20,100}", key):
    sys.exit("error: LIMA_SAFEBROWSING_KEY doesn't look like an API key")
base = "https://safebrowsing.googleapis.com/v4/%s?$ct=application/x-protobuf&key=" + key + "&$httpMethod=POST"
with open(sys.argv[1], "a") as cfg:
    cfg.write("\n// Safe Browsing (added at assembly)\n")
    for pref, path in (("updateURL", "threatListUpdates:fetch"), ("gethashURL", "fullHashes:find")):
        cfg.write("defaultPref(%s, %s);\n" % (json.dumps("browser.safebrowsing.provider.google4." + pref), json.dumps(base % path)))
PY
fi
cp "$BROWSER/overlay/distribution/policies.json" "$R/distribution/policies.json"
if [[ "$RELEASE" == 1 && -n "${LIMA_RELEASE_NOTES_FILE:-}" ]]; then
  cp "$LIMA_RELEASE_NOTES_FILE" "$R/lima-release-notes.md"
fi

ditto "$BROWSER/overlay/lima" "$R/lima"
# LimaAdBlock installs this copy into the profile (and updates to it).
mkdir -p "$R/lima-addons"
cp "$UBO_XPI" "$R/lima-addons/ublock-origin.xpi"
python3 "$BROWSER/scripts/bundle_ui.py" "$BROWSER/overlay/lima/ui" "$R/lima/ui/bundle.js"
# Lima's modules, actors and styles go inside the engine's omni.ja, so Gecko's
# startup caches keep them compiled between launches (it caches nothing read
# from a plain folder). lima.cfg maps resource://lima there.
step "Packing Lima into omni.ja"
python3 "$BROWSER/scripts/pack_lima_omni.py" "$APP"
ICON_STAGE="$(mktemp -d)"
ICON_SET="$ICON_STAGE/Lima.iconset"
mkdir "$ICON_SET"
trap 'rm -rf "$ICON_STAGE"' EXIT
# Each size is drawn from the SVG itself (sharper than scaling one bitmap).
ICON_SVG="$BROWSER/branding/lima-app-icon.svg"
for size in 16 32 128 256 512; do
  double=$((size * 2))
  sips -s format png -z "$size" "$size" "$ICON_SVG" --out "$ICON_SET/icon_${size}x${size}.png" >/dev/null
  sips -s format png -z "$double" "$double" "$ICON_SVG" --out "$ICON_SET/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$ICON_SET" -o "$R/lima.icns"
# macOS 26 draws an .icns-only app inside a grey frame, so the same drawing
# also ships as an Icon Composer icon (Lima.icon) compiled into Assets.car,
# replacing Zen's. Older macOS keeps using lima.icns.
ICON_NAME=""
if ACTOOL="$(xcrun --find actool 2>/dev/null)"; then
  CAR_STAGE="$(mktemp -d)"
  if "$ACTOOL" "$BROWSER/branding/Lima.icon" --compile "$CAR_STAGE" --platform macosx --minimum-deployment-target 14.0 \
      --app-icon Lima --output-partial-info-plist "$CAR_STAGE/partial.plist" >/dev/null 2>&1 && [[ -f "$CAR_STAGE/Assets.car" ]]; then
    cp "$CAR_STAGE/Assets.car" "$R/Assets.car"
    ICON_NAME=Lima
  else
    echo "warning: actool couldn't compile Lima.icon; macOS 26 will frame the icon" >&2
  fi
  rm -rf "$CAR_STAGE"
fi
# Zen's own app and document icons ship beside it; nothing should show Zen's mark.
for leftover in firefox.icns document.icns; do
  if [[ -e "$R/$leftover" ]]; then cp "$R/lima.icns" "$R/$leftover"; fi
done
rm -rf "$ICON_STAGE"
trap - EXIT

if [[ -z "$SOURCE_APP" ]]; then
  install -m 0755 "$OUT/lima-launcher" "$C/MacOS/lima"
fi
[[ -z "$SOURCE_APP" || ! -e "$C/MacOS/zen" ]] || fail "A source-built engine must not carry Contents/MacOS/zen"
install -m 0755 "$HOST_BIN" "$C/MacOS/lima-host"
# The ⌘G and clipboard hotkey helpers run AppKit. Started from MacOS/lima-host
# they would take Lima.app's Info.plist and each get a Lima icon in the Dock,
# so they run from a copy in a background-only (LSUIElement) bundle.
HELPER="$C/MacOS/lima-helper.app"
rm -rf "$HELPER"
mkdir -p "$HELPER/Contents/MacOS"
install -m 0755 "$HOST_BIN" "$HELPER/Contents/MacOS/lima-host"
HELPER_PLIST="$HELPER/Contents/Info.plist"
plutil -create xml1 "$HELPER_PLIST"
plutil -insert CFBundleExecutable -string lima-host "$HELPER_PLIST"
plutil -insert CFBundleIdentifier -string "$BUNDLE_ID.helper" "$HELPER_PLIST"
plutil -insert CFBundleName -string "$DISPLAY_NAME Helper" "$HELPER_PLIST"
plutil -insert CFBundlePackageType -string APPL "$HELPER_PLIST"
plutil -insert CFBundleInfoDictionaryVersion -string 6.0 "$HELPER_PLIST"
plutil -insert LSUIElement -bool true "$HELPER_PLIST"
# Apple Shortcuts lists Lima's actions under the helper (macOS starts it to
# run them), so it carries Lima's name, icon and version, and the App
# Intents metadata Xcode would normally extract (browser/scripts/app_intents.sh).
plutil -insert CFBundleDisplayName -string "$DISPLAY_NAME" "$HELPER_PLIST"
plutil -insert CFBundleShortVersionString -string "$VERSION" "$HELPER_PLIST"
plutil -insert CFBundleVersion -string "$BUILD_NUMBER" "$HELPER_PLIST"
plutil -insert CFBundleIconFile -string lima.icns "$HELPER_PLIST"
plutil -insert LSMinimumSystemVersion -string 14.0 "$HELPER_PLIST"
mkdir -p "$HELPER/Contents/Resources"
cp "$R/lima.icns" "$HELPER/Contents/Resources/lima.icns"
"$BROWSER/scripts/app_intents.sh" "$ROOT/native/Sources/LimaShortcuts" "$HELPER/Contents/MacOS/lima-host" "$HELPER/Contents/Resources" \
  || echo "warning: Lima's Apple Shortcuts actions weren't added (App Intents metadata failed)" >&2
# "Save to Lima" in other apps' Share menus: a sandboxed app extension,
# signed before the app by lima_codesign.py.
"$BROWSER/scripts/share_extension.sh" "$ROOT/native" "$APP" "$BUNDLE_ID" "$VERSION" "$BUILD_NUMBER" \
  || fail "the Share extension didn't build"
# Harper, the grammar engine, runs from the helper (bundle_harper.sh; needs
# Rust, so development builds without cargo go on without grammar).
HARPER_REQUIRED=""
if [[ "$RELEASE" == 1 && -n "${LIMA_REQUIRE_GRAMMAR:-}" ]]; then HARPER_REQUIRED="--required"; fi
"$BROWSER/scripts/bundle_harper.sh" "$HELPER/Contents/Resources/grammar" ${HARPER_REQUIRED:+"$HARPER_REQUIRED"} \
  || fail "the grammar engine didn't bundle"
mkdir -p "$R/lima-runtime"
cp "$ROOT/native/Sources/LimaRuntime/Resources/emoji-test.txt" "$R/lima-runtime/"
# Google's gws, which Sign in with Google runs (signed with the app below).
GWS_REQUIRED=""
if [[ "$RELEASE" == 1 ]]; then GWS_REQUIRED="--required"; fi
"$BROWSER/scripts/bundle_gws.sh" "$LOCK" "$CACHE" "$R/gws" ${GWS_REQUIRED:+"$GWS_REQUIRED"} \
  || fail "gws didn't bundle"

PLIST="$C/Info.plist"
HOST_PLIST="$ROOT/native/Sources/LimaHost/Support/Info.plist"
plutil -replace CFBundleExecutable -string lima "$PLIST"
plutil -replace CFBundleIdentifier -string "$BUNDLE_ID" "$PLIST"
plutil -replace CFBundleName -string "$DISPLAY_NAME" "$PLIST"
plutil -replace CFBundleDisplayName -string "$DISPLAY_NAME" "$PLIST"
while IFS= read -r -d '' localized; do
  plutil -convert xml1 "$localized"
  plutil -replace CFBundleName -string "$DISPLAY_NAME" "$localized"
  # Use the browser's purpose strings rather than inherited Gecko overrides.
  plutil -remove NSCameraUsageDescription "$localized" 2>/dev/null || true
  plutil -remove NSMicrophoneUsageDescription "$localized" 2>/dev/null || true
  for key in NSLocationUsageDescription NSLocationWhenInUseUsageDescription NSLocationAlwaysAndWhenInUseUsageDescription; do
    plutil -remove "$key" "$localized" 2>/dev/null || true
  done
done < <(find "$R" -maxdepth 2 -path '*.lproj/InfoPlist.strings' -print0)

plutil -replace CFBundleIconFile -string lima.icns "$PLIST"
plutil -remove CFBundleIconName "$PLIST" 2>/dev/null || true
if [[ -n "$ICON_NAME" ]]; then plutil -insert CFBundleIconName -string "$ICON_NAME" "$PLIST"; fi
plutil -replace CFBundleShortVersionString -string "$VERSION" "$PLIST"
plutil -replace CFBundleVersion -string "$BUILD_NUMBER" "$PLIST"
if [[ -n "$SOURCE_APP" ]]; then
  ENGINE_COMMIT="$(json "$LIMA_SOURCE_MANIFEST" "['commit']")"
  ENGINE_LABEL="lima-gecko ${ENGINE_COMMIT:0:12} / gecko $(json "$LIMA_SOURCE_MANIFEST" "['firefoxVersion']")"
  plutil -replace LimaEngineCommit -string "$ENGINE_COMMIT" "$PLIST"
else
  ENGINE_LABEL="zen ${ZEN_TAG} / gecko ${GECKO_VERSION}"
  plutil -remove LimaEngineCommit "$PLIST" 2>/dev/null || true
fi
plutil -replace LimaEngine -string "$ENGINE_LABEL" "$PLIST"
plutil -replace LimaSourceCommit -string "$SOURCE_STAMP" "$PLIST"
# Lima's runtime asks for these through the app, so the app must explain them.
# Dictation is gone, so the app no longer carries a speech-recognition string.
plutil -remove NSSpeechRecognitionUsageDescription "$PLIST" 2>/dev/null || true
for key in NSAppleEventsUsageDescription NSAudioCaptureUsageDescription \
           NSCalendarsFullAccessUsageDescription NSCalendarsWriteOnlyAccessUsageDescription NSRemindersFullAccessUsageDescription; do
  plutil -replace "$key" -string "$(plutil -extract "$key" raw "$HOST_PLIST")" "$PLIST"
done
# The browser owns location requests for websites and for Lima itself.
for key in NSLocationUsageDescription NSLocationWhenInUseUsageDescription NSLocationAlwaysAndWhenInUseUsageDescription; do
  plutil -replace "$key" -string "Lima uses location for sites you allow and for one-time Lima requests you approve." "$PLIST"
done
plutil -replace NSCameraUsageDescription -string "Websites you allow can use your camera." "$PLIST"
plutil -replace NSMicrophoneUsageDescription -string "Websites you allow can use your microphone." "$PLIST"
# Send Tabs to Your Macs: the runtime finds your other Macs over Multipeer
# Connectivity once you turn it on, and macOS asks once for Local Network access.
plutil -replace NSLocalNetworkUsageDescription -string "$(plutil -extract NSLocalNetworkUsageDescription raw "$HOST_PLIST")" "$PLIST"
plutil -replace NSBonjourServices -json '["_lima-tabs._tcp","_lima-tabs._udp"]' "$PLIST"
plutil -remove SUFeedURL "$PLIST" 2>/dev/null || true
# macOS quarantines every file Lima (and anything it launches) writes, so a
# file pulled out of a downloaded archive still gets Gatekeeper's check before
# it opens. Lima releases quarantine itself only from what it has verified:
# its own updates (signature) and Google's gws tool (pinned checksum).
plutil -replace LSFileQuarantineEnabled -bool true "$PLIST"
if [[ "$RELEASE" == 1 ]]; then
  plutil -replace LimaUpdateFeedURL -string "$FEED_URL" "$PLIST"
  plutil -replace LimaUpdatePublicKey -string "$UPDATE_KEY" "$PLIST"
  # Updates and the runtime also trust this team's Developer ID signature.
  if [[ -n "$TEAM" ]]; then plutil -replace LimaTrustedTeam -string "$TEAM" "$PLIST"; else plutil -remove LimaTrustedTeam "$PLIST" 2>/dev/null || true; fi
else
  plutil -remove LimaTrustedTeam "$PLIST" 2>/dev/null || true
  # Development builds don't offer to open web links, so they never appear in
  # macOS's default-browser list beside the installed Lima (each build would
  # show up as another "Lima (5.0.x)"). LIMA_DEV_LINKS=1 keeps them for
  # testing the default-browser flow.
  if [[ "${LIMA_DEV_LINKS:-0}" != 1 ]]; then
    plutil -remove CFBundleURLTypes "$PLIST" 2>/dev/null || true
    plutil -remove CFBundleDocumentTypes "$PLIST" 2>/dev/null || true
  fi
  plutil -remove LimaUpdateFeedURL "$PLIST" 2>/dev/null || true
  plutil -remove LimaUpdatePublicKey "$PLIST" 2>/dev/null || true
fi
# Finder's Open With → Lima for the files its viewers show (as a Viewer and
# an Alternate handler: never the default app). Development builds get them
# too; they don't make a build a candidate default browser.
python3 "$BROWSER/scripts/document_types.py" "$PLIST"

# A build without a Safe Browsing key loses phishing protection silently:
# release builds stop here, development builds warn.
SB_ARGS=()
if [[ "$RELEASE" == 1 ]]; then SB_ARGS=(--release); fi
python3 "$BROWSER/scripts/engine/safebrowsing_check.py" "$APP" ${SB_ARGS[@]+"${SB_ARGS[@]}"}

# 6. Provisioning profiles, then sign inside-out with the hardened runtime
# and verify. release.sh sign runs the same script on a LIMA_SIGN_LATER build.
step "Signing (${IDENTITY/#-/ad-hoc})"
if [[ "$SIGN_LATER" == 1 ]]; then SIGN_MODE=""; CERT_SHA=""; fi
LIMA_SIGN_IDENTITY="$IDENTITY" LIMA_SIGN_MODE="${SIGN_MODE:-}" LIMA_CERT_SHA256="${CERT_SHA:-}" \
  "$BROWSER/scripts/sign_app.sh" "$APP" "$ENTITLEMENTS"

step "Built $APP"
echo "    engine:  $ENGINE_LABEL"
echo "    version: $APP_VERSION ($BUILD_NUMBER)"
