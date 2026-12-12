#!/usr/bin/env python3
"""Phase 0 trim: decide which of Zen's patch files the Lima fork imports.

Writes browser/source/zen-trim.json, which the fork import reads: one entry
per patch file under Zen's src/, in apply order (kept patches group by
group, then the dropped ones), with keep or drop, a group and
a one-line reason. Every patch must match a rule, so a Zen bump that adds a
patch fails here until someone decides about it.

  zen_trim.py write <zen-checkout>    regenerate the manifest
  zen_trim.py check <zen-checkout>    fail if the manifest is stale

The rules lean towards keep. Zen's own UI code (src/zen), which Lima keeps
for folders, Glance, Spaces, split view, compact mode, pinned tabs and
live folders (not Boosts, which the owner dropped), relies on most of the browser/ and toolkit/ hooks. A
patch is dropped only when the Mac build never compiles or ships it, or
when Lima replaces what it does. See docs/architecture/source-pipeline.md.
"""
from fnmatch import fnmatchcase
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[3]
MANIFEST = ROOT / "browser/source/zen-trim.json"

# First match wins. (pattern, decision, reason); patterns match the path
# relative to Zen's src/ with fnmatch, so "*" also crosses "/".
RULES = [
    # Named in the pipeline plan: never inherit these.
    ("external-patches/firefox/override_cert_checks_temp.patch", "drop",
     "Turns off a certificate check in Firefox's Windows update service; never built for the Mac and not to be inherited"),
    ("external-patches/firefox/no_liquid_glass_icon.patch", "drop",
     "Strips CFBundleIconName; Lima ships its own Icon Composer icon directly"),
    ("external-patches/librewolf/firefox-in-ua.patch", "keep",
     "Keeps 'Firefox' in the user agent so sites treat Lima as Firefox (owner decision pending)"),
    # Lint and editor configuration: nothing compiled or shipped.
    ("-prettierignore.patch", "drop", "Lint configuration only; Lima lints its own files"),
    ("-stylelint*.patch", "drop", "Lint configuration only; Lima lints its own files"),
    ("eslint-*.patch", "drop", "Lint configuration only; Lima lints its own files"),
    ("tools/lint/*", "drop", "Lint configuration only; Lima lints its own files"),
    ("python/mozlint/*", "drop", "Lint tooling only; nothing ships"),
    # Other platforms.
    ("accessible/windows/*", "drop", "Windows-only source; never compiled for the Mac"),
    ("browser/app/splash-rc.patch", "drop", "Windows resource file"),
    ("browser/installer/windows/*", "drop", "Windows installer"),
    ("browser/locales/en-US/installer/*", "drop", "Windows installer strings"),
    ("toolkit/mozapps/installer/windows/*", "drop", "Windows installer"),
    ("browser/themes/windows/*", "drop", "Windows-only theme"),
    ("browser/themes/linux/*", "drop", "Linux-only theme"),
    ("widget/gtk/*", "drop", "Linux-only widget code"),
    # Gecko's updater and Zen's signing: Lima ships through its Swift updater
    # and signs with lima_codesign.py.
    ("toolkit/mozapps/update/updater/updater-common-build.patch", "drop",
     "Linux updater RPATH; Gecko's updater stays off"),
    ("tools/update-packaging/*", "drop", "MAR update packaging; Lima updates through its Swift updater"),
    ("build/moz-configure/update-programs-configure.patch", "drop",
     "Pins Zen's team in Gecko's updater, which Lima doesn't ship"),
    ("tools/signing/*", "drop", "Zen's rcodesign flow; Lima signs with lima_codesign.py"),
    ("security/mac/hardenedruntime/production/firefox-browser-xml.patch", "drop",
     "Zen's team and app ID in the entitlements; the Lima identity commit writes dev.lima.browser instead"),
    # Kept on purpose, with a reason worth reading before any later trim.
    ("toolkit/xre/nsXREDirProvider-cpp.patch", "keep",
     "Profile folder: today's 'Lima Browser' path was computed with this change; dropping it moves every profile"),
    ("toolkit/profile/nsToolkitProfileService-cpp.patch", "keep",
     "Profile naming in profiles.ini that existing profiles already use"),
    ("toolkit/modules/AppConstants-sys-mjs.patch", "keep",
     "Version identity: add-ons see the Gecko version while the app reports Lima's"),
    ("toolkit/moz-configure.patch", "keep",
     "Version identity and vendor; rewritten to Lima's by prepare_source.py"),
    ("toolkit/mozapps/extensions/*", "keep",
     "Version identity: add-on compatibility uses the Gecko version, not Lima's"),
    ("toolkit/modules/UpdateUtils-sys-mjs.patch", "keep", "Version identity for add-on and blocklist URLs"),
    ("toolkit/components/extensions/parent/ext-runtime-js.patch", "keep",
     "Version identity: runtime.getBrowserInfo reports Firefox and the Gecko version"),
    ("toolkit/components/utils/ClientEnvironment-sys-mjs.patch", "keep",
     "Version identity for remote settings targeting"),
    ("build/moz-build.patch", "keep", "Update host; rewritten to Lima's by prepare_source.py"),
    ("docshell/base/nsAboutRedirector-cpp.patch", "keep", "about:credits link; rewritten to Lima's by prepare_source.py"),
    ("browser/app/macbuild/Contents/Info-plist-in.patch", "keep", "macOS bundle localizations"),
    ("browser/installer/package-manifest-in.patch", "keep",
     "Leaves the crash reporter out, as today (crash reports need a server and a privacy decision)"),
    ("build/moz-configure/lto-pgo-configure.patch", "keep", "Thin LTO and profile-guided optimisation for the cross build"),
    ("build/pgo/*", "keep", "Profile-guided optimisation run"),
    ("testing/*", "keep", "Firefox's test harness with Zen's UI; the upkeep gates run xpcshell and mochitests"),
    ("browser/components/preferences/config/aiFeatures-mjs.patch", "keep",
     "Removes Firefox's AI settings; Lima has no generative AI"),
    ("browser/components/migration/*", "keep", "Importing from other browsers; prepare_source.py edits MigrationUtils"),
    ("services/sync/*", "keep", "Spaces sync engine behind Lima's 'Sync Spaces' setting"),
    ("browser/components/preferences/*", "keep", "Sync and Zen settings panes that src/zen and Lima's settings route rely on"),
    ("dom/base/Document-cpp.patch", "keep",
     "Zen's chrome stylesheet cache; a later trim can remove it with src/zen/mods"),
    # Compiled code. The owner dropped Boosts (2026-12-11). Boosts changes
    # ToColor/CalcColor to take a frame, so its colour pipeline and every
    # caller go together; what remains compiles against Firefox's signatures.
    ("layout/style/nsStyleSheetService-h.patch", "keep", "Zen Mods stylesheet refresh (src/zen/mods)"),
    ("dom/ipc/BrowserParent-cpp.patch", "keep", "Shortcuts a page may not take over (src/zen/kbs)"),
    ("layout/*", "drop", "owner: Boosts dropped: colour pipeline and its callers"),
    ("gfx/*", "drop", "owner: Boosts dropped: colour pipeline"),
    ("image/*", "drop", "owner: Boosts dropped: colours for SVG images"),
    ("servo/ports/geckolib/cbindgen-toml.patch", "drop", "owner: Boosts dropped: ToColor/CalcColor(frame) signatures"),
    ("servo/*", "keep", "-moz-pref media queries that Zen's CSS uses"),
    ("accessible/base/*", "drop", "owner: Boosts dropped: caller of ToColor(frame)"),
    ("dom/canvas/*", "drop", "owner: Boosts dropped: caller of ToColor(frame)"),
    ("dom/html/*", "drop", "owner: Boosts dropped: caller of ToColor(frame)"),
    ("editor/*", "drop", "owner: Boosts dropped: caller of ToColor(frame)"),
    ("widget/Scrollbar*", "drop", "owner: Boosts dropped: caller of CalcColor(frame)"),
    ("widget/Theme*", "drop", "owner: Boosts dropped: colours in native theme drawing"),
    ("docshell/base/BrowsingContext-h.patch", "drop", "owner: Boosts dropped: per-site data on the browsing context"),
    ("dom/chrome-webidl/BrowsingContext-webidl.patch", "drop", "owner: Boosts dropped: per-site data on the browsing context"),
    ("dom/ipc/*", "drop", "owner: Boosts dropped: stylesheet messages to content"),
    ("dom/events/SimpleGestureEvent-h.patch", "keep", "Swipe thresholds for Zen's Space swipes"),
    ("dom/webidl/SimpleGestureEvent-webidl.patch", "keep", "Swipe thresholds for Zen's Space swipes"),
    ("widget/SwipeTracker*", "keep", "Swipe thresholds for Zen's Space swipes"),
    ("widget/TouchEvents-h.patch", "keep", "Swipe thresholds for Zen's Space swipes"),
    ("dom/events/*", "keep", "Zen's keyboard shortcuts and page-shortcut override (a Lima setting)"),
    ("dom/xul/*", "keep", "Zen's keyboard shortcuts"),
    ("dom/media/*", "keep", "Media position state for Zen's media controls"),
    ("dom/chrome-webidl/MediaController-webidl.patch", "keep", "Media position state for Zen's media controls"),
    ("dom/base/nsFocusManager*", "keep", "Keeps the opener window active for Glance and popups"),
    ("dom/base/*", "drop", "owner: Boosts dropped: caller of ToColor(frame)"),
    ("widget/cocoa/*", "keep", "macOS window material, drag image and swipe settings for Zen's UI"),
    ("external-patches/firefox/*", "keep", "macOS window, popover and session fixes Zen carries ahead of Mozilla"),
    ("widget/nsIWidget-h.patch", "keep", "Alert window animation type"),
    ("xpfe/*", "keep", "Vertical tabs pref and alert window animation"),
    ("modules/libpref/*", "keep", "Zen's static prefs, read by compiled code"),
    ("toolkit/modules/moz-build.patch", "keep", "Builds Zen's toolkit modules"),
    # Front-end hooks into src/zen.
    ("browser/*", "keep", "Hook that Zen's UI (src/zen) relies on"),
    ("toolkit/*", "keep", "Hook that Zen's UI (src/zen) relies on"),
    ("devtools/*", "keep", "Shortcut strings that avoid clashing with Zen's keys"),
]

