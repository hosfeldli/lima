#!/usr/bin/env python3
"""Lima Search, the one panel for ⌘T, ⌘K, ⌘L and ⌘Space, in a packaged
Lima: ⌘K and ⌘T open the same panel within budget and with at most eight
rows; a command you name comes first ("clear all", "tutorial") with no mode;
`>` narrows to every command; an alias finds a command; a command runs from
its inline form; settings change in place; the selection ranks matching
commands; pages show where else they open (Glance, split view, a new tab);
the undo history lists Lima's last actions, each with Undo; and Search shows
its scopes. Screenshots (light and dark) go to build/palette/.

  python3 browser/tests/command_palette.py build/Lima.app
"""
import base64
import http.server
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima
from source_smoke import run_script
from perf_budgets import CALIBRATE, CHROME_REFERENCE_CALIBRATION_MS

ROOT = Path(__file__).resolve().parents[2]
SHOTS = ROOT / "build" / "palette"

PAGE = b"""<!doctype html><meta charset="utf-8"><title>Fixture page</title>
<p id="text">{"zebra": 1, "apple": [1, 2]}</p>"""

SETUP = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 120 && !window.limaAttached; i++) await new Promise(resolve => setTimeout(resolve, 250));
  await gZenStartup.promiseInitialized;
  done(true);
})().catch(error => done(String(error)));
"""

HELPERS = r"""
const p = {
    wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
    rows: () => [...document.querySelectorAll("#lima-search-results [role=option]")],
    selected: () => document.querySelector('#lima-search-results [aria-selected="true"]'),
    input: () => document.getElementById("lima-search-input"),
    open: () => document.getElementById("lima-search-scrim")?.hidden === false,
    scope: () => document.getElementById("lima-search-scope"),
    press(key, modifiers = {}, target = null) {
      (target ?? this.input()).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }));
    },
    // A trusted shortcut, as a person would press it; Lima binds its keys with <key> elements.
    shortcut(key, code, keyCode) {
      const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
      tip.beginInputTransactionForTests(window);
      const meta = new KeyboardEvent("", { key: "Meta", code: "MetaLeft" });
      const k = new KeyboardEvent("", { key, code, keyCode });
      tip.keydown(meta); tip.keydown(k); tip.keyup(k); tip.keyup(meta);
    },
    async type(text) {
      const field = this.input();
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await this.wait(150);
    },
    async until(test, ms = 3000) {
      for (let waited = 0; waited < ms; waited += 50) { const value = test(); if (value) return value; await this.wait(50); }
      return test();
    },
    async choose(key) {
      for (let i = 0; i < 80 && this.selected()?.dataset.key !== key; i++) { this.press("ArrowDown"); await this.wait(10); }
      return this.selected()?.dataset.key === key;
    },
};
"""

PALETTE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const out = {};
  // ⌘K opens Lima Search: the same panel as ⌘T, with no mode. (A page with
  // its own ⌘K, like the new-tab page, keeps it, as with any browser key.)
  // Like Zen's address field, Lima Search opens on its own at startup on an
  // empty tab (zen.urlbar.open-on-startup); close it first.
  // From an ordinary tab: first launch shows Welcome in front, a Lima page
  // with its own ⌘K (ui/app.js).
  if (gBrowser.currentURI.spec.startsWith("about:lima")) {
    gBrowser.selectedTab = gBrowser.addTrustedTab("about:blank");
    await p.wait(300);
  }
  if (p.open()) { LimaSearchPanel.panelFor(window).close({ restoreFocus: false }); await p.wait(100); }
  Services.focus.clearFocus(window);
  p.shortcut("k", "KeyK", 75);
  await p.wait(250);
  const metrics = LimaSearchPanel.metrics(window);
  out.opened = p.open() && p.scope().hidden;
  out.placeholder = p.input().placeholder;
  out.openMs = metrics.open;
  out.firstMs = metrics.local;
  out.width = Math.round(document.getElementById("lima-search").getBoundingClientRect().width);
  out.emptyRows = p.rows().length;
  // A new profile has run nothing yet: first steps instead of an empty list.
  out.starters = p.rows().map(row => row.dataset.key);
  // ⌘K again closes it.
  p.shortcut("k", "KeyK", 75);
  await p.wait(150);
  out.toggled = !p.open();
  // ⌘T opens the same panel.
  p.shortcut("t", "KeyT", 84);
  await p.until(() => p.open());
  out.tOpens = p.open() && p.scope().hidden && p.input().placeholder === out.placeholder;

  // A command you name comes first, ahead of searching the web.
  await p.type("clear all");
  out.clearAll = p.rows()[0]?.dataset.key;
  await p.type("tutorial");
  out.tutorial = p.rows()[0]?.dataset.key;
  for (const word of ["tour", "onboarding", "welcome", "help"]) { await p.type(word); out[`lead-${word}`] = p.rows()[0]?.dataset.key; }
  // One word that's only an alias ("tidy") ranks in the list, below the web.
  await p.type("tidy");
  out.aliasInList = p.rows().some(row => row.dataset.key === "cmd:cleanup");
  // ">" narrows to commands, and the alias is first there.
  await p.type(">");
  out.narrowed = p.scope().dataset.target === "commands";
  out.commandRows = p.rows().length;
  out.keycaps = [...(document.querySelector('#lima-search-results [data-key="cmd:new-tab"] .lima-s-shortcut')?.querySelectorAll("kbd") ?? [])].map(node => node.textContent);
  await p.type("tidy");
  out.alias = p.rows()[0]?.dataset.key;
  p.press("Backspace");
  p.input().setSelectionRange(0, 0);
  await p.type("");
  p.press("Backspace");
  await p.wait(100);
  out.unscoped = p.scope().hidden;

  // A command with an inline form: Format JSON. Return opens the form,
  // Return runs it; the result offers Copy and Save to Notebook.
  await p.type("format json");
  out.formatFirst = p.rows()[0]?.dataset.key;
  p.press("Enter");
  await p.wait(200);
  const textarea = document.querySelector("#lima-search .lima-s-inline textarea");
  out.formOpen = !!textarea && document.activeElement === textarea;
  out.moreOptions = document.querySelector("#lima-search .lima-s-inline details.lima-form-more summary")?.textContent;
  if (textarea) {
    textarea.value = '{"zebra": 1, "apple": [1, 2]}';
    p.press("Enter", {}, textarea);
    await p.wait(250);
  }
  const result = document.querySelector("#lima-search .lima-s-result");
  out.result = result?.querySelector("pre")?.textContent ?? null;
  out.resultActions = [...(result?.querySelectorAll("button") ?? [])].map(button => button.textContent);
  done(out);
})().catch(error => done(String(error) + error.stack));
"""

