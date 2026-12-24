"""Compiles Lima's ad and tracker lists into WebKit content rules for the phone.

The Mac blocks ads with uBlock Origin and the lists that ship inside it
(browser/lima.lock.json pins the release; browser/scripts/repack.sh fetches it
into browser/.cache). The phone reads the same lists out of the same pinned
.xpi and turns what WebKit can express into WKContentRuleList JSON:

- network rules (block, and @@ exceptions as ignore-previous-rules), with their
  resource types, first/third party, domain= and match-case options;
- simple cosmetic rules (##selector, with or without domains) as css-display-none;
- hosts files (Peter Lowe's list).

Anything WebKit can't express is skipped and counted: scriptlets (##+js),
procedural cosmetics (:has-text, :upward, ...), HTML filtering, redirect=,
removeparam=, csp=, header=, denyallow= and the like.

WebKit takes at most 150,000 rules a list, so rules are split into lists that
stay under MAX_RULES. Exceptions only cancel earlier rules in the same list, so
each network list ends with every network exception.

Usage:
  content_rules.py --xpi <uBlock0.xpi> --out <folder>
  content_rules.py --filters <a.txt> [<b.txt> ...] --out <folder>
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

MAX_RULES = 140_000  # WebKit's limit is 150,000; leave room.
FORMAT = 3  # Bump to recompile everywhere when the output changes shape.

# uBO's default lists (assets/assets.json, the ones not marked "off"), as the Mac uses them.
DEFAULT_LISTS = [
    ("ublock-filters", "assets/ublock/filters.min.txt"),
    ("ublock-badware", "assets/ublock/badware.min.txt"),
    ("ublock-privacy", "assets/ublock/privacy.min.txt"),
    ("ublock-quick-fixes", "assets/ublock/quick-fixes.min.txt"),
    ("ublock-unbreak", "assets/ublock/unbreak.min.txt"),
    ("easylist", "assets/thirdparties/easylist/easylist.txt"),
    ("easyprivacy", "assets/thirdparties/easylist/easyprivacy.txt"),
    ("plowe", "assets/thirdparties/pgl.yoyo.org/as/serverlist"),
]
# uBO's URLhaus malware list is left out: 113,000 single-address rules (30 MB of
# JSON) for pages rarely met. uBO's own badware list above still applies.

# The !#if tokens uBO knows, as true for WebKit on an iPhone.
ENV = {
    "env_safari": True, "env_mobile": True, "cap_html_filtering": False,
    "env_firefox": False, "env_chromium": False, "env_edge": False, "env_mv3": False,
    "ext_ubol": False, "ext_ublock": True, "ext_devbuild": False, "cap_user_stylesheet": False,
    "cap_ipaddress": False, "false": False, "true": True, "adguard": False,
    "adguard_app_ios": False, "adguard_ext_safari": False,
}

ALL_TYPES = ["document", "image", "style-sheet", "script", "font", "raw", "svg-document", "media", "popup",
             "ping", "websocket", "other"]
TYPE_MAP = {
    "script": ["script"], "image": ["image", "svg-document"], "img": ["image", "svg-document"],
    "stylesheet": ["style-sheet"], "css": ["style-sheet"], "font": ["font"], "media": ["media"],
    # WebKit's own types for these (iOS 17 and later), never "raw": `*$ping,third-party`
    # as "raw" blocked every third-party fetch, YouTube's video stream included.
    "xmlhttprequest": ["raw"], "xhr": ["raw"], "websocket": ["websocket"], "ping": ["ping"], "beacon": ["ping"],
    "other": ["other"], "object": ["other"], "object-subrequest": ["other"],
    "subdocument": ["document"], "frame": ["document"], "popup": ["popup"],
    "document": ["document"], "doc": ["document"],
}
# Options that change nothing WebKit can see, or that we can honour as written.
NEUTRAL = {"important", "all", "match-case", "third-party", "3p", "first-party", "1p", "strict1p",
           "strict3p", "domain", "from", "~third-party", "~3p", "~first-party", "~1p"}
# Options WebKit can't do; the whole filter is skipped.
UNSUPPORTED = {"csp", "redirect", "redirect-rule", "removeparam", "queryprune", "rewrite", "replace",
               "header", "permissions", "to", "denyallow", "method", "uritransform", "urlskip", "cname",
               "genericblock", "inline-script", "inline-font", "empty", "mp4", "webrtc", "popunder",
               "ipaddress", "elemhide", "ehide", "generichide", "ghide", "specifichide", "shide",
               "content", "jsinject", "urlblock", "stealth", "cookie", "network", "app", "extension",
               "hls", "jsonprune", "referrerpolicy", "badfilter", "_", "ping-type", "~document", "~doc"}
PROCEDURAL = re.compile(r":(-abp-|has-text|matches-|min-text-length|others|remove|style|upward|watch-attr|xpath|"
                        r"if\(|if-not|nth-ancestor|shadow|contains)")
SAFE_SELECTOR = re.compile(r"^[A-Za-z0-9_\-#.\[\]=\"'^$*~|:() >+,]+$")
PLAIN_SELECTOR = re.compile(r"^(?:[A-Za-z0-9_\-#.\[\]=\"'^$*~| >+]|:(?:not|nth-child|nth-of-type|first-child|last-child|"
                            r"only-child|first-of-type|last-of-type|empty|root)(?:\([^()]*\))?)+$")
DOMAIN = re.compile(r"^[a-z0-9.-]+$")


class Stats:
    def __init__(self):
        self.skipped: dict[str, int] = {}
        self.read = 0

    def skip(self, why: str):
        self.skipped[why] = self.skipped.get(why, 0) + 1


# ---- !#if --------------------------------------------------------------------

def evaluate(condition: str) -> bool:
    """uBO's !#if expressions: tokens, !, &&, || and parentheses."""
    tokens = re.findall(r"\(|\)|&&|\|\||!|[A-Za-z0-9_]+", condition)
    pos = 0

    def expr():
        nonlocal pos
        value = term()
        while pos < len(tokens) and tokens[pos] == "||":
            pos += 1
            right = term()
            value = value or right
        return value

    def term():
        nonlocal pos
        value = factor()
        while pos < len(tokens) and tokens[pos] == "&&":
            pos += 1
            right = factor()
            value = value and right
        return value

    def factor():
        nonlocal pos
        if pos >= len(tokens):
            return False
        token = tokens[pos]
        pos += 1
        if token == "!":
            return not factor()
        if token == "(":
            value = expr()
            if pos < len(tokens) and tokens[pos] == ")":
                pos += 1
            return value
        return ENV.get(token, False)

    return bool(expr())


