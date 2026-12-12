#!/usr/bin/env python3
"""Lima's own commits in lima-gecko: branding, identity and the bootstrap.

fork_import.py calls this after Zen's import and Lima's fixups. It does in
the fork what prepare_source.py did to a Zen checkout, as three commits that
each name an intent test:

  1. browser/branding/lima: Firefox's unofficial branding with Lima's name
     and icons (PNGs, firefox.icns, document.icns and Assets.car rendered
     here with sips, iconutil and actool, so Linux builds need none of them)
  2. identity: vendor Lima, profile "Lima Browser", distribution dev.lima
     (bundle dev.lima.browser), app name lima, update host and links, Zen's
     share and mods servers off, Zen's strings say Lima, Zen's welcome and
     update prompts and Firefox's startup migration off
  3. the compiled bootstrap (browser/lima): BrowserGlue starts Lima by
     running Contents/Resources/lima.cfg, which hosfeldli/lima's repack.sh
     writes at assembly; the engine itself carries no Lima preferences

Gecko's application ID stays Firefox's, so add-ons and Firefox's own
compatibility checks see Firefox. Runs on a Mac (the icons).

  fork_lima.py <gecko-git-dir>     apply to a checked-out lima-gecko tree
"""
import hashlib
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[3]
BROWSER = ROOT / "browser"
ICON_SVG = BROWSER / "branding/lima-app-icon.svg"
ICON_COMPOSER = BROWSER / "branding/Lima.icon"
LIMA_REPO = "https://github.com/hosfeldli/lima"
LIMA_SITE = "https://lima.liamhosfeld.com"
INTENT = "browser/lima/tests/browser/browser_lima_identity.js"
ZEN_WORD = re.compile(r"\bZen\b")
WORDMARK = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 260 56">'
            '<text x="0" y="46" fill="context-fill #fff" font-family="-apple-system, system-ui, sans-serif" '
            'font-size="50" font-weight="700">Lima</text></svg>\n')
WINDOWS_ONLY = ("msix", "stubinstaller", "branding.nsi", "wizHeader.bmp", "wizHeaderRTL.bmp", "wizWatermark.bmp",
                "firefox.VisualElementsManifest.xml", "private_browsing.VisualElementsManifest.xml",
                "PrivateBrowsing_150.png", "PrivateBrowsing_70.png", "VisualElements_150.png", "VisualElements_70.png")
# The paths this step reads or writes, beyond what the import checked out.
PATHS = ["browser/branding/unofficial/", "browser/moz.build", "browser/moz.configure", "browser/components/BrowserGlue.sys.mjs",
         "browser/components/migration/MigrationUtils.sys.mjs", "browser/app/profile/firefox.js",
         "browser/app/profile/zen.js", "toolkit/moz.configure", "build/moz.build",
         "docshell/base/nsAboutRedirector.cpp", "zen/", "browser/locales/en-US/browser/",
         "browser/components/preferences/zen-settings.js", "browser/lima/", "browser/branding/lima/",
         "browser/config/mozconfigs/lima/"]