# Feature groups, in apply order: (name, label, patch patterns, Zen test
# folders or files under src/zen/tests). First matching group wins, so
# specific patterns sit above general ones. Unmatched kept patches fall to
# "frontend-hooks".
GROUPS = [
    ("identity", "Version identity, profile folder, vendor and branding hooks",
     ["toolkit/xre/*", "toolkit/profile/*", "toolkit/modules/AppConstants*", "toolkit/moz-configure.patch",
      "toolkit/mozapps/extensions/*", "toolkit/modules/UpdateUtils*", "toolkit/components/extensions/parent/ext-runtime*",
      "toolkit/components/utils/ClientEnvironment*", "build/moz-build.patch", "docshell/base/nsAboutRedirector*",
      "browser/app/macbuild/*", "external-patches/librewolf/*"],
     ["security", "about"]),
    ("build", "Build configuration: LTO, PGO and the package manifest",
     ["build/moz-configure/*", "build/pgo/*", "browser/installer/package-manifest*"], []),
    ("testing", "Test harness changes that make Zen's tests run",
     ["testing/*"], []),
    ("shortcuts", "Keyboard shortcuts and custom keys",
     ["dom/events/*", "dom/xul/*", "dom/ipc/BrowserParent*", "browser/components/customkeys/*", "toolkit/modules/ShortcutUtils*",
      "devtools/*", "external-patches/firefox/open_settings_shortcut.patch"],
     ["kbs"]),
    ("sessionstore", "Session store: restoring tabs, folders and Spaces",
     ["browser/components/sessionstore/*", "toolkit/modules/JSONFile*"], []),
    ("tabs", "Vertical tabs, pinned tabs, folders and tab drag and drop",
     ["browser/components/tabbrowser/*", "browser/themes/shared/tabbrowser/*", "toolkit/content/widgets/arrowscrollbox*",
      "toolkit/content/widgets/tabbox*", "browser/components/sidebar/*"],
     ["tabs", "pinned", "folders", "live-folders"]),
    ("urlbar", "Address bar and search hooks",
     ["browser/components/urlbar/*", "browser/themes/shared/urlbar*", "browser/components/search/*"],
     ["urlbar", "ub-actions"]),
    ("glance-split-compact", "Glance, split view, compact mode and popups",
     ["dom/base/nsFocusManager*", "browser/modules/BrowserDOMWindow*", "browser/modules/URILoadingHelper*",
      "toolkit/modules/PopupNotifications*", "toolkit/modules/SubDialog*", "toolkit/components/prompts/*"],
     ["glance", "split_view", "compact_mode", "little_window", "popover"]),
    ("spaces-containers", "Spaces, containers and window tracking",
     ["browser/components/contextualidentity/*", "toolkit/components/contextualidentity/*",
      "browser/modules/BrowserWindowTracker*", "browser/base/content/browser-profiles*"],
     ["spaces", "container_essentials", "space_routing", "window_sync"]),
    ("gestures", "Swipe and touch gestures for Space swipes",
     ["dom/events/SimpleGestureEvent*", "dom/webidl/SimpleGestureEvent*", "widget/SwipeTracker*",
      "widget/TouchEvents*", "browser/base/content/browser-gestureSupport*"], []),
    ("media", "Media controls, picture in picture and media permissions",
     ["dom/media/*", "dom/chrome-webidl/MediaController*", "toolkit/components/pictureinpicture/*",
      "toolkit/actors/PictureInPicture*", "toolkit/themes/shared/pictureinpicture/*",
      "browser/actors/EncryptedMedia*", "browser/actors/WebRTC*"],
     ["media"]),
    ("places", "Bookmarks and library",
     ["browser/components/places/*", "browser/themes/shared/places/*"], ["library"]),
    ("preferences-sync", "Settings panes, the Spaces sync engine and static prefs",
     ["browser/components/preferences/*", "services/sync/*", "modules/libpref/*"],
     ["settings", "device_sync"]),
    ("migration", "Importing from other browsers",
     ["browser/components/migration/*"], ["migration"]),
    ("platform-macos", "macOS window, widget, popover and fullscreen fixes",
     ["widget/*", "external-patches/firefox/*", "xpfe/*"], []),
    ("frontend-hooks", "Other hooks into Zen's UI (catch-all)",
     ["*"], ["ui", "about", "welcome"]),
]
GROUP_NAMES = [group[0] for group in GROUPS]


