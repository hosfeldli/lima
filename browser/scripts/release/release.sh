#!/usr/bin/env bash
# Lima release pipeline. Each phase is separate and resumable; only
# `prepare` edits version files, only `tag` creates a tag, and only
# `publish --yes` makes a release visible to users. See docs/RELEASING.md.
#
#   release.sh check                         version files agree
#   release.sh prepare (--bump patch|minor|major | --version X.Y.Z) [--commit] [--push]
#   release.sh tag [--push]                  annotated vX.Y.Z tag on synced main
#   release.sh preflight --tag vX.Y.Z        read-only gates
#   release.sh build     --tag vX.Y.Z        tests, signed app, zip, DMG, signed feed (assemble + sign)
#   release.sh assemble  --tag vX.Y.Z        no keys: tests and a release-shaped app signed ad hoc,
#                                            in dist/<tag>-assembled (prints its digest)
#   release.sh sign      --tag vX.Y.Z        keys, never launches the app: re-sign the assembled app
#                                            (LIMA_ASSEMBLED_SHA256 = its digest), notarize, DMG, signed feed
#   release.sh verify    --tag vX.Y.Z        re-verify dist/<tag>
#   release.sh stage     --tag vX.Y.Z        GitHub draft + private archive + public versioned files
#   release.sh publish   --tag vX.Y.Z --yes  point the public feed at the staged build
#   release.sh pull      --tag vX.Y.Z --yes  stop a bad release: serve the previous release's signed feed again
#   release.sh rehearse                      signed local build of the working tree with a
#                                            throwaway feed key; skips git gates, never uploads
#   release.sh switch [--off-feature N]… [--on-feature N[:MAC,…]]… [--beta-feature N]… [--clear-feature N]…
#                     [--off-rule R]… [--clear-rule R]… [--reset] [--yes]
#                                            sign stable/switches.json (the remote switch); --yes uploads it
#   release.sh rollout --build N --percent P [--paused] [--yes]
#                                            sign stable/rollout.json (widen, pause or resume a rollout)
#   release.sh site-fixes --stats stats.json [--minimum 3] [--yes]
#                                            sign stable/site-fixes.json from the report service's counts
#   release.sh publish-signed --yes          upload signed files in dist/signed after checking them (no key needed)
#
# Environment (CI sets these; see .github/workflows/release.yml):
#   LIMA_SIGN_KEYCHAIN     keychain with the pinned identity (local default: Lima 4 signing dir,
#                          or the login keychain for developer-id signing)
#   LIMA_NOTARY_KEY_FILE, LIMA_NOTARY_KEY_ID, LIMA_NOTARY_ISSUER
#                          App Store Connect API key for notarization (developer-id signing);
#                          locally LIMA_NOTARY_PROFILE (a `notarytool store-credentials` profile) also works
#   LIMA_UPDATE_KEY_FILE   Ed25519 private key for the feed (base64 raw)
#   LIMA_UPDATE_BUCKET     public GCS bucket serving the feed and downloads
#   LIMA_ARCHIVE_BUCKET    private GCS bucket keeping every release's artifacts
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SCRIPTS="$ROOT/browser/scripts"
POLICY="${LIMA_RELEASE_POLICY:-$ROOT/browser/release.json}"
ED25519="$SCRIPTS/release/ed25519.swift"
LOCAL_SIGNING_DIR="$HOME/Library/Application Support/RayPlacement/Signing"

step() { printf '\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf 'error: %s\n' "$*" >&2; exit 1; }
json() { python3 -c "import json,sys; d=json.load(open(sys.argv[1])); print(eval('d'+sys.argv[2]))" "$1" "$2"; }
sha256() { shasum -a 256 "$1" | awk '{print $1}'; }
require() { for tool in "$@"; do command -v "$tool" >/dev/null || fail "missing required tool: $tool"; done; }

IDENTITY="$(json "$POLICY" "['signing']['identity']")"
CERT_SHA="$(json "$POLICY" "['signing']['certificateSHA256']")"
SIGN_MODE="$(json "$POLICY" "['signing']['mode']")"
[[ "$SIGN_MODE" == self-signed || "$SIGN_MODE" == developer-id ]] || { echo "error: signing.mode must be self-signed or developer-id" >&2; exit 1; }
FEED_URL="$(json "$POLICY" "['updates']['feedURL']")"
UPDATE_PUBLIC_KEY="$(json "$POLICY" "['updates']['publicKey']")"
REPOSITORY="$(json "$POLICY" "['github']['repository']")"

version() { tr -d '[:space:]' < "$ROOT/VERSION"; }
build_number() {
  [[ "$1" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || fail "invalid version $1 (expected X.Y.Z)"
  (( BASH_REMATCH[2] < 1000 && BASH_REMATCH[3] < 1000 )) || fail "minor and patch must be < 1000"
  printf '%d%03d%03d\n' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}"
}
validate_tag() { [[ "$1" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "invalid tag $1 (expected vX.Y.Z)"; }
dist_dir() { printf '%s/dist/%s\n' "$ROOT" "$1"; }
chunk_dir() { printf '%s/dist/%s-chunks\n' "$ROOT" "$1"; }
symbols_dir() { printf '%s/dist/%s-symbols\n' "$ROOT" "$1"; }
assembled_dir() { printf '%s/dist/%s-assembled\n' "$ROOT" "$1"; }
signed_dir() { printf '%s/dist/signed\n' "$ROOT"; }
feed_base() { printf '%s\n' "${FEED_URL%/latest.json}"; }

# MARK: Source identity

cmd_check() {
  python3 "$SCRIPTS/identity_check.py"
  local v; v="$(version)"
  build_number "$v" >/dev/null
  local host; host="$(plutil -extract CFBundleShortVersionString raw "$ROOT/native/Sources/LimaHost/Support/Info.plist")"
  [[ "$host" == "$v" ]] || fail "lima-host Info.plist is $host, VERSION is $v"
  grep -q "limaRuntimeVersion = \"$v" "$ROOT/native/Sources/LimaRuntime/Runtime.swift" \
    || fail "limaRuntimeVersion in Runtime.swift does not start with $v"
  echo "Version files agree: $v ($(build_number "$v"))"
}

assert_clean_tree() {
  [[ -z "$(git -C "$ROOT" status --porcelain)" ]] || { git -C "$ROOT" status --short >&2; fail "the working tree must be clean"; }
}

# HEAD is exactly the annotated tag, the tag matches VERSION, and the commit is on main.
assert_tag_identity() {
  local tag="$1"
  validate_tag "$tag"
  [[ "${tag#v}" == "$(version)" ]] || fail "$tag does not match VERSION $(version)"
  [[ "$(git -C "$ROOT" cat-file -t "refs/tags/$tag" 2>/dev/null)" == tag ]] || fail "$tag must be an annotated tag that exists locally"
  local head tagged
  head="$(git -C "$ROOT" rev-parse HEAD)"
  tagged="$(git -C "$ROOT" rev-list -n1 "$tag")"
  [[ "$head" == "$tagged" ]] || fail "HEAD $head is not $tag ($tagged)"
  git -C "$ROOT" merge-base --is-ancestor "$tagged" origin/main 2>/dev/null || fail "$tag is not on origin/main"
  echo "Source identity: $tag = $head (on origin/main)"
}

cmd_prepare() {
  local bump="" requested="" commit=0 push=0
  while (( $# )); do
    case "$1" in
      --bump) bump="${2:?}"; shift 2 ;;
      --version) requested="${2:?}"; shift 2 ;;
      --commit) commit=1; shift ;;
      --push) commit=1; push=1; shift ;;
      *) fail "unknown prepare option $1" ;;
    esac
  done
  [[ -n "$bump$requested" && ! ( -n "$bump" && -n "$requested" ) ]] || fail "use exactly one of --bump or --version"
  assert_clean_tree
  local current; current="$(version)"
  [[ "$current" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || fail "VERSION is malformed"
  case "$bump" in
    major) requested="$((BASH_REMATCH[1] + 1)).0.0" ;;
    minor) requested="${BASH_REMATCH[1]}.$((BASH_REMATCH[2] + 1)).0" ;;
    patch) requested="${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.$((BASH_REMATCH[3] + 1))" ;;
    "") ;;
    *) fail "--bump takes major, minor or patch" ;;
  esac
  build_number "$requested" >/dev/null
  (( $(build_number "$requested") > $(build_number "$current") )) || fail "$requested is not newer than $current"
  printf '%s\n' "$requested" > "$ROOT/VERSION"
  plutil -replace CFBundleShortVersionString -string "$requested" "$ROOT/native/Sources/LimaHost/Support/Info.plist"
  sed -i '' -E "s/(limaRuntimeVersion = \")[^\"]*\"/\1$requested\"/" "$ROOT/native/Sources/LimaRuntime/Runtime.swift"
  cmd_check
  git -C "$ROOT" --no-pager diff --stat
  if (( commit )); then
    git -C "$ROOT" add VERSION native/Sources/LimaHost/Support/Info.plist native/Sources/LimaRuntime/Runtime.swift
    git -C "$ROOT" commit -m "Bump Lima version to $requested"
  fi
  (( push )) && git -C "$ROOT" push origin HEAD:main
  echo "Prepared $current → $requested. Next: release.sh tag --push"
}

