#!/usr/bin/env python3
"""Decide how an upkeep build may ship: tier A, B or C.

The tier depends on what the resolution changed, not on which rung made it:

  A  no Lima commit rewritten (clean apply or a recorded fix), every gate
     passes: ships with the normal staged rollout
  B  commits rewritten outside the protected paths, every gate passes:
     beta feed first, everyone after 48 hours
  C  a rewritten commit touches a protected path or has no intent test, a
     Lima commit disappeared, the
     agent changed more than the line limit, or a gate still fails: waits for
     the owner's approval

  tier.py range-diff <file>     list the commits a `git range-diff` rewrote
  tier.py decide <report.json>  print the tier and its reasons as JSON

The report upkeep.yml writes:
  {"rewritten": [{"commit": "...", "files": ["..."], "intentTest": true}],
   "dropped": [], "agentChangedLines": 0, "gatesPassed": true}
"""
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[3]
PROTECTED = ROOT / "browser/source/protected-paths.txt"
AGENT_LINE_LIMIT = 50


def load_patterns(path=PROTECTED):
    lines = Path(path).read_text().splitlines()
    return [line.strip() for line in lines if line.strip() and not line.lstrip().startswith("#")]


def glob_regex(pattern):
    out, i = "", 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out += r"(?:.*/)?"
            i += 3
        elif pattern.startswith("**", i):
            out += r".*"
            i += 2
        elif pattern[i] == "*":
            out += r"[^/]*"
            i += 1
        elif pattern[i] == "?":
            out += r"[^/]"
            i += 1
        else:
            out += re.escape(pattern[i])
            i += 1
    return re.compile(out + r"\Z")


def protected(path, patterns):
    return any(glob_regex(pattern).match(path) for pattern in patterns)


HEADER = re.compile(r"^\s*(?:\d+|-):\s+([0-9a-f]+|-+)\s+([=!<>])\s+(?:\d+|-):\s+([0-9a-f]+|-+)\s")


def rewritten_by_range_diff(text):
    """(rewritten, dropped): new commits whose own lines changed, old commits that vanished.

    In `git range-diff` output each "!" pair is followed by a diff of the two
    patches, indented four spaces. A line whose outer and inner markers are
    both + or - means the commit's own change differs; a change to a context
    line or a hunk header only means the code around it moved.
    """
    rewritten, dropped, current = [], [], None
    for line in text.splitlines():
        header = HEADER.match(line)
        if header:
            old, status, new = header.groups()
            current = None
            if status == "!":
                current = new
            elif status == ">":
                rewritten.append(new)
            elif status == "<":
                dropped.append(old)
            continue
        if current and re.match(r"^    [-+][-+]", line):
            rewritten.append(current)
            current = None
    return rewritten, dropped


def decide(report, patterns):
    reasons = []
    rewritten = report.get("rewritten", [])
    if not report.get("gatesPassed", False):
        reasons.append("a gate still fails")
    for commit in report.get("dropped", []):
        reasons.append(f"Lima commit {commit[:12]} disappeared in the rebase")
    for commit in rewritten:
        hits = [path for path in commit.get("files", []) if protected(path, patterns)]
        if hits:
            reasons.append(f"{commit['commit'][:12]} touches protected paths: {', '.join(sorted(hits))}")
        if not commit.get("intentTest", False):
            reasons.append(f"{commit['commit'][:12]} has no intent test")
    if report.get("agentChangedLines", 0) > AGENT_LINE_LIMIT:
        reasons.append(f"the agent changed {report['agentChangedLines']} lines (limit {AGENT_LINE_LIMIT})")
    if reasons:
        return {"tier": "C", "ships": "after the owner approves the pull request", "reasons": reasons}
    if rewritten:
        return {"tier": "B", "ships": "beta feed first, everyone after 48 hours",
                "reasons": [f"{len(rewritten)} commits rewritten outside protected paths"]}
    return {"tier": "A", "ships": "automatically, with the normal staged rollout",
            "reasons": ["no Lima commit rewritten"]}


def main(argv):
    if len(argv) != 3 or argv[1] not in ("range-diff", "decide"):
        sys.exit(__doc__)
    text = Path(argv[2]).read_text()
    if argv[1] == "range-diff":
        rewritten, dropped = rewritten_by_range_diff(text)
        print(json.dumps({"rewritten": rewritten, "dropped": dropped}, indent=2))
        return
    print(json.dumps(decide(json.loads(text), load_patterns()), indent=2))


if __name__ == "__main__":
    main(sys.argv)
