#!/usr/bin/env python3
"""Copies the app's code that shared notes need into the site.

The shared-note page (public/n.html, note-view.js) renders calculators,
tables and value blocks with Lima's own rich-content.js, which imports more
modules (the calculator, live data, calc graph, page prefs), and those import
others. A module that's missing stops the whole page, which then said
"Opening the note…" for ever (round 8, A4). This copies rich-content.js and
every module it reaches, so the site always has the whole set.

    python3 site/shared_modules.py [target-folder]   # default: site/public
"""
from pathlib import Path
import re
import shutil
import sys

UI = Path(__file__).resolve().parents[1] / "browser/overlay/lima/ui"
ENTRY = "rich-content.js"
IMPORT = re.compile(r"""^\s*(?:import|export)\s[^;]*?\sfrom\s+["'](\./[^"']+)["']|^\s*import\s+["'](\./[^"']+)["']|import\(\s*["'](\./[^"']+)["']\s*\)""", re.M)


def modules(entry=ENTRY):
    """rich-content.js and every module it reaches, by relative path."""
    found, queue = [], [entry]
    while queue:
        name = queue.pop()
        if name in found:
            continue
        path = UI / name
        if not path.exists():
            raise SystemExit(f"{name} is imported but isn't in {UI}")
        found.append(name)
        for match in IMPORT.finditer(path.read_text()):
            relative = next(group for group in match.groups() if group)
            queue.append(str((Path(name).parent / relative).as_posix()).removeprefix("./"))
    return found


def copy(target):
    target = Path(target)
    names = modules()
    for name in names:
        destination = target / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(UI / name, destination)
    return names


if __name__ == "__main__":
    out = sys.argv[1] if len(sys.argv) > 1 else Path(__file__).resolve().parent / "public"
    print("\n".join(copy(out)))