# (path in the fork, [(old, new)]): each anchor must exist once, so a Zen
# bump that moves one fails here instead of shipping Zen's value.
IDENTITY_EDITS = [
    # A project flag that only takes implied values: Firefox implies Mozilla.
    ("browser/moz.configure", [('imply_option("MOZ_APP_VENDOR", "Mozilla")', 'imply_option("MOZ_APP_VENDOR", "Lima")')]),
    ("toolkit/moz.configure", [
        ('    default="zen",\n', '    default="Lima Browser",\n'),
        ('    default="app.zen-browser",', '    default="dev.lima",'),
        ('        return "zen"', '        return "lima"'),
    ]),
    ("build/moz.build", [('"updates.zen-browser.app"', '"lima.liamhosfeld.com"')]),
    ("docshell/base/nsAboutRedirector.cpp", [('"https://zen-browser.app/about/"', f'"{LIMA_REPO}"')]),
    ("zen/about/zen-about.inc.xhtml", [
        ('href="https://github.com/zen-browser/desktop"/>', f'href="{LIMA_REPO}"/>'),
        ('          <html:a id="zen-about-donate" href="https://www.zen-browser.app/donate" data-l10n-id="zen-about-donate"/>\n', ""),
        ('href="https://github.com/zen-browser/desktop/issues"', f'href="{LIMA_REPO}/issues"'),
        ('          <html:a href="https://www.zen-browser.app/privacy-policy/" data-l10n-id="zen-about-privacy"/>\n', ""),
    ]),
    ("zen/settings/sidebar.inc.xhtml", [
        ('        <html:button class="zen-settings-category" data-action="open-donate">\n'
         '          <html:img src="chrome://browser/skin/zen-icons/heart.svg" alt=""/>\n'
         '          <html:span data-l10n-id="zen-settings-window-link-donate"/>\n'
         '        </html:button>\n', ""),
    ]),
    ("zen/settings/ZenSettingsWindow.mjs", [('const kDonateURL = "https://www.zen-browser.app/donate";',
                                             f'const kDonateURL = "{LIMA_SITE}";')]),
    ("zen/library/ZenLibrary.mjs", [
        ('      {\n        image: "chrome://browser/skin/zen-icons/heart-circle-fill.svg",\n'
         '        l10nId: "library-footer-donate-button",\n        command: () => {\n'
         '          window.openTrustedLinkIn("https://www.zen-browser.app/donate", "tab");\n'
         '          ZenLibrary.animateProgress(0);\n        },\n      },\n', ""),
    ]),
    ("zen/common/modules/ZenUpdates.mjs", [('"https://www.zen-browser.app/donate"', f'"{LIMA_SITE}"')]),
    ("browser/components/preferences/zen-settings.js", [
        ('"Export Zen Mods"', '"Export Lima Mods"'),
        ('fp.defaultString = "zen-mods-export";', 'fp.defaultString = "lima-mods-export";'),
    ]),
    # Zen's share server would receive Lima users' tabs; Lima has none. Zen's
    # mods page injection matches a reserved address that never resolves, as the repack does: an
    # empty pattern crashes every process at startup (found in Phase 4).
    ("browser/app/profile/zen.js", [
        ('pref("zen.share.base-url", "https://share.zen-browser.app");', 'pref("zen.share.base-url", "");'),
        ('pref("zen.injections.match-urls", "https://zen-browser.app/*", locked);',
         'pref("zen.injections.match-urls", "https://zen-injections.invalid/*", locked);'),
    ]),
]

MIGRATION_START = "  startupMigration(aProfileStartup, aMigratorKey, aProfileToMigrate) {\n"
LIMA_MIGRATION_START = MIGRATION_START + (
    "    // Lima offers browser import from its own walkthrough.\n"
    "    if (!aMigratorKey && !aProfileToMigrate) {\n"
    "      return;\n"
    "    }\n"
)

BOOTSTRAP = """\
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Lima's compiled bootstrap. BrowserGlue calls startLima() at
// final-ui-startup; it runs Contents/Resources/lima.cfg, which Lima's
// assembly (hosfeldli/lima, browser/scripts/repack.sh) writes beside the
// engine, with autoconfig's functions. The engine is the same for every Lima
// release; there is no autoconfig, so a profile can't point it elsewhere.

let started = false;

function set(branch, name, value) {
  switch (typeof value) {
    case "boolean":
      branch.setBoolPref(name, value);
      break;
    case "number":
      branch.setIntPref(name, value);
      break;
    default:
      branch.setStringPref(name, String(value));
  }
}

function get(name) {
  const prefs = Services.prefs;
  switch (prefs.getPrefType(name)) {
    case prefs.PREF_BOOL:
      return prefs.getBoolPref(name);
    case prefs.PREF_INT:
      return prefs.getIntPref(name);
    case prefs.PREF_STRING:
      return prefs.getStringPref(name);
  }
  return undefined;
}

export function startLima() {
  if (started) {
    return;
  }
  started = true;
  const file = Services.dirsvc.get("GreD", Ci.nsIFile);
  file.append("lima.cfg");
  if (!file.exists()) {
    console.error("Lima: no lima.cfg beside the engine; Lima isn't assembled");
    return;
  }
  const prefs = Services.prefs;
  const defaults = prefs.getDefaultBranch("");
  const sandbox = Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), {
    sandboxName: "lima.cfg",
    wantComponents: true,
  });
  Object.assign(sandbox, {
    Services,
    ChromeUtils,
    Cc,
    Ci,
    Cu,
    Cr,
    defaultPref: (name, value) => set(defaults, name, value),
    pref: (name, value) => set(prefs, name, value),
    lockPref: (name, value) => {
      if (prefs.prefIsLocked(name)) {
        prefs.unlockPref(name);
      }
      set(defaults, name, value);
      prefs.lockPref(name);
    },
    unlockPref: name => prefs.unlockPref(name),
    clearPref: name => prefs.clearUserPref(name),
    getPref: get,
    getenv: name => Services.env.get(name),
    displayError: (where, message) => console.error(`lima.cfg ${where}: ${message}`),
  });
  Cu.evalInSandbox(Cu.readUTF8File(file), sandbox, "latest", "resource://gre/lima.cfg", 1);
}
"""

