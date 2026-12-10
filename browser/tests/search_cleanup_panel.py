#!/usr/bin/env python3
"""Search-page cleanup in the site panel, and ⌥-click link previews in Glance.

A loopback server stands in for www.google.com (network.dns.localDomains), so
Lima's real cleanup runs on a results page with one AI Overview and two ads.
The site panel says "Lima hid 1 AI answer and 2 ads on this page", and its
switch shows and hides them again for this site without a reload.

With "⌥-click links from search results and link lists to preview them" on,
⌥-click on a result opens Zen's Glance; a plain click still navigates, and
Zen's own Glance key (⇧) still works. With it off, ⌥-click does nothing new.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import base64
import json
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima, run_script

RESULTS = """<!doctype html><meta charset="utf-8"><title>lima - Search</title>
<body style="font:15px system-ui;margin:24px">
<div id="rcnt"><div id="center_col">
<div id="tads" aria-label="Ads"><div data-text-ad="1"><a href="/ad1">Sponsored one</a></div><div data-text-ad="1"><a href="/ad2">Sponsored two</a></div></div>
<div id="ai"><div data-subtree="aimc"><h2>AI Overview</h2><p>A made-up answer.</p></div></div>
<div id="rso">
<div><a id="first" href="/page/1"><h3>First result</h3></a></div>
<div><a id="second" href="/page/2"><h3>Second result</h3></a></div>
<div><a id="third" href="/page/3"><h3>Third result</h3></a></div>
</div></div></div>"""

PAGE = """<!doctype html><meta charset="utf-8"><title>Result page</title><body style="font:15px system-ui">A result page."""


class Pages(BaseHTTPRequestHandler):
    def do_GET(self):
        body = (RESULTS if self.path.startswith("/search") else PAGE).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


# Search-page cleanup is checked on its own: with ad blocking on, uBlock
# Origin would hide the results page's ads whatever cleanup does
# (ad_blocking.py checks the two together in the site panel).
SETUP = """
const done = arguments[arguments.length - 1];
Services.prefs.setStringPref("network.dns.localDomains", "www.google.com");
Services.prefs.setBoolPref("dom.security.https_first", false);
Services.prefs.setBoolPref("dom.security.https_first_schemeless", false);
Services.prefs.setBoolPref("network.stricttransportsecurity.preloadlist", false);
Services.prefs.setStringPref("zen.glance.activation-method", "shift");
const { LimaAdBlock } = ChromeUtils.importESModule("resource://lima/LimaAdBlock.sys.mjs");
LimaAdBlock.sync().catch(() => {}).then(() => LimaAdBlock.update({ enabled: false })).then(() => done(true), error => done(String(error)));
"""

COMMON = """
const done = arguments[arguments.length - 1];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
async function waitFor(check, message) {
  for (let i = 0; i < 100; i++) { const value = await check(); if (value) return value; await sleep(100); }
  throw new Error(message);
}
const browser = gBrowser.selectedBrowser;
const run = task => task().then(done, error => done({ error: String(error), stack: error.stack }));
"""

PANEL = COMMON + """
const [toggle] = arguments;
run(async () => {
  // Lima's site panel, from the lime button beside the address.
  const { LimaSitePanel } = ChromeUtils.importESModule("resource://lima/LimaSitePanel.sys.mjs");
  const button = document.getElementById("zen-site-data-icon-button");
  // A click right after the panel closed is taken as the one that closed it.
  await sleep(350);
  const shown = new Promise(resolve => window.addEventListener("LimaSitePanelShown", resolve, { once: true, capture: true }));
  button.click();
  await Promise.race([shown, sleep(3000)]);
  assert(LimaSitePanel.isOpen(window), "The lime button didn't open Lima's site panel");
  const section = await waitFor(() => { const node = document.getElementById("lima-site-cleanup"); return node && !node.hidden && node; },
    "The site panel shows nothing about cleanup");
  const label = section.querySelector(".lima-sp-row-label").textContent;
  const tick = getComputedStyle(section.querySelector(".lima-sp-row-glyph")).backgroundColor;
  const pressed = section.querySelector("moz-toggle").pressed;
  if (toggle) section.querySelector("moz-toggle").click();
  await sleep(300);
  const after = section.querySelector(".lima-sp-row-label").textContent;
  await LimaSitePanel.close(window);
  return { label, after, tick, pressed, offSites: Services.prefs.getStringPref("lima.search.cleanOffSites", "") };
});
"""

HIDDEN = """
const done = arguments[arguments.length - 1];
if (!document.getElementById("tads")) { done({ error: location.href + " " + document.body?.textContent.slice(0, 200) }); }
const shown = id => getComputedStyle(document.getElementById(id)).display !== "none";
done({ ads: shown("tads"), ai: shown("ai") && getComputedStyle(document.querySelector("[data-subtree='aimc']")).display !== "none" });
"""

GLANCE_STATE = COMMON + """
const [expectGlance] = arguments;
run(async () => {
  const glancing = () => !!document.querySelector(".tabbrowser-tab[zen-glance-tab]");
  if (expectGlance) await waitFor(glancing, "Glance didn't open: " + Services.console.getMessageArray().slice(-6).map(m => m.message).join(" | ") + [...gBrowser.tabs].map(tab => tab.linkedBrowser?.currentURI?.spec + (tab.selected ? "*" : "")).join(" "));
  else await sleep(1200);
  const open = glancing();
  const url = gBrowser.selectedBrowser.currentURI.spec;
  const tabs = [...gBrowser.tabs].map(tab => tab.linkedBrowser?.currentURI?.spec + (tab.selected ? "*" : "") + (tab.hasAttribute("zen-glance-tab") ? "(glance)" : ""));
  const split = !!document.querySelector("tab-group[split-view-group], .tabbrowser-tab[split-view]") || !!window.gZenViewSplitter?.splitViewActive;
  return { open, url, tabs, split };
});
"""


NAVIGATE = COMMON + """
const [url] = arguments;
run(async () => {
  browser.fixupAndLoadURIString(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  await waitFor(() => browser.currentURI.spec === url && !gBrowser.selectedTab.hasAttribute("busy"), "Didn't load " + url);
  await sleep(300);
  return true;
});
"""


CLOSE_GLANCE = COMMON + """
run(async () => {
  window.gZenGlanceManager.closeGlance({ noAnimation: true });
  await waitFor(() => !document.querySelector(".tabbrowser-tab[zen-glance-tab]"), "Glance didn't close");
  await sleep(300);
  return true;
});
"""


def navigate(lima, url):
    check(chrome(lima, NAVIGATE, [url]), "navigate")


def element(lima, selector):
    lima.send("Marionette:SetContext", {"value": "content"})
    for attempt in range(50):
        try:
            found = lima.send("WebDriver:FindElement", {"using": "css selector", "value": selector})["value"]
            return next(iter(found.values())), found
        except RuntimeError:
            if attempt == 49:
                raise
            time.sleep(.1)


def modified_click(lima, selector, key):
    """A trusted click with a modifier held, as a person makes it."""
    _, found = element(lima, selector)
    keys = [{"type": "keyDown", "value": key}] if key else []
    lima.send("WebDriver:PerformActions", {"actions": [
        {"type": "key", "id": "keyboard", "actions": keys + [{"type": "pause", "duration": 0}] * (4 - len(keys))
         + ([{"type": "keyUp", "value": key}] if key else [{"type": "pause", "duration": 0}])},
        {"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": [
            {"type": "pause", "duration": 0} if key else {"type": "pause", "duration": 0},
            {"type": "pointerMove", "origin": found, "x": 0, "y": 0},
            {"type": "pointerDown", "button": 0},
            {"type": "pointerUp", "button": 0},
            {"type": "pause", "duration": 0}]},
    ]})
    lima.send("WebDriver:ReleaseActions", {})


ALT, SHIFT = "", ""


def check(result, label):
    if isinstance(result, dict) and result.get("error"):
        raise RuntimeError(f"{label}: {result['error']}")
    return result


def chrome(lima, script, args=()):
    return run_script(lima.send, "chrome", script, list(args))


def content(lima, script):
    return run_script(lima.send, "content", script)


def use_new_tab(lima):
    def handles():
        lima.send("Marionette:SetContext", {"value": "content"})
        found = lima.send("WebDriver:GetWindowHandles", {})
        return set(found["value"] if isinstance(found, dict) else found)
    before = handles()
    lima.run('const done = arguments[arguments.length - 1]; gBrowser.selectedTab = gBrowser.addTrustedTab("about:blank"); done(true);')
    for _ in range(50):
        new = handles() - before
        if new:
            lima.send("WebDriver:SwitchToWindow", {"handle": new.pop()})
            return
        time.sleep(.1)
    raise RuntimeError("The new tab never appeared to Marionette")


def screenshot(lima, folder, name):
    if not folder:
        return
    lima.send("Marionette:SetContext", {"value": "chrome"})
    path = Path(folder) / f"{name}.png"
    path.write_bytes(base64.b64decode(lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]))
    print("screenshot", path)


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-search-cleanup-panel-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        with ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            search = f"http://www.google.com:{server.server_address[1]}/search?q=lima"
            results = {}
            try:
                lima.start()
                lima.run(SETUP)
                use_new_tab(lima)

                # Cleanup, and what the site panel says about it.
                navigate(lima, search)
                results["hiddenBefore"] = check(content(lima, HIDDEN), "hidden")
                if results["hiddenBefore"] != {"ads": False, "ai": False}:
                    raise RuntimeError(f"Cleanup didn't hide the AI answer and ads: {results}")
                results["panel"] = check(chrome(lima, PANEL, [True]), "site panel, turning it off")
                if results["panel"]["label"] != "Lima hid 1 AI answer and 2 ads on this page" or not results["panel"]["pressed"]:
                    raise RuntimeError(f"Unexpected site panel line: {results['panel']}")
                if "www.google.com" not in results["panel"]["offSites"]:
                    raise RuntimeError(f"The switch didn't turn cleanup off for the site: {results['panel']}")
                results["shownAfterOff"] = check(content(lima, HIDDEN), "shown")
                if results["shownAfterOff"] != {"ads": True, "ai": True}:
                    raise RuntimeError(f"Turning cleanup off didn't show what it hid: {results}")
                results["panelOff"] = check(chrome(lima, PANEL, [True]), "site panel, turning it on")
                results["hiddenAgain"] = check(content(lima, HIDDEN), "hidden again")
                if results["hiddenAgain"] != {"ads": False, "ai": False} or results["panelOff"]["offSites"]:
                    raise RuntimeError(f"Turning cleanup back on didn't hide them again: {results}")

                # Settings → Browsing: taking Google out of the engine list reaches
                # the page (web content can't read string prefs you've changed).
                lima.run('const done = arguments[arguments.length - 1]; Services.prefs.setStringPref("lima.search.cleanEngines", "bing,duckduckgo"); done(true);')
                navigate(lima, search)
                results["engineOff"] = check(content(lima, HIDDEN), "engine off")
                if results["engineOff"] != {"ads": True, "ai": True}:
                    raise RuntimeError(f"Turning Google off in Settings didn't reach the page: {results}")
                lima.run('const done = arguments[arguments.length - 1]; Services.prefs.clearUserPref("lima.search.cleanEngines"); done(true);')
                navigate(lima, search)
                results["engineOn"] = check(content(lima, HIDDEN), "engine back on")
                if results["engineOn"] != {"ads": False, "ai": False}:
                    raise RuntimeError(f"Restoring the engine list didn't bring cleanup back: {results}")

                # The setting on: ⌥-click on a result previews in Glance instead of Zen's split.
                lima.run('const done = arguments[arguments.length - 1]; Services.prefs.setBoolPref("lima.glance.linkLists", true); done(true);')
                navigate(lima, search)
                modified_click(lima, "#second", ALT)
                results["altOn"] = check(chrome(lima, GLANCE_STATE, [True]), "⌥-click, setting on")
                if results["altOn"]["split"]:
                    raise RuntimeError(f"⌥-click split the view as well: {results['altOn']}")
                screenshot(lima, shots, "glance-alt-click")
                chrome(lima, CLOSE_GLANCE)
                # Zen's own key still opens Glance.
                modified_click(lima, "#third", SHIFT)
                results["zenKey"] = check(chrome(lima, GLANCE_STATE, [True]), "Zen's ⇧-click")
                chrome(lima, CLOSE_GLANCE)
                # A plain click is untouched: it navigates.
                modified_click(lima, "#first", None)
                results["plain"] = check(chrome(lima, GLANCE_STATE, [False]), "plain click")
                if not any(tab.rstrip("*").endswith("/page/1") for tab in results["plain"]["tabs"]):
                    raise RuntimeError(f"A plain click didn't navigate: {results['plain']}")
                # The setting off: ⌥-click is Zen's again (it opens a split view), never Glance.
                lima.run('const done = arguments[arguments.length - 1]; Services.prefs.setBoolPref("lima.glance.linkLists", false); done(true);')
                use_new_tab(lima)
                navigate(lima, search)
                modified_click(lima, "#first", ALT)
                results["altOff"] = check(chrome(lima, GLANCE_STATE, [False]), "⌥-click, setting off")
                if any("/page/1" in tab and "(glance)" in tab for tab in results["altOff"]["tabs"]) or not results["altOff"]["split"]:
                    raise RuntimeError(f"⌥-click didn't do what Zen does with the setting off: {results['altOff']}")
                print(json.dumps(results, indent=2))
            except Exception:
                print(json.dumps(results, indent=2), file=sys.stderr)
                log = Path(folder) / "browser.log"
                if log.exists():
                    print(log.read_text(errors="replace")[-6000:], file=sys.stderr)
                raise
            finally:
                server.shutdown()
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
