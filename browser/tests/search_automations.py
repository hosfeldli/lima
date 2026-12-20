#!/usr/bin/env python3
"""Search and ⌘K in a packaged Lima: an open tab becomes Switch to Tab (in
Lima Search and in Zen's ⌘T address field), ⌥Return still opens a new tab,
the calculator answers and keeps its history until history is cleared,
site settings change from ⌘K, and an automation (open two pages, then
Cleanup) runs from ⌘K. Screenshots go to build/search-automations/.

  python3 browser/tests/search_automations.py build/Lima.app
"""
import base64
import http.server
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima
from source_smoke import run_script

ROOT = Path(__file__).resolve().parents[2]
SHOTS = ROOT / "build" / "search-automations"

SETUP = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 120 && !window.limaAttached; i++) await new Promise(resolve => setTimeout(resolve, 250));
  await gZenStartup.promiseInitialized;
  done(true);
})().catch(error => done(String(error)));
"""

HELPERS = r"""
const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
const p = {
  wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
  rows: () => [...document.querySelectorAll("#lima-search-results [role=option]")],
  input: () => document.getElementById("lima-search-input"),
  press(key, modifiers = {}, target = null) {
    (target ?? this.input()).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }));
  },
  async type(text) {
    const field = this.input();
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await this.wait(200);
  },
  trusted(key, code, keyCode, { meta = false } = {}) {
    const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
    tip.beginInputTransactionForTests(window);
    const metaKey = new KeyboardEvent("", { key: "Meta", code: "MetaLeft" });
    const event = new KeyboardEvent("", { key, code, keyCode });
    if (meta) tip.keydown(metaKey);
    tip.keydown(event); tip.keyup(event);
    if (meta) tip.keyup(metaKey);
  },
  async load(url, title) {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    for (let i = 0; i < 100 && tab.linkedBrowser.contentTitle !== title; i++) await this.wait(100);
    return tab;
  },
  count: url => gBrowser.tabs.filter(tab => !tab.closing && tabURL(tab) === url).length,
};
"""

SWITCH = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const [alpha] = arguments;
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const out = {};
  const tab = await p.load(alpha, "Switch Fixture Alpha");
  const other = await p.load("about:blank", "");
  gBrowser.selectedTab = other;
  await p.wait(200);
  const count = gBrowser.tabs.length;

  // Lima Search: the open tab is row one, as Switch to Tab, and Return switches.
  LimaSearchPanel.open(window, "");
  await p.type("switch fixture");
  out.first = p.rows()[0]?.dataset.key?.startsWith("tab:");
  out.hint = p.rows()[0]?.querySelector(".lima-s-sub")?.textContent;
  out.foot = document.getElementById("lima-search-foot").textContent;
  p.press("Enter");
  await p.wait(300);
  out.switched = gBrowser.selectedTab === tab && gBrowser.tabs.length === count;

  // By site: the address of an open site.
  gBrowser.selectedTab = other;
  LimaSearchPanel.open(window, "");
  await p.type(new URL(alpha).host);
  out.bySite = p.rows()[0]?.dataset.key?.startsWith("tab:") && /Switch to tab/.test(p.rows()[0]?.textContent);
  p.press("Escape");
  p.press("Escape");

  // ⌥Return opens a new tab anyway.
  gBrowser.selectedTab = other;
  LimaSearchPanel.open(window, "");
  await p.type("switch fixture");
  p.press("Enter", { altKey: true });
  await p.wait(800);
  out.altNew = gBrowser.tabs.length === count + 1 && gBrowser.selectedTab !== tab && p.count(alpha) === 2;
  gBrowser.removeTab(gBrowser.selectedTab, { animate: false });

  // Zen's ⌘T address field: the open tab is the first result and Return switches.
  gBrowser.selectedTab = other;
  await p.wait(200);
  const before = gBrowser.tabs.length;
  p.trusted("t", "KeyT", 84, { meta: true });
  await p.wait(500);
  gURLBar.search("switch fixture");
  const context = await Promise.race([gURLBar.lastQueryContextPromise, p.wait(4000)]);
  await p.wait(300);
  const result = context?.results?.[0] ?? gURLBar.view.getResultAtIndex?.(0);
  out.urlbarFirst = result?.providerName === "LimaSwitchToTab" && result.heuristic;
  out.urlbarResult = result ? `${result.providerName} heuristic=${result.heuristic}` : String(context && Object.keys(context));
  p.trusted("Enter", "Enter", 13);
  await p.wait(600);
  out.urlbarSwitched = gBrowser.selectedTab === tab && gBrowser.tabs.length <= before;
  out.urlbarDetail = { selected: gBrowser.selectedTab.label, tabs: gBrowser.tabs.length, before, result: out.urlbarResult };
  done(out);
})().catch(error => done(String(error) + error.stack));
"""