INTENT_TEST = """\
/* Any copyright is dedicated to the Public Domain.
 * https://creativecommons.org/publicdomain/zero/1.0/ */

// Lima's identity and bootstrap: the engine names itself Lima, keeps
// Firefox's application ID, and BrowserGlue ran lima.cfg when assembled.

add_task(async function test_identity() {
  is(AppConstants.MOZ_APP_NAME, "lima", "app name");
  is(AppConstants.MOZ_APP_BASENAME, "Lima", "app base name");
  is(Services.appinfo.ID, "{ec8030f7-c20a-464f-9b0e-13a3a9e97384}", "Firefox's application ID");
  const bundle = Services.strings.createBundle("chrome://branding/locale/brand.properties");
  is(bundle.GetStringFromName("brandShortName"), "Lima", "brand name");
});

add_task(async function test_bootstrap() {
  const { startLima } = ChromeUtils.importESModule("resource:///modules/LimaSourceBootstrap.sys.mjs");
  is(typeof startLima, "function", "the bootstrap is compiled in");
  const cfg = Services.dirsvc.get("GreD", Ci.nsIFile);
  cfg.append("lima.cfg");
  if (cfg.exists()) {
    ok(Services.prefs.prefIsLocked("zen.welcome-screen.seen"), "lima.cfg ran at startup");
  }
});
"""


def run(cmd, cwd=None, **kw):
    return subprocess.run(cmd, cwd=cwd, check=True, text=True, **kw)


def substitute(gecko, relative, pairs):
    path = gecko / relative
    text = path.read_text()
    for old, new in pairs:
        if text.count(old) != 1:
            raise ValueError(f"{relative}: expected one source anchor {old!r}")
        text = text.replace(old, new, 1)
    path.write_text(text)


def rebrand_text(text):
    """Name Lima, not Zen, in every non-comment line of a Fluent file."""
    lines = text.splitlines(keepends=True)
    for index, line in enumerate(lines):
        if not line.lstrip().startswith("#"):
            line = line.replace("Zen Browser", "Lima").replace("Zen OSS Team", "Lima")
            lines[index] = ZEN_WORD.sub("Lima", line)
    return "".join(lines)


def png(target, width):
    run(["sips", "-s", "format", "png", "-z", str(width), str(width), str(ICON_SVG), "--out", str(target)],
        stdout=subprocess.DEVNULL)


def icns(target):
    with tempfile.TemporaryDirectory() as temp:
        iconset = Path(temp) / "lima.iconset"
        iconset.mkdir()
        for size in (16, 32, 128, 256, 512):
            png(iconset / f"icon_{size}x{size}.png", size)
            png(iconset / f"icon_{size}x{size}@2x.png", size * 2)
        run(["iconutil", "-c", "icns", str(iconset), "-o", str(target)])


def icon_hash():
    """SHA-256 of Lima.icon's files (names and contents), the input to Assets.car."""
    digest = hashlib.sha256()
    for path in sorted(p for p in ICON_COMPOSER.rglob("*") if p.is_file()):
        digest.update(path.relative_to(ICON_COMPOSER).as_posix().encode() + b"\0" + path.read_bytes() + b"\0")
    return digest.hexdigest()


def published(gecko, relative):
    """A file's bytes on the fork's published lima/release, or None."""
    result = subprocess.run(["git", "cat-file", "blob", f"origin/lima/release:{relative}"], cwd=gecko, capture_output=True)
    return result.stdout if result.returncode == 0 else None