def preprocess(text: str):
    """The filter lines that apply on an iPhone, with !#if blocks resolved."""
    stack: list[bool] = []
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith("!#if "):
            stack.append(evaluate(line[5:]))
            continue
        if line.startswith("!#else"):
            if stack:
                stack[-1] = not stack[-1]
            continue
        if line.startswith("!#endif"):
            if stack:
                stack.pop()
            continue
        if not all(stack):
            continue
        if not line or line.startswith("!") or line.startswith("[") or re.match(r"#(\s|$)", line):
            continue
        yield line


# ---- network -----------------------------------------------------------------

HOSTS_LINE = re.compile(r"^(?:0\.0\.0\.0|127\.0\.0\.1|::1?)\s+([A-Za-z0-9.-]+)\s*(?:#.*)?$")
SEPARATOR = "[^a-zA-Z0-9_.%-]"
HOST_START = "^[^:]+:(//)?([^/]+\\.)?"


def pattern_to_regex(pattern: str) -> str | None:
    """An ABP pattern as WebKit's url-filter (a small regex subset: no |, {}, \\d)."""
    out = []
    anchored_host = pattern.startswith("||")
    if anchored_host:
        pattern = pattern[2:]
        out.append(HOST_START)
    elif pattern.startswith("|"):
        pattern = pattern[1:]
        out.append("^")
    end_anchor = pattern.endswith("|")
    if end_anchor:
        pattern = pattern[:-1]
    # A host on its own ("||ads.example^") ends at the port or the path.
    host_only = anchored_host and re.fullmatch(r"[A-Za-z0-9.*-]+\^?", pattern) is not None
    for index, char in enumerate(pattern):
        if char == "*":
            out.append(".*")
        elif char == "^":
            if host_only and index == len(pattern) - 1:
                out.append("[:/]")
            else:
                out.append(SEPARATOR)
        elif char in ".+?$()[]{}\\|":
            out.append("\\" + char)
        else:
            out.append(char)
    if end_anchor:
        out.append("$")
    regex = "".join(out)
    while regex.startswith(".*"):
        regex = regex[2:]
    while regex.endswith(".*") and not regex.endswith("\\.*"):
        regex = regex[:-2]
    if not regex or regex == "^":
        regex = ".*"
    if not regex.isascii() or any(ord(c) < 32 for c in regex):
        return None
    return regex


