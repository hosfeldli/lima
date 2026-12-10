#!/usr/bin/env python3
"""The small signed files beside Lima's update feed (stable/):

- switches.json: the remote switch. Turns a named feature off (or on, for
  the beta channel or particular Macs) and turns off named cleanup rules.
  LimaFlags reads it; nothing is polled for it, it's fetched with update
  checks.
- rollout.json: how far the current build has rolled out, and whether it's
  paused (the rollout guard widens or pauses it).
- site-fixes.json: sites that load only with fewer protections, and the fix
  most people shared for each (LimaSiteHealth applies it).

Each has schemaVersion 1 and a serial that only goes up: installs keep the
highest serial they've verified, so an older file replayed changes nothing.
release.sh signs them with the update key (Ed25519, the key pinned in
browser/release.json) and uploads them; see docs/RELEASING.md.

    signed_files.py switch   --current live.json --out switches.json [--off-feature NAME]… [--on-feature NAME[:MAC,MAC]]…
                             [--beta-feature NAME]… [--clear-feature NAME]… [--off-rule NAME]… [--clear-rule NAME]… [--reset]
    signed_files.py rollout  --build N --percent P [--paused] --out rollout.json [--current live.json]
    signed_files.py site-fixes --stats stats.json --out site-fixes.json [--minimum 3] [--current live.json]
    signed_files.py check    FILE     validate one before signing
"""
import argparse
import json
from pathlib import Path
import re
import sys
import time