CHECKS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const out = {};
  p.press("Escape");
  await p.wait(50);
  out.collapsed = !document.querySelector("#lima-search .lima-s-inline");

  // Validation in words: Set Volume to 150 never runs.
  await p.type("set volume");
  out.volumeFirst = p.rows()[0]?.dataset.key;
  p.press("Enter");
  await p.wait(200);
  const level = document.querySelector("#lima-search .lima-s-inline input");
  if (level) {
    level.value = "150";
    p.press("Enter", {}, level);
    await p.wait(100);
  }
  out.volumeError = [...document.querySelectorAll("#lima-search .lima-form-error:not([hidden])")].map(node => node.textContent);
  p.press("Escape");

  // A setting, inline: "tab previews" offers the switch itself.
  const pref = "browser.tabs.hoverPreview.enabled";
  const before = Services.prefs.getBoolPref(pref, false);
  await p.type("tab previews");
  out.setting = p.rows()[0]?.dataset.key;
  out.switch = !!p.rows()[0]?.querySelector(".lima-s-switch");
  p.press("Enter");
  await p.wait(100);
  out.toggled = Services.prefs.getBoolPref(pref, false) === !before && p.rows()[0]?.getAttribute("aria-checked") === String(!before);
  p.press("Enter");
  await p.wait(50);
  out.restored = Services.prefs.getBoolPref(pref, false) === before;

  // Close Temporary Tabs in All Windows clears at once, with Undo and no question.
  const extra = gBrowser.addTab("about:blank#all-windows", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true });
  extra.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
  await p.wait(200);
  await p.type("close temporary tabs in all windows");
  p.press("Enter");
  for (let i = 0; i < 40 && extra.isConnected && !extra.closing; i++) await p.wait(100);
  await p.wait(300);
  const allNotice = document.getElementById("lima-action-notice");
  out.allWindows = { asked: document.getElementById("lima-search-status")?.dataset.tone === "ask" || allNotice?.dataset.tone === "ask",
    closed: !extra.isConnected || extra.closing, undo: !!allNotice?.querySelector(".lima-toast-undo"), text: allNotice?.textContent ?? "" };
  allNotice?.querySelector(".lima-toast-undo")?.click();
  await p.wait(800);
  p.press("Escape");
  p.press("Escape");
  await p.wait(100);

  // ⌘Space's panel (LimaSearchPanel.open): typing @ offers the scopes; a setting shows in the list.
  LimaSearchPanel.open(window, "");
  await p.wait(100);
  out.searchOpenMs = LimaSearchPanel.metrics(window).open;
  await p.type("@");
  out.scopes = [...document.querySelectorAll("#lima-search-scope-hint .lima-s-hint-scope")].map(node => node.textContent);
  await p.type("tab previews");
  out.settingInSearch = p.rows().some(row => row.dataset.key === "set:tab-previews");
  out.searchFirstMs = LimaSearchPanel.metrics(window).local;

  // A page shows where else it can open, in the footer.
  await p.type("example.com");
  out.pageFoot = document.getElementById("lima-search-foot").textContent;
  p.press("Escape");
  await p.wait(50);

  // The undo history: an action with Undo, undone from Lima Search.
  const { showToast } = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
  let undone = 0;
  showToast(window, { title: "Test action moved 3 tabs", undo: () => { undone++; } });
  LimaSearchPanel.open(window, "");
  await p.wait(100);
  await p.type("undo");
  out.undoFirst = p.rows()[0]?.dataset.key;
  p.press("Enter");
  await p.until(() => p.scope().dataset.target === "undo" && p.rows().length);
  const row = p.rows().find(node => node.textContent.includes("Test action moved 3 tabs"));
  out.undoListed = !!row;
  if (row && await p.choose(row.dataset.key)) p.press("Enter");
  await p.until(() => undone);
  await p.wait(200);
  out.undone = undone;
  out.undoneShown = p.rows().find(node => node.textContent.includes("Test action moved 3 tabs"))?.textContent.includes("Undone") ?? false;
  // A second Undo does nothing more.
  const again = p.rows().find(node => node.textContent.includes("Test action moved 3 tabs"));
  if (again) { await p.choose(again.dataset.key); p.press("Enter"); await p.wait(150); }
  out.undoneOnce = undone === 1;
  p.press("Escape");
  await p.wait(50);
  if (p.open()) p.press("Escape");
  done(out);
})().catch(error => done(String(error) + error.stack));
"""

# Direction B: the list with a preview. The selected row's preview, its
# buttons (→ goes in, ← back), esc clearing then closing, the scopes while
# @ is typed, "Try instead" when nothing matches, and the 560 px list in a
# window under 900 px.
PREVIEW = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const out = {};
  const preview = () => document.getElementById("lima-search-preview");
  LimaSearchPanel.panelFor(window)?.close({ restoreFocus: false });
  const tab = gBrowser.addTab(arguments[0] + "?preview", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true });
  for (let i = 0; i < 100 && tab.linkedBrowser.contentTitle !== "Fixture page"; i++) await p.wait(100);
  LimaSearchPanel.open(window, "");
  await p.wait(200);
  out.wide = document.getElementById("lima-search").hasAttribute("lima-wide");
  const box = document.getElementById("lima-search").getBoundingClientRect();
  const area = document.getElementById("tabbrowser-tabbox").getBoundingClientRect();
  out.centred = Math.abs((box.left + box.width / 2) - (area.left + area.width / 2)) <= 2;
  out.top = Math.round(box.top - area.top);
  out.emptyPreview = !!preview().querySelector(".lima-sp-buttons button.primary");
  await p.type("fixture page");
  out.tabKey = await p.until(() => p.rows().find(row => row.dataset.key.startsWith("tab:"))?.dataset.key);
  if (out.tabKey) await p.choose(out.tabKey);
  await p.wait(100);
  out.tabButtons = [...preview().querySelectorAll(".lima-sp-buttons button")].map(button => button.textContent.replace("↩", "").trim());
  out.rowHeight = Math.round(p.selected()?.getBoundingClientRect().height ?? 0);
  // → moves into the buttons, ← comes back.
  p.press("ArrowRight");
  await p.wait(50);
  out.intoButtons = preview().contains(document.activeElement) && document.activeElement.textContent.startsWith("Switch to tab");
  document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
  await p.wait(50);
  out.backToList = document.activeElement === p.input();
  // A command's preview: what it does, and Run.
  await p.type("clear all");
  await p.wait(100);
  out.commandButtons = [...preview().querySelectorAll(".lima-sp-buttons button")].map(button => button.textContent.replace("↩", "").trim());
  // @ shows the scopes and keys in the preview.
  await p.type("@");
  out.chips = [...preview().querySelectorAll(".lima-sp-chip")].map(chip => chip.textContent);
  out.keys = preview().querySelectorAll(".lima-sp-keys > div").length;
  // A scope titles the list with its count.
  await p.type("@tabs fixture ");
  await p.until(() => p.rows().length);
  out.listTitle = document.getElementById("lima-search-list-title").textContent;
  // Nothing found: Try instead, the web first, and the "l." mark.
  LimaSearchPanel.panelFor(window).setTarget(null);
  Services.prefs.setBoolPref("browser.search.suggest.enabled", false);
  await p.type("zzqxv qqzzv");
  out.tryInstead = await p.until(() => p.rows().some(row => row.dataset.key.startsWith("try:")) && p.rows().map(row => row.dataset.key).join(","), 4000)
    || p.rows().map(row => row.dataset.key).join(",");
  out.noneMark = !!preview().querySelector(".lima-empty-glyph");
  Services.prefs.clearUserPref("browser.search.suggest.enabled");
  // esc closes at once, the query and all (⌘⌫ clears it).
  p.press("Escape");
  out.closed = !p.open();
  // After ⌘L, esc closes and leaves the page's address as it was.
  const before = gBrowser.selectedBrowser.currentURI.spec;
  LimaSearchPanel.openAddress(window);
  await p.wait(150);
  out.addressShown = p.open() && p.input().value;
  p.press("Escape");
  out.addressClosed = !p.open() && gBrowser.selectedBrowser.currentURI.spec === before;
  // A preview's buttons: esc goes back to the list first, then closes.
  LimaSearchPanel.open(window, "");
  await p.type("clear all");
  p.press("ArrowRight");
  await p.wait(50);
  const inButtons = preview().contains(document.activeElement);
  document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await p.wait(50);
  out.backFirst = inButtons ? p.open() && document.activeElement === p.input() : null;
  p.press("Escape");
  out.thenClosed = !p.open();
  // Under 900 px of window: a 560 px list, no preview.
  window.resizeTo(860, 700);
  await p.wait(400);
  LimaSearchPanel.open(window, "");
  await p.wait(200);
  out.narrowWidth = Math.round(document.getElementById("lima-search").getBoundingClientRect().width);
  out.narrowPreview = preview().getBoundingClientRect().width;
  LimaSearchPanel.panelFor(window).close({ restoreFocus: false });
  window.resizeTo(1280, 820);
  await p.wait(400);
  gBrowser.removeTab(tab);
  done(out);
})().catch(error => done(String(error) + error.stack));
"""