SIMPLE_REGEX = re.compile(r"^[A-Za-z0-9_/.:\-^$*+?\\\[\]()]+$")


def regex_filter(body: str) -> str | None:
    """A /regex/ filter, if it fits WebKit's subset; most don't."""
    if not SIMPLE_REGEX.match(body) or "|" in body or "(?" in body or "{" in body:
        return None
    body = body.replace("\\d", "[0-9]")
    if re.search(r"\\[a-zA-Z]", body):
        return None
    return body


def domain_option(value: str):
    """domain=a.com|~b.com → (["*a.com"], ["*b.com"]), or None if it can't be honoured."""
    yes, no, dropped = [], [], False
    for entry in value.split("|"):
        entry = entry.strip().lower()
        negated = entry.startswith("~")
        entry = entry.lstrip("~")
        if not entry or entry.endswith(".*") or entry.startswith("/") or not DOMAIN.match(entry) or not entry.isascii():
            if not negated:
                return None  # A positive entry WebKit can't match: never widen the filter.
            dropped = True
            continue
        (no if negated else yes).append("*" + entry)
    if dropped and not yes:
        return None  # Only exceptions, and one can't be kept: the filter would reach that site too.
    return yes, no


def parse_network(line: str, stats: Stats):
    """One network filter as a rule (exception, important, rule), or None."""
    exception = line.startswith("@@")
    body = line[2:] if exception else line
    options: dict[str, str | bool] = {}
    dollar = body.rfind("$")
    if body.startswith("/") and dollar < body.rfind("/"):
        dollar = -1  # The $ is the regex's own.
    if dollar > 0:
        tail = body[dollar + 1:]
        if re.fullmatch(r"[A-Za-z0-9~_\-=|.,*:/]+", tail):
            body = body[:dollar]
            for item in tail.split(","):
                name, _, value = item.partition("=")
                options[name.strip().lower()] = value if value else True
    for name in options:
        if name in UNSUPPORTED or (name.startswith("~") and name[1:] in UNSUPPORTED):
            stats.skip(f"${name}")
            return None
        if name not in NEUTRAL and name not in TYPE_MAP and not (name.startswith("~") and name[1:] in TYPE_MAP):
            stats.skip(f"${name}")
            return None
    if body.startswith("/") and body.endswith("/") and len(body) > 2:
        regex = regex_filter(body[1:-1])
        if regex is None:
            stats.skip("regex")
            return None
    else:
        if "{" in body or " " in body:
            stats.skip("pattern")
            return None
        regex = pattern_to_regex(body)
        if regex is None:
            stats.skip("pattern")
            return None

    trigger: dict = {"url-filter": regex}
    if options.get("match-case"):
        trigger["url-filter-is-case-sensitive"] = True

    included = [name for name in options if name in TYPE_MAP]
    excluded = [name[1:] for name in options if name.startswith("~") and name[1:] in TYPE_MAP]
    types: list[str] | None = None
    if included:
        types = sorted({t for name in included for t in TYPE_MAP[name]}, key=ALL_TYPES.index)
    elif excluded:
        drop = {t for name in excluded for t in TYPE_MAP[name]}
        types = [t for t in ALL_TYPES if t not in drop]
    whole_site = exception and included and set(included) <= {"document", "doc"}
    if types and not whole_site:
        trigger["resource-type"] = types
        if set(included) and set(included) <= {"subdocument", "frame"}:
            trigger["load-context"] = ["child-frame"]
        elif set(included) and set(included) <= {"document", "doc"}:
            trigger["load-context"] = ["top-frame"]

    party = None
    if any(options.get(k) for k in ("third-party", "3p", "strict3p", "~first-party", "~1p")):
        party = ["third-party"]
    if any(options.get(k) for k in ("first-party", "1p", "strict1p", "~third-party", "~3p")):
        party = None if party else ["first-party"]
    if party:
        trigger["load-type"] = party

    domains = options.get("domain") or options.get("from")
    if isinstance(domains, str):
        parsed = domain_option(domains)
        if parsed is None:
            stats.skip("domain")
            return None
        yes, no = parsed
        if yes:
            trigger["if-domain"] = yes
        elif no:
            trigger["unless-domain"] = no

    if whole_site:
        # @@||site^$document: Lima leaves that whole site alone, cosmetics included.
        match = re.fullmatch(r"\|\|([a-z0-9.-]+)\^?\|?", body.lower())
        if not match:
            stats.skip("document exception")
            return None
        trigger = {"url-filter": ".*", "if-domain": ["*" + match.group(1)]}
        return ("site", {"trigger": trigger, "action": {"type": "ignore-previous-rules"}})

    action = {"type": "ignore-previous-rules" if exception else "block"}
    kind = "exception" if exception else ("important" if options.get("important") else "block")
    return (kind, {"trigger": trigger, "action": action})


