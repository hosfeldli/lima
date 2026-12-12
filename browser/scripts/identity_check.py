#!/usr/bin/env python3
"""Stop a build whose identity changed by accident.

    identity_check.py                 the IDs in the source
    identity_check.py <Lima.app>      the IDs in a built app too

macOS ties the permissions people have given Lima to its bundle ID and team,
and the Keychain item holding the key to their data to the name below. Change
one only with a migration, and change it here in the same commit.
"""
import json
from pathlib import Path
import plistlib
import re
import sys

BUNDLE = "dev.lima.browser"
HELPER = "dev.lima.browser.helper"
SHARE = "dev.lima.browser.share"
RUNTIME = "dev.lima.runtime"
KEY_ACCOUNT = "data-encryption-key"
TEAM = "575W282638"

# Parts Zen and Mozilla name. A change is worth knowing about, but mustn't
# hold up an automatic security release.
UPSTREAM = {
    "Contents/Frameworks/ChannelPrefs.framework/Resources/Info.plist": "org.mozilla.channelprefs",
    "Contents/MacOS/gpu-helper.app/Contents/Info.plist": "app.zen-browser.zen-gpu-helper",
    "Contents/MacOS/media-plugin-helper.app/Contents/Info.plist": "app.zen-browser.zen-media-plugin-helper",
    "Contents/MacOS/plugin-container.app/Contents/Info.plist": "app.zen-browser.plugincontainer",
}
# The same parts in a source build, named by Lima's distribution ID (dev.lima).
UPSTREAM_SOURCE = {
    "Contents/Frameworks/ChannelPrefs.framework/Resources/Info.plist": "org.mozilla.channelprefs",
    "Contents/MacOS/gpu-helper.app/Contents/Info.plist": "dev.lima.lima-gpu-helper",
    "Contents/MacOS/media-plugin-helper.app/Contents/Info.plist": "dev.lima.lima-media-plugin-helper",
    "Contents/MacOS/plugin-container.app/Contents/Info.plist": "dev.lima.plugincontainer",
}


def source_problems(root):
    problems = []

    def expect(what, found, wanted):
        if found != wanted:
            problems.append(f"{what} is {found!r}, not {wanted!r}")

    def match(path, pattern):
        found = re.search(pattern, (root / path).read_text())
        return found.groups() if found else None

    expect("bundle ID (lima.lock.json)", json.loads((root / "browser/lima.lock.json").read_text())["lima"]["bundleIdentifier"], BUNDLE)
    signing = json.loads((root / "browser/release.json").read_text())["signing"]
    expect("signing team (release.json)", signing.get("developerTeam"), TEAM)
    if signing.get("mode") == "developer-id" and not signing.get("identity", "").endswith(f"({TEAM})"):
        problems.append(f"the signing identity isn't from team {TEAM}")
    info = plistlib.loads((root / "native/Sources/LimaHost/Support/Info.plist").read_bytes())
    expect("runtime ID (LimaHost Info.plist)", info.get("CFBundleIdentifier"), RUNTIME)
    expect("Keychain item (KeyProvider.swift)",
           match("native/Sources/LimaStorage/KeyProvider.swift", r'init\(service: String = "([^"]+)", account: String = "([^"]+)"'),
           (RUNTIME, KEY_ACCOUNT))
    expect("background agent (Background.swift)",
           match("native/Sources/LimaRuntime/Background.swift", r'static let label = "([^"]+)"'), (RUNTIME,))
    expect("helper ID (repack.sh)",
           match("browser/scripts/repack.sh", r'CFBundleIdentifier -string "([^"]+)" "\$HELPER_PLIST"'), ("$BUNDLE_ID.helper",))
    return problems


def app_problems(app):
    """(problems, warnings) for a built app."""
    problems, warnings = [], []

    def identifier(relative):
        path = app / relative
        return plistlib.loads(path.read_bytes()).get("CFBundleIdentifier") if path.exists() else None

    for relative, wanted in (("Contents/Info.plist", BUNDLE), ("Contents/MacOS/lima-helper.app/Contents/Info.plist", HELPER),
                           ("Contents/PlugIns/LimaShare.appex/Contents/Info.plist", SHARE)):
        if identifier(relative) != wanted:
            problems.append(f"{relative} is {identifier(relative)!r}, not {wanted!r}")
    upstream = UPSTREAM if (app / "Contents/MacOS/zen").exists() else UPSTREAM_SOURCE
    for relative, wanted in upstream.items():
        if identifier(relative) != wanted:
            warnings.append(f"{relative} is now {identifier(relative)!r} (was {wanted!r})")
    return problems, warnings


def main(arguments):
    root = Path(__file__).resolve().parents[2]
    problems, warnings = source_problems(root), []
    for app in map(Path, arguments):
        found, noted = app_problems(app)
        problems += found
        warnings += noted
    for warning in warnings:
        print(f"warning: {warning}", file=sys.stderr)
    if problems:
        sys.exit("error: Lima's identity changed:\n  " + "\n  ".join(problems)
                 + "\nPeople would lose permissions, or the key to their data. See browser/scripts/identity_check.py.")
    print("Identity unchanged: " + ", ".join((BUNDLE, HELPER, SHARE, RUNTIME, TEAM)))


if __name__ == "__main__":
    main(sys.argv[1:])
