#!/usr/bin/env python3
"""What pops up in the sidebar floats over it, and the sidebar's quick
actions: a toast, the downloads panel and the sound popover appear above
the dock without moving a single row (LimaToast, #lima-dock-float); the
sound popover holds what's playing, the volume and the audio outputs; and
Paste and Go in New Tab opens a copied link or searches copied text, from
⌘K, the sidebar's menu and ⌘V when nothing you can type in has focus.
Pass a folder as the second argument to keep screenshots in light and dark.

  python3 browser/tests/sidebar_popups.py build/Lima.app [screenshots]
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import base64
import json
import sys
import tempfile
import threading
import time

from lima_fixture import Lima, run_script


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"<!doctype html><title>Pasted</title><p>Pasted page"
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


COMMON = r"""
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const rows = () => [...document.querySelectorAll(".tabbrowser-tab:not([hidden]), #tabs-newtab-button, zen-folder > .tab-group-label-container")]
  .filter(node => node.getBoundingClientRect().height > 0).map(node => { const r = node.getBoundingClientRect(); return [Math.round(r.top * 10) / 10, Math.round(r.height)]; });
const visible = node => !!node && !node.hidden && node.getBoundingClientRect().height > 0;
const run = task => task().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

OVERLAY = COMMON + r"""
run(async () => {
  await gZenWorkspaces.promiseInitialized;
  for (let i = 0; i < 80 && !document.getElementById("lima-dock-float"); i++) await wait(100);
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  for (let i = gBrowser.tabs.length; i < 24; i++) {
    const tab = gBrowser.addTab(`https://site${i}.example/`, { triggeringPrincipal: principal, inBackground: true, createLazyBrowser: true, lazyTabTitle: `Page ${i}`, skipAnimation: true });
    tab.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
  }
  // The sidebar settles (its scroll included) before anything is measured.
  for (let i = 0, last = ""; i < 40; i++) { await wait(150); const now = JSON.stringify(rows()); if (now === last) break; last = now; }
  for (const node of document.querySelectorAll("#lima-toasts > .lima-toast")) node.remove();
  const { showToast } = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
  const float = document.getElementById("lima-dock-float");
  const dock = document.getElementById("lima-dock");
  const result = {};
  const before = JSON.stringify(rows());
  // A toast: it rises over the tabs; no row moves, during or after.
  const moved = [];
  const watch = () => { const now = JSON.stringify(rows()); if (now !== before) moved.push(now); };
  result.diff = () => { const a = JSON.parse(before), b = rows(); return a.map((row, i) => JSON.stringify(row) === JSON.stringify(b[i]) ? null : [i, row, b[i]]).filter(Boolean).slice(0, 6); };
  const toast = showToast(window, { title: "12 tabs cleared", undo: () => {} });
  for (let i = 0; i < 12; i++) { await wait(50); watch(); }
  const toastRect = toast.getBoundingClientRect();
  result.toast = { inFloat: float.contains(toast), shown: visible(toast), above: toastRect.bottom <= dock.getBoundingClientRect().top + 1, moved: moved.length };
  const diff = result.diff(); delete result.diff; if (diff.length) result.toastDiff = diff;
  // A second one stacks above it, still without moving a row.
  showToast(window, { title: "Copied" });
  for (let i = 0; i < 8; i++) { await wait(50); watch(); }
  result.twoToasts = { moved: moved.length, count: float.querySelectorAll(".lima-toast:not([hidden])").length };
  window.limaProbeToast = toast;
  return result;
});
"""

# Compact mode hides the sidebar, and the toasts live in it: a toast brings
# the sidebar out (Zen's flash) while it's up, a question until it's answered,
# and the sidebar hides again after.
COMPACT = COMMON + r"""
run(async () => {
  const { showToast, ask } = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
  const { LimaZen } = ChromeUtils.importESModule("resource://lima/LimaZenAdapter.sys.mjs");
  for (const node of document.querySelectorAll("#lima-toasts > .lima-toast")) node.remove();
  const toolbox = document.getElementById("navigator-toolbox");
  const out = {};
  const was = !!gZenCompactModeManager.preference;
  if (!was) document.getElementById("cmd_zenCompactModeToggle")?.doCommand();
  for (let i = 0; i < 60 && !LimaZen.sidebarHidden(window); i++) await wait(100);
  await wait(800);
  out.hiddenBefore = LimaZen.sidebarHidden(window);
  const toast = showToast(window, { title: "12 tabs cleared", undo: () => {} });
  await wait(300);
  out.shownWithToast = toolbox.hasAttribute("flash-popup") && !LimaZen.sidebarHidden(window);
  toast.querySelector(".lima-toast-close").click();
  for (let i = 0; i < 40 && toolbox.hasAttribute("flash-popup"); i++) await wait(100);
  out.hiddenAfter = !toolbox.hasAttribute("flash-popup");
  const question = ask(window, { title: "Close 3 tabs?", confirm: "Close" });
  await wait(300);
  out.shownWithQuestion = toolbox.hasAttribute("flash-popup");
  document.querySelector("#lima-toasts .lima-toast-primary")?.click();
  out.answered = await question;
  for (let i = 0; i < 40 && toolbox.hasAttribute("flash-popup"); i++) await wait(100);
  out.hiddenAfterAnswer = !toolbox.hasAttribute("flash-popup");
  if (!was) document.getElementById("cmd_zenCompactModeToggle")?.doCommand();
  for (let i = 0; i < 30 && !!gZenCompactModeManager.preference !== was; i++) await wait(100);
  return out;
});
"""

