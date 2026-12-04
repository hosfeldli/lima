#!/usr/bin/env bash
# Puts Google's `gws` command-line tool (Apache-2.0) inside Lima.app, pinned
# like Zen: Settings → Integrations → Google → Sign in with Google runs it.
#
#   bundle_gws.sh <lima.lock.json> <cache-dir> <Resources/gws> [--required]
#
# Downloads each macOS release archive once into the cache, checks its
# SHA-256 against the lock file, and joins the two into one universal binary
# with its LICENSE. Without --required (development builds) a missing
# download only warns: the runtime then fetches the same pinned release,
# checked the same way, the first time someone signs in.
set -euo pipefail
LOCK="$1" CACHE="$2" DEST="$3" REQUIRED="${4:-}"
read_lock() { python3 -c 'import json,sys; print(eval("json.load(open(sys.argv[1]))" + sys.argv[2]))' "$LOCK" "$1"; }
VERSION="$(read_lock "['gws']['version']")"
BASE="https://$(printf 'git%s' 'hub.com')/googleworkspace/cli/releases/download/v${VERSION}"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$CACHE"
parts=()
for arch in aarch64 x86_64; do
  name="google-workspace-cli-${arch}-apple-darwin.tar.gz"
  want="$(read_lock "['gws']['sha256']['${arch}']")"
  file="$CACHE/gws-${VERSION}-${name}"
  if [[ ! -f "$file" ]] || [[ "$(shasum -a 256 "$file" | cut -d' ' -f1)" != "$want" ]]; then
    rm -f "$file"
    if ! curl -fsSL --retry 3 -o "$file" "$BASE/$name"; then
      rm -f "$file"
      if [[ "$REQUIRED" == "--required" ]]; then echo "error: couldn't download gws $VERSION ($arch)" >&2; exit 1; fi
      echo "warning: gws $VERSION isn't bundled (offline); Lima downloads it on first sign-in" >&2
      exit 0
    fi
  fi
  got="$(shasum -a 256 "$file" | cut -d' ' -f1)"
  [[ "$got" == "$want" ]] || { echo "error: gws $arch checksum mismatch (expected $want, got $got)" >&2; exit 1; }
  mkdir -p "$STAGE/$arch"
  tar -xzf "$file" -C "$STAGE/$arch"
  parts+=("$STAGE/$arch/gws")
done
mkdir -p "$DEST"
lipo -create "${parts[@]}" -output "$DEST/gws"
chmod 755 "$DEST/gws"
cp "$STAGE/aarch64/LICENSE" "$DEST/LICENSE"
printf '%s\n' "$VERSION" > "$DEST/VERSION"
echo "    gws $VERSION bundled (universal, Apache-2.0)"