NAME = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
MAC = re.compile(r"^[0-9a-f]{8}$")
RULE = re.compile(r"^[a-z0-9-]+(?:/[a-z0-9-]+){1,2}(?:/[^\n\r]{1,200})?$")
SITE = re.compile(r"^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
FIXES = {"adblock", "connections", "dns", "tracking"}


class Invalid(ValueError):
    pass


def load(path):
    if not path or not Path(path).exists() or not Path(path).read_text().strip():
        return None
    return json.loads(Path(path).read_text())


def next_serial(current):
    # Seconds since 1970 also keeps serials rising across machines.
    return max(int(time.time()), int((current or {}).get("serial", 0)) + 1)


def check(kind, value):
    """Raises Invalid unless `value` is a well-formed file of `kind`."""
    if not isinstance(value, dict) or value.get("schemaVersion") != 1 or not isinstance(value.get("serial"), int) or value["serial"] < 0:
        raise Invalid(f"{kind}: needs schemaVersion 1 and an integer serial")
    if kind == "switches":
        for name, entry in value.get("features", {}).items():
            state = entry if isinstance(entry, str) else (entry or {}).get("state")
            if not NAME.match(name) or state not in ("on", "off"):
                raise Invalid(f"switches: feature {name!r} needs a short name and on or off")
            if isinstance(entry, dict) and any(not MAC.match(mac) for mac in entry.get("macs", [])):
                raise Invalid(f"switches: {name} has a Mac code that isn't eight hex digits")
        for rule in value.get("rules", []):
            if not isinstance(rule, str) or not RULE.match(rule):
                raise Invalid(f"switches: rule {rule!r} isn't a rule name (search-clean/google/ads)")
    elif kind == "rollout":
        if not isinstance(value.get("build"), int) or not 0 <= value.get("percent", -1) <= 100 or not isinstance(value.get("paused", False), bool):
            raise Invalid("rollout: needs a build, a percent from 0 to 100 and paused true or false")
    elif kind == "site-fixes":
        for site, entry in value.get("sites", {}).items():
            fix = (entry or {}).get("fix", "") if isinstance(entry, dict) else entry
            parts = str(fix).split("+")
            if not SITE.match(site) or parts != sorted(set(parts)) or not set(parts) <= FIXES:
                raise Invalid(f"site-fixes: {site!r} → {fix!r} isn't a site and a known fix")
    else:
        raise Invalid(f"unknown kind {kind}")
    if len(json.dumps(value)) > 256 * 1024:
        raise Invalid(f"{kind}: larger than the 256 KB installs accept")
    return value


def switch(current, off=(), on=(), beta=(), clear=(), off_rules=(), clear_rules=(), reset=False):
    value = {"schemaVersion": 1, "serial": next_serial(current), "features": {}, "rules": []}
    if current and not reset:
        value["features"] = dict(current.get("features", {}))
        value["rules"] = list(current.get("rules", []))
    for name in off:
        value["features"][name] = "off"
    for item in on:
        name, _, macs = item.partition(":")
        value["features"][name] = {"state": "on", "macs": [mac for mac in macs.split(",") if mac]} if macs else "on"
    for name in beta:
        value["features"][name] = {"state": "on", "channels": ["beta"]}
    for name in clear:
        value["features"].pop(name, None)
    value["rules"] = sorted((set(value["rules"]) | set(off_rules)) - set(clear_rules))
    return check("switches", value)


def rollout(build, percent, paused=False, current=None):
    return check("rollout", {"schemaVersion": 1, "serial": next_serial(current), "build": int(build),
                             "percent": round(float(percent), 2), "paused": bool(paused), "updatedAt": int(time.time())})


def site_fixes(stats, minimum=3, current=None):
    """The intake's site-fix counts ({"site|fix": n}) → site-fixes.json: each
    site with the fix most people shared, once at least `minimum` did. Sites
    already listed stay, so a quiet week doesn't drop a known fix."""
    best = {}
    for key, count in (stats or {}).get("siteFixes", {}).items():
        site, _, fix = key.partition("|")
        parts = fix.split("+")
        if not SITE.match(site) or not set(parts) <= FIXES or parts != sorted(set(parts)) or count < minimum:
            continue
        if site not in best or count > best[site][1]:
            best[site] = (fix, count)
    sites = dict((current or {}).get("sites", {}))
    sites.update({site: {"fix": fix} for site, (fix, _) in best.items()})
    return check("site-fixes", {"schemaVersion": 1, "serial": next_serial(current), "sites": dict(sorted(sites.items()))})


def write(value, out):
    Path(out).write_text(json.dumps(value, indent=2, sort_keys=True) + "\n")


def main(argv=None):
    parser = argparse.ArgumentParser(description="Build the signed files beside Lima's update feed.")
    sub = parser.add_subparsers(dest="kind", required=True)
    s = sub.add_parser("switch")
    s.add_argument("--current"); s.add_argument("--out", required=True); s.add_argument("--reset", action="store_true")
    for flag in ("off-feature", "on-feature", "beta-feature", "clear-feature", "off-rule", "clear-rule"):
        s.add_argument(f"--{flag}", action="append", default=[])
    r = sub.add_parser("rollout")
    r.add_argument("--build", type=int, required=True); r.add_argument("--percent", type=float, required=True)
    r.add_argument("--paused", action="store_true"); r.add_argument("--current"); r.add_argument("--out", required=True)
    f = sub.add_parser("site-fixes")
    f.add_argument("--stats", required=True); f.add_argument("--minimum", type=int, default=3)
    f.add_argument("--current"); f.add_argument("--out", required=True)
    c = sub.add_parser("check")
    c.add_argument("file")
    args = parser.parse_args(argv)
    try:
        if args.kind == "switch":
            value = switch(load(args.current), args.off_feature, args.on_feature, args.beta_feature, args.clear_feature,
                           args.off_rule, args.clear_rule, args.reset)
        elif args.kind == "rollout":
            value = rollout(args.build, args.percent, args.paused, load(args.current))
        elif args.kind == "site-fixes":
            value = site_fixes(load(args.stats), args.minimum, load(args.current))
        else:
            name = Path(args.file).name
            kind = {"switches.json": "switches", "rollout.json": "rollout", "site-fixes.json": "site-fixes"}.get(name)
            if not kind:
                raise Invalid(f"{name} isn't one of switches.json, rollout.json, site-fixes.json")
            check(kind, load(args.file))
            print(f"{name} is valid")
            return 0
    except (Invalid, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    write(value, args.out)
    print(json.dumps(value, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
