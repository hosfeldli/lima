#!/usr/bin/env python3
"""The extension check (H1) in packaged Lima, with local test add-ons.

Unsigned test add-ons are made here and installed into the test profile
only, with xpinstall.signatures.required=false set in that profile (never in
Lima's defaults). The check proves:

- installing an add-on that can read and change every website shows a toast
  in plain words saying so and what it can see, with Remove and Review;
- one that can change Lima's own pages (privileged access) is warned about
  first;
- a narrow add-on (one site) gets no toast;
- Settings → Privacy & Security → Extensions lists them, warnings first, and
  describes Lima's bundled uBlock Origin without a warning;
- Remove in Settings uninstalls.

    python3 browser/tests/extension_check.py build/Lima.app
"""
import json
from pathlib import Path
import sys
import tempfile
import zipfile

from lima_fixture import Lima, run_script


def xpi(folder: Path, ident: str, name: str, permissions, content=None):
    manifest = {"manifest_version": 2, "name": name, "version": "1.0", "permissions": permissions,
                "browser_specific_settings": {"gecko": {"id": ident}}}
    if content:
        manifest["content_scripts"] = [{"matches": content, "js": ["c.js"]}]
    path = folder / f"{ident.split('@')[0]}.xpi"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("manifest.json", json.dumps(manifest))
        z.writestr("c.js", "void 0;")
    return path


