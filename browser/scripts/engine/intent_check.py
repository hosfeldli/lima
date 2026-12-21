#!/usr/bin/env python3
"""Intent tests: every Lima and Zen commit in the fork names a test that fails without it.

A resolution that compiles but drops a commit's behaviour fails its intent
test, which is what makes unattended shipping safe. Each Lima commit carries
one or more trailers naming a test file in the tree, optionally with a test
name after "::":

  Intent-Test: browser/lima/tests/browser_startup.js
  Intent-Test: zen/tests/glance/browser_glance_basic.js::test_open

Upkeep's own "Record Firefox tag <tag>" commit needs no test when it changes
exactly browser/lima/firefox-tag (the same rule as tier.py's).

Commits imported from Zen carry "Zen-Patch: <path in zen-trim.json>" and
"Zen-Group: <group>" instead (the bulk copy of Zen's own folders carries
"Zen-Source: src/zen" and "Zen-Group: <group>"). Those need no Intent-Test of
their own: the group must exist in browser/source/zen-trim.json and have at
least one of its intentTests paths in the tree.

  intent_check.py <lima-gecko> <firefox-tag> [<head>]   fail on commits without a valid trailer
  intent_check.py --list <lima-gecko> <firefox-tag> [<head>]
                                                        print commit, then each named test
"""
import json
from pathlib import Path
import re
import subprocess
import sys

import tier

MANIFEST = Path(__file__).resolve().parents[3] / "browser/source/zen-trim.json"
TRAILER = re.compile(r"^Intent-Test:\s*(\S+)\s*$", re.M | re.I)
ZEN_GROUP = re.compile(r"^Zen-Group:\s*(\S+)\s*$", re.M | re.I)
ZEN_ORIGIN = re.compile(r"^Zen-(?:Patch|Source):\s*\S+\s*$", re.M | re.I)


def git(repo, *args):
    return subprocess.run(["git", "-C", repo, *args], check=True, capture_output=True, text=True).stdout


def commits(repo, base, head):
    """(sha, subject, body) for each commit in base..head, oldest first."""
    log = git(repo, "log", "--reverse", "--no-merges", "--format=%H%x1f%s%x1f%B%x1e", f"{base}..{head}")
    out = []
    for record in log.split("\x1e"):
        record = record.strip("\n")
        if record:
            sha, subject, body = record.split("\x1f", 2)
            out.append((sha, subject, body))
    return out


def tests_named(body):
    return TRAILER.findall(body)


def exists(repo, head, path):
    return subprocess.run(["git", "-C", repo, "cat-file", "-e", f"{head}:{path}"],
                          capture_output=True).returncode == 0


LIMA_ROOT = MANIFEST.parents[2]


def zen_groups(manifest=None):
    """{group: ([intentTests in the fork], [limaTests in hosfeldli/lima])} from zen-trim.json."""
    if manifest is None:
        manifest = json.loads(MANIFEST.read_text())
    return {group["name"]: (group.get("intentTests", []), group.get("limaTests", []))
            for group in manifest.get("groups", [])}


def zen_problem(repo, head, body, groups, exists_fn, lima_exists=lambda path: (LIMA_ROOT / path).is_file()):
    """Why an imported Zen commit's group can't vouch for it, or None.

    A group vouches through one of Zen's tests in the fork, or, for groups Zen
    has no tests for (build, harness, session store, gestures, macOS widget),
    through Lima's packaged-browser checks, which must all exist."""
    names = ZEN_GROUP.findall(body)
    if not names:
        return "Zen commit has no Zen-Group trailer"
    for name in names:
        if name not in groups:
            return f"Zen-Group {name} isn't in zen-trim.json"
        zen_tests, lima_tests = groups[name]
        if any(exists_fn(repo, head, path) for path in zen_tests):
            continue
        if lima_tests and all(lima_exists(path) for path in lima_tests):
            continue
        return f"Zen-Group {name} has no intent test in the tree"
    return None


def problems(repo, base, head, entries=None, exists_fn=exists, manifest=None, files_fn=None):
    found = []
    groups = None
    if files_fn is None:
        files_fn = lambda sha: tier.changed_files(sha, repo)  # noqa: E731
    for sha, subject, body in entries if entries is not None else commits(repo, base, head):
        if tier.TAG_SUBJECT.match(subject) and tier.is_mechanical({"subject": subject, "files": files_fn(sha)}):
            continue
        if ZEN_ORIGIN.search(body):
            if groups is None:
                groups = zen_groups(manifest)
            reason = zen_problem(repo, head, body, groups, exists_fn)
            if reason:
                found.append(f"{sha[:12]} {subject}: {reason}")
            continue
        named = tests_named(body)
        if not named:
            found.append(f"{sha[:12]} {subject}: no Intent-Test trailer")
            continue
        for test in named:
            path = test.split("::", 1)[0]
            if not exists_fn(repo, head, path):
                found.append(f"{sha[:12]} {subject}: Intent-Test {path} isn't in the tree")
    return found


def main(argv):
    args = argv[1:]
    listing = args[:1] == ["--list"]
    if listing:
        args = args[1:]
    if len(args) not in (2, 3):
        sys.exit(__doc__)
    repo, base = args[0], args[1]
    head = args[2] if len(args) == 3 else "HEAD"
    if listing:
        print(json.dumps({sha: tests_named(body) for sha, _, body in commits(repo, base, head)}, indent=2))
        return
    found = problems(repo, base, head)
    if found:
        sys.exit("error: commits that can't ship unattended:\n  " + "\n  ".join(found))
    print(f"Intent tests: every Lima and Zen commit in {base}..{head} names a test in the tree")


if __name__ == "__main__":
    main(sys.argv)
