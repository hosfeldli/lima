#!/usr/bin/env python3
"""Share extension, Spotlight for chosen notes and Handoff, in a packaged Lima.

- The Share extension (Contents/PlugIns/LimaShare.appex) is built, signed on
  its own inside the app, sandboxed with exactly the Shared Items folder,
  and says it is a share-services extension.
- The runtime leaves its public key in the Shared Items folder (the
  extension seals drops to it); importing drops is covered by
  `sharedItemsBecomeInboxNotesAndTheirDropsGo` in the Swift tests.
- "Show in Spotlight" turns on and off for a note, and a locked note can't
  be shown. The helper applies a batch to Core Spotlight
  (`lima-helper.app … spotlight`).
- Handoff is off by default; turned on, the front window's web page becomes
  the browsing activity macOS offers to your other devices, Lima's pages
  and private windows offer nothing, and turning it off clears it.

Seeing Lima in the Share menu, a Spotlight result opening its note, and a
page appearing on an iPhone need a person (docs/roadmap/roadmap-status.md).

    python3 browser/tests/native_mac.py build/Lima.app
"""
import json
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile

from lima_fixture import Lima

NOTES = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const note = await LimaBridge.request("notes.create", { title: "Spotlight test", kind: "classic", markdown: "Find me from Spotlight" });
  const before = await LimaBridge.request("notes.spotlight", { id: note.id });
  const on = await LimaBridge.request("notes.spotlight", { id: note.id, on: true });
  const off = await LimaBridge.request("notes.spotlight", { id: note.id, on: false });
  const canvas = await LimaBridge.request("notes.create", { title: "Board", kind: "canvas" });
  let canvasError = null;
  try { await LimaBridge.request("notes.spotlight", { id: canvas.id, on: true }); } catch (error) { canvasError = String(error.message ?? error); }
  return { before, on, off, canvasError };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

HANDOFF = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaHandoff, HANDOFF_PREF } = ChromeUtils.importESModule("resource://lima/LimaHandoff.sys.mjs");
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const settle = () => new Promise(resolve => setTimeout(resolve, 300));
  const load = async url => {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: principal });
    gBrowser.selectedTab = tab;
    for (let i = 0; i < 50 && gBrowser.currentURI.spec !== url; i++) await new Promise(resolve => setTimeout(resolve, 100));
    await settle();
    LimaHandoff.refresh(window);
    return tab;
  };
  const out = { off: null };
  await load("https://example.com/handoff-off");
  out.off = LimaHandoff.describe();
  Services.prefs.setBoolPref(HANDOFF_PREF, true);
  await settle();
  LimaHandoff.refresh(window);
  out.on = LimaHandoff.describe();
  await load("https://example.org/caf%C3%A9?q=1");
  out.second = LimaHandoff.describe();
  LimaHandoff.advertise("https://example.net/", "Café ☕ page");
  out.unicode = LimaHandoff.describe();
  await load("about:lima?view=notes");
  out.limaPage = LimaHandoff.describe();
  await load("https://example.com/back");
  out.back = LimaHandoff.describe();
  Services.prefs.setBoolPref(HANDOFF_PREF, false);
  await settle();
  out.disabled = LimaHandoff.describe();
  // A private window never offers its page.
  Services.prefs.setBoolPref(HANDOFF_PREF, true);
  const priv = OpenBrowserWindow({ private: true });
  await new Promise(resolve => priv.addEventListener("load", resolve, { once: true }));
  await new Promise(resolve => setTimeout(resolve, 1500));
  LimaHandoff.refresh(priv);
  out.privateWindow = LimaHandoff.describe();
  priv.close();
  Services.prefs.setBoolPref(HANDOFF_PREF, false);
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


