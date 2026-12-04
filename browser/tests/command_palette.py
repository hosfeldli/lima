#!/usr/bin/env python3
"""The command palette in a packaged Lima: ⌘K opens it within budget, an
alias finds a command, a command runs from its inline form, settings change
in place, the selection ranks matching commands, and Search shows its
scopes. Screenshots of the palette (light and dark) go to build/palette/.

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
    press(key, modifiers = {}, target = null) {
      (target ?? this.input()).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }));
    },
    async type(text) {
      const field = this.input();
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await this.wait(150);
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
  // ⌘K opens the palette from anywhere in the window.
  { // A trusted ⌘K, as a person would press it; Lima binds it with a <key> element.
    const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
    tip.beginInputTransactionForTests(window);
    const meta = new KeyboardEvent("", { key: "Meta", code: "MetaLeft" });
    const k = new KeyboardEvent("", { key: "k", code: "KeyK", keyCode: 75 });
    tip.keydown(meta); tip.keydown(k); tip.keyup(k); tip.keyup(meta);
  }
  await p.wait(250);
  const metrics = LimaSearchPanel.metrics(window);
  const token = document.getElementById("lima-search-scope");
  out.opened = document.getElementById("lima-search-scrim").hidden === false && token.dataset.target === "commands";
  out.openMs = metrics.open;
  out.firstMs = metrics.local;
  out.width = Math.round(document.getElementById("lima-search").getBoundingClientRect().width);
  out.emptyRows = p.rows().length;
  out.shortcut = !!document.querySelector('#lima-search-results [data-key="cmd:new-tab"] .lima-s-shortcut');

  // An alias: "tidy" finds Clean Up Tabs.
  await p.type("tidy");
  out.alias = p.rows()[0]?.dataset.key;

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

  // Close Temporary Tabs in All Windows asks first.
  await p.type("close temporary tabs in all windows");
  p.press("Enter");
  await p.wait(100);
  out.confirm = document.getElementById("lima-search-status")?.dataset.tone === "ask";
  p.press("Escape");
  p.press("Escape");
  p.press("Escape");
  await p.wait(100);

  // Search (⌘T's panel): typing @ offers the scopes; a setting shows in All.
  LimaSearchPanel.open(window, "");
  await p.wait(100);
  out.searchOpenMs = LimaSearchPanel.metrics(window).open;
  await p.type("@");
  out.scopes = [...document.querySelectorAll("#lima-search-scope-hint .lima-s-hint-scope")].map(node => node.textContent);
  await p.type("tab previews");
  out.settingInSearch = p.rows().some(row => row.dataset.key === "set:tab-previews");
  out.searchFirstMs = LimaSearchPanel.metrics(window).local;
  p.press("Escape");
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
  { // A trusted ⌘K, as a person would press it; Lima binds it with a <key> element.
    const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
    tip.beginInputTransactionForTests(window);
    const meta = new KeyboardEvent("", { key: "Meta", code: "MetaLeft" });
    const k = new KeyboardEvent("", { key: "k", code: "KeyK", keyCode: 75 });
    tip.keydown(meta); tip.keydown(k); tip.keyup(k); tip.keyup(meta);
  }
  for (let i = 0; i < 30 && document.getElementById("lima-search-context").hidden; i++) await p.wait(50);
  const groups = [...document.querySelectorAll("#lima-search-results .lima-s-section")].map(section => ({
    title: section.querySelector(".lima-s-group")?.textContent, keys: [...section.querySelectorAll("[role=option]")].map(row => row.dataset.key) }));
  const fitting = groups.find(group => group.title === "For the selection");
  // Format JSON ran earlier, so it may sit in Recent above the selection's group.
  const top = groups.filter(group => group.title !== "All commands").flatMap(group => group.keys);
  done({ chip: document.getElementById("lima-search-context").textContent, fitting: fitting?.keys ?? null, top, groups: groups.map(group => group.title) });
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
  LimaSearchPanel.open(window, "", { target: "commands" });
  await p.wait(300);
  if (arguments[0]) {
    await p.type(arguments[0]);
    if (arguments[1]) { p.press("Enter"); await p.wait(300); }
  }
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
                expect("⌘K opens the palette", out["opened"], out["opened"])
                expect(f"panel visible under {visible:.0f} ms", (out["openMs"] or 999) < visible, f"{out['openMs']:.1f} ms")
                expect(f"first results under {first:.0f} ms", (out["firstMs"] or 999) < first, f"{out['firstMs']:.1f} ms")
                expect("560 px panel", out["width"] == 560, out["width"])
                expect("empty palette lists every command", out["emptyRows"] >= 30, out["emptyRows"])
                expect("shortcuts show", out["shortcut"], out["shortcut"])
                expect("alias tidy finds Clean Up Tabs", out["alias"] == "cmd:cleanup", out["alias"])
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
                expect("validation in words", checks["volumeError"] == ["Use 100 or less."], checks["volumeError"])
                expect("setting found by name", checks["setting"] == "set:tab-previews", checks["setting"])
                expect("setting shows its switch", checks["switch"], checks["switch"])
                expect("Return flips it in place", checks["toggled"] and checks["restored"], (checks["toggled"], checks["restored"]))
                expect("all-windows clear asks first", checks["confirm"], checks["confirm"])
                expect(f"search panel visible under {visible:.0f} ms", (checks["searchOpenMs"] or 999) < visible, f"{checks['searchOpenMs']:.1f} ms")
                expect(f"search first results under {first:.0f} ms", (checks["searchFirstMs"] or 999) < first, f"{checks['searchFirstMs']:.1f} ms")
                expect("@ shows the scopes", checks["scopes"][:8] == ["@tabs", "@notes", "@history", "@bookmarks", "@files", "@apps", "@clipboard", "@mcp"], checks["scopes"])
                expect("settings searchable from Search", checks["settingInSearch"], checks["settingInSearch"])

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
                shoot(lima, "palette-context-light")

                for theme in ("light", "dark"):
                    chrome(THEME, [theme])
                    chrome(OPEN_FOR_SHOT, ["", False])
                    shoot(lima, f"palette-empty-{theme}")
                    chrome(OPEN_FOR_SHOT, ["tab", False])
                    shoot(lima, f"palette-query-{theme}")
                    chrome(OPEN_FOR_SHOT, ["uuid", True])
                    shoot(lima, f"palette-result-{theme}")
            finally:
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()
        server.shutdown()
    if failures:
        print(f"\n{len(failures)} palette check(s) failed: {', '.join(failures)}")
        sys.exit(1)
    print(f"\nCommand palette passed. Screenshots in {SHOTS}")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
