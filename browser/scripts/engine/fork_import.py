#!/usr/bin/env python3
"""Import Zen's kept patches and sources into lima-gecko, one commit each.

Reproduces what Zen's build tool (surfer) does before ./mach build, as plain
commits on a Firefox release tag, so the fork builds with ./mach alone:

  1. Zen's prefs (prefs/*.yaml through Zen's ffprefs tool: zen.js,
     zen-static-prefs.inc and the firefox.js include), release brand
  2. Zen's Remote Settings dumps (configs/dumps)
  3. Zen's en-US strings (locales/en-US/browser)
  4. Zen's own sources: every non-patch file under src/ (zen/ and the files
     beside Firefox's), except those of features Lima dropped (Boosts)
  5. the kept patches from browser/source/zen-trim.json, in its order, with
     git apply --ignore-space-change --ignore-whitespace like surfer
  6. Lima's fixups (browser/source/zen-fixups/*.patch, in name order): edits
     to Zen's sources that a dropped feature needs, such as removing Boosts'
     references; each file's header lines before "diff --git" are its commit
     subject ("Subject: ...") and trailers ("Intent-Test: ...")
  7. Lima's branding, identity and compiled bootstrap (fork_lima.py)
  8. the build configuration (mozconfig derived from Zen's, the Firefox tag)

Zen commits carry Zen-Patch: or Zen-Source:, Zen-Group: and Zen-Commit:
trailers; Lima's commits carry Intent-Test: (intent_check.py). Zen's own branding isn't imported: the engine
uses Lima's (browser/branding/lima, rendered by fork_lima.py on a Mac).

Works on a sparse, blobless clone (no full Firefox checkout needed):

  fork_import.py <gecko-git-dir> <zen-checkout> <base-commit> <firefox-tag>

The gecko directory must be a git repository that has <base-commit> (a
depth-1 --filter=blob:none fetch is enough). It checks out lima/release at
the base with only the files the import touches, then commits. Push with
  git push origin lima/release
"""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

import fork_lima

ROOT = Path(__file__).resolve().parents[3]
MANIFEST = ROOT / "browser/source/zen-trim.json"
LOCK = ROOT / "browser/lima.lock.json"
FIXUPS = ROOT / "browser/source/zen-fixups"
SKIP = {".hgignore", "external-patches/manifest.json"}
# Sources of features Lima dropped (owner: Boosts dropped, 2026-12-11); their
# references elsewhere go in browser/source/zen-fixups.
DROPPED_SOURCES = ("zen/boosts/", "zen/tests/boosts/", "zen/library/sections/ZenLibraryBoostsSection.mjs",
                   "zen/tests/share/browser_share_boost_document.js", "zen/tests/share/browser_share_boost_receive.js")
SKIP_NAMES = {".gitkeep", "README.md"}
APPLY = ["git", "apply", "--ignore-space-change", "--ignore-whitespace"]