# Lima's packaged-browser checks (paths in hosfeldli/lima) that vouch for the
# groups Zen has no tests for.
LIMA_TESTS = {
    "build": ["browser/scripts/source_smoke.py"],
    "testing": ["browser/scripts/source_smoke.py"],
    "sessionstore": ["browser/tests/crash_recovery.py", "browser/tests/instant_restore.py"],
    "gestures": ["browser/tests/browser_features.py"],
    "platform-macos": ["browser/tests/native_mac.py", "browser/tests/mini_fullscreen.py"],
}


def group_of(relative, decision, reason):
    if decision == "drop":
        return "dropped"
    for name, _, patterns, _ in GROUPS:
        if any(fnmatchcase(relative, pattern) for pattern in patterns):
            return name
    return "frontend-hooks"


def tests_for(zen, folders):
    """Zen test files (as zen/tests/... in the fork) under the given folders or files."""
    root = Path(zen) / "src/zen/tests"
    found = []
    for folder in folders:
        target = root / folder
        files = [target] if target.is_file() else sorted(target.rglob("browser_*.js")) if target.is_dir() else []
        found += [f"zen/tests/{path.relative_to(root).as_posix()}" for path in files]
    return found


def kind(text):
    targets = re.findall(r"^\+\+\+ b/(\S+)", text, re.M)
    suffixes = {Path(t).suffix for t in targets}
    if suffixes & {".cpp", ".c", ".h"}:
        return "c++"
    if ".mm" in suffixes:
        return "objective-c++"
    if ".rs" in suffixes:
        return "rust"
    if suffixes & {".mjs", ".js", ".jsm"}:
        return "js"
    if ".css" in suffixes:
        return "css"
    return "other"


