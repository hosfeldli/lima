#!/usr/bin/env python3
"""Fail a build whose packaged files still carry Firefox's API key placeholders.

Without Lima's own Google Safe Browsing key, phishing and malware protection
stops working with no error. Firefox compiles the placeholder
no-google-safebrowsing-api-key in when no key file is passed to the build,
and it ends up in AppConstants inside omni.ja. This scans every text file in
the app's omni.ja archives and default preference files.

  safebrowsing_check.py <Lima.app> [--location]

--location also requires Lima's own Google location key.
"""
from pathlib import Path
import sys
from zipfile import BadZipFile, ZipFile

SAFE_BROWSING = b"no-google-safebrowsing-api-key"
LOCATION = b"no-google-location-service-api-key"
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


def main(argv):
    if len(argv) not in (2, 3) or (len(argv) == 3 and argv[2] != "--location"):
        sys.exit(__doc__)
    if not archives(argv[1]):
        sys.exit(f"error: no omni.ja in {argv[1]}")
    needles = [SAFE_BROWSING] + ([LOCATION] if len(argv) == 3 else [])
    try:
        hits = find(argv[1], needles)
    except ValueError as error:
        sys.exit(f"error: {error}")
    if hits:
        sys.exit("error: the build has no Lima API key (pass --with-google-safebrowsing-api-keyfile):\n  " + "\n  ".join(hits))
    print("API keys: no Firefox placeholder in the packaged files")


if __name__ == "__main__":
    main(sys.argv)