def main(app):
    problems = []
    appex = app / "Contents/PlugIns/LimaShare.appex"
    info = plistlib.loads((appex / "Contents/Info.plist").read_bytes()) if (appex / "Contents/Info.plist").exists() else {}
    browser_id = plistlib.loads((app / "Contents/Info.plist").read_bytes())["CFBundleIdentifier"]
    extension = info.get("NSExtension", {})
    if info.get("CFBundleIdentifier") != browser_id + ".share" or extension.get("NSExtensionPointIdentifier") != "com.apple.share-services" \
            or extension.get("NSExtensionPrincipalClass") != "ShareViewController":
        problems.append(f"Share extension Info.plist: {info}")
    verify = subprocess.run(["codesign", "--verify", "--strict", str(appex)], capture_output=True, text=True)
    if verify.returncode:
        problems.append(f"Share extension signature: {verify.stderr}")
    entitlements = subprocess.run(["codesign", "-d", "--entitlements", "-", "--xml", str(appex)], capture_output=True)
    granted = plistlib.loads(entitlements.stdout[entitlements.stdout.find(b"<?xml"):]) if b"<?xml" in entitlements.stdout else {}
    if granted != {"com.apple.security.app-sandbox": True,
                   "com.apple.security.temporary-exception.files.home-relative-path.read-write": ["/Library/Application Support/Lima Browser/Shared Items/"]}:
        problems.append(f"Share extension entitlements: {granted}")
    symbols = subprocess.run(["nm", "-u", str(appex / "Contents/MacOS/LimaShare")], capture_output=True, text=True).stdout
    if "_NSExtensionMain" not in symbols:
        problems.append("the Share extension's entry point must be NSExtensionMain")

    # The helper applies a Spotlight batch (an empty one here: nothing is added to this Mac's index).
    helper = app / "Contents/MacOS/lima-helper.app/Contents/MacOS/lima-host"
    batch = subprocess.run([helper, "spotlight"], input=json.dumps({"add": [], "remove": ["lima-test-none"], "removeAll": False}),
                           capture_output=True, text=True, timeout=60)
    if batch.returncode:
        problems.append(f"lima-host spotlight: {batch.returncode} {batch.stderr}")

    with tempfile.TemporaryDirectory(prefix="lima-native-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            notes = lima.run(NOTES)
            key = Path(folder) / "runtime/Shared Items/key.pub"
            handoff = lima.run(HANDOFF)
            print(json.dumps({"notes": notes, "handoff": handoff}, indent=1, ensure_ascii=False))
            if not key.exists() or key.stat().st_size != 32:
                problems.append("the runtime should leave a 32-byte public key for the Share extension")
            if notes.get("error") or notes["before"] != {"on": False} or notes["on"] != {"on": True} or notes["off"] != {"on": False} \
                    or not notes["canvasError"]:
                problems.append(f"Spotlight: {notes}")
            if handoff.get("error"):
                problems.append(f"Handoff: {handoff['error']}")
            else:
                browsing = "NSUserActivityTypeBrowsingWeb"
                if handoff["off"] is not None:
                    problems.append(f"Handoff should be off by default: {handoff['off']}")
                if handoff["on"] != {"type": browsing, "url": "https://example.com/handoff-off", "title": handoff["on"] and handoff["on"]["title"]}:
                    problems.append(f"Handoff on: {handoff['on']}")
                if (handoff["second"] or {}).get("url") != "https://example.org/caf%C3%A9?q=1":
                    problems.append(f"Handoff after a new page: {handoff['second']}")
                if (handoff["unicode"] or {}).get("title") != "Café ☕ page":
                    problems.append(f"Handoff title: {handoff['unicode']}")
                if handoff["limaPage"] is not None or (handoff["back"] or {}).get("url") != "https://example.com/back":
                    problems.append(f"Handoff on Lima's pages: {handoff['limaPage']} then {handoff['back']}")
                if handoff["disabled"] is not None or handoff["privateWindow"] is not None:
                    problems.append(f"Handoff off/private: {handoff['disabled']} {handoff['privateWindow']}")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    if problems:
        raise RuntimeError("\n".join(problems))
    print("Native macOS: Share extension built, sandboxed and signed; Spotlight choices work and refuse canvases; Handoff offers only regular web pages, and only when on.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