SOUND = COMMON + r"""
run(async () => {
  const before = JSON.stringify(rows());
  const float = document.getElementById("lima-dock-float");
  for (const node of float.querySelectorAll(".lima-toast")) node.remove();
  await wait(200);
  // The rail's Audio Controls button, once it's chosen in Sidebar settings.
  Services.prefs.setStringPref("lima.sidebar.shortcuts", JSON.stringify({ order: ["notes", "downloads", "history", "spotify", "more"], hidden: [] }));
  for (let i = 0; i < 40 && !document.getElementById("lima-spotify"); i++) await wait(50);
  await wait(300);
  const settled = JSON.stringify(rows());
  const button = document.getElementById("lima-spotify");
  button.click();
  const pop = document.querySelector(".lima-volume-pop");
  for (let i = 0; i < 60 && !pop.querySelector(".lima-sound-outputs button, .lima-sound-outputs:not(:empty)"); i++) await wait(50);
  await wait(700);
  const outputs = [...pop.querySelectorAll(".lima-sound-outputs button")];
  const result = {
    inFloat: float.contains(pop), shown: visible(pop), moved: JSON.stringify(rows()) !== settled, railMoved: settled !== before,
    now: pop.querySelector(".lima-sound-title")?.textContent, volume: !!pop.querySelector("input[type=range]"),
    outputs: outputs.length, outputText: pop.querySelector(".lima-sound-outputs")?.textContent.slice(0, 80),
    chosen: outputs.filter(node => node.getAttribute("aria-pressed") === "true").length,
    expanded: button.getAttribute("aria-expanded"),
  };
  return result;
});
"""

SOUND_CLOSE = COMMON + r"""
run(async () => {
  // Escape closes it.
  const pop = document.querySelector(".lima-volume-pop");
  pop.querySelector("input[type=range]").focus();
  pop.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(500);
  return pop.hidden;
});
"""

DOWNLOADS = COMMON + r"""
run(async () => {
  const before = JSON.stringify(rows());
  const panel = document.querySelector(".lima-downloads-panel");
  document.getElementById("lima-downloads")?.click();
  await wait(600);
  const result = { inFloat: document.getElementById("lima-dock-float").contains(panel), shown: visible(panel), moved: JSON.stringify(rows()) !== before };
  if (visible(panel)) document.getElementById("lima-downloads")?.click();
  return result;
});
"""

PASTE = COMMON + r"""
const [local] = arguments;
run(async () => {
  const helper = Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper);
  const url = () => gBrowser.selectedBrowser.currentURI.spec;
  const result = {};
  // ⌘K's command.
  helper.copyString(`${local}/pasted`);
  const count = gBrowser.tabs.length;
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  result.inPalette = !!LimaCommands.get("paste-tab");
  const pasted = await window.limaPasteToTab();
  for (let i = 0; i < 40 && !url().startsWith(local); i++) await wait(50);
  // A new tab, or the empty new tab you were on.
  result.link = { url: url(), opened: gBrowser.tabs.length === count + (pasted.reused ? 0 : 1) };
  // Text is searched with the default engine.
  helper.copyString("lima browser paste test");
  const before = gBrowser.selectedTab;
  const searched = await window.limaPasteToTab();
  await wait(300);
  const { SearchService } = ChromeUtils.importESModule("moz-src:///toolkit/components/search/SearchService.sys.mjs");
  const engine = await SearchService.getDefault();
  // The engine's page may still be loading (or offline), so check where it's going.
  const going = searched?.url ?? "";
  result.search = { url: going, engine: engine.name, newTab: gBrowser.selectedTab !== before,
    matches: going.includes("lima") && going.includes("paste") && going.startsWith(engine.getSubmission("x").uri.prePath) };
  // The sidebar menu offers it, enabled while there's text to paste.
  const menu = document.getElementById("lima-sidebar-menu");
  menu.dispatchEvent(new Event("popupshowing"));
  result.menu = { present: !!document.getElementById("lima-paste-tab"), enabled: !document.getElementById("lima-paste-tab")?.hasAttribute("disabled") };
  helper.copyString(`${local}/by-key`);
  // ⌘V with nothing to type into (the sidebar has focus).
  Services.focus.clearFocus(window);
  document.querySelector(".tabbrowser-tab[selected]")?.focus();
  return result;
});
"""