CONTEXT = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const tab = gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = tab;
  for (let i = 0; i < 100 && tab.linkedBrowser.contentTitle !== "Fixture page"; i++) await p.wait(100);
  done(tab.linkedBrowser.contentTitle);
})().catch(error => done(String(error)));
"""

SELECT = r"""
const done = arguments[arguments.length - 1];
window.getSelection().selectAllChildren(document.getElementById("text"));
done(String(window.getSelection()));
"""

RANKED = r"""
const done = arguments[arguments.length - 1];
(async () => {
  p.shortcut("k", "KeyK", 75);
  for (let i = 0; i < 30 && document.getElementById("lima-search-context").hidden; i++) await p.wait(50);
  await p.wait(300);
  const groups = [...document.querySelectorAll("#lima-search-results .lima-s-section")].map(section => ({
    title: section.querySelector(".lima-s-group")?.textContent, keys: [...section.querySelectorAll("[role=option]")].map(row => row.dataset.key) }));
  const fitting = groups.find(group => group.title === "For the selection");
  // Format JSON ran earlier, so it may sit in Recent too.
  const top = groups.flatMap(group => group.keys);
  done({ chip: document.getElementById("lima-search-context").textContent, fitting: fitting?.keys ?? null, top, groups: groups.map(group => group.title), rows: p.rows().length });
})().catch(error => done(String(error)));
"""

THEME = r"""
const done = arguments[arguments.length - 1];
Services.prefs.setStringPref("lima.theme", arguments[0]);
setTimeout(() => done(document.getElementById("lima-search-scrim").getAttribute("lima-theme")), 300);
"""

OPEN_FOR_SHOT = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  LimaSearchPanel.panelFor(window)?.close({ restoreFocus: false });
  LimaSearchPanel.open(window, "");
  await p.wait(300);
  if (arguments[0]) {
    await p.type(arguments[0]);
    if (arguments[1]) { p.press("Enter"); await p.wait(300); }
  }
  await p.wait(300);
  done(true);
})().catch(error => done(String(error)));
"""