cmd_tag() {
  local push=0
  [[ "${1:-}" == --push ]] && push=1
  assert_clean_tree
  cmd_check
  local tag head
  tag="v$(version)"
  head="$(git -C "$ROOT" rev-parse HEAD)"
  git -C "$ROOT" fetch --quiet origin main --tags
  [[ "$head" == "$(git -C "$ROOT" rev-parse origin/main)" ]] || fail "HEAD must equal origin/main; push the version commit first"
  if git -C "$ROOT" rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
    [[ "$(git -C "$ROOT" rev-list -n1 "$tag")" == "$head" ]] || fail "$tag already exists on another commit; tags are immutable"
    echo "$tag already points at HEAD"
  else
    git -C "$ROOT" tag -a "$tag" -m "Lima $tag" "$head"
    echo "Created $tag at $head"
  fi
  (( push )) && git -C "$ROOT" push origin "refs/tags/$tag"
  echo "Next: dispatch the release workflow for $tag (gh workflow run release.yml -f tag=$tag)"
}

# MARK: Signing

# Uses LIMA_SIGN_KEYCHAIN (CI) or the local Lima signing keychain, and proves
# it holds the pinned certificate before anything is signed.
prepare_signing() {
  [[ -z "${SIGNING_PREPARED:-}" ]] || return 0
  SIGNING_PREPARED=1
  if [[ -z "${LIMA_SIGN_KEYCHAIN:-}" && "$SIGN_MODE" == developer-id ]]; then
    # Locally, the Developer ID certificate lives in the login keychain.
    LIMA_SIGN_KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"
  elif [[ -z "${LIMA_SIGN_KEYCHAIN:-}" ]]; then
    LIMA_SIGN_KEYCHAIN="$LOCAL_SIGNING_DIR/RayPlacementSigning.keychain-db"
    [[ -f "$LIMA_SIGN_KEYCHAIN" && -f "$LOCAL_SIGNING_DIR/keychain-password" ]] || fail "no signing keychain (set LIMA_SIGN_KEYCHAIN)"
    security unlock-keychain -p "$(cat "$LOCAL_SIGNING_DIR/keychain-password")" "$LIMA_SIGN_KEYCHAIN"
    # codesign only resolves identities from the search list: add it for this run, then restore.
    ORIGINAL_KEYCHAINS=()
    while IFS= read -r line; do
      line="${line#"${line%%[![:space:]]*}"}"; line="${line//\"/}"
      [[ -n "$line" ]] && ORIGINAL_KEYCHAINS+=("$line")
    done < <(security list-keychains -d user)
    trap 'security list-keychains -d user -s "${ORIGINAL_KEYCHAINS[@]}"' EXIT
    security list-keychains -d user -s "$LIMA_SIGN_KEYCHAIN" "${ORIGINAL_KEYCHAINS[@]}"
  fi
  export LIMA_SIGN_KEYCHAIN
  security find-identity -v -p codesigning "$LIMA_SIGN_KEYCHAIN" | grep -Fq "\"$IDENTITY\"" || fail "$IDENTITY is not a valid identity in $LIMA_SIGN_KEYCHAIN"
  local actual
  actual="$(security find-certificate -c "$IDENTITY" -p "$LIMA_SIGN_KEYCHAIN" | openssl x509 -outform der | shasum -a 256 | awk '{print $1}')"
  [[ "$actual" == "$CERT_SHA" ]] || fail "signing certificate $actual is not the pinned $CERT_SHA"
  if notarizing; then
    [[ -n "${LIMA_NOTARY_PROFILE:-}" || ( -f "${LIMA_NOTARY_KEY_FILE:-}" && -n "${LIMA_NOTARY_KEY_ID:-}" && -n "${LIMA_NOTARY_ISSUER:-}" ) ]] \
      || fail "developer-id releases are notarized: set LIMA_NOTARY_KEY_FILE, LIMA_NOTARY_KEY_ID and LIMA_NOTARY_ISSUER (or LIMA_NOTARY_PROFILE)"
  fi
}

