#!/usr/bin/env python3
"""Fail a build that ships without a working Google Safe Browsing key.

Without a key, phishing and malware protection stops working with no error.
The build passes if either:

- the engine has a key compiled in: AppConstants.sys.mjs in omni.ja has a
  real MOZ_GOOGLE_SAFEBROWSING_API_KEY (Zen's repacked builds), or
- Contents/Resources/lima.cfg sets both browser.safebrowsing.provider.google4.updateURL
  and ...google4.gethashURL to URLs with a real key= value. Lima's own engine
  is built without keys; repack.sh injects Lima's key there at assembly.

(Scanning for the placeholder text doesn't work: SafeBrowsing.sys.mjs and
Troubleshoot.sys.mjs carry it as a constant whatever the key.) The key value
is never printed.

  safebrowsing_check.py <Lima.app> [--release]

Without --release a failure prints a warning and exits 0.
"""
from pathlib import Path
import re
import sys
from zipfile import BadZipFile, ZipFile

CONSTANTS = "modules/AppConstants.sys.mjs"
PLACEHOLDERS = ("", "no-google-safebrowsing-api-key", "%GOOGLE_SAFEBROWSING_API_KEY%")
PREFS = ("browser.safebrowsing.provider.google4.updateURL", "browser.safebrowsing.provider.google4.gethashURL")


def archives(app):
    resources = Path(app) / "Contents/Resources"
    return [path for path in (resources / "omni.ja", resources / "browser/omni.ja") if path.is_file()]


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


def compiled_key(app):
    """True if omni.ja's AppConstants has a real Safe Browsing key compiled in."""
    for archive in archives(app):
        try:
            with ZipFile(archive) as zipped:
                if CONSTANTS not in zipped.namelist():
                    continue
                text = zipped.read(CONSTANTS).decode(errors="replace")
        except BadZipFile as error:
            raise ValueError(f"{archive} isn't a zip archive: {error}")
        match = re.search(r'MOZ_GOOGLE_SAFEBROWSING_API_KEY:\s*"([^"]*)"', text)
        if match:
            return match.group(1).strip() not in PLACEHOLDERS and not match.group(1).startswith("%")
    return False


def check(app):
    """Problem lines; empty when the build has a usable key."""
    if compiled_key(app):
        return []
    have = cfg_key_prefs(app)
    return [f"no compiled key, and lima.cfg has no key for {name}" for name in PREFS if name not in have]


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
        print("Safe Browsing: key compiled into the engine")


if __name__ == "__main__":
    main(sys.argv)
