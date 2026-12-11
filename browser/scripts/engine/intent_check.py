#!/usr/bin/env python3
"""Intent tests: every Lima commit in the fork names a test that fails without it.

A resolution that compiles but drops a commit's behaviour fails its intent
test, which is what makes unattended shipping safe. Each Lima commit carries
one or more trailers naming a test file in the tree, optionally with a test
name after "::":

  Intent-Test: browser/lima/tests/browser_startup.js
  Intent-Test: zen/tests/glance/browser_glance_basic.js::test_open

  intent_check.py <lima-gecko> <firefox-tag> [<head>]   fail on commits without a valid trailer
  intent_check.py --list <lima-gecko> <firefox-tag> [<head>]
                                                        print commit, then each named test
"""
import json
import re
import subprocess
import sys

TRAILER = re.compile(r"^Intent-Test:\s*(\S+)\s*$", re.M | re.I)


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


def problems(repo, base, head, entries=None, exists_fn=exists):
    found = []
    for sha, subject, body in entries if entries is not None else commits(repo, base, head):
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
    print(f"Intent tests: every Lima commit in {base}..{head} names a test in the tree")


if __name__ == "__main__":
    main(sys.argv)