MOZCONFIG = """\
# Lima engine: Firefox plus Zen's kept patches and Lima's commits, built for
# Apple silicon. Derived from Zen's configs/common/mozconfig and
# configs/macos/mozconfig; cross-compiles on Linux (engine.yml) or builds on
# a Mac. No API keys: Lima adds its Safe Browsing key to lima.cfg at assembly,
# and macOS Core Location needs none.

ac_add_options --enable-application=browser
ac_add_options --target=aarch64-apple-darwin
ac_add_options --enable-bootstrap=-sccache

ac_add_options --with-app-name=lima
ac_add_options --with-app-basename=Lima
export MOZ_APP_BASENAME=Lima
export MOZ_APP_REMOTINGNAME=lima
# browser/moz.configure implies Mozilla; the environment wins over imply_option.
export MOZ_APP_VENDOR=Lima
ac_add_options --with-branding=browser/branding/lima
ac_add_options --with-l10n-base="${topsrcdir}/browser/locales"
ac_add_options --with-distribution-id=dev.lima
ac_add_options --enable-update-channel=release
ac_add_options --disable-updater
export MOZ_SOURCE_REPO=https://github.com/hosfeldli/lima-gecko
export MOZ_INCLUDE_SOURCE_INFO=1

# Zen's version patches report this as the Firefox version (add-on compatibility).
export ZEN_FIREFOX_VERSION="$(tail -1 "${topsrcdir}/config/milestone.txt")"

ac_add_options --enable-optimize
ac_add_options --enable-release
ac_add_options --disable-debug
ac_add_options --disable-debug-symbols
ac_add_options --disable-debug-js-modules
ac_add_options --disable-tests
ac_add_options --disable-rust-tests
ac_add_options --enable-rust-simd
ac_add_options --disable-crashreporter
ac_add_options --disable-dmd
ac_add_options --enable-eme=widevine
export MOZILLA_OFFICIAL=1
mk_add_options MOZILLA_OFFICIAL=1

if test -z "$LIMA_DISABLE_LTO"; then
  export MOZ_LTO=cross,thin
  ac_add_options --enable-lto=cross,thin
fi
export CFLAGS="$CFLAGS -mcpu=apple-m1"
export CXXFLAGS="$CXXFLAGS -mcpu=apple-m1"

# WebDriver only in the test twin (LIMA_WEBDRIVER=1), which never ships.
if test -z "$LIMA_WEBDRIVER"; then
  ac_add_options --disable-geckodriver
  ac_add_options --disable-webdriver
fi

# Linux cross build: cctools and DMG tools from
#   ./mach artifact toolchain --from-build linux64-cctools-port linux64-libdmg linux64-hfsplus
if test -d "$HOME/mac-cross"; then
  LIMA_MAC_CROSS="$HOME/mac-cross"
  mk_add_options "export PATH=$LIMA_MAC_CROSS/cctools/bin:$PATH"
  mk_add_options "export LD_LIBRARY_PATH=$HOME/.mozbuild/clang/lib:$LD_LIBRARY_PATH"
  export MKFSHFS=$LIMA_MAC_CROSS/hfsplus/newfs_hfs
  export DMG_TOOL=$LIMA_MAC_CROSS/dmg/dmg
  export HFS_TOOL=$LIMA_MAC_CROSS/dmg/hfsplus
  export MOZ_LD64_KNOWN_GOOD=1
  ac_add_options --enable-linker=ld64
fi

ac_add_options --with-unsigned-addon-scopes=app,system
mk_add_options MOZ_DATA_REPORTING=
mk_add_options MOZ_SERVICES_HEALTHREPORT=
mk_add_options MOZ_TELEMETRY_REPORTING=
ac_add_options MOZ_DATA_REPORTING=
ac_add_options MOZ_TELEMETRY_REPORTING=
"""


def run(cmd, cwd, **kw):
    return subprocess.run(cmd, cwd=cwd, check=True, text=True, **kw)


def targets(text):
    found = set(re.findall(r"^\+\+\+ b/(\S+)", text, re.M)) | set(re.findall(r"^--- a/(\S+)", text, re.M))
    return found - {"/dev/null"}


def sources(zen):
    """Non-patch files under src/, as paths relative to src/."""
    src = Path(zen) / "src"
    out = []
    for path in sorted(src.rglob("*")):
        relative = path.relative_to(src).as_posix()
        if (path.is_file() and not path.name.endswith(".patch") and relative not in SKIP
                and path.name not in SKIP_NAMES and not relative.startswith(DROPPED_SOURCES)):
            out.append(relative)
    return out


class Fork:
    def __init__(self, gecko, zen_commit):
        self.gecko = Path(gecko)
        self.zen_commit = zen_commit
        self.count = 0

    def commit(self, subject, trailers, body="", zen=True):
        run(["git", "add", "-A", "--sparse"], self.gecko)
        if not subprocess.run(["git", "diff", "--cached", "--quiet"], cwd=self.gecko).returncode:
            print(f"    (nothing to commit for {subject})")
            return
        lines = "\n".join(f"{key}: {value}" for key, value in trailers)
        if zen:
            lines += f"\nZen-Commit: zen-browser/desktop@{self.zen_commit}"
        message = subject + "\n\n" + (body + "\n\n" if body else "") + lines
        run(["git", "commit", "-q", "--no-verify", "-F", "-"], self.gecko, input=message)
        self.count += 1

    def copy(self, zen, files):
        for relative in files:
            target = self.gecko / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(Path(zen) / "src" / relative, target)