INSTALL = r"""
const done = arguments[arguments.length - 1];
const [files, privileged] = arguments;
const win = Services.wm.getMostRecentWindow("navigator:browser");
const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
const { LimaExtensionCheck } = ChromeUtils.importESModule("resource://lima/LimaExtensionCheck.sys.mjs");
const wait = async (test, ms = 15000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await new Promise(r => setTimeout(r, 100)); } return null; };
(async () => {
  Services.prefs.setBoolPref("xpinstall.signatures.required", false);
  Services.prefs.setBoolPref("extensions.experiments.enabled", true);
  const out = { toasts: [] };
  for (const path of files) {
    const before = LimaExtensionCheck.shown.length;
    const file = new FileUtils.File(path);
    const install = await AddonManager.getInstallForFile(file);
    await install.install();
    await new Promise(r => setTimeout(r, 600));
    const toast = win.document.getElementById("lima-action-notice");
    out.toasts.push({ path, shown: LimaExtensionCheck.shown.slice(before), text: toast?.textContent ?? "",
      buttons: [...(toast?.querySelectorAll("button") ?? [])].map(b => b.textContent) });
  }
  // Privileged access: a temporarily installed add-on may use privileged
  // permissions when experiments are allowed (test profile only).
  const before = LimaExtensionCheck.shown.length;
  const addon = await AddonManager.installTemporaryAddon(new FileUtils.File(privileged));
  await wait(() => LimaExtensionCheck.shown.length > before, 4000);
  out.privileged = { isPrivileged: addon.isPrivileged, shown: LimaExtensionCheck.shown.slice(before) };
  out.list = await LimaExtensionCheck.list();
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

CARDS = r"""
const done = arguments[arguments.length - 1];
const wait = async (test, ms = 20000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await new Promise(r => setTimeout(r, 150)); } return null; };
const sections = () => {
  const list = document.getElementById("lima-extension-checks");
  return list ? [...list.querySelectorAll("section.extension-check")].map(s => ({ id: s.dataset.id, level: s.dataset.level, headline: s.querySelector("h4")?.textContent,
    sees: [...s.querySelectorAll("li")].map(li => li.textContent), buttons: [...s.querySelectorAll("button")].map(b => b.textContent) })) : null;
};
(async () => {
  const out = {};
  out.cards = await wait(() => { const s = sections(); return s?.length ? s : null; });
  const narrow = document.querySelector('section.extension-check[data-id="narrow@lima.test"]');
  [...(narrow?.querySelectorAll("button") ?? [])].find(b => b.textContent === "Remove")?.click();
  out.after = await wait(() => { const s = sections(); return s && !s.some(c => c.id === "narrow@lima.test") ? s.map(c => c.id) : null; }, 8000);
  out.status = document.querySelector(".extension-settings [role=status]")?.textContent ?? "";
  out.page = { url: location.href, settings: !!document.querySelector(".extension-settings"), list: document.getElementById("lima-extension-checks")?.outerHTML?.slice(0, 300) ?? null, h: [...document.querySelectorAll("h2,h3")].map(h => h.textContent).slice(0, 12) };
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

REMOVED = r"""
const done = arguments[arguments.length - 1];
const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
AddonManager.getAddonByID("narrow@lima.test").then(addon => done(!addon), error => done({ error: String(error) }));
"""


def check(result, problems, test, message):
    if not test:
        problems.append(f"{message}: {json.dumps(result)[:1800]}")


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-extension-check-", dir="/tmp") as folder:
        root = Path(folder)
        addons = root / "addons"
        addons.mkdir()
        reader = xpi(addons, "reader@lima.test", "Page Reader", ["<all_urls>", "history", "cookies", "tabs"])
        narrow = xpi(addons, "narrow@lima.test", "Docs Tweak", [], content=["https://docs.example.com/*"])
        privileged = xpi(addons, "privileged@lima.test", "Deep Helper", ["mozillaAddons", "tabs"])
        lima = Lima(app, root)
        problems = []
        try:
            lima.start()
            r = run_script(lima.send, "chrome", INSTALL, [[str(reader), str(narrow)], str(privileged)])
            print(json.dumps(r, indent=1)[:4000])
            if "error" in r:
                raise RuntimeError(r["error"])
            first, second = r["toasts"]
            check(r, problems, [s["title"] for s in first["shown"]] == ["Page Reader can read and change every website"], "an all-sites add-on should get a toast")
            check(r, problems, "including what you type" in first["text"] and "Remove" in first["buttons"] and "Review…" in first["buttons"],
                  "the toast should say what it can see, with Remove and Review")
            check(r, problems, second["shown"] == [], "a one-site add-on should get no toast")
            priv = r["privileged"]
            check(r, problems, priv["isPrivileged"] and [s["title"] for s in priv["shown"]] == ["Deep Helper can change Lima's own pages"],
                  "a privileged add-on should be warned about as able to change Lima's pages")
            levels = {c["id"]: c["level"] for c in r["list"]}
            check(r, problems, levels.get("privileged@lima.test") == "lima" and levels.get("reader@lima.test") == "all-sites"
                  and levels.get("narrow@lima.test") == "some-sites", "the list should rate each add-on")
            check(r, problems, [c["id"] for c in r["list"]][:2] == ["privileged@lima.test", "reader@lima.test"], "warnings should come first")
            if "uBlock0@raymondhill.net" in levels:
                check(r, problems, levels["uBlock0@raymondhill.net"] == "bundled", "uBlock Origin should be described, not warned about")

            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=privacy"})
            s = run_script(lima.send, "content", CARDS, [])
            lima.send("Marionette:SetContext", {"value": "chrome"})
            if isinstance(s, dict) and "error" not in s:
                s["removed"] = run_script(lima.send, "chrome", REMOVED, [])
            print(json.dumps(s, indent=1)[:3000])
            if "error" in s:
                raise RuntimeError(s["error"])
            cards = {c["id"]: c for c in s["cards"] or []}
            check(s, problems, cards.get("reader@lima.test", {}).get("headline") == "Page Reader can read and change every website"
                  and "Can read and delete your browsing history" in cards["reader@lima.test"]["sees"], "Settings should describe each add-on")
            check(s, problems, s["removed"] and s["after"] is not None, "Remove in Settings should uninstall")
            ubo = cards.get("uBlock0@raymondhill.net")
            if ubo:
                check(s, problems, ubo["level"] == "bundled" and ubo["buttons"] == [] and "on this Mac" in " ".join(ubo["sees"]),
                      "uBlock Origin should be described without a warning")
        finally:
            lima.shut_down()
        if problems:
            print("\n".join(problems))
            return 1
        print("extension_check: ok")
        return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app")))