# ---- cosmetic ----------------------------------------------------------------

COSMETIC = re.compile(r"^([^#]*)(##|#@#)(.+)$")


def parse_cosmetic(line: str, stats: Stats):
    """domains##selector → (exception, [domains], selector), or None."""
    for marker in ("#?#", "#@?#", "#$#", "#@$#", "#%#", "#@%#", "##+js", "#@#+js", "##^", "#@#^", "$$", "#$?#"):
        if marker in line:
            stats.skip("scriptlet or procedural")
            return None
    match = COSMETIC.match(line)
    if not match:
        return None
    domains, marker, selector = match.groups()
    selector = selector.strip()
    if PROCEDURAL.search(selector) or not SAFE_SELECTOR.match(selector) or selector.startswith("+js"):
        stats.skip("procedural cosmetic")
        return None
    names = []
    for entry in filter(None, (d.strip().lower() for d in domains.split(","))):
        if entry.startswith("~"):
            continue  # Exclusions on a specific rule: rare, and only narrow it.
        if entry.endswith(".*") or not DOMAIN.match(entry):
            if marker == "##":
                stats.skip("cosmetic domain")
                return None
            continue
        names.append(entry)
    if domains.strip() and not names and not domains.strip().startswith("~"):
        return None
    return (marker == "#@#", names, selector, domains.strip().startswith("~"))


# ---- assembling --------------------------------------------------------------

def compile_lines(lines, stats: Stats):
    """Rules grouped by kind: block, important, exception, site, and cosmetic data."""
    block, important, exceptions, sites = [], [], [], []
    generic: dict[str, None] = {}
    specific: dict[str, set[str]] = {}
    generic_except: set[str] = set()
    except_by_selector: dict[str, set[str]] = {}
    hosts: set[str] = set()
    bad: set[str] = set()
    lines = list(lines)
    for line in lines:
        if "$" in line and "badfilter" in line.rsplit("$", 1)[-1]:
            options = [o for o in line.rsplit("$", 1)[1].split(",") if o != "badfilter"]
            bad.add(line.rsplit("$", 1)[0] + ("$" + ",".join(options) if options else ""))
    for line in lines:
        stats.read += 1
        if line in bad:
            stats.skip("badfilter")
            continue
        host = HOSTS_LINE.match(line)
        if host:
            line = "||" + host.group(1).lower() + "^"
        if "##" in line or "#@#" in line or "#?#" in line or "#$#" in line or "#%#" in line:
            parsed = parse_cosmetic(line, stats)
            if parsed is None:
                continue
            is_exception, names, selector, only_exclusions = parsed
            if is_exception:
                if names:
                    except_by_selector.setdefault(selector, set()).update(names)
                else:
                    generic_except.add(selector)
            elif names:
                specific.setdefault(selector, set()).update(names)
            elif not only_exclusions:
                generic[selector] = None
            else:
                stats.skip("cosmetic exclusions")
            continue
        if re.fullmatch(r"[a-z0-9-]+(\.[a-z0-9-]+)+", line):
            line = "||" + line + "^"  # uBO reads a bare host name as a host filter.
        rule = parse_network(line, stats)
        if rule is None:
            continue
        kind, value = rule
        {"block": block, "important": important, "exception": exceptions, "site": sites}[kind].append(value)
        match = re.fullmatch(r"\|\|([a-z0-9.-]+)\^", line)
        if kind in ("block", "important") and match and "$" not in line:
            hosts.add(match.group(1))

    cosmetic = []
    # Generic selectors with no exceptions go together, many to a rule (WebKit
    # builds one style sheet from them); the rest each get their own rule.
    plain = [s for s in generic if s not in generic_except and s not in except_by_selector and PLAIN_SELECTOR.match(s)]
    for start in range(0, len(plain), 400):
        cosmetic.append({"trigger": {"url-filter": ".*"},
                         "action": {"type": "css-display-none", "selector": ", ".join(plain[start:start + 400])}})
    for selector in generic:
        if selector in generic_except or (selector in plain):
            continue
        trigger = {"url-filter": ".*"}
        if selector in except_by_selector:
            trigger["unless-domain"] = sorted("*" + d for d in except_by_selector[selector])
        cosmetic.append({"trigger": trigger, "action": {"type": "css-display-none", "selector": selector}})
    by_domains: dict[tuple, list[str]] = {}
    for selector, names in specific.items():
        if selector in generic_except:
            continue
        names = names - except_by_selector.get(selector, set())
        if not names:
            continue
        key = tuple(sorted("*" + d for d in names))
        by_domains.setdefault(key, []).append(selector)
    for key, selectors in by_domains.items():
        safe = [s for s in selectors if PLAIN_SELECTOR.match(s)]
        for start in range(0, len(safe), 200):
            cosmetic.append({"trigger": {"url-filter": ".*", "if-domain": list(key)},
                             "action": {"type": "css-display-none", "selector": ", ".join(safe[start:start + 200])}})
        for selector in selectors:
            if selector not in safe:
                cosmetic.append({"trigger": {"url-filter": ".*", "if-domain": list(key)},
                                 "action": {"type": "css-display-none", "selector": selector}})
    return {"block": dedupe(block), "important": dedupe(important), "exception": dedupe(exceptions),
            "site": dedupe(sites), "cosmetic": cosmetic, "hosts": hosts}


