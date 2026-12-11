#!/usr/bin/env python3
"""Wrapper check: every Firefox or Zen function Lima wraps at runtime must exist.

Lima's overlay replaces or wraps some engine functions at runtime (for
example LimaCallProtection replacing WebRTCParent.prototype.
denyRequestNoPermission). When Firefox or Zen renames one, the wrapper stops
working without an error, so the gates check them:

  wrapper_check.py scan             every wrap site in the overlay is listed in
                                    browser/source/wrapped-functions.json, and
                                    every listed one still exists in the overlay
  wrapper_check.py verify <tree>    every listed function is still defined in
                                    the engine source tree (a lima-gecko checkout)

A wrap site is an assignment of a function to a property that the same file
also reads, which is how the overlay saves the original before replacing it.
"""
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[3]
OVERLAY = ROOT / "browser/overlay/lima"
MANIFEST = ROOT / "browser/source/wrapped-functions.json"

IDENT = r"[A-Za-z_$][\w$]*"
CHAIN = IDENT + r"(?:\??\." + IDENT + r")*"
# base.member = <function>  or  base[name] = <function>
WRITE = re.compile(r"(?<![\w$.])(" + CHAIN + r")(?:\.(" + IDENT + r")|\[(" + IDENT + r")\])\s*=(?!=)")
FUNCTION = re.compile(r"\s*(?:async\s+)?(?:function\b|\([^()]*\)\s*=>|" + IDENT + r"\s*=>)")


def overlay_files(overlay):
    for path in sorted(overlay.rglob("*.mjs")) + sorted(overlay.rglob("*.js")):
        relative = path.relative_to(overlay)
        # about:lima's own page code and vendored libraries wrap nothing of Gecko's.
        if relative.parts[0] == "ui" or path.name == "bundle.js":
            continue
        yield relative.as_posix(), path.read_text()


def wrap_sites(overlay=OVERLAY):
    """(module, target) for every function assigned over a property the file also reads."""
    found = set()
    for module, text in overlay_files(overlay):
        for match in WRITE.finditer(text):
            base, member, computed = match.groups()
            if base == "this" or base.startswith("this."):
                continue
            name = member or computed
            if name.startswith("lima") or not FUNCTION.match(text, match.end()):
                continue
            target = f"{base}.{member}" if member else f"{base}[{computed}]"
            read = re.compile(re.escape(target) + r"(?![\w$])(?!\s*=(?!=))")
            if any(hit.start() != match.start() for hit in read.finditer(text)):
                found.add((module, target))
    return found


def load(path=MANIFEST):
    return json.loads(Path(path).read_text())


def scan(manifest, overlay=OVERLAY):
    listed = {(entry["module"], entry["target"]) for entry in manifest["wrapped"]}
    ignored = {(entry["module"], entry["target"]) for entry in manifest.get("ignored", [])}
    found = wrap_sites(overlay)
    problems = [f"{module}: {target} wraps an engine function but isn't in {MANIFEST.name}"
                for module, target in sorted(found - listed - ignored)]
    problems += [f"{module}: {target} is listed in {MANIFEST.name} but no longer wrapped"
                 for module, target in sorted((listed | ignored) - found)]
    return problems


def defines(text, member):
    name = re.escape(member)
    patterns = (
        # methods, getters, static methods, webidl operations
        r"(?m)^[ \t]*(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?\*?" + name + r"\s*\(",
        # function declarations
        r"\bfunction\s*\*?\s*" + name + r"\s*\(",
        # property assignments and object literal members
        r"(?<![\w$])" + name + r"\s*[:=]\s*(?:async\s+)?(?:function\b|\(|" + IDENT + r"\s*=>)",
        # webidl attributes and operations with a return type
        r"(?m)^[ \t]*(?:\[[^\]]*\]\s*)?(?:[\w<>?]+\s+)+" + name + r"\s*[;(]",
    )
    return any(re.search(pattern, text) for pattern in patterns)


def verify(manifest, tree):
    tree = Path(tree)
    problems = []
    for entry in manifest["wrapped"]:
        source = tree / entry["source"]
        if not source.is_file():
            problems.append(f"{entry['module']}: {entry['source']} is missing ({entry['owner']})")
            continue
        text = source.read_text(errors="replace")
        for member in entry["members"]:
            if not defines(text, member):
                problems.append(f"{entry['module']}: {entry['owner']}.{member} is no longer defined in {entry['source']}")
    return problems


def main(argv):
    if len(argv) < 2 or argv[1] not in ("scan", "verify") or (argv[1] == "verify") != (len(argv) == 3):
        sys.exit(__doc__)
    manifest = load()
    problems = scan(manifest) if argv[1] == "scan" else verify(manifest, argv[2])
    if problems:
        sys.exit("error: wrapper check failed:\n  " + "\n  ".join(problems))
    count = sum(len(entry["members"]) for entry in manifest["wrapped"])
    print(f"Wrapper check ({argv[1]}): {count} wrapped functions in {len(manifest['wrapped'])} sites")


if __name__ == "__main__":
    main(sys.argv)
