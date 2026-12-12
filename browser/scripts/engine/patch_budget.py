#!/usr/bin/env python3
"""Patch budget: Lima's changed lines inside Firefox's own files.

Every line Lima changes in a file Mozilla also edits is a future rebase
conflict. This counts added plus removed lines between the Firefox release
tag and a lima-gecko commit, leaving out the folders Lima owns (where
Mozilla never writes), and fails when the count passes the budget in
browser/source/patch-budget.json. A pull request labelled engine-patch may
go over; raise the budget in the same change.

  patch_budget.py <lima-gecko> <firefox-tag> [<head>] [--labels=a,b]
  git diff --numstat --diff-filter=MD TAG HEAD | patch_budget.py -   (numstat on stdin)

Only files Firefox already has count (modified or deleted): a file Lima or
Zen adds can't conflict with Mozilla's changes.
"""
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[3]
BUDGET = ROOT / "browser/source/patch-budget.json"
OVERRIDE_LABEL = "engine-patch"


def load(path=BUDGET):
    return json.loads(Path(path).read_text())


def owned(path, prefixes):
    return any(path == prefix.rstrip("/") or path.startswith(prefix) for prefix in prefixes)


def count(numstat, prefixes):
    """(total, per-file) changed lines outside Lima-owned folders."""
    files = {}
    for line in numstat.splitlines():
        parts = line.split("\t")
        if len(parts) != 3 or parts[0] == "-":  # binary files
            continue
        added, removed, path = parts
        if " => " in path:  # a rename: count it under its new name
            path = path.split(" => ")[-1].replace("}", "").replace("{", "")
        if not owned(path, prefixes):
            files[path] = files.get(path, 0) + int(added) + int(removed)
    return sum(files.values()), files


def check(numstat, config, labels=()):
    total, files = count(numstat, config["ownedPaths"] + config.get("generatedPaths", []))
    budget = config["budget"]
    largest = sorted(files.items(), key=lambda item: -item[1])[:10]
    over = total > budget
    allowed = over and OVERRIDE_LABEL in labels
    return {"total": total, "budget": budget, "over": over, "allowed": allowed, "largest": largest}


def main(argv):
    args = [arg for arg in argv[1:] if not arg.startswith("--labels")]
    labels = next((arg.split("=", 1)[1].split(",") for arg in argv[1:] if arg.startswith("--labels=")), [])
    if args == ["-"]:
        numstat = sys.stdin.read()
    elif len(args) in (2, 3):
        head = args[2] if len(args) == 3 else "HEAD"
        numstat = subprocess.run(["git", "-C", args[0], "diff", "--numstat", "--no-renames", "--diff-filter=MD", args[1], head],
                                 check=True, capture_output=True, text=True).stdout
    else:
        sys.exit(__doc__)
    result = check(numstat, load(), labels)
    print(f"Patch budget: {result['total']} changed lines in Firefox files (budget {result['budget']})")
    for path, lines in result["largest"]:
        print(f"  {lines:6d}  {path}")
    if result["over"] and not result["allowed"]:
        sys.exit(f"error: over the patch budget by {result['total'] - result['budget']} lines; "
                 f"move the change into Lima-owned folders, or label the pull request {OVERRIDE_LABEL} and raise the budget")


if __name__ == "__main__":
    main(sys.argv)
