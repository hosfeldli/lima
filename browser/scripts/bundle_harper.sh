#!/usr/bin/env bash
# Puts Harper's language server (harper-ls, Apache-2.0) in Lima's helper,
# where the runtime runs it for grammar checking (docs/architecture/grammar.md).
#
#   bundle_harper.sh <lima-helper.app/Contents/Resources/grammar> [--required]
#
# Harper is Rust, so this needs a Rust toolchain: it builds the pinned
# crates.io release with `cargo install --locked` into a cache once. A binary
# you built yourself can be given in LIMA_HARPER_LS_BIN instead. Without
# either, development builds go on without grammar (Settings says the engine
# isn't in this build); --required (releases) fails.
set -euo pipefail
DEST="$1" REQUIRED="${2:-}"
VERSION="3.2.0"   # crates.io harper-ls, 2026-11-13
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CACHE="$ROOT/browser/.cache/harper-$VERSION"
missing() {
  if [[ "$REQUIRED" == "--required" ]]; then echo "error: $1" >&2; exit 1; fi
  echo "warning: $1; this build has no grammar engine" >&2
  exit 0
}
if [[ -n "${LIMA_HARPER_LS_BIN:-}" ]]; then
  [[ -x "$LIMA_HARPER_LS_BIN" ]] || missing "LIMA_HARPER_LS_BIN ($LIMA_HARPER_LS_BIN) isn't an executable"
  BIN="$LIMA_HARPER_LS_BIN"
else
  BIN="$CACHE/bin/harper-ls"
  if [[ ! -x "$BIN" ]]; then
    command -v cargo >/dev/null || missing "harper-ls $VERSION needs a Rust toolchain (cargo) to build"
    cargo install harper-ls --version "$VERSION" --locked --root "$CACHE" || missing "harper-ls $VERSION didn't build"
  fi
fi
mkdir -p "$DEST"
install -m 0755 "$BIN" "$DEST/harper-ls"
cat > "$DEST/NOTICE" <<NOTICE
Harper ($VERSION), https://writewithharper.com, by Automattic and contributors.
Licensed under the Apache License, Version 2.0: https://www.apache.org/licenses/LICENSE-2.0
NOTICE
echo "grammar: harper-ls $VERSION in $DEST"