AFTER_KEY = COMMON + r"""
const [local] = arguments;
run(async () => {
  for (let i = 0; i < 40 && !gBrowser.selectedBrowser.currentURI.spec.startsWith(`${local}/by-key`); i++) await wait(50);
  const result = { key: gBrowser.selectedBrowser.currentURI.spec };
  // In the address field ⌘V pastes as always.
  window.limaProbeTabs = gBrowser.tabs.length;
  gURLBar.value = "";
  gURLBar.focus();
  return result;
});
"""

AFTER_URLBAR = COMMON + r"""
run(async () => {
  await wait(500);
  const field = document.getElementById("lima-search-input");
  return { tabs: gBrowser.tabs.length === window.limaProbeTabs, value: field?.value, zen: gURLBar.view.isOpen };
});
"""


def key(lima, letter):
    lima.send("Marionette:SetContext", {"value": "chrome"})
    lima.send("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "keyboard", "actions": [
        {"type": "keyDown", "value": ""}, {"type": "keyDown", "value": letter},
        {"type": "keyUp", "value": letter}, {"type": "keyUp", "value": ""}]}]})
    lima.send("WebDriver:ReleaseActions", {})


def shoot(lima, folder, name):
    if not folder:
        return
    lima.send("Marionette:SetContext", {"value": "chrome"})
    data = lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
    path = Path(folder) / f"{name}.png"
    path.write_bytes(base64.b64decode(data))
    print("screenshot", path)


def check(result, label):
    if isinstance(result, dict) and result.get("error"):
        raise RuntimeError(f"{label}: {result['error']}")
    return result


def main(app, shots=None):
    if shots:
        Path(shots).mkdir(parents=True, exist_ok=True)
    problems = []
    results = {}
    with tempfile.TemporaryDirectory(prefix="lima-sidebar-popups-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        local = f"http://127.0.0.1:{server.server_port}"
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1100, "height": 760})
            for theme in ("light", "dark"):
                lima.run(f'const done = arguments[arguments.length - 1]; Services.prefs.setStringPref("lima.theme", "{theme}"); done(true);')
                overlay = results[f"overlay-{theme}"] = check(run_script(lima.send, "chrome", OVERLAY), "toast")
                shoot(lima, shots, f"sidebar-toast-{theme}")
                if overlay["toast"] != {"inFloat": True, "shown": True, "above": True, "moved": 0} or overlay["twoToasts"] != {"moved": 0, "count": 2}:
                    problems.append(f"toasts moved the sidebar ({theme}): {overlay}")
                sound = results[f"sound-{theme}"] = check(run_script(lima.send, "chrome", SOUND), "sound popover")
                shoot(lima, shots, f"sidebar-sound-{theme}")
                sound["closed"] = check(run_script(lima.send, "chrome", SOUND_CLOSE), "closing the sound popover")
                if not (sound["inFloat"] and sound["volume"] and not sound["moved"] and sound["closed"] and sound["now"]):
                    problems.append(f"sound popover ({theme}): {sound}")
                if not sound["outputs"] and not sound["outputText"]:
                    problems.append(f"the sound popover shows no outputs ({theme}): {sound}")
            compact = results["compact"] = check(run_script(lima.send, "chrome", COMPACT), "toasts in compact mode")
            if compact != {"hiddenBefore": True, "shownWithToast": True, "hiddenAfter": True, "shownWithQuestion": True, "answered": True, "hiddenAfterAnswer": True}:
                problems.append(f"a toast in compact mode didn't show the sidebar, or the sidebar stayed: {compact}")
            downloads = results["downloads"] = check(run_script(lima.send, "chrome", DOWNLOADS), "downloads")
            if downloads["moved"]:
                problems.append(f"the downloads panel moved the sidebar: {downloads}")
            paste = results["paste"] = check(run_script(lima.send, "chrome", PASTE, [local]), "paste")
            if paste["link"] != {"url": f"{local}/pasted", "opened": True}:
                problems.append(f"Paste and Go didn't open the link: {paste['link']}")
            if not paste["search"]["matches"] or not paste["search"]["newTab"]:
                problems.append(f"Paste and Go didn't search for the text: {paste['search']}")
            if paste["menu"] != {"present": True, "enabled": True} or not paste["inPalette"]:
                problems.append(f"the sidebar menu has no Paste and Go: {paste['menu']}")
            key(lima, "v")
            after = results["key"] = check(run_script(lima.send, "chrome", AFTER_KEY, [local]), "⌘V")
            if after["key"] != f"{local}/by-key":
                problems.append(f"⌘V with nothing focused didn't open the link: {after}")
            key(lima, "v")
            urlbar = results["urlbar"] = check(run_script(lima.send, "chrome", AFTER_URLBAR), "⌘V in the address field")
            if not urlbar["tabs"] or urlbar["zen"] or urlbar["value"] != f"{local}/by-key":
                problems.append(f"⌘V in the address field didn't paste into Lima Search: {urlbar}")
            if problems:
                raise RuntimeError("\n".join(problems))
            print("Toasts, downloads and the sound popover float over the sidebar without moving a row; Paste and Go works from ⌘K, the menu and ⌘V.")
        except Exception:
            print(json.dumps(results, indent=1), file=sys.stderr)
            raise
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