def dedupe(rules):
    seen, out = set(), []
    for rule in rules:
        key = json.dumps(rule, sort_keys=True)
        if key not in seen:
            seen.add(key)
            out.append(rule)
    return out


def split_lists(name: str, compiled) -> list[tuple[str, list]]:
    """The rules as lists under MAX_RULES. Exceptions repeat at the end of each
    network list (they only cancel rules before them in the same list)."""
    tail = compiled["exception"] + compiled["site"]
    room = MAX_RULES - len(tail) - len(compiled["important"])
    if room < 10_000:
        raise SystemExit(f"{name}: too many exceptions ({len(tail)}) to fit a list")
    lists = []
    block = compiled["block"]
    for index, start in enumerate(range(0, max(len(block), 1), room)):
        chunk = block[start:start + room] + tail + compiled["important"]
        if chunk:
            lists.append((f"{name}-network-{index + 1}", chunk))
    cosmetic = compiled["cosmetic"]
    for index, start in enumerate(range(0, len(cosmetic), MAX_RULES - len(compiled["site"]))):
        chunk = cosmetic[start:start + MAX_RULES - len(compiled["site"])] + compiled["site"]
        lists.append((f"{name}-cosmetic-{index + 1}", chunk))
    return lists


def read_xpi(xpi: Path, members):
    with zipfile.ZipFile(xpi) as archive:
        names = set(archive.namelist())
        for _, member in members:
            if member in names:
                yield from preprocess(archive.read(member).decode("utf-8", "replace"))
            else:
                print(f"warning: {member} isn't in {xpi.name}", file=sys.stderr)


def build(sources: dict[str, list[str]], out: Path, origin: str) -> dict:
    """Writes one JSON file per list, hosts.txt and manifest.json into `out`."""
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("*.json"):
        old.unlink()
    manifest = {"format": FORMAT, "source": origin, "lists": [], "skipped": {}}
    hosts: set[str] = set()
    for group, lines in sources.items():
        stats = Stats()
        compiled = compile_lines(lines, stats)
        hosts |= compiled["hosts"]
        for identifier, rules in split_lists(group, compiled):
            data = json.dumps(rules, separators=(",", ":"), sort_keys=True).encode()
            digest = hashlib.sha256(data).hexdigest()[:16]
            (out / f"{identifier}.json").write_bytes(data)
            manifest["lists"].append({"id": identifier, "file": f"{identifier}.json", "rules": len(rules),
                                      "hash": digest})
        manifest["skipped"][group] = dict(sorted(stats.skipped.items(), key=lambda kv: -kv[1]))
        manifest.setdefault("read", {})[group] = stats.read
    (out / "hosts.txt").write_text("\n".join(sorted(hosts)) + "\n")
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1))
    return manifest


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--xpi", type=Path)
    parser.add_argument("--filters", type=Path, nargs="*")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)
    if args.xpi:
        sources = {"ads": list(read_xpi(args.xpi, DEFAULT_LISTS))}
        origin = args.xpi.name
    else:
        sources = {"ads": [line for path in args.filters or [] for line in preprocess(path.read_text())]}
        origin = "starter:" + ",".join(p.name for p in args.filters or [])
    manifest = build(sources, args.out, origin)
    for entry in manifest["lists"]:
        print(f"{entry['id']}: {entry['rules']} rules")


if __name__ == "__main__":
    main()
