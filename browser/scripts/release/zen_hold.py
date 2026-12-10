#!/usr/bin/env python3
"""Whether zen-bump.yml may release a new Zen tag now, or holds it.

A security release ships at once:
- the Firefox version changes (Mozilla ships its security fixes as Firefox
  releases, and Zen follows them), or the Firefox version is unknown;
- Zen's release notes mention security, a CVE or a Mozilla advisory (MFSA);
- a person ran the workflow by hand (that is the review).

Any other Zen release waits HOLD_HOURS after Zen published it, so a bad
Zen-only release can be noticed (and pulled upstream) before it reaches
Lima's users. The scheduled check runs every three hours and ships it once
the hold is over.

    zen_hold.py --release release.json --firefox-before 146.0.1 \\
        [--firefox-after 146.0.1] [--event schedule] [--now 2026-12-10T00:00:00Z]

release.json is `gh release view TAG -R zen-browser/desktop --json publishedAt,body`.
Prints `ship=true|false`, `reason=…` and `until=…` lines for $GITHUB_OUTPUT.
"""
import argparse
from datetime import datetime, timedelta, timezone
import json
import re
import sys

HOLD_HOURS = 48
SECURITY_NOTES = re.compile(r"\bsecurity\b|\bCVE-\d{4}-\d{4,}\b|\bMFSA\s?\d{4}|\bmfsa\d{4}", re.IGNORECASE)


def parse_time(text):
    return datetime.fromisoformat(str(text).replace("Z", "+00:00")).astimezone(timezone.utc)


def decide(release, firefox_before, firefox_after, event, now, hours=HOLD_HOURS):
    """(ship, reason, until): until is when a held release may ship, else None."""
    if event == "workflow_dispatch":
        return True, "run by hand", None
    if not firefox_after:
        return True, "Firefox version unknown; treated as a security release", None
    if firefox_after != firefox_before:
        return True, f"Firefox {firefox_before} → {firefox_after} (security fixes)", None
    if SECURITY_NOTES.search(str(release.get("body") or "")):
        return True, "Zen's release notes mention security fixes", None
    try:
        published = parse_time(release["publishedAt"])
    except (KeyError, TypeError, ValueError):
        # No date to count the hold from (not a security release, checked
        # above): hold until a person looks; they can run the workflow by hand.
        return False, "Zen's release date is unknown; run zen-bump.yml by hand to ship it", None
    until = published + timedelta(hours=hours)
    if now >= until:
        return True, f"Zen-only release, published {published:%Y-%m-%d %H:%M} UTC, held {hours} hours", None
    return False, f"Zen-only release (same Firefox {firefox_before}); held {hours} hours after Zen published it", until


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--release", required=True, help="gh release view --json publishedAt,body output")
    parser.add_argument("--firefox-before", required=True)
    parser.add_argument("--firefox-after", default="")
    parser.add_argument("--event", default="schedule")
    parser.add_argument("--now", default=None)
    parser.add_argument("--hours", type=int, default=HOLD_HOURS)
    args = parser.parse_args(argv)
    try:
        with open(args.release) as handle:
            release = json.load(handle)
    except (OSError, ValueError):
        release = {}
    now = parse_time(args.now) if args.now else datetime.now(timezone.utc)
    ship, reason, until = decide(release, args.firefox_before.strip(), args.firefox_after.strip(), args.event, now, args.hours)
    print(f"ship={'true' if ship else 'false'}")
    print(f"reason={reason}")
    print(f"until={until:%Y-%m-%dT%H:%M:%SZ}" if until else "until=")
    return 0


if __name__ == "__main__":
    sys.exit(main())