# MARK: Notarization

# Developer ID releases are notarized; a local rehearsal (LIMA_REHEARSAL=1,
# set only by `rehearse`) signs the same way but never uploads to Apple.
notarizing() { [[ "$SIGN_MODE" == developer-id && "${LIMA_REHEARSAL:-0}" != 1 ]]; }

notary_auth() {
  if [[ -n "${LIMA_NOTARY_PROFILE:-}" ]]; then echo --keychain-profile "$LIMA_NOTARY_PROFILE"
  else echo --key "$LIMA_NOTARY_KEY_FILE" --key-id "$LIMA_NOTARY_KEY_ID" --issuer "$LIMA_NOTARY_ISSUER"; fi
}

# Submits a zip or DMG to Apple and waits. A rejection prints Apple's log.
notarize() {
  local file="$1" result status id
  step "Notarizing $(basename "$file")"
  # shellcheck disable=SC2046
  result="$(xcrun notarytool submit "$file" $(notary_auth) --wait --timeout 45m --output-format json)" || true
  status="$(python3 -c 'import json,sys; print(json.loads(sys.stdin.read() or "{}").get("status", ""))' <<<"$result")"
  id="$(python3 -c 'import json,sys; print(json.loads(sys.stdin.read() or "{}").get("id", ""))' <<<"$result")"
  if [[ "$status" != Accepted ]]; then
    # shellcheck disable=SC2046
    [[ -n "$id" ]] && xcrun notarytool log "$id" $(notary_auth) >&2 || true
    fail "Apple did not notarize $(basename "$file") (${status:-no response}; submission ${id:-none})"
  fi
  echo "Notarized $(basename "$file") ($id)"
}

# MARK: Gates

published_feed_build() {
  # Prints the build currently on the public feed (0 if none), after verifying its signature.
  # Fails closed: only an explicit HTTP 404 for the feed (the first-ever
  # release) counts as "none"; an outage, a bad status, a missing signature or
  # an unreadable feed stops the release.
  local work code; work="$(mktemp -d)"
  code="$(curl -sSL --proto '=https' --max-time 30 -o "$work/latest.json" -w '%{http_code}' "$FEED_URL")" \
    || { rm -rf "$work"; fail "couldn't reach the live feed at $FEED_URL; refusing to release without checking it"; }
  if [[ "$code" == 404 ]]; then
    rm -rf "$work"
    echo 0
    return 0
  fi
  [[ "$code" == 200 ]] || { rm -rf "$work"; fail "the live feed answered HTTP $code; refusing to release without checking it"; }
  curl -fsSL --proto '=https' --max-time 30 -o "$work/latest.json.sig" "$FEED_URL.sig" \
    || { rm -rf "$work"; fail "couldn't download the live feed's signature; refusing to release without checking it"; }
  swift "$ED25519" verify "$UPDATE_PUBLIC_KEY" "$work/latest.json" "$work/latest.json.sig" >/dev/null \
    || { rm -rf "$work"; fail "the live feed's signature does not verify with the pinned key"; }
  json "$work/latest.json" "['build']" || { rm -rf "$work"; fail "the live feed has no readable build number"; }
  rm -rf "$work"
}

# Refuses a version that isn't newer than the one the live feed serves
# (a source build reports Lima's version too, so this guards both paths).
newer_than_live() {
  local candidate live
  candidate="$(build_number "$1")"
  live="$(published_feed_build)"
  # A rehearsal (release.yml rehearsal=true) never stages or publishes, so it
  # may rebuild the live version to prove a machine can still ship.
  if (( candidate <= live )) && [[ "${LIMA_RELEASE_REHEARSAL:-}" == 1 ]]; then
    echo "Rehearsal: build $candidate is not newer than the published build $live; carrying on" >&2
  else
    (( candidate > live )) || fail "build $candidate is not newer than the published build $live"
  fi
  echo "$live"
}

