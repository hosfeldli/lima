#!/usr/bin/env python3
"""Fail a build that ships without a working Google Safe Browsing key.

Without Lima's own key, phishing and malware protection stops working with
no error. The build passes if either:

- no Firefox placeholder (no-google-safebrowsing-api-key) appears in the
  app's omni.ja archives or default preference files (a repack that has Zen's
  key compiled in), or
- Contents/Resources/lima.cfg sets both browser.safebrowsing.provider.google4.updateURL
  and ...google4.gethashURL to URLs with a real key= value. The engine is
  built without the key; Lima injects it there at assembly.

The key value is never printed.

  safebrowsing_check.py <Lima.app> [--release]

Without --release a failure prints a warning and exits 0.
"""
from pathlib import Path
import re
import sys
from zipfile import BadZipFile, ZipFile

SAFE_BROWSING = b"no-google-safebrowsing-api-key"
PLACEHOLDERS = ("", "no-google-safebrowsing-api-key", "%GOOGLE_SAFEBROWSING_API_KEY%")
PREFS = ("browser.safebrowsing.provider.google4.updateURL", "browser.safebrowsing.provider.google4.gethashURL")
TEXT = (".js", ".mjs", ".jsm", ".json", ".ini", ".txt", ".properties", ".xhtml", ".html")


def archives(app):
    resources = Path(app) / "Contents/Resources"
    return [path for path in (resources / "omni.ja", resources / "browser/omni.ja") if path.is_file()]


def pref_files(app):
    resources = Path(app) / "Contents/Resources"
    for folder in (resources / "defaults/pref", resources / "browser/defaults/preferences"):
        if folder.is_dir():
            yield from sorted(folder.glob("*.js"))


def find(app, needles):
    hits = []
    for archive in archives(app):
        try:
            with ZipFile(archive) as zipped:
                for name in zipped.namelist():
                    if name.endswith(TEXT):
                        data = zipped.read(name)
                        hits += [f"{archive.name}!/{name}: {needle.decode()}" for needle in needles if needle in data]
        except BadZipFile as error:
            raise ValueError(f"{archive} isn't a zip archive: {error}")
    for path in pref_files(app):
        data = path.read_bytes()
        hits += [f"{path.name}: {needle.decode()}" for needle in needles if needle in data]
    return hits


def cfg_key_prefs(app):
    """Names of the required prefs that lima.cfg sets to a URL with a real key=."""
    cfg = Path(app) / "Contents/Resources/lima.cfg"
    text = cfg.read_text(errors="replace") if cfg.is_file() else ""
    good = []
    for name in PREFS:
        for match in re.finditer(r'(?:defaultPref|pref|lockPref)\(\s*"%s"\s*,\s*"([^"]*)"' % re.escape(name), text):
            key = re.search(r"[?&]key=([^&]*)", match.group(1))
            if key and key.group(1).strip() not in PLACEHOLDERS:
                good.append(name)
                break
    return good


def check(app):
    """Problem lines; empty when the build has a usable key."""
    hits = find(app, [SAFE_BROWSING])
    if not hits:
        return []
    have = cfg_key_prefs(app)
    missing = [name for name in PREFS if name not in have]
    if not missing:
        return []
    return hits + [f"lima.cfg has no key for {name}" for name in missing]


def main(argv):
    args = argv[1:]
    release = "--release" in args
    args = [arg for arg in args if arg != "--release"]
    if len(args) != 1:
        sys.exit(__doc__)
    app = args[0]
    if not archives(app):
        sys.exit(f"error: no omni.ja in {app}")
    try:
        problems = check(app)
    except ValueError as error:
        sys.exit(f"error: {error}")
    if problems:
        message = "the build has no Safe Browsing key (inject it into lima.cfg at assembly):\n  " + "\n  ".join(problems)
        if release:
            sys.exit("error: " + message)
        print("warning: " + message)
        return
    have = cfg_key_prefs(app)
    if have:
        print("Safe Browsing: key present in lima.cfg for " + ", ".join(have))
    else:
        print("Safe Browsing: no Firefox placeholder in the packaged files")


if __name__ == "__main__":
    main(sys.argv)
