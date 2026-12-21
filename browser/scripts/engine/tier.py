#!/usr/bin/env python3
"""Decide how an upkeep build may ship: tier A, B or C.

The tier depends on what the resolution changed, not on which rung made it:

  A  no Lima commit rewritten (clean apply or a recorded fix), every gate
     passes: ships with the normal staged rollout
  B  commits rewritten outside the protected paths, every gate passes:
     beta feed first, everyone after 48 hours
  C  a rewritten commit touches a protected path or has no intent test, a
     Lima commit disappeared, the coding agent (rung 4) resolved anything,
     or a gate still fails: waits for the owner's approval

The one exception to "not which rung": anything the coding agent wrote goes
to the owner as a pull request, however small, so a report with "agentUsed"
is always tier C.

  tier.py range-diff <file> [--failed]  list the commits a `git range-diff` rewrote
                                (--failed: the comparison itself failed; tier C)
  tier.py report <rewritten.json> <report.json> [--resolution <resolve.json>]
                                run in the lima-gecko checkout: add each
                                commit's files (renames count both sides) and
                                intent test; with upkeep_resolve.py's report,
                                also the agent's use and a merge's resolved files
  tier.py decide <report.json> [--agent]  print the tier and its reasons as JSON
                                (--agent: the result came from the agent job;
                                tier C whatever the report says)

The report upkeep.yml writes:
  {"rewritten": [{"commit": "...", "files": ["..."], "intentTest": true}],
   "dropped": [], "agentUsed": false, "agentChangedLines": 0,
   "gatesPassed": true, "comparisonFailed": false}
A commit may carry "subject"; the mechanical "Record Firefox tag <tag>" commit
is not a rewrite when it changes exactly browser/lima/firefox-tag.
"""
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[3]
PROTECTED = ROOT / "browser/source/protected-paths.txt"
AGENT_LINE_LIMIT = 50
TAG_FILE = "browser/lima/firefox-tag"
TAG_SUBJECT = re.compile(r"Record Firefox tag [A-Za-z0-9_]+\Z")


def parse_name_status(data):
    """Paths from `git diff -z --name-status`: both sides of renames and copies."""
    fields = data.split("\0")
    if fields and fields[-1] == "":
        fields.pop()
    paths, i = [], 0
    while i < len(fields):
        status = fields[i]
        count = 2 if status[:1] in ("R", "C") else 1
        if not status or i + count >= len(fields):
            raise ValueError(f"truncated name-status output near {status!r}")
        paths.extend(fields[i + 1:i + 1 + count])
        i += 1 + count
    return paths


def is_mechanical(commit):
    """The workflow's own tag-recording commit, only if it changes exactly the tag file."""
    return bool(TAG_SUBJECT.match(commit.get("subject", ""))) and sorted(set(commit.get("files", []))) == [TAG_FILE]


def git(args, cwd=None):
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, check=True).stdout


def changed_files(commit, cwd=None):
    out = git(["diff-tree", "-r", "-z", "--name-status", "-M", "-C", "--root", "--no-commit-id", commit], cwd)
    return parse_name_status(out)


def build_report(rewritten, cwd=None, resolution=None):
    commits, mechanical = [], []
    for sha in rewritten.get("rewritten", []):
        body = git(["show", "-s", "--format=%B", sha], cwd)
        entry = {"commit": sha, "subject": body.splitlines()[0] if body.strip() else "",
                 "files": changed_files(sha, cwd),
                 "intentTest": "Intent-Test:" in body or "Zen-Group:" in body}
        (mechanical if is_mechanical(entry) else commits).append(entry)
    resolution = resolution or {}
    if resolution.get("mode") == "merge":
        # range-diff skips merge commits, so a merge's conflict fixes would
        # otherwise read as "nothing rewritten": count each fixed file.
        files = sorted({entry["path"] for stop in resolution.get("stops", []) for entry in stop.get("files", [])})
        if files:
            commits.append({"commit": "merge-resolution", "subject": f"Merge Firefox {resolution.get('tag', '')}",
                            "files": files, "intentTest": True})
    return {"rewritten": commits, "mechanical": mechanical, "dropped": rewritten.get("dropped", []),
            "agentUsed": bool(resolution.get("agentUsed")),
            "agentChangedLines": int(resolution.get("agentChangedLines", 0)), "gatesPassed": True,
            "comparisonFailed": bool(rewritten.get("comparisonFailed"))}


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


HEADER = re.compile(r"^\s*(?:\d+|-):\s+([0-9a-f]+|-+)\s+([=!<>])\s+(?:\d+|-):\s+([0-9a-f]+|-+)\s+(.*)$")


def rewritten_by_range_diff(text):
    """(rewritten, dropped): new commits whose own lines changed, old commits that vanished.

    An unpaired old commit counts as dropped only when no added commit has
    its subject.

    In `git range-diff` output each "!" pair is followed by a diff of the two
    patches, indented four spaces. A line whose outer and inner markers are
    both + or - means the commit's own change differs; a change to a context
    line or a hunk header only means the code around it moved.
    """
    rewritten, dropped, added, current = [], [], [], None
    for line in text.splitlines():
        header = HEADER.match(line)
        if header:
            old, status, new, subject = header.groups()
            current = None
            if status == "!":
                current = new
            elif status == ">":
                rewritten.append(new)
                added.append(subject.strip())
            elif status == "<":
                dropped.append((old, subject.strip()))
            continue
        if current and re.match(r"^    [-+][-+]", line):
            rewritten.append(current)
            current = None
    # range-diff can't pair a commit whose patch changed a lot (a big conflict
    # fix): it lists the old one as gone and the new one as added. With the
    # same subject it is that commit rewritten (already counted), not lost.
    gone = []
    for old, subject in dropped:
        if subject in added:
            added.remove(subject)
        else:
            gone.append(old)
    return rewritten, gone


def decide(report, patterns):
    reasons = []
    rewritten = [c for c in report.get("rewritten", []) if not is_mechanical(c)]
    if report.get("comparisonFailed"):
        reasons.append("the range-diff comparison failed, so what changed is unknown")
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
    if report.get("agentUsed"):
        reasons.append("the coding agent (rung 4) resolved conflicts; its work always waits for the owner")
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
    args = argv[1:]
    failed = "--failed" in args
    agent = "--agent" in args
    resolution = None
    if "--resolution" in args:
        at = args.index("--resolution")
        if at + 1 >= len(args):
            sys.exit(__doc__)
        resolution = json.loads(Path(args[at + 1]).read_text())
        del args[at:at + 2]
    args = [a for a in args if a not in ("--failed", "--agent")]
    if not args or args[0] not in ("range-diff", "decide", "report") or \
            len(args) != (3 if args[0] == "report" else 2) or (failed and args[0] != "range-diff") or \
            (agent and args[0] != "decide") or (resolution is not None and args[0] != "report"):
        sys.exit(__doc__)
    if args[0] == "report":
        report = build_report(json.loads(Path(args[1]).read_text()), resolution=resolution)
        Path(args[2]).write_text(json.dumps(report, indent=2))
        return
    text = Path(args[1]).read_text()
    if args[0] == "range-diff":
        rewritten, dropped = rewritten_by_range_diff("" if failed else text)
        print(json.dumps({"rewritten": rewritten, "dropped": dropped, "comparisonFailed": failed}, indent=2))
        return
    report = json.loads(text)
    if agent:
        report["agentUsed"] = True
    print(json.dumps(decide(report, load_patterns()), indent=2))


if __name__ == "__main__":
    main(sys.argv)