# With "keyless", skips the signing identity: the assemble job holds no keys.
cmd_preflight() {
  local tag="$1" keyless="${2:-}"
  require git gh swift python3 codesign security hdiutil ditto shasum openssl curl plutil tiffutil
  [[ "$FEED_URL" == https://*/latest.json ]] || fail "browser/release.json updates.feedURL must be an https URL ending in /latest.json"
  [[ -n "$UPDATE_PUBLIC_KEY" ]] || fail "browser/release.json updates.publicKey is empty (run browser/scripts/release/setup_update_key.sh)"
  if [[ -n "${LIMA_UPDATE_BUCKET:-}" ]]; then
    [[ "$FEED_URL" == "https://storage.googleapis.com/$LIMA_UPDATE_BUCKET/stable/latest.json" ]] \
      || fail "feedURL does not match gs://$LIMA_UPDATE_BUCKET/stable/latest.json"
  fi
  assert_clean_tree
  cmd_check
  assert_tag_identity "$tag"
  [[ "$keyless" == keyless ]] || prepare_signing
  local candidate live
  candidate="$(build_number "${tag#v}")"
  live="$(newer_than_live "${tag#v}")"
  if gh release view "$tag" -R "$REPOSITORY" >/dev/null 2>&1; then
    [[ "$(gh release view "$tag" -R "$REPOSITORY" --json isDraft --jq .isDraft)" == true || "${LIMA_RELEASE_REHEARSAL:-}" == 1 ]] || fail "$tag is already published"
    echo "Draft $tag exists; staging will resume it"
  fi
  local free_kb; free_kb="$(df -Pk "$ROOT" | awk 'NR==2 {print $4}')"
  (( free_kb > 10 * 1024 * 1024 )) || fail "need 10 GB free"
  echo "Preflight passed for $tag (build $candidate > live $live)"
}

# MARK: Build

write_feed() {
  local tag="$1" dist="$2" v="${1#v}"
  local zip="$dist/Lima-$v.zip"
  python3 - "$dist/latest.json" "$v" "$(build_number "$v")" "$(feed_base)/$v/Lima-$v.zip" "$(sha256 "$zip")" \
    "$(stat -f %z "$zip")" "$(plutil -extract LimaEngine raw "$ROOT/build/release/Lima.app/Contents/Info.plist")" \
    "$(git -C "$ROOT" rev-parse HEAD)" "${LIMA_CRITICAL_UPDATE:-false}" "${LIMA_ROLLOUT_HOURS:-24}" \
    "$(feed_base)/$v/manifest.json" "$(sha256 "$dist/manifest.json")" "$(feed_base)/chunks" "${LIMA_ROLLOUT_PERCENT:-10}" <<'PY'
import datetime, json, sys
out, version, build, url, digest, size, engine, commit, critical, rollout, manifest, manifest_digest, chunks, percent = sys.argv[1:]
feed = {
    "schemaVersion": 1, "channel": "stable", "version": version, "build": int(build),
    "minimumSystemVersion": "14.0", "url": url, "sha256": digest, "bytes": int(size),
    "engine": engine, "commit": commit,
    "publishedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "critical": critical == "true",
    # A critical fix reaches everyone at once; others spread over the window.
    "rolloutHours": 0 if critical == "true" else float(rollout),
    # The share that takes it first; the rollout guard widens or pauses it
    # (rollout.json), and rolloutHours finishes it if the guard never runs.
    "rolloutPercent": 100 if critical == "true" else float(percent),
    "chunks": {"manifest": manifest, "sha256": manifest_digest, "base": chunks},
}
open(out, "w").write(json.dumps(feed, indent=2, sort_keys=True) + "\n")
PY
  [[ -f "${LIMA_UPDATE_KEY_FILE:-}" ]] || fail "LIMA_UPDATE_KEY_FILE must point at the feed signing key"
  [[ "$(swift "$ED25519" public "$LIMA_UPDATE_KEY_FILE")" == "$UPDATE_PUBLIC_KEY" ]] || fail "LIMA_UPDATE_KEY_FILE is not the key pinned in browser/release.json"
  swift "$ED25519" sign "$LIMA_UPDATE_KEY_FILE" "$dist/latest.json" > "$dist/latest.json.sig"
  swift "$ED25519" verify "$UPDATE_PUBLIC_KEY" "$dist/latest.json" "$dist/latest.json.sig" >/dev/null
}

cmd_build() {
  local tag="$1"
  if [[ "${LIMA_RELEASE_SKIP_PREFLIGHT:-0}" == 1 ]]; then echo "Preflight already ran in this job"; else cmd_preflight "$tag"; fi
  step "Running native tests"
  # One at a time: on a build machine's few cores, tests that block a thread
  # starve the ones that wait on timers and look flaky.
  swift test --package-path "$ROOT/native" --no-parallel
  build_artifacts "$tag"
  echo "Built $tag in $(dist_dir "$tag"). Next: release.sh stage --tag $tag"
}

# The installer window: Lima, an arrow and Applications on a drawn background,
# laid out by dmgbuild (pinned, hash-checked) without scripting Finder.
build_dmg() {
  local app="$1" dmg="$2" work
  work="$(mktemp -d)"
  # dmgbuild needs Python 3.10 or later; Apple's python3 is 3.9.
  local python=""
  for candidate in python3.13 python3.12 python3.11 python3.10 python3; do
    if command -v "$candidate" >/dev/null && "$candidate" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
      python="$candidate"; break
    fi
  done
  [[ -n "$python" ]] || fail "the DMG tools need Python 3.10 or later"
  "$python" -m venv "$work/venv"
  "$work/venv/bin/pip" install --quiet --disable-pip-version-check --no-deps --require-hashes \
    -r "$SCRIPTS/release/dmg-requirements.txt" || fail "couldn't install the pinned DMG tools"
  tiffutil -cathidpicheck "$ROOT/browser/branding/dmg/background.png" "$ROOT/browser/branding/dmg/background@2x.png" \
    -out "$work/background.tiff" >/dev/null
  rm -f "$dmg"
  "$work/venv/bin/dmgbuild" -s "$SCRIPTS/release/dmg_settings.py" -D app="$app" -D background="$work/background.tiff" \
    -D icon="$app/Contents/Resources/lima.icns" "Lima" "$dmg" >/dev/null || fail "couldn't build the DMG"
  rm -rf "$work"
}

build_artifacts() {
  local tag="$1" assembled
  assemble_app "$tag"
  assembled="$(assembled_dir "$tag")"
  LIMA_ASSEMBLED_SHA256="$(sha256 "$assembled/SHA256SUMS")" sign_assembled "$tag"
}

release_notes() {
  local tag="$1" notes="$2"
  if [[ -f "$ROOT/docs/releases/$tag.md" ]]; then
    cp "$ROOT/docs/releases/$tag.md" "$notes"
  else
    local prior
    prior="$(git -C "$ROOT" describe --tags --match 'v[0-9]*' --abbrev=0 HEAD^ 2>/dev/null || true)"
    # One section per commit (subject, then its message body), which the
    # What's New page turns into illustrated cards. Version bumps and
    # co-author trailers are left out.
    git -C "$ROOT" log --no-merges --reverse --format='%x1e%s%x1f%b' ${prior:+"${prior}..HEAD"} | python3 -c '
import re, sys
out = []
for record in sys.stdin.read().split("\x1e")[1:]:
    subject, _, body = record.partition("\x1f")
    subject = subject.strip()
    if not subject or re.match(r"(?i)bump lima version|merge (branch|pull request)", subject):
        continue
    lines = [line.rstrip() for line in body.strip().splitlines() if not re.match(r"(?i)^(co-authored-by|signed-off-by):", line.strip())]
    out.append("## " + subject + ("\n\n" + "\n".join(lines).strip() if any(lines) else ""))
print("\n\n".join(out))
' > "$notes"
  fi
}

# No keys: a release-shaped Lima.app (feed, update key, hardened prefs)
# signed ad hoc, for the tests, packed with its entitlement capture, release
# notes and symbols. Signing doesn't change the binaries' UUIDs, so the
# symbols come from here. The sign job checks the digest of SHA256SUMS
# before it touches anything.
assemble_app() {
  local tag="$1" v="${1#v}" assembled out symbols
  assembled="$(assembled_dir "$tag")"
  symbols="$(symbols_dir "$tag")"
  out="$ROOT/build/release"
  rm -rf "$assembled" "$out" "$symbols"
  mkdir -p "$assembled"

  step "Assembling a release-shaped Lima.app (signed ad hoc; release.sh sign re-signs it)"
  release_notes "$tag" "$assembled/release-notes.md"
  LIMA_RELEASE_NOTES_FILE="$assembled/release-notes.md" LIMA_RELEASE_POLICY="$POLICY" LIMA_RELEASE=1 LIMA_SIGN_LATER=1 \
    LIMA_SIGN_IDENTITY=- LIMA_BUILD_DIR="$out" "$SCRIPTS/repack.sh"
  [[ "$(plutil -extract CFBundleVersion raw "$out/Lima.app/Contents/Info.plist")" == "$(build_number "$v")" ]] || fail "built app has the wrong CFBundleVersion"

  step "Archiving symbols"
  # Matched to crash and freeze notes by services/symbolicate; private archive only.
  "$SCRIPTS/release/symbols.sh" "$out/Lima.app" "$symbols" "$v" || echo "warning: no symbols bundle for $tag" >&2
  if [[ -f "$symbols/Lima-$v-symbols.zip" ]]; then cp "$symbols/Lima-$v-symbols.zip" "$assembled/"; fi

  ditto -c -k --sequesterRsrc --keepParent "$out/Lima.app" "$assembled/Lima.app.zip"
  cp "$out/zen-entitlements.json" "$assembled/zen-entitlements.json"
  (cd "$assembled" && shasum -a 256 -- *.zip *.json *.md > "$assembled.sums" && mv "$assembled.sums" SHA256SUMS)
  local digest; digest="$(sha256 "$assembled/SHA256SUMS")"
  if [[ -n "${GITHUB_OUTPUT:-}" ]]; then echo "assembled-sha256=$digest" >> "$GITHUB_OUTPUT"; fi
  echo "Assembled $tag in $assembled (digest $digest)"
}

# Keys, and never runs anything from the app: checks the assembled files
# against the digest the assemble job reported, re-signs, notarizes,
# packages and signs the feed.
sign_assembled() {
  local tag="$1" v="${1#v}" assembled dist out symbols
  assembled="$(assembled_dir "$tag")"
  symbols="$(symbols_dir "$tag")"
  [[ -n "${LIMA_ASSEMBLED_SHA256:-}" ]] || fail "LIMA_ASSEMBLED_SHA256 must name the assembled build's digest"
  [[ "$(sha256 "$assembled/SHA256SUMS")" == "$LIMA_ASSEMBLED_SHA256" ]] || fail "the assembled build's digest doesn't match"
  (cd "$assembled" && shasum -a 256 -c SHA256SUMS >/dev/null) || fail "the assembled files don't match their checksums"
  prepare_signing
  dist="$(dist_dir "$tag")"
  out="$ROOT/build/release"
  rm -rf "$dist" "$out"
  mkdir -p "$dist" "$out"
  ditto -x -k "$assembled/Lima.app.zip" "$out"
  cp "$assembled/zen-entitlements.json" "$out/zen-entitlements.json"
  cp "$assembled/release-notes.md" "$dist/release-notes.md"
  if [[ -f "$assembled/Lima-$v-symbols.zip" && ! -f "$symbols/Lima-$v-symbols.zip" ]]; then
    mkdir -p "$symbols"
    cp "$assembled/Lima-$v-symbols.zip" "$symbols/"
  fi

  step "Signing Lima.app"
  LIMA_SIGN_IDENTITY="$IDENTITY" LIMA_SIGN_MODE="$SIGN_MODE" LIMA_CERT_SHA256="$CERT_SHA" \
    "$SCRIPTS/sign_app.sh" "$out/Lima.app" "$out/zen-entitlements.json"
  [[ "$(plutil -extract CFBundleVersion raw "$out/Lima.app/Contents/Info.plist")" == "$(build_number "$v")" ]] || fail "signed app has the wrong CFBundleVersion"
  if notarizing; then
    # Notarize the app, then staple the ticket so it opens offline too.
    local submission; submission="$(mktemp -d)/Lima.zip"
    ditto -c -k --sequesterRsrc --keepParent "$out/Lima.app" "$submission"
    notarize "$submission"
    rm -f "$submission"
    xcrun stapler staple "$out/Lima.app"
  fi

  step "Packaging"
  ditto -c -k --sequesterRsrc --keepParent "$out/Lima.app" "$dist/Lima-$v.zip"
  build_dmg "$out/Lima.app" "$dist/Lima-$v.dmg"
  if [[ "$SIGN_MODE" == developer-id ]]; then
    codesign --force --timestamp --sign "$IDENTITY" --keychain "$LIMA_SIGN_KEYCHAIN" "$dist/Lima-$v.dmg"
    if notarizing; then
      notarize "$dist/Lima-$v.dmg"
      xcrun stapler staple "$dist/Lima-$v.dmg"
    fi
  else
    codesign --force --timestamp=none --sign "$IDENTITY" --keychain "$LIMA_SIGN_KEYCHAIN" "$dist/Lima-$v.dmg"
  fi
  cp "$out/zen-entitlements.json" "$dist/zen-entitlements.json"

  step "Cutting the update into chunks"
  # Installs download only the chunks their copy of Lima doesn't have. The
  # tool is built here from the tagged source, never taken from the app.
  local chunks; chunks="$(chunk_dir "$tag")"
  rm -rf "$chunks"
  swift build -c release --package-path "$ROOT/native" --product lima-host
  "$(swift build -c release --package-path "$ROOT/native" --show-bin-path)/lima-host" chunk-manifest "$out/Lima.app" "$chunks"
  cp "$chunks/manifest.json" "$dist/manifest.json"

  step "Signing update feed"
  write_feed "$tag" "$dist"
  (cd "$dist" && shasum -a 256 "Lima-$v.zip" "Lima-$v.dmg" latest.json latest.json.sig zen-entitlements.json release-notes.md manifest.json > SHA256SUMS)
  cmd_verify "$tag"
  if [[ -n "${GITHUB_OUTPUT:-}" ]]; then echo "dist-sha256=$(sha256 "$dist/SHA256SUMS")" >> "$GITHUB_OUTPUT"; fi
}

cmd_assemble() {
  local tag="$1"
  if [[ "${LIMA_RELEASE_SKIP_PREFLIGHT:-0}" == 1 ]]; then echo "Preflight already ran in this job"; else cmd_preflight "$tag" keyless; fi
  step "Running native tests"
  swift test --package-path "$ROOT/native" --no-parallel
  assemble_app "$tag"
  echo "Next: test build/release/Lima.app, then release.sh sign --tag $tag in the job with keys"
}

cmd_sign() {
  local tag="$1"
  assert_clean_tree
  cmd_check
  assert_tag_identity "$tag"
  # The CI sign path checks the live feed (a rehearsal signs with a throwaway
  # key, which can't verify the live feed, so it skips this).
  newer_than_live "${tag#v}" >/dev/null
  sign_assembled "$tag"
  echo "Signed $tag in $(dist_dir "$tag"). Next: a launch check without keys, then release.sh stage --tag $tag"
}

cmd_rehearse() {
  local work; work="$(mktemp -d)"
  swift "$ED25519" generate "$work/update-key" > "$work/public"
  python3 - "$POLICY" "$work/policy.json" "$(cat "$work/public")" <<'PY'
import json, sys
source, out, key = sys.argv[1:]
policy = json.load(open(source))
policy["updates"]["publicKey"] = key
policy["updates"]["feedURL"] = policy["updates"]["feedURL"] or "https://storage.googleapis.com/lima-rehearsal/stable/latest.json"
open(out, "w").write(json.dumps(policy, indent=2))
PY
  echo "Rehearsal: working tree $(git -C "$ROOT" rev-parse --short HEAD)$([[ -n "$(git -C "$ROOT" status --porcelain)" ]] && echo '+dirty'), throwaway feed key"
  LIMA_REHEARSAL=1 LIMA_RELEASE_POLICY="$work/policy.json" LIMA_UPDATE_KEY_FILE="$work/update-key" "$0" _rehearse-build "v$(version)"
  rm -rf "$work"
}

cmd_verify() {
  local tag="$1" v="${1#v}" dist work
  dist="$(dist_dir "$tag")"
  [[ -f "$dist/SHA256SUMS" ]] || fail "no build in $dist"
  (cd "$dist" && shasum -a 256 -c SHA256SUMS >/dev/null) || fail "dist checksums do not match"
  swift "$ED25519" verify "$UPDATE_PUBLIC_KEY" "$dist/latest.json" "$dist/latest.json.sig" >/dev/null || fail "feed signature"
  [[ "$(json "$dist/latest.json" "['build']")" == "$(build_number "$v")" ]] || fail "feed build does not match $tag"
  [[ "$(json "$dist/latest.json" "['sha256']")" == "$(sha256 "$dist/Lima-$v.zip")" ]] || fail "feed digest does not match the zip"
  [[ "$(json "$dist/latest.json" "['url']")" == "$(feed_base)/$v/Lima-$v.zip" ]] || fail "feed URL is not beside the feed"
  [[ "$(json "$dist/latest.json" "['chunks']['sha256']")" == "$(sha256 "$dist/manifest.json")" ]] || fail "feed chunk manifest digest does not match"
  # Verify what users will actually receive: the app as extracted from the archive.
  work="$(mktemp -d)"
  ditto -x -k "$dist/Lima-$v.zip" "$work"
  python3 "$SCRIPTS/identity_check.py" "$work/Lima.app"
  python3 "$SCRIPTS/lima_codesign.py" verify "$work/Lima.app" "$dist/zen-entitlements.json" --certificate-sha256 "$CERT_SHA"
  [[ "$(plutil -extract LimaUpdatePublicKey raw "$work/Lima.app/Contents/Info.plist")" == "$UPDATE_PUBLIC_KEY" ]] || fail "app carries the wrong update key"
  [[ "$(plutil -extract LimaUpdateFeedURL raw "$work/Lima.app/Contents/Info.plist")" == "$FEED_URL" ]] || fail "app carries the wrong feed URL"
  grep -q 'lockPref("lima.release.hardened", true)' "$work/Lima.app/Contents/Resources/lima.cfg" || fail "release prefs are missing"
  local team; team="$(json "$POLICY" "['signing'].get('developerTeam', '')")"
  if [[ -n "$team" ]]; then
    [[ "$(plutil -extract LimaTrustedTeam raw "$work/Lima.app/Contents/Info.plist")" == "$team" ]] || fail "app doesn't trust Developer ID team $team"
  fi
  codesign --verify --strict "$dist/Lima-$v.dmg"
  if notarizing; then
    # What Gatekeeper decides on a downloaded copy: notarized and stapled.
    xcrun stapler validate "$work/Lima.app" >/dev/null || fail "app has no stapled notarization ticket"
    spctl --assess --type execute "$work/Lima.app" || fail "Gatekeeper rejects the app"
    xcrun stapler validate "$dist/Lima-$v.dmg" >/dev/null || fail "DMG has no stapled notarization ticket"
    spctl --assess --type open --context context:primary-signature "$dist/Lima-$v.dmg" || fail "Gatekeeper rejects the DMG"
  fi
  rm -rf "$work"
  echo "Verified $tag: checksums, signed feed, signed app (pinned certificate), DMG$(notarizing && echo ', notarized and accepted by Gatekeeper')$([[ "${LIMA_REHEARSAL:-0}" == 1 ]] && echo ' (rehearsal: not notarized)')"
}

# MARK: Distribution

gcs_put_immutable() {
  # Upload once; a rerun accepts an identical existing object and refuses a different one.
  local file="$1" destination="$2"
  if gcloud storage cp --if-generation-match=0 "$file" "$destination" 2>/dev/null; then return; fi
  local existing; existing="$(mktemp)"
  gcloud storage cp "$destination" "$existing" >/dev/null
  cmp -s "$file" "$existing" || { rm -f "$existing"; fail "$destination already exists with different content"; }
  rm -f "$existing"
  echo "Already uploaded: $destination"
}

cmd_stage() {
  local tag="$1" v="${1#v}" dist
  dist="$(dist_dir "$tag")"
  : "${LIMA_UPDATE_BUCKET:?LIMA_UPDATE_BUCKET is required}" "${LIMA_ARCHIVE_BUCKET:?LIMA_ARCHIVE_BUCKET is required}"
  require gh gcloud
  cmd_verify "$tag"
  assert_tag_identity "$tag"

  step "Archiving privately to gs://$LIMA_ARCHIVE_BUCKET/releases/$tag"
  for file in "$dist"/*; do gcs_put_immutable "$file" "gs://$LIMA_ARCHIVE_BUCKET/releases/$tag/$(basename "$file")"; done

  local symbols; symbols="$(symbols_dir "$tag")"
  if [[ -f "$symbols/Lima-$v-symbols.zip" ]]; then
    gcs_put_immutable "$symbols/Lima-$v-symbols.zip" "gs://$LIMA_ARCHIVE_BUCKET/releases/$tag/symbols/Lima-$v-symbols.zip"
  fi

  step "Uploading versioned downloads to gs://$LIMA_UPDATE_BUCKET/stable/$v"
  gcs_put_immutable "$dist/Lima-$v.zip" "gs://$LIMA_UPDATE_BUCKET/stable/$v/Lima-$v.zip"
  gcs_put_immutable "$dist/Lima-$v.dmg" "gs://$LIMA_UPDATE_BUCKET/stable/$v/Lima-$v.dmg"
  gcs_put_immutable "$dist/SHA256SUMS" "gs://$LIMA_UPDATE_BUCKET/stable/$v/SHA256SUMS"
  gcs_put_immutable "$dist/manifest.json" "gs://$LIMA_UPDATE_BUCKET/stable/$v/manifest.json"
  local chunks; chunks="$(chunk_dir "$tag")"
  if [[ -d "$chunks/chunks" ]]; then
    step "Uploading update chunks (only ones the bucket doesn't have)"
    # Chunks are named by their digest, so an existing name is the same bytes.
    gcloud storage cp --no-clobber --content-type=application/octet-stream "$chunks/chunks/*" "gs://$LIMA_UPDATE_BUCKET/stable/chunks/"
  fi

  step "Staging GitHub draft $tag"
  if gh release view "$tag" -R "$REPOSITORY" >/dev/null 2>&1; then
    [[ "$(gh release view "$tag" -R "$REPOSITORY" --json isDraft --jq .isDraft)" == true ]] || fail "$tag is already published"
  else
    local notes=(--generate-notes)
    [[ -s "$dist/release-notes.md" ]] && notes=(--notes-file "$dist/release-notes.md")
    gh release create "$tag" -R "$REPOSITORY" --draft --verify-tag --title "Lima $v" "${notes[@]}"
  fi
  # GitHub's upload sometimes times out (HTTP 408); --clobber makes a retry safe.
  local attempt
  for attempt in 1 2 3; do
    gh release upload "$tag" -R "$REPOSITORY" --clobber "$dist"/* && break
    (( attempt < 3 )) || fail "uploading to the GitHub draft $tag failed three times"
    echo "Upload to the GitHub draft failed; trying again in $(( attempt * 30 ))s." >&2
    sleep $(( attempt * 30 ))
  done
  for file in "$dist"/*; do
    local name digest
    name="$(basename "$file")"
    digest="$(gh api "$(gh release view "$tag" -R "$REPOSITORY" --json assets --jq ".assets[] | select(.name == \"$name\") | .apiUrl")" --jq '.digest // empty')"
    [[ "$digest" == "sha256:$(sha256 "$file")" ]] || fail "GitHub copy of $name has digest $digest"
  done
  echo "Staged $tag. The public feed is unchanged until: release.sh publish --tag $tag --yes"
}

# Works from the staged draft alone, so the publish job needs no signing keys.
cmd_publish() {
  local tag="$1" confirmed="$2" v="${1#v}" work
  (( confirmed )) || fail "publishing updates every Lima install; re-run with --yes"
  : "${LIMA_UPDATE_BUCKET:?LIMA_UPDATE_BUCKET is required}"
  require gh gcloud curl swift
  validate_tag "$tag"
  local draft live resumed=0
  draft="$(gh release view "$tag" -R "$REPOSITORY" --json isDraft --jq .isDraft)"
  work="$(mktemp -d)"
  gh release download "$tag" -R "$REPOSITORY" -D "$work" -p latest.json -p latest.json.sig -p SHA256SUMS
  swift "$ED25519" verify "$UPDATE_PUBLIC_KEY" "$work/latest.json" "$work/latest.json.sig" >/dev/null || fail "staged feed signature"
  [[ "$(json "$work/latest.json" "['build']")" == "$(build_number "$v")" ]] || fail "staged feed is not $tag"
  live="$(published_feed_build)"
  # A publish that failed after the feed swap left installs seeing this
  # release. Resume the remaining idempotent steps instead of refusing.
  if (( live == $(build_number "$v") )); then
    curl -fsSL --proto '=https' -H 'Cache-Control: no-cache' -o "$work/live.json" "$FEED_URL"
    cmp -s "$work/live.json" "$work/latest.json" || fail "the live feed has build $live but is not the staged $tag feed"
    resumed=1
    echo "The live feed already serves $tag; resuming the steps after the feed swap"
  else
    [[ "$draft" == true ]] || fail "$tag is not a staged draft"
    (( $(build_number "$v") > live )) || fail "$tag is not newer than the live feed"
  fi

  step "Checking the public download"
  curl -fsSL --proto '=https' -o "$work/download.zip" "$(json "$work/latest.json" "['url']")"
  [[ "$(sha256 "$work/download.zip")" == "$(json "$work/latest.json" "['sha256']")" ]] || fail "public zip does not match the signed feed"

  local cache=(--cache-control="no-cache, max-age=0")
  if (( ! resumed )); then
    step "Publishing the feed"
    gcloud storage cp "${cache[@]}" --content-type=text/plain "$work/latest.json.sig" "gs://$LIMA_UPDATE_BUCKET/stable/latest.json.sig"
    gcloud storage cp "${cache[@]}" --content-type=application/json "$work/latest.json" "gs://$LIMA_UPDATE_BUCKET/stable/latest.json"
  fi
  # lima.liamhosfeld.com/download/mac redirects here: always the newest published DMG.
  gcloud storage cp "${cache[@]}" --content-type=application/x-apple-diskimage \
    "gs://$LIMA_UPDATE_BUCKET/stable/$v/Lima-$v.dmg" "gs://$LIMA_UPDATE_BUCKET/stable/Lima.dmg"
  if [[ "$draft" == true ]]; then
    gh release edit "$tag" -R "$REPOSITORY" --draft=false --latest
  fi

  step "Verifying the live feed"
  curl -fsSL --proto '=https' -H 'Cache-Control: no-cache' -o "$work/live.json" "$FEED_URL"
  curl -fsSL --proto '=https' -H 'Cache-Control: no-cache' -o "$work/live.json.sig" "$FEED_URL.sig"
  cmp -s "$work/live.json" "$work/latest.json" || fail "the live feed is not the staged feed (CDN cache?)"
  swift "$ED25519" verify "$UPDATE_PUBLIC_KEY" "$work/live.json" "$work/live.json.sig" >/dev/null
  rm -rf "$work"
  echo "Published Lima $v. Installs pick it up within six hours."
}

# Stops a bad release from spreading: the public feed goes back to the
# previous release's own signed feed (no keys needed). Installs that already
# updated stay on it until a fixed release ships.
cmd_pull() {
  local tag="$1" confirmed="$2" v="${1#v}" work previous
  (( confirmed )) || fail "pulling $tag points every Lima install back at the previous release; re-run with --yes"
  : "${LIMA_UPDATE_BUCKET:?LIMA_UPDATE_BUCKET is required}"
  require gh gcloud curl swift
  validate_tag "$tag"
  # The newest published release older than the bad one.
  previous="$(gh release list -R "$REPOSITORY" --exclude-drafts --limit 50 --json tagName --jq '.[].tagName' \
    | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | while read -r candidate; do
        (( $(build_number "${candidate#v}") < $(build_number "$v") )) && echo "$(build_number "${candidate#v}") $candidate"
      done | sort -n | tail -1 | cut -d' ' -f2)"
  [[ -n "$previous" ]] || fail "no earlier published release to fall back to"
  (( $(build_number "${previous#v}") < $(build_number "$v") )) || fail "$previous is not older than $tag"
  work="$(mktemp -d)"
  gh release download "$previous" -R "$REPOSITORY" -D "$work" -p latest.json -p latest.json.sig
  swift "$ED25519" verify "$UPDATE_PUBLIC_KEY" "$work/latest.json" "$work/latest.json.sig" >/dev/null || fail "$previous feed signature"
  local cache=(--cache-control="no-cache, max-age=0")
  step "Pointing the feed back at $previous"
  gcloud storage cp "${cache[@]}" --content-type=text/plain "$work/latest.json.sig" "gs://$LIMA_UPDATE_BUCKET/stable/latest.json.sig"
  gcloud storage cp "${cache[@]}" --content-type=application/json "$work/latest.json" "gs://$LIMA_UPDATE_BUCKET/stable/latest.json"
  gcloud storage cp "${cache[@]}" --content-type=application/x-apple-diskimage \
    "gs://$LIMA_UPDATE_BUCKET/stable/${previous#v}/Lima-${previous#v}.dmg" "gs://$LIMA_UPDATE_BUCKET/stable/Lima.dmg"
  gh release edit "$tag" -R "$REPOSITORY" --prerelease --latest=false
  gh release edit "$previous" -R "$REPOSITORY" --latest
  rm -rf "$work"
  echo "Pulled $tag: the feed and download serve $previous again. Ship a fixed release to move everyone forward."
}

# MARK: Signed files beside the feed

# stable/switches.json, rollout.json and site-fixes.json, each with a .sig
# made with the update key (the one pinned in Lima.app). Installs fetch them
# with update checks only and keep the highest serial that verifies.
live_signed() {
  # The live copy (or nothing), for a serial that keeps going up.
  local name="$1" into="$2"
  curl -fsSL --proto '=https' -H 'Cache-Control: no-cache' -o "$into" "$(feed_base)/$name" 2>/dev/null || : > "$into"
}

sign_file() {
  local file="$1"
  [[ -f "${LIMA_UPDATE_KEY_FILE:-}" ]] || fail "LIMA_UPDATE_KEY_FILE must point at the feed signing key"
  [[ "$(swift "$ED25519" public "$LIMA_UPDATE_KEY_FILE")" == "$UPDATE_PUBLIC_KEY" ]] || fail "LIMA_UPDATE_KEY_FILE is not the key pinned in browser/release.json"
  python3 "$SCRIPTS/release/signed_files.py" check "$file"
  swift "$ED25519" sign "$LIMA_UPDATE_KEY_FILE" "$file" > "$file.sig"
  swift "$ED25519" verify "$UPDATE_PUBLIC_KEY" "$file" "$file.sig" >/dev/null
  echo "Signed $file"
}

cmd_signed() {
  local kind="$1" confirmed="$2"; shift 2
  local dir name live; dir="$(signed_dir)"; mkdir -p "$dir"
  case "$kind" in switch) name=switches.json ;; rollout) name=rollout.json ;; site-fixes) name=site-fixes.json ;; esac
  live="$(mktemp)"
  live_signed "$name" "$live"
  python3 "$SCRIPTS/release/signed_files.py" "$kind" --current "$live" --out "$dir/$name" "$@"
  rm -f "$live"
  sign_file "$dir/$name"
  if (( confirmed )); then cmd_publish_signed 1; else echo "Not uploaded. Upload with: release.sh publish-signed --yes"; fi
}

cmd_publish_signed() {
  local confirmed="$1" dir file any=0; dir="$(signed_dir)"
  (( confirmed )) || fail "this changes what every Lima install sees; re-run with --yes"
  : "${LIMA_UPDATE_BUCKET:?LIMA_UPDATE_BUCKET is required}"
  require gcloud swift
  for file in "$dir"/switches.json "$dir"/rollout.json "$dir"/site-fixes.json; do
    [[ -f "$file" && -f "$file.sig" ]] || continue
    swift "$ED25519" verify "$UPDATE_PUBLIC_KEY" "$file" "$file.sig" >/dev/null || fail "$(basename "$file") isn't signed by the pinned key"
    python3 "$SCRIPTS/release/signed_files.py" check "$file"
    # The signature first, so no install ever sees new bytes with an old signature for long.
    gcloud storage cp --cache-control="no-cache, max-age=0" --content-type=text/plain "$file.sig" "gs://$LIMA_UPDATE_BUCKET/stable/$(basename "$file").sig"
    gcloud storage cp --cache-control="no-cache, max-age=0" --content-type=application/json "$file" "gs://$LIMA_UPDATE_BUCKET/stable/$(basename "$file")"
    echo "Published stable/$(basename "$file")"
    any=1
  done
  (( any )) || fail "nothing signed in $dir"
}

# MARK: Dispatch

command="${1:-help}"; shift || true
tag=""; yes=0; rest=()
while (( $# )); do
  case "$1" in
    --tag) tag="${2:?--tag needs a value}"; shift 2 ;;
    --yes) yes=1; shift ;;
    *) rest+=("$1"); shift ;;
  esac
done
need_tag() { [[ -n "$tag" ]] || tag="v$(version)"; validate_tag "$tag"; }
case "$command" in
  check) cmd_check ;;
  prepare) cmd_prepare "${rest[@]+"${rest[@]}"}" ;;
  tag) cmd_tag "${rest[@]+"${rest[@]}"}" ;;
  preflight) need_tag; cmd_preflight "$tag" ;;
  build) need_tag; cmd_build "$tag" ;;
  assemble) need_tag; cmd_assemble "$tag" ;;
  sign) need_tag; cmd_sign "$tag" ;;
  verify) need_tag; cmd_verify "$tag" ;;
  stage) need_tag; cmd_stage "$tag" ;;
  publish) need_tag; cmd_publish "$tag" "$yes" ;;
  pull) [[ -n "$tag" ]] || fail "pull needs --tag of the bad release"; cmd_pull "$tag" "$yes" ;;
  rehearse) cmd_rehearse ;;
  switch|rollout|site-fixes) cmd_signed "$command" "$yes" "${rest[@]+"${rest[@]}"}" ;;
  publish-signed) cmd_publish_signed "$yes" ;;
  _rehearse-build) cmd_check; build_artifacts "${rest[0]}"; echo "Rehearsal artifacts in $(dist_dir "${rest[0]}") (not for distribution)" ;;
  help|-h|--help) sed -n '2,35p' "$0" ;;
  *) fail "unknown command $command (see release.sh help)" ;;
esac