CALCULATOR = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const out = {};
  Services.prefs.clearUserPref("lima.calculator.history");
  LimaSearchPanel.open(window, "");
  for (const [text, answer] of [["15% of 80", "12"], ["5 km to mi", "3.106856 mi"], ["0xff + 1", "256"], ["(1+2)(3+4)", "21"]]) {
    await p.type(text);
    const row = p.rows()[0];
    out[text] = row?.dataset.key?.startsWith("tool:") && row.querySelector(".lima-s-title")?.textContent === answer;
  }
  await p.type("15% of 80");
  out.firstMs = LimaSearchPanel.metrics(window).local;
  p.press("Enter");
  await p.wait(150);
  out.saved = JSON.parse(Services.prefs.getStringPref("lima.calculator.history", "[]"))[0]?.expression;
  await p.type("lima browser");
  out.silent = !p.rows().some(row => row.dataset.key?.startsWith("tool:"));
  p.press("Escape");
  p.press("Escape");
  // ⌘K → Calculator: the answer and recent calculations.
  LimaSearchPanel.open(window, "", { target: "commands" });
  await p.type("calculator");
  p.press("Enter");
  await p.wait(400);
  out.calculatorOpens = p.input().value.startsWith("=") && document.getElementById("lima-search-scope").hidden;
  out.recent = p.rows().map(row => row.dataset.key);
  done(out);
})().catch(error => done(String(error) + error.stack));
"""

CLEAR = r"""
const done = arguments[arguments.length - 1];
// Escape clears the query, then closes.
for (let i = 0; i < 2; i++) document.getElementById("lima-search-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
Services.obs.notifyObservers(null, "browser:purge-session-history");
done(!Services.prefs.prefHasUserValue("lima.calculator.history"));
"""

SITE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const [alpha] = arguments;
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const { SitePermissions } = ChromeUtils.importESModule("resource:///modules/SitePermissions.sys.mjs");
  const out = {};
  const principal = Services.scriptSecurityManager.createContentPrincipalFromOrigin(new URL(alpha).origin);
  LimaSearchPanel.open(window, "", { target: "commands" });
  await p.type("block camera 127.0.0.1");
  out.rows = p.rows().map(row => row.querySelector(".lima-s-title")?.textContent);
  p.press("Enter");
  await p.wait(300);
  out.blocked = SitePermissions.getForPrincipal(principal, "camera").state === SitePermissions.BLOCK;
  LimaSearchPanel.open(window, "", { target: "commands" });
  await p.type("camera for 127.0.0.1");
  const ask = p.rows().find(row => /^Always Ask for Camera/.test(row.querySelector(".lima-s-title")?.textContent ?? ""));
  ask?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  await p.wait(300);
  out.reset = SitePermissions.getForPrincipal(principal, "camera").state === SitePermissions.UNKNOWN;
  // "site settings": the current site's permissions, in place.
  gBrowser.selectedTab = gBrowser.tabs.find(tab => tab.linkedBrowser.currentURI.spec === alpha);
  await p.wait(200);
  LimaSearchPanel.open(window, "", { target: "commands" });
  await p.type("site settings");
  out.siteSettings = p.rows().map(row => row.querySelector(".lima-s-title")?.textContent).slice(0, 4);
  done(out);
})().catch(error => done(String(error) + error.stack));
"""

AUTOMATION = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const [alpha, beta] = arguments;
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const { LimaAutomations } = ChromeUtils.importESModule("resource://lima/LimaAutomations.sys.mjs");
  const out = {};
  // Escape clears the query, then closes.
for (let i = 0; i < 2; i++) document.getElementById("lima-search-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  const automation = { id: "packaged-test", title: "Open Fixtures and Tidy Up", trigger: { kind: "command" }, enabled: true,
    steps: [{ id: "s1", type: "openURLs", urls: [alpha, beta] }, { id: "s2", type: "cleanup" }], createdAt: Date.now(), updatedAt: Date.now() };
  await LimaBridge.request("automation.save", { automation });
  await LimaAutomations.sync();
  out.alphaBefore = p.count(alpha);
  const grouped = () => gBrowser.tabs.filter(tab => [alpha, beta].includes(tabURL(tab)) && tab.group?.hasAttribute("lima-automatic-group")).length;
  out.groupedBefore = grouped();
  LimaSearchPanel.open(window, "", { target: "commands" });
  await p.type("open fixtures and tidy");
  out.command = p.rows()[0]?.dataset.key;
  out.summary = p.rows()[0]?.querySelector(".lima-s-sub")?.textContent;
  p.press("Enter");
  let run = null;
  for (let i = 0; i < 80 && !run; i++) {
    await p.wait(150);
    run = (await LimaBridge.request("automation.get", { id: "packaged-test" })).runs?.at(-1) ?? null;
  }
  await p.wait(800);
  out.run = run;
  out.alphaAfter = p.count(alpha);
  out.betaAfter = p.count(beta);
  out.groupedAfter = grouped();
  if (out.alphaAfter !== 1) {
    out.alphaTabs = gBrowser.tabs.filter(tab => tabURL(tab) === alpha).map(tab => ({ pinned: tab.pinned, group: tab.group?.label ?? null,
      selected: tab.selected, busy: tab.hasAttribute("busy"), label: tab.label, essential: tab.hasAttribute("zen-essential") }));
  }

  // A failing step stops the run and says which and why.
  const broken = { ...automation, id: "packaged-broken", title: "Open a Missing Folder", steps: [{ id: "f1", type: "openFolder", folder: "Nope" }, { id: "f2", type: "cleanup" }] };
  const outcome = await LimaAutomations.run(window, broken, { trigger: "preview" });
  out.failure = LimaAutomations.failureText(outcome);
  out.failedStep = outcome.failedStep;
  done(out);
})().catch(error => done(String(error) + error.stack));
"""

EDITOR = r"""
const done = arguments[arguments.length - 1];
(async () => {
  Services.prefs.setStringPref("lima.theme", arguments[0]);
  for (const tab of gBrowser.tabs.filter(tab => tab.linkedBrowser.currentURI.spec.startsWith("about:lima"))) gBrowser.removeTab(tab, { animate: false });
  const tab = gBrowser.addTab("about:lima?view=automations&automation=packaged-test",
    { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = tab;
  await p.wait(2500);
  done(true);
})().catch(error => done(String(error)));
"""

PALETTE_SHOT = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  Services.prefs.setStringPref("lima.theme", arguments[0]);
  LimaSearchPanel.open(window, "", arguments[2] ? { target: "commands" } : {});
  await p.type(arguments[1]);
  await p.wait(300);
  done(true);
})().catch(error => done(String(error)));
"""


class Page(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        title = "Switch Fixture Alpha" if self.path.startswith("/alpha") else "Beta Fixture"
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(f"<!doctype html><meta charset=utf-8><title>{title}</title><p>{title}</p>".encode())


def main(app):
    failures = []

    def expect(name, ok, detail):
        print(f"{'ok  ' if ok else 'FAIL'} {name}: {detail}")
        if not ok:
            failures.append(name)

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        alpha = f"http://127.0.0.1:{server.server_port}/alpha"
        beta = f"http://127.0.0.1:{server.server_port}/beta"
        with tempfile.TemporaryDirectory(prefix="lima-search-auto-", dir="/tmp") as directory:
            lima = Lima(app, Path(directory))

            def chrome(script, args=()):
                out = run_script(lima.send, "chrome", HELPERS + script, list(args))
                if isinstance(out, str) and ("Error" in out or "error" in out):
                    raise RuntimeError(out)
                return out

            def shoot(name):
                lima.send("Marionette:SetContext", {"value": "chrome"})
                shot = lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
                SHOTS.mkdir(parents=True, exist_ok=True)
                (SHOTS / f"{name}.png").write_bytes(base64.b64decode(shot))
            try:
                lima.start()
                lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 820})
                assert lima.run(SETUP) is True

                out = chrome(SWITCH, [alpha])
                expect("an open tab is row one", out["first"], out["first"])
                expect("it says Switch to tab", (out["hint"] or "").startswith("Switch to tab"), out["hint"])
                expect("the footer offers ⌘↩ new tab", "new tab" in out["foot"].lower(), out["foot"])
                expect("Return switches, no duplicate", out["switched"], out["switched"])
                expect("the site's address finds its tab", out["bySite"], out["bySite"])
                expect("⌥Return opens a new tab", out["altNew"], out["altNew"])
                expect("⌘T's address field puts the tab first", out["urlbarFirst"], out["urlbarDetail"])
                expect("⌘T's Return switches to it", out["urlbarSwitched"], out["urlbarDetail"])

                calc = chrome(CALCULATOR)
                for text in ["15% of 80", "5 km to mi", "0xff + 1", "(1+2)(3+4)"]:
                    expect(f"answers {text}", calc[text], calc[text])
                expect("answers within the 75 ms budget", (calc["firstMs"] or 999) < 75, calc["firstMs"])
                expect("Return copies and remembers it", calc["saved"] == "15% of 80", calc["saved"])
                expect("no answer for a search", calc["silent"], calc["silent"])
                expect("⌘K → Calculator opens it with recent answers", calc["calculatorOpens"] and "calc:15% of 80" in calc["recent"], calc["recent"])
                for theme in ("light", "dark"):
                    chrome(PALETTE_SHOT, [theme, "= 3pm PST in Tokyo", False])
                    shoot(f"calculator-{theme}")
                    chrome(PALETTE_SHOT, [theme, "switch fixture", False])
                    shoot(f"switch-to-tab-{theme}")
                expect("clearing history clears calculations", chrome(CLEAR), True)

                site = chrome(SITE, [alpha])
                expect("site + permission offers commands", any((row or "").startswith("Block Camera on 127.0.0.1") for row in site["rows"]), site["rows"])
                expect("Block changes the permission", site["blocked"], site["blocked"])
                expect("Always Ask resets it", site["reset"], site["reset"])
                expect("site settings lists the site's permissions", any((row or "").startswith("Camera on 127.0.0.1") for row in site["siteSettings"]), site["siteSettings"])
                for theme in ("light", "dark"):
                    chrome(PALETTE_SHOT, [theme, "camera for 127.0.0.1", True])
                    shoot(f"site-settings-{theme}")

                auto = chrome(AUTOMATION, [alpha, beta])
                expect("the automation is a ⌘K command", auto["command"] == "cmd:automation:packaged-test", (auto["command"], auto["summary"]))
                expect("it runs from ⌘K and succeeds", bool(auto["run"]) and auto["run"]["ok"] and auto["run"]["stepsDone"] == 2, auto["run"])
                expect("it opened both pages, then Cleanup tidied them (closed a duplicate or grouped them)",
                       auto["betaAfter"] == 1 and auto["alphaAfter"] >= 1 and (auto["alphaAfter"] < auto["alphaBefore"] + 1 or auto["groupedAfter"] > auto["groupedBefore"]), auto)
                expect("a failed step says which and why", auto["failedStep"] == 1 and "no folder named “Nope”" in auto["failure"], auto["failure"])
                for theme in ("light", "dark"):
                    chrome(EDITOR, [theme])
                    shoot(f"automation-editor-{theme}")
            finally:
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()
        server.shutdown()
    if failures:
        print(f"\n{len(failures)} check(s) failed: {', '.join(failures)}")
        sys.exit(1)
    print(f"\nSearch and automations passed. Screenshots in {SHOTS}")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
