#!/usr/bin/env python3
"""Move Lima's overlay (Contents/Resources/lima) into the engine's omni.ja.

Gecko keeps compiled scripts in its startup caches (the ScriptPreloader's
scriptCache.bin and the startupCache) only for modules inside the GRE or app
omni.ja: a module read from a plain file is parsed again at every launch
(mozJSModuleLoader::GetScriptForLocation, ResourceType::File). So the repack
stores Lima's modules, actors, styles and pages in the GRE omni.ja under
lima/, and lima.cfg maps resource://lima there.

Order inside the archive: the files Lima reads at startup come first, in the
order LimaStartup imports them, so they sit together at the front of the
memory-mapped archive; the rest follow. Entries are stored, not deflated,
like the rest of the archive.

Kept on disk: ui/calculator.sys.mjs, which the runtime runs in JavaScriptCore
(native/Sources/LimaRuntime/Tools.swift).

  python3 browser/scripts/pack_lima_omni.py build/Lima.app
"""
from pathlib import Path
import re
import shutil
import sys
import tempfile
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from rebrand_omni import extract  # noqa: E402

KEEP_ON_DISK = ["ui/calculator.sys.mjs"]
STARTUP_FIRST = ["LimaStartup.sys.mjs", "LimaWindow.sys.mjs", "LimaSidebar.sys.mjs", "LimaContentProcess.js"]
STARTUP_SHEETS = ["lima.css", "sidebar-layouts.css", "sidebar-organize.css", "sidebar-appearance.css", "sidebar-cleanup.css", "mini.css", "polish.css"]
IMPORT = re.compile(r'"resource://lima/([^"]+)"')


def startup_order(lima):
    """Lima's files in the order startup reaches them: the entry points, the
    modules they name (breadth first), the startup sheets, then the rest."""
    files = sorted(str(path.relative_to(lima)) for path in lima.rglob("*") if path.is_file())
    present = set(files)
    order, seen = [], set()
    queue = [name for name in STARTUP_FIRST if name in present]
    while queue:
        name = queue.pop(0)
        if name in seen:
            continue
        seen.add(name)
        order.append(name)
        if name.endswith((".mjs", ".js")):
            text = (lima / name).read_text(encoding="utf-8", errors="replace")
            queue.extend(found for found in IMPORT.findall(text) if found in present and found not in seen)
    order += [name for name in STARTUP_SHEETS if name in present and name not in seen]
    seen.update(order)
    return order + [name for name in files if name not in seen]


def pack(app):
    resources = app / "Contents/Resources"
    lima, archive = resources / "lima", resources / "omni.ja"
    if not (lima / "LimaStartup.sys.mjs").exists():
        sys.exit(f"error: {lima} has no LimaStartup.sys.mjs to pack")
    order = startup_order(lima)
    with tempfile.TemporaryDirectory(prefix="lima-omni-pack-") as temp:
        tree = Path(temp) / "tree"
        tree.mkdir()
        extract(archive, tree)
        if (tree / "lima").exists():
            sys.exit("error: omni.ja already has a lima/ folder")
        engine = sorted(str(path.relative_to(tree)) for path in tree.rglob("*") if path.is_file())
        output = Path(temp) / "omni.ja"
        with zipfile.ZipFile(output, "w", zipfile.ZIP_STORED) as out:
            for name in order:
                out.write(lima / name, f"lima/{name}")
            for name in engine:
                out.write(tree / name, name)
        output.replace(archive)
    # Only what something outside Gecko reads stays on disk.
    keep = {name: (lima / name).read_bytes() for name in KEEP_ON_DISK if (lima / name).exists()}
    shutil.rmtree(lima)
    for name, data in keep.items():
        (lima / name).parent.mkdir(parents=True, exist_ok=True)
        (lima / name).write_bytes(data)
    print(f"    packed {len(order)} Lima files into omni.ja ({order[0]} first); kept {len(keep)} on disk")


if __name__ == "__main__":
    pack(Path(sys.argv[1]))