def main(argv):
    if len(argv) != 5:
        sys.exit(__doc__)
    gecko, zen, base, tag = Path(argv[1]).resolve(), Path(argv[2]).resolve(), argv[3], argv[4]
    manifest = json.loads(MANIFEST.read_text())
    zen_commit = json.loads(LOCK.read_text())["engine"]["zenBase"]["commit"]
    kept = [entry for entry in manifest["patches"] if entry["decision"] == "keep"]
    files = sources(zen)

    # Only what the import reads or rewrites is checked out.
    paths = {"browser/app/profile/firefox.js", "browser/locales/en-US/browser/branding/brandings.ftl"}
    for entry in kept:
        paths |= targets((zen / "src" / entry["patch"]).read_text(errors="replace"))
    paths |= {f"services/settings/dumps/main/{p.name}" for p in (zen / "configs/dumps").glob("*.json")}
    paths |= set(files)
    run(["git", "sparse-checkout", "init", "--no-cone"], gecko)
    run(["git", "sparse-checkout", "set", "--no-cone", "--stdin"], gecko, input="\n".join("/" + p for p in sorted(paths)) + "\n")
    run(["git", "checkout", "-q", "-B", "lima/release", base], gecko)
    fork = Fork(gecko, zen_commit)

    # Zen's scripts write to <zen>/engine (and ffprefs to ../engine from its root).
    links = [zen / "engine", zen.parent / "engine"]
    for link in links:
        if link.is_symlink():
            link.unlink()
        if not link.exists():
            link.symlink_to(gecko)
    try:
        print("==> Zen prefs")
        (zen / ".surfer").mkdir(exist_ok=True)
        (zen / ".surfer/dynamicConfig.brand.json").write_text('{"brand":"release"}')
        run(["cargo", "run", "-q", "--release", "--bin", "ffprefs", "--", str(zen)], zen / "tools/ffprefs")
        fork.commit("Zen: generated prefs (release brand)",
                    [("Zen-Source", "prefs"), ("Zen-Group", "preferences-sync")],
                    "prefs/*.yaml through tools/ffprefs: browser/app/profile/zen.js,\nmodules/libpref/init/zen-static-prefs.inc and firefox.js's include.")
        print("==> Zen Remote Settings dumps")
        run([sys.executable, "scripts/update_service_dumps.py"], zen)
        fork.commit("Zen: Remote Settings dumps", [("Zen-Source", "configs/dumps"), ("Zen-Group", "preferences-sync")])
        print("==> Zen en-US strings")
        run([sys.executable, "scripts/copy_language_pack.py", "en-US"], zen)
        fork.commit("Zen: en-US strings", [("Zen-Source", "locales/en-US"), ("Zen-Group", "frontend-hooks")])
    finally:
        for link in links:
            if link.is_symlink():
                link.unlink()

    print("==> Zen sources")
    fork.copy(zen, files)
    fork.commit("Zen: own sources (zen/ and new files beside Firefox's)",
                [("Zen-Source", "src"), ("Zen-Group", "frontend-hooks")],
                "Every non-patch file under Zen's src/ except Boosts' (dropped by the owner).")

    failed = []

    def apply(entry):
        patch = zen / "src" / entry["patch"]
        result = subprocess.run(APPLY + [str(patch)], cwd=gecko, capture_output=True, text=True)
        if result.returncode:
            failed.append((entry["patch"], result.stderr.strip()))
            print(f"    FAILED {entry['patch']}: {result.stderr.strip()[:300]}")
            return
        fork.commit(f"Zen: {entry['patch']}", [("Zen-Patch", entry["patch"]), ("Zen-Group", entry["group"])],
                    entry.get("reason", ""))

    print("==> Kept patches")
    for entry in kept:
        apply(entry)

    print("==> Lima fixups")
    for fixup in sorted(FIXUPS.glob("*.patch")):
        header = fixup.read_text().split("diff --git", 1)[0]
        fields = re.findall(r"^([A-Za-z-]+):\s*(.+?)\s*$", header, re.M)
        subject = next((value for key, value in fields if key == "Subject"), f"Lima: {fixup.stem}")
        trailers = [(key, value) for key, value in fields if key != "Subject"]
        if not any(key == "Intent-Test" for key, _ in trailers):
            sys.exit(f"error: {fixup.name} has no Intent-Test header")
        result = subprocess.run(["git", "apply", str(fixup)], cwd=gecko, capture_output=True, text=True)
        if result.returncode:
            failed.append((fixup.name, result.stderr.strip()))
            print(f"    FAILED {fixup.name}: {result.stderr.strip()[:300]}")
            continue
        fork.commit(subject, trailers, zen=False)

    if failed:
        sys.exit("error: patches that didn't apply:\n  " + "\n  ".join(p for p, _ in failed))

    print("==> Lima branding, identity and bootstrap")
    fork_lima.apply(gecko, lambda subject, trailers, body: fork.commit(subject, trailers, body, zen=False))

    print("==> Build configuration")
    mozconfig = gecko / "browser/config/mozconfigs/lima/macosx-aarch64-cross"
    mozconfig.parent.mkdir(parents=True, exist_ok=True)
    mozconfig.write_text(MOZCONFIG)
    (gecko / "browser/lima").mkdir(parents=True, exist_ok=True)
    (gecko / "browser/lima/firefox-tag").write_text(tag + "\n")
    fork.commit("Lima: build configuration and Firefox tag",
                [("Zen-Source", "configs/common/mozconfig"), ("Zen-Group", "build")],
                "mozconfig derived from Zen's (no API keys, WebDriver only in the twin,\nLima's branding), and browser/lima/firefox-tag.")

    print(f"{fork.count} commits on lima/release; {len(failed)} patches failed")
    if failed:
        sys.exit("error: patches that didn't apply:\n  " + "\n  ".join(p for p, _ in failed))


if __name__ == "__main__":
    main(sys.argv)
