#!/usr/bin/env python3
"""The rollout guard's decision (.github/workflows/rollout-guard.yml).

A release starts with a share of installs (the feed's rolloutPercent, 10 by
default). Every few hours the guard reads the report service's totals
(GET /v1/stats, authenticated, aggregate only: reports, crash notes and
freeze reports per Lima version per day) and compares the new version's
crash and freeze reports with everyone else's, each scaled by the share of
installs it's on. Lima has no telemetry, so these are the reports people
chose to send; the guard only needs them to move together.

- The new version's rate jumps (at least MIN_EVENTS reports and more than
  JUMP times the others' rate): the rollout pauses. Installs that already
  updated keep it; no one else takes it until a person resumes or a fixed
  release ships.
- Otherwise, once STEP_HOURS have passed since the last step, it widens:
  10% → 25% → 50% → 100%.
- A paused rollout stays paused; a critical release is already at 100%.

    rollout_guard.py --stats stats.json --feed latest.json [--rollout rollout.json] --out rollout.json

Writes --out only when something changes, and prints the decision as JSON.
"""
import argparse
import datetime
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from signed_files import load, rollout  # noqa: E402

STEPS = [10, 25, 50, 100]
STEP_HOURS = 6
MIN_EVENTS = 3
JUMP = 2.0


def events(entry):
    return int((entry or {}).get("crash", 0)) + int((entry or {}).get("freeze", 0))


def decide(stats, feed, current=None, now=None):
    """{"action": "pause" | "widen" | "hold" | "done", "percent", "paused", "reason"}."""
    now = now or datetime.datetime.now(datetime.timezone.utc).timestamp()
    build, version = int(feed["build"]), feed["version"]
    if feed.get("critical"):
        return {"action": "done", "percent": 100, "paused": False, "reason": "a critical release goes to everyone at once"}
    mine = current if current and current.get("build") == build else None
    percent = float(mine["percent"]) if mine else float(feed.get("rolloutPercent") or STEPS[0])
    paused = bool(mine and mine.get("paused"))
    since = float(mine["updatedAt"]) if mine and mine.get("updatedAt") else \
        datetime.datetime.fromisoformat(feed["publishedAt"].replace("Z", "+00:00")).timestamp()
    versions = (stats or {}).get("versions", {})
    new = events(versions.get(version))
    old = sum(events(entry) for name, entry in versions.items() if name != version and name != "unknown")
    share = max(percent / 100, 0.01)
    new_rate, old_rate = new / share, old / max(1 - share, 0.01)
    if new >= MIN_EVENTS and new_rate > JUMP * max(old_rate, 1.0):
        return {"action": "pause" if not paused else "hold", "percent": percent, "paused": True,
                "reason": f"{version}: {new} crash or freeze reports at {percent:g}% (rate {new_rate:.1f}) against {old} for other versions (rate {old_rate:.1f})"}
    if paused:
        return {"action": "hold", "percent": percent, "paused": True, "reason": "paused; resume with release.sh rollout"}
    if percent >= 100:
        return {"action": "done", "percent": 100, "paused": False, "reason": "fully rolled out"}
    if (now - since) / 3600 < STEP_HOURS:
        return {"action": "hold", "percent": percent, "paused": False, "reason": f"less than {STEP_HOURS} hours at {percent:g}%"}
    widened = next((step for step in STEPS if step > percent), 100)
    return {"action": "widen", "percent": widened, "paused": False,
            "reason": f"{version}: {new} crash or freeze reports at {percent:g}% against {old} elsewhere; widening to {widened}%"}


def main(argv=None):
    parser = argparse.ArgumentParser(description="Decide whether to widen or pause the rollout.")
    parser.add_argument("--stats", required=True)
    parser.add_argument("--feed", required=True)
    parser.add_argument("--rollout")
    parser.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    feed, current = load(args.feed), load(args.rollout)
    decision = decide(load(args.stats), feed, current)
    if decision["action"] in ("pause", "widen") or (decision["action"] == "hold" and not (current and current.get("build") == feed["build"])):
        # The first run for a build writes its state, so installs follow the guard from then on.
        Path(args.out).write_text(json.dumps(rollout(feed["build"], decision["percent"], decision["paused"], current), indent=2, sort_keys=True) + "\n")
        decision["wrote"] = args.out
    print(json.dumps(decision))
    return 0


if __name__ == "__main__":
    sys.exit(main())