class Page(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(PAGE)


def shoot(lima, name):
    lima.send("Marionette:SetContext", {"value": "chrome"})
    shot = lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
    SHOTS.mkdir(parents=True, exist_ok=True)
    (SHOTS / f"{name}.png").write_bytes(base64.b64decode(shot))


def main(app):
    failures = []

    def expect(name, ok, detail):
        print(f"{'ok  ' if ok else 'FAIL'} {name}: {detail}")
        if not ok:
            failures.append(name)

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with tempfile.TemporaryDirectory(prefix="lima-palette-", dir="/tmp") as directory:
            lima = Lima(app, Path(directory))

            def chrome(script, args=()):
                return run_script(lima.send, "chrome", HELPERS + script, list(args))
            try:
                lima.start()
                lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 820})
                assert lima.run(SETUP) is True
                # Budgets are for an Apple silicon Mac; a slower machine (a CI
                # runner) scales them by the same calibration as perf_budgets.py.
                scale = max(1.0, run_script(lima.send, "chrome", "const done = arguments[arguments.length - 1]; done((() => {" + CALIBRATE + "})());", []) / CHROME_REFERENCE_CALIBRATION_MS)
                visible, first = 50 * scale, 75 * scale
                out = chrome(PALETTE)
                if isinstance(out, str):
                    raise RuntimeError(out)
                expect("⌘K opens Lima Search, with no mode", out["opened"], out["opened"])
                expect("⌘K again closes it", out["toggled"], out["toggled"])
                expect("⌘T opens the same panel", out["tOpens"], out["placeholder"])
                expect(f"panel visible under {visible:.0f} ms", (out["openMs"] or 999) < visible, f"{out['openMs']:.1f} ms")
                expect(f"first results under {first:.0f} ms", (out["firstMs"] or 999) < first, f"{out['firstMs']:.1f} ms")
                expect("780 px panel with the preview", out["width"] == 780, out["width"])
                expect("empty panel shows at most eight rows", out["emptyRows"] <= 8, out["emptyRows"])
                expect("a new profile's first Search offers first steps", {"cmd:import-bookmarks", "cmd:welcome-tour", "cmd:settings"} <= set(out["starters"]), out["starters"])
                expect("clear all puts Clear All first", out["clearAll"] == "cmd:clear-all", out["clearAll"])
                for word in ("tutorial", "tour", "onboarding", "welcome", "help"):
                    key = out["tutorial"] if word == "tutorial" else out[f"lead-{word}"]
                    expect(f"{word} offers the Welcome Tour first", key == "cmd:welcome-tour", key)
                expect("an alias ranks in the one list", out["aliasInList"], out["aliasInList"])
                expect("> narrows to commands", out["narrowed"], out["narrowed"])
                expect("> lists every command", out["commandRows"] >= 30, out["commandRows"])
                expect("shortcuts show as keycaps", out["keycaps"] == ["⌘", "T"], out["keycaps"])
                expect("alias tidy finds Clean Up Tabs", out["alias"] == "cmd:cleanup", out["alias"])
                expect("⌫ leaves the > scope", out["unscoped"], out["unscoped"])
                expect("Format JSON ranks first", out["formatFirst"] == "cmd:format-json", out["formatFirst"])
                expect("inline form opens, focused", out["formOpen"], out["formOpen"])
                expect("optional fields under More options", out["moreOptions"] == "More options", out["moreOptions"])
                expect("Return runs it", (out["result"] or "").startswith('{\n  "apple"'), repr(out["result"]))
                expect("result offers Copy and Save to Notebook", {"Copy", "Save to Notebook"} <= set(out["resultActions"]), out["resultActions"])
                shoot(lima, "palette-form-light")

                checks = chrome(CHECKS)
                if isinstance(checks, str):
                    raise RuntimeError(checks)
                expect("Escape folds the form", checks["collapsed"], checks["collapsed"])
                expect("set volume puts Set Volume first", checks["volumeFirst"] == "cmd:volume", checks["volumeFirst"])
                expect("validation in words", checks["volumeError"] == ["Use 100 or less."], checks["volumeError"])
                expect("setting found by name", checks["setting"] == "set:tab-previews", checks["setting"])
                expect("setting shows its switch", checks["switch"], checks["switch"])
                expect("Return flips it in place", checks["toggled"] and checks["restored"], (checks["toggled"], checks["restored"]))
                expect("all-windows clear: no question, one Undo", not checks["allWindows"]["asked"] and checks["allWindows"]["closed"] and checks["allWindows"]["undo"], checks["allWindows"])
                expect(f"search panel visible under {visible:.0f} ms", (checks["searchOpenMs"] or 999) < visible, f"{checks['searchOpenMs']:.1f} ms")
                expect(f"search first results under {first:.0f} ms", (checks["searchFirstMs"] or 999) < first, f"{checks['searchFirstMs']:.1f} ms")
                expect("@ shows the scopes", checks["scopes"][:9] == ["@tabs", "@notes", "@cookbook", "@history", "@bookmarks", "@files", "@apps", "@clipboard", "@mcp"], checks["scopes"])
                expect("settings searchable from Search", checks["settingInSearch"], checks["settingInSearch"])
                expect("the footer names ⌘↩ new tab and ⌘L this tab", all(part in checks["pageFoot"] for part in ("⌘↩ new tab", "⌘L this tab", "→ actions")), checks["pageFoot"])
                expect("undo puts Undo History first", checks["undoFirst"] == "cmd:undo-history", checks["undoFirst"])
                expect("the undo history lists the action", checks["undoListed"], checks["undoListed"])
                expect("its Undo runs once and says Undone", checks["undone"] == 1 and checks["undoneShown"] and checks["undoneOnce"],
                       (checks["undone"], checks["undoneShown"], checks["undoneOnce"]))

                pv = chrome(PREVIEW, [f"http://127.0.0.1:{server.server_port}/"])
                if isinstance(pv, str):
                    raise RuntimeError(pv)
                expect("wide panel over the page area, 72 px down", pv["wide"] and pv["centred"] and pv["top"] == 72, (pv["wide"], pv["centred"], pv["top"]))
                expect("the empty panel previews its first row", pv["emptyPreview"], pv["emptyPreview"])
                expect("a tab's preview offers Switch, Duplicate, Move", pv["tabButtons"][:3] == ["Switch to tab", "Duplicate", "Move to folder…"], pv["tabButtons"])
                expect("rows are 36 px", pv["rowHeight"] == 36, pv["rowHeight"])
                expect("→ moves into the preview's buttons, ← back", pv["intoButtons"] and pv["backToList"], (pv["intoButtons"], pv["backToList"]))
                expect("a command's preview offers Run", (pv["commandButtons"] or [None])[0] == "Run", pv["commandButtons"])
                expect("@ shows scope chips and keys", "Cookbook" in pv["chips"] and pv["keys"] == 7, (pv["chips"], pv["keys"]))
                expect("a scope titles the list with its count", pv["listTitle"].startswith("Tabs · "), pv["listTitle"])
                expect("no results: Try instead, web first", str(pv["tryInstead"]).startswith("try:web,try:tabs") and pv["noneMark"], (pv["tryInstead"], pv["noneMark"]))
                expect("esc closes at once", pv["closed"], pv["closed"])
                expect("after ⌘L, esc closes and leaves the address", pv["addressClosed"], (pv["addressShown"], pv["addressClosed"]))
                expect("esc leaves the preview's buttons first, then closes", pv["backFirst"] is not False and pv["thenClosed"], (pv["backFirst"], pv["thenClosed"]))
                expect("under 900 px: a 560 px list", pv["narrowWidth"] == 560 and pv["narrowPreview"] == 0, (pv["narrowWidth"], pv["narrowPreview"]))

                title = chrome(CONTEXT, [f"http://127.0.0.1:{server.server_port}/"])
                expect("fixture page loads", title == "Fixture page", title)
                url = f"http://127.0.0.1:{server.server_port}/"
                lima.send("Marionette:SetContext", {"value": "content"})
                handles = lima.send("WebDriver:GetWindowHandles", {})
                for handle in (handles.get("value", []) if isinstance(handles, dict) else handles):
                    lima.send("WebDriver:SwitchToWindow", {"handle": handle})
                    if lima.send("WebDriver:GetCurrentURL", {})["value"] == url:
                        break
                selected = run_script(lima.send, "content", SELECT)
                ranked = chrome(RANKED)
                expect("selected text ranks matching commands", isinstance(ranked, dict) and ranked["fitting"] and "cmd:save-selection" in ranked["fitting"] and "cmd:format-json" in ranked["top"],
                       ranked if not isinstance(ranked, dict) else (selected, ranked["chip"], ranked["fitting"], ranked["groups"]))
                expect("still at most eight rows", isinstance(ranked, dict) and ranked["rows"] <= 8, ranked if not isinstance(ranked, dict) else ranked["rows"])
                shoot(lima, "palette-context-light")

                for theme in ("light", "dark"):
                    chrome(THEME, [theme])
                    chrome(OPEN_FOR_SHOT, ["", False])
                    shoot(lima, f"palette-empty-{theme}")
                    chrome(OPEN_FOR_SHOT, ["tab", False])
                    shoot(lima, f"palette-query-{theme}")
                    chrome(OPEN_FOR_SHOT, [">", False])
                    shoot(lima, f"palette-commands-{theme}")
                    chrome(OPEN_FOR_SHOT, ["15% of 1850", False])
                    shoot(lima, f"palette-answer-{theme}")
                    chrome(OPEN_FOR_SHOT, [">uuid", True])
                    shoot(lima, f"palette-result-{theme}")
            finally:
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()
        server.shutdown()
    if failures:
        print(f"\n{len(failures)} Lima Search check(s) failed: {', '.join(failures)}")
        sys.exit(1)
    print(f"\nLima Search passed. Screenshots in {SHOTS}")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