def changed_lines(text):
    lines = text.splitlines()
    added = sum(1 for line in lines if line.startswith("+") and not line.startswith("+++"))
    removed = sum(1 for line in lines if line.startswith("-") and not line.startswith("---"))
    return added, removed


def decide(relative):
    for pattern, decision, reason in RULES:
        if fnmatchcase(relative, pattern):
            return decision, reason
    return None


def build(zen):
    source = Path(zen) / "src"
    patches = sorted(source.rglob("*.patch"))
    if not patches:
        raise ValueError(f"no patch files under {source}")
    entries, undecided = [], []
    for patch in patches:
        relative = patch.relative_to(source).as_posix()
        decision = decide(relative)
        if decision is None:
            undecided.append(relative)
            continue
        text = patch.read_text(errors="replace")
        added, removed = changed_lines(text)
        entries.append({"patch": relative, "decision": decision[0], "reason": decision[1],
                        "group": group_of(relative, *decision), "kind": kind(text), "added": added, "removed": removed})
    if undecided:
        raise ValueError("no trim rule for: " + ", ".join(undecided))
    # Kept patches group by group, then dropped ones in path order.
    entries.sort(key=lambda entry: (entry["group"] == "dropped",
                                    GROUP_NAMES.index(entry["group"]) if entry["group"] != "dropped" else 0,
                                    entry["patch"]))
    kept = [entry for entry in entries if entry["decision"] == "keep"]
    groups = []
    for name, label, _, folders in GROUPS:
        count = sum(1 for entry in kept if entry["group"] == name)
        if count:
            group = {"name": name, "label": label, "patches": count, "intentTests": tests_for(zen, folders)}
            if name in LIMA_TESTS:
                group["limaTests"] = LIMA_TESTS[name]
            groups.append(group)
    return {
        "comment": "Generated by browser/scripts/engine/zen_trim.py. The fork import applies the kept patches as one commit each, in this order: group by group (see groups), then the dropped patches (group dropped). Boosts is dropped (owner, 2026-12-11).",
        "summary": {"patches": len(entries), "kept": len(kept), "dropped": len(entries) - len(kept),
                    "keptChangedLines": sum(entry["added"] + entry["removed"] for entry in kept),
                    "groups": {group["name"]: group["patches"] for group in groups}},
        "groups": groups,
        "patches": entries,
    }


def render(manifest):
    return json.dumps(manifest, indent=2) + "\n"


def main(argv):
    if len(argv) != 3 or argv[1] not in ("write", "check"):
        sys.exit(__doc__)
    try:
        manifest = build(argv[2])
    except ValueError as error:
        sys.exit(f"error: {error}")
    if argv[1] == "write":
        MANIFEST.write_text(render(manifest))
        print(f"{MANIFEST.relative_to(ROOT)}: {manifest['summary']}")
    elif not MANIFEST.exists() or MANIFEST.read_text() != render(manifest):
        sys.exit("error: browser/source/zen-trim.json is stale; run zen_trim.py write")
    else:
        print(f"Zen trim manifest is current: {manifest['summary']}")


if __name__ == "__main__":
    main(sys.argv)