def assets_car(gecko, target):
    """Lima.icon compiled for macOS 26, named AppIcon as Firefox's Info.plist
    expects. actool's output isn't byte-stable, so the published Assets.car is
    kept while Lima.icon's hash (Assets.car.sha256 beside it) is unchanged."""
    relative = target.relative_to(gecko).as_posix()
    source = icon_hash()
    stamp = target.with_name("Assets.car.sha256")
    previous = published(gecko, relative)
    if previous and (published(gecko, relative + ".sha256") or b"").decode().strip() == source:
        target.write_bytes(previous)
        stamp.write_text(source + "\n")
        return
    stamp.write_text(source + "\n")
    with tempfile.TemporaryDirectory() as temp:
        icon = Path(temp) / "AppIcon.icon"
        shutil.copytree(ICON_COMPOSER, icon)
        out = Path(temp) / "out"
        out.mkdir()
        actool = run(["xcrun", "--find", "actool"], capture_output=True).stdout.strip()
        run([actool, str(icon), "--compile", str(out), "--platform", "macosx", "--minimum-deployment-target", "14.0",
             "--app-icon", "AppIcon", "--output-partial-info-plist", str(out / "partial.plist")],
            stdout=subprocess.DEVNULL)
        shutil.copy2(out / "Assets.car", target)


def branding(gecko):
    source, target = gecko / "browser/branding/unofficial", gecko / "browser/branding/lima"
    if target.exists():
        shutil.rmtree(target)
    shutil.copytree(source, target)
    for name in WINDOWS_ONLY:
        path = target / name
        shutil.rmtree(path) if path.is_dir() else path.unlink(missing_ok=True)
    (target / "configure.sh").write_text(
        "# This Source Code Form is subject to the terms of the Mozilla Public\n"
        "# License, v. 2.0. If a copy of the MPL was not distributed with this\n"
        "# file, You can obtain one at http://mozilla.org/MPL/2.0/.\n\n"
        "MOZ_APP_DISPLAYNAME=Lima\nMOZ_MACBUNDLE_ID=browser\n")
    (target / "locales/en-US/brand.ftl").write_text(
        "# This Source Code Form is subject to the terms of the Mozilla Public\n"
        "# License, v. 2.0. If a copy of the MPL was not distributed with this\n"
        "# file, You can obtain one at http://mozilla.org/MPL/2.0/.\n\n"
        "-brand-shorter-name = Lima\n-brand-short-name = Lima\n-brand-shortcut-name = Lima\n"
        "-brand-full-name = Lima\n-brand-product-name = Lima\n-vendor-short-name = Lima\n"
        'trademarkInfo = { " " }\n')
    properties = target / "locales/en-US/brand.properties"
    properties.write_text(re.sub(r"^(brand(?:Shorter|Short|Full|Product)Name|vendorShortName)=.*$",
                                 lambda m: f"{m.group(1)}=Lima", properties.read_text(), flags=re.M))
    prefs = target / "pref/firefox-branding.js"
    prefs.write_text(prefs.read_text().replace("https://nightly.mozilla.org", LIMA_SITE))
    for size in (16, 22, 24, 32, 48, 64, 128, 256):
        if (target / f"default{size}.png").exists():
            png(target / f"default{size}.png", size)
    content = target / "content"
    for name in ("about-logo", "about-logo-private"):
        (content / f"{name}.svg").write_text(ICON_SVG.read_text()) if (content / f"{name}.svg").exists() else None
        png(content / f"{name}.png", 192)
        png(content / f"{name}@2x.png", 384)
    png(content / "about.png", 192)
    for name in ("about-wordmark.svg", "firefox-wordmark.svg"):
        (content / name).write_text(WORDMARK)
    for name in ("firefox.icns", "document.icns", "disk.icns"):
        icns(target / name)
    assets_car(gecko, target / "Assets.car")


