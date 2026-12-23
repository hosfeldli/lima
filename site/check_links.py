#!/usr/bin/env python3
"""Checks that every internal link and asset on lima.liamhosfeld.com resolves.

  python3 site/check_links.py

Resolves paths the way site/nginx.conf does (try_files $uri $uri.html
$uri/ index.html, plus its exact locations) against site/public, and checks
#fragments against the target page's ids. External links are not fetched.
PENDING lists assets another change adds; they're reported, not failed.
It also fails when features.html is out of date with the help pages or
release notes (site/catalog/build.py --check), and when a help page names a
Settings section ("Settings → Privacy") that Lima's Settings doesn't have
(browser/overlay/lima/ui/settings-sections.sys.mjs).
"""
import importlib.util
import re
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin, urlsplit

SITE = Path(__file__).resolve().parent
SECTIONS = SITE.parent / "browser" / "overlay" / "lima" / "ui" / "settings-sections.sys.mjs"
PUBLIC = SITE / "public"
# Served by nginx.conf locations rather than files.
ROUTES = {"/download": "download.html", "/download/mac": None, "/n": "n.html", "/health": None}
# Assets another Lima 6 change adds to site/public (the new app icon).
PENDING = set()


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs, self.ids = [], set()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if "id" in attrs:
            self.ids.add(attrs["id"])
        for name in ("href", "src"):
            value = attrs.get(name)
            if value and not (tag == "use" or value.startswith(("mailto:", "data:"))):
                self.refs.append(value)


def resolve(path):
    if path in ROUTES:
        return ROUTES[path] or True
    candidate = PUBLIC / path.lstrip("/")
    for option in (candidate, candidate.with_name(candidate.name + ".html"), candidate / "index.html"):
        if option.is_file():
            return option.relative_to(PUBLIC).as_posix()
    return None


def catalog_is_current():
    spec = importlib.util.spec_from_file_location("lima_catalog_build", SITE / "catalog" / "build.py")
    catalog = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(catalog)
    return catalog.main(["--check"]) == 0


def settings_names():
    """Help's "Settings → X" names that aren't one of Settings' sections."""
    labels = sorted(re.findall(r'^\s*\["[a-z]+", "([^"]+)",', SECTIONS.read_text(), flags=re.M), key=len, reverse=True)
    wrong = []
    for page in sorted((SITE / "help").glob("*.md")):
        for line_number, line in enumerate(page.read_text().splitlines(), 1):
            for match in re.finditer(r"(?<!System )(?<!macOS )Settings → (?:\*\*)?", line):
                rest = line[match.end():]
                if not any(re.match(re.escape(label) + r"(?![\w&])", rest) for label in labels):
                    wrong.append(f"{page.name}:{line_number}: Settings → {rest[:30]}… (Settings has {', '.join(sorted(labels))})")
    return wrong


def main():
    pages = {}
    for file in PUBLIC.rglob("*.html"):
        parser = Page()
        parser.feed(file.read_text())
        pages[file.relative_to(PUBLIC).as_posix()] = parser
    broken, pending = [], set()
    for name, parser in sorted(pages.items()):
        base = "https://lima.liamhosfeld.com/" + name
        for ref in parser.refs:
            url = urlsplit(urljoin(base, ref))
            if url.netloc != "lima.liamhosfeld.com":
                continue
            if url.path in PENDING:
                pending.add(url.path)
                continue
            target = name if not url.path or ref.startswith("#") else resolve(url.path)
            if target is None:
                broken.append(f"{name}: {ref} (no such page or file)")
            elif url.fragment and isinstance(target, str) and target.endswith(".html") and url.fragment not in pages[target].ids:
                broken.append(f"{name}: {ref} (no #{url.fragment} on {target})")
    for path in sorted(pending):
        print(f"pending: {path} (added by another change)")
    for line in broken:
        print(f"broken: {line}")
    print(f"checked {len(pages)} pages, {len(broken)} broken")
    names = settings_names()
    for line in names:
        print(f"no such Settings section: {line}")
    current = catalog_is_current()
    return 1 if broken or names or not current else 0


if __name__ == "__main__":
    sys.exit(main())
