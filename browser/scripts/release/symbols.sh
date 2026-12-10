#!/usr/bin/env bash
# The symbols bundle for one release, archived privately so crash and
# freeze notes can be matched to the exact build (services/symbolicate).
#
#   symbols.sh <Lima.app> <out-dir> <version>
#
# Writes <out-dir>/Lima-<version>-symbols.zip holding symbols.json (every
# Mach-O in the app by UUID and architecture) and dSYMs for Lima's own
# binaries (lima-host, from the release build that's still on disk). Zen's
# binaries are listed by their place in the app: the symbolicator reads
# them, with their exported symbols, from the archived Lima-<version>.zip.
set -euo pipefail

app="${1:?Lima.app}"
out="${2:?out dir}"
version="${3:?version}"
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
work="$(mktemp -d)"
mkdir -p "$out" "$work/dsym"

host_bin="$(swift build -c release --package-path "$ROOT/native" --show-bin-path)/lima-host"
if [[ -x "$host_bin" ]]; then
  dsymutil "$host_bin" -o "$work/dsym/lima-host.dSYM" 2>/dev/null || echo "warning: no dSYM for lima-host" >&2
fi

python3 - "$app" "$work" <<'PY'
import json, os, subprocess, sys
app, work = sys.argv[1:]
images = {}
dsyms = {}
for name in os.listdir(os.path.join(work, "dsym")):
    found = subprocess.run(["dwarfdump", "--uuid", os.path.join(work, "dsym", name)], capture_output=True, text=True).stdout
    for line in found.splitlines():
        parts = line.split()
        if len(parts) >= 3 and parts[0] == "UUID:":
            dsyms[parts[1].upper()] = f"dsym/{name}"
for root, _, names in os.walk(app):
    for name in names:
        path = os.path.join(root, name)
        if os.path.islink(path) or not os.access(path, os.X_OK) and not name.endswith(".dylib"):
            continue
        found = subprocess.run(["dwarfdump", "--uuid", path], capture_output=True, text=True).stdout
        for line in found.splitlines():
            parts = line.split()
            if len(parts) >= 3 and parts[0] == "UUID:":
                uuid, arch = parts[1].upper(), parts[2].strip("()")
                entry = {"app": os.path.relpath(path, os.path.dirname(app)), "arch": arch}
                if uuid in dsyms:
                    entry["dsym"] = dsyms[uuid]
                images[uuid] = entry
json.dump({"schema": 1, "images": images}, open(os.path.join(work, "symbols.json"), "w"), indent=1, sort_keys=True)
print(f"{len(images)} images, {sum('dsym' in entry for entry in images.values())} with dSYMs")
PY

rm -f "$out/Lima-$version-symbols.zip"
(cd "$work" && zip -qry "$out/Lima-$version-symbols.zip" symbols.json dsym)
rm -rf "$work"
echo "Symbols: $out/Lima-$version-symbols.zip"