def identity(gecko):
    for relative, pairs in IDENTITY_EDITS:
        substitute(gecko, relative, pairs)
    files = sorted({*gecko.glob("browser/locales/en-US/browser/**/zen*.ftl"), *gecko.glob("zen/**/*.ftl")})
    for path in files:
        text = path.read_text()
        if (changed := rebrand_text(text)) != text:
            path.write_text(changed)
    migration = gecko / "browser/components/migration/MigrationUtils.sys.mjs"
    text = migration.read_text()
    if text.count(MIGRATION_START) != 1:
        raise ValueError("MigrationUtils: startupMigration anchor moved")
    migration.write_text(text.replace(MIGRATION_START, LIMA_MIGRATION_START, 1))
    startup = gecko / "zen/common/modules/ZenStartup.mjs"
    text = startup.read_text()
    begin = text.index("  #checkForWelcomePage() {")
    end = text.index("  /**", begin)
    text = text[:begin] + "  #checkForWelcomePage() {\n    // Lima manages onboarding and updates.\n  }\n\n" + text[end:]
    old_import = ('import checkForZenUpdates, {\n  createWindowUpdateAnimation,\n  playWindowSweepAnimation,\n'
                  '} from "chrome://browser/content/ZenUpdates.mjs";')
    if text.count(old_import) != 1:
        raise ValueError("ZenStartup: ZenUpdates import moved")
    startup.write_text(text.replace(old_import,
                                    'import { playWindowSweepAnimation } from "chrome://browser/content/ZenUpdates.mjs";'))


def bootstrap(gecko):
    lima = gecko / "browser/lima"
    (lima / "tests/browser").mkdir(parents=True, exist_ok=True)
    (lima / "LimaSourceBootstrap.sys.mjs").write_text(BOOTSTRAP)
    (lima / "moz.build").write_text(
        "# This Source Code Form is subject to the terms of the Mozilla Public\n"
        "# License, v. 2.0. If a copy of the MPL was not distributed with this\n"
        "# file, You can obtain one at http://mozilla.org/MPL/2.0/.\n\n"
        'EXTRA_JS_MODULES += ["LimaSourceBootstrap.sys.mjs"]\n\n'
        'BROWSER_CHROME_MANIFESTS += ["tests/browser/browser.toml"]\n')
    (lima / "tests/browser/browser.toml").write_text('[DEFAULT]\n\n["browser_lima_identity.js"]\n')
    (gecko / INTENT).write_text(INTENT_TEST)
    substitute(gecko, "browser/moz.build", [('    "branding",\n]\n', '    "branding",\n    "lima",\n]\n')])
    substitute(gecko, "browser/components/BrowserGlue.sys.mjs", [(
        '      case "final-ui-startup":\n        this._beforeUIStartup();\n',
        '      case "final-ui-startup":\n'
        '        ChromeUtils.importESModule("resource:///modules/LimaSourceBootstrap.sys.mjs").startLima();\n'
        '        this._beforeUIStartup();\n')])
    # Defaults read before BrowserGlue (Gecko's command-line handler and the
    # first window's startup page); lima.cfg locks them again later.
    defaults = gecko / "browser/app/profile/firefox.js"
    early = (BROWSER / "source/early-prefs.js").read_text()
    with defaults.open("a") as handle:
        handle.write("\n// Lima early startup defaults\n" + early)


STEPS = [
    ("Lima: branding (browser/branding/lima)", branding,
     "Firefox's unofficial branding with Lima's name and icons; the icons are\n"
     "rendered on a Mac (fork_lima.py) so Linux builds need no Apple tools."),
    ("Lima: identity (vendor, profile, bundle ID, links, Zen's strings)", identity,
     "What prepare_source.py did to a Zen checkout: vendor Lima, profile folder\n"
     "\"Lima Browser\", distribution dev.lima, app name lima, Lima's update host and\n"
     "links, Zen's share and mods servers off, Zen's welcome and update prompts\n"
     "and Firefox's startup migration off, and Zen's strings name Lima."),
    ("Lima: compiled bootstrap that runs lima.cfg", bootstrap,
     "BrowserGlue runs Contents/Resources/lima.cfg (written at assembly) with\n"
     "autoconfig's functions, plus the few defaults read before BrowserGlue."),
]


def apply(gecko, commit):
    """Run each step, then commit it with commit(subject, trailers, body)."""
    run(["git", "sparse-checkout", "add", *("/" + p for p in PATHS)], gecko)
    for subject, step, body in STEPS:
        step(gecko)
        commit(subject, [("Intent-Test", INTENT)], body)


def main(argv):
    if len(argv) != 2:
        sys.exit(__doc__)
    gecko = Path(argv[1]).resolve()

    def commit(subject, trailers, body):
        run(["git", "add", "-A", "--sparse"], gecko)
        message = subject + "\n\n" + body + "\n\n" + "\n".join(f"{k}: {v}" for k, v in trailers)
        run(["git", "commit", "-q", "--no-verify", "-F", "-"], gecko, input=message)

    apply(gecko, commit)


if __name__ == "__main__":
    main(sys.argv)
