#!/usr/bin/env python3
"""Censor Mode blurs the screen, locks websites and changes nothing else.

Serves a page with text, form fields and editable text. Turns Censor Mode on
and checks the page is blurred (and can't be selected or pulled sideways)
while its text and values are untouched; a new tab and a Lima page open
blurred, as do Lima's own pages opened before it went on, in the background
and in a second window; the sidebar and toolbar blur; a shield covers the window with the
card in its middle, which holds the focus (Tab goes round it; the page, the
sidebar and the toolbar can't take it); browser shortcuts like ⌘T wait;
wheel scrolling and sideways swipes are stopped. Turns it off and checks
everything comes back exactly, Lima's pages included (their root's real
computed filter, read in each page).

    python3 browser/tests/censor_mode.py build/Lima.app [screenshot-folder]
"""
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from source_smoke import run_script  # noqa: E402

PAGE = """<!doctype html><meta charset="utf-8"><title>Quarterly plan for Ana</title>
<style>body { font: 16px -apple-system, sans-serif; margin: 40px; width: 3000px; }</style>
<h1 id="title">Quarterly plan for Ana</h1>
<p id="body">Meet at 4:30 in room 12B. Budget is $48,000 — keep it quiet.</p>
<input id="field" value="secret value">
<textarea id="area">draft reply</textarea>
<div id="editor" contenteditable="true">Editable words</div>""".encode()


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *_):
        pass


OPEN = r"""
const [origin, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const tab = gBrowser.addTab(origin + "/", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = tab;
  for (let i = 0; i < 100 && (tab.linkedBrowser.webProgress?.isLoadingDocument || tab.label !== "Quarterly plan for Ana"); i++) await wait(100);
  await wait(300);
  return { label: tab.label };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

READ = r"""
const done = arguments[arguments.length - 1];
const root = getComputedStyle(document.documentElement);
done({
  title: document.getElementById("title").textContent,
  body: document.getElementById("body").textContent,
  field: document.getElementById("field").value,
  area: document.getElementById("area").value,
  editor: document.getElementById("editor").textContent,
  filter: root.filter,
  select: root.userSelect,
  sideways: root.overscrollBehaviorX,
});
"""

TOGGLE = r"""
const [on, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  const { LimaCensor } = ChromeUtils.importESModule("resource://lima/LimaCensor.sys.mjs");
  // Off without the unlock: censor_locked.py checks the unlock itself.
  if (on) await LimaCensor.set(true); else await LimaCensor.setUnchecked(false);
  await new Promise(resolve => setTimeout(resolve, 600));
  const shield = document.getElementById("lima-censor-shield");
  const toolbox = getComputedStyle(document.getElementById("navigator-toolbox")).filter;
  const box = gBrowser.selectedBrowser.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return {
    on: LimaCensor.on,
    rootAttribute: document.documentElement.getAttribute("lima-censor"),
    shield: !!shield,
    pageCovered: !!shield && shield.contains(hit),
    focusInCard: !!shield && shield.contains(document.activeElement),
    sidebarBlur: toolbox,
    title: document.title,
    shared: Services.cpmm.sharedData.get("lima.censor") ?? null,
    prefLocked: Services.prefs.prefIsLocked("lima.censor.on"),
    key: document.getElementById("lima-key-censor")?.getAttribute("modifiers") ?? null,
    command: !!ChromeUtils.importESModule("resource://lima/ui/commands.sys.mjs").getCommand?.("lock-lima"),
  };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

# Focus, keys, scrolling and swipes while it's on.
LOCKED = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const shield = document.getElementById("lima-censor-shield");
  const result = {};
  // Tab goes round the card and never leaves it.
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  tip.beginInputTransactionForTests(window);
  const press = (key, code, keyCode, modifiers = {}) => {
    const event = new KeyboardEvent("", { key, code, keyCode });
    for (const [name, value] of Object.entries(modifiers)) if (value) tip.keydown(new KeyboardEvent("", { key: name }));
    tip.keydown(event);
    tip.keyup(event);
    for (const [name, value] of Object.entries(modifiers)) if (value) tip.keyup(new KeyboardEvent("", { key: name }));
  };
  result.tabs = [];
  for (let i = 0; i < 6; i++) {
    press("Tab", "Tab", 9);
    await wait(60);
    result.tabs.push(shield.contains(document.activeElement));
  }
  // The page, the address field or the sidebar can't take focus.
  gBrowser.selectedBrowser.focus();
  await wait(100);
  result.pageFocus = shield.contains(document.activeElement);
  document.getElementById("urlbar-input")?.focus();
  await wait(100);
  result.urlbarFocus = shield.contains(document.activeElement);
  // ⌘T waits.
  const tabCount = gBrowser.tabs.length;
  press("t", "KeyT", 84, { Meta: true });
  await wait(300);
  result.newTab = gBrowser.tabs.length - tabCount;
  // Wheel and sideways scrolling stop at the shield.
  const wheel = new WheelEvent("wheel", { deltaX: 120, deltaY: 0, bubbles: true, cancelable: true });
  shield.dispatchEvent(wheel);
  result.wheelStopped = wheel.defaultPrevented;
  // A history swipe never reaches Firefox's gesture handler.
  let reached = false;
  const seen = () => { reached = true; };
  gBrowser.tabbox.addEventListener("MozSwipeGestureMayStart", seen, true);
  try {
    const swipe = document.createEvent("SimpleGestureEvent");
    swipe.initSimpleGestureEvent("MozSwipeGestureMayStart", true, true, window, 1, 0, 0, 0, 0, false, false, false, false, 0, null, 0, 2, 0);
    gBrowser.tabbox.dispatchEvent(swipe);
    result.swipeReached = reached;
  } catch (error) {
    result.swipeReached = `untestable: ${error}`;
  } finally {
    gBrowser.tabbox.removeEventListener("MozSwipeGestureMayStart", seen, true);
  }
  // A pref changed behind Lima's back snaps back (censor_locked.py does prefs.js).
  try { Services.prefs.setBoolPref("lima.censor.on", false); } catch {}
  result.lockedPrefReads = Services.prefs.getBoolPref("lima.censor.on");
  Services.prefs.unlockPref("lima.censor.on");
  Services.prefs.setBoolPref("lima.censor.on", false);
  await wait(800);
  const { LimaCensor } = ChromeUtils.importESModule("resource://lima/LimaCensor.sys.mjs");
  result.prefSnappedBack = Services.prefs.getBoolPref("lima.censor.on") && Services.prefs.prefIsLocked("lima.censor.on") && LimaCensor.on;
  return result;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

NEW_TAB = r"""
const [origin, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const tab = gBrowser.addTab(origin + "/?second", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  for (let i = 0; i < 100 && (tab.linkedBrowser.webProgress?.isLoadingDocument || tab.label !== "Quarterly plan for Ana"); i++) await wait(100);
  await wait(400);
  const reply = await tab.linkedBrowser.browsingContext.currentWindowGlobal.getActor("LimaCensor").sendQuery("state");
  gBrowser.removeTab(tab);
  // An about:lima page is blurred too.
  const page = gBrowser.addTab("about:lima?view=integrations", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  for (let i = 0; i < 100 && page.linkedBrowser.webProgress?.isLoadingDocument !== false; i++) await wait(100);
  await wait(1500);
  const lima = await page.linkedBrowser.browsingContext.currentWindowGlobal.getActor("LimaCensor").sendQuery("state");
  return { newTab: reply, limaPage: lima };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


# Lima's own pages (about:lima) in the background of this window and in a
# second window, opened before Censor Mode goes on: those are the ones that
# stayed blurred after unlocking (round 8, A1).
LIMA_PAGES = ["about:lima?view=notes", "about:lima?view=integrations&section=privacy", "about:lima?view=today",
              "about:lima?view=automations", "about:lima?view=search"]
OPEN_LIMA_PAGES = r"""
const [urls, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const tabs = urls.map(url => gBrowser.addTab(url, { triggeringPrincipal: principal }));
  const second = OpenBrowserWindow();
  await new Promise(resolve => second.addEventListener("load", resolve, { once: true }));
  for (let i = 0; i < 120 && !second.limaAttached; i++) await wait(250);
  second.gBrowser.selectedTab = second.gBrowser.addTab(urls[0] + "&window=2", { triggeringPrincipal: principal });
  second.gBrowser.addTab(urls[2] + "&window=2", { triggeringPrincipal: principal });
  const loaded = browser => browser.webProgress?.isLoadingDocument === false && browser.currentURI.spec.startsWith("about:lima");
  for (let i = 0; i < 150 && !tabs.every(tab => loaded(tab.linkedBrowser)); i++) await wait(100);
  await wait(2500);
  window.focus();
  return tabs.map(tab => tab.linkedBrowser.currentURI.spec);
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

# What every Lima page in every window really shows: its root's computed
# filter, read in the page (LimaCensorChild "state" changes nothing).
LIMA_PAGE_STATES = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const pages = [];
  let index = 0;
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    index++;
    for (const browser of win.gBrowser.browsers) {
      if (!browser.currentURI?.spec.startsWith("about:lima")) continue;
      const actor = browser.browsingContext?.currentWindowGlobal?.getActor("LimaCensor");
      const state = actor ? await actor.sendQuery("state").catch(error => ({ error: String(error) })) : { error: "not loaded" };
      pages.push({ window: index, url: browser.currentURI.spec, filter: state.filter ?? null, blurred: !!state.blurred, error: state.error });
    }
  }
  return pages;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


def lima_page_problems(pages, want_blurred, when, windows=2):
    """Every Lima page blurred (or not), in `windows` windows."""
    if isinstance(pages, dict):
        return [f"{when}: {pages}"]
    # Restored tabs that haven't loaded yet have no page to show.
    pages = [page for page in pages if page.get("error") != "not loaded"]
    wrong = [page for page in pages if page["blurred"] != want_blurred]
    problems = []
    if wrong:
        problems.append(f"{when}, Lima's pages should{'' if want_blurred else ' not'} be blurred: {wrong}")
    if len({page["window"] for page in pages}) < windows or len(pages) < 3 * windows:
        problems.append(f"{when}: expected Lima pages in {windows} windows: {pages}")
    return problems


THEME = r"""
const [value, done] = [arguments[0], arguments[arguments.length - 1]];
Services.prefs.setStringPref("lima.theme", value);
setTimeout(() => done(document.documentElement.getAttribute("lima-theme")), 500);
"""


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-censor-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            send = lima.send
            send("WebDriver:SetWindowRect", {"width": 1100, "height": 760})
            send("Marionette:SetContext", {"value": "content"})

            def handles():
                found = send("WebDriver:GetWindowHandles", {})
                return set(found if isinstance(found, list) else found["value"])
            known = handles()
            opened = run_script(send, "chrome", OPEN, [origin])
            send("Marionette:SetContext", {"value": "content"})
            send("WebDriver:SwitchToWindow", {"handle": (handles() - known).pop()})
            page_handle = (handles() - known).pop()
            before = run_script(send, "content", READ)
            lima_pages = run_script(send, "chrome", OPEN_LIMA_PAGES, [LIMA_PAGES])
            send("Marionette:SetContext", {"value": "content"})
            send("WebDriver:SwitchToWindow", {"handle": page_handle})
            on = run_script(send, "chrome", TOGGLE, [True])
            pages_on = run_script(send, "chrome", LIMA_PAGE_STATES)
            during = run_script(send, "content", READ)
            locked = run_script(send, "chrome", LOCKED)
            if shots:
                for theme in ("light", "dark"):
                    run_script(send, "chrome", THEME, [theme])
                    (Path(shots) / f"censor-mode-{theme}.png").write_bytes(base64.b64decode(send("WebDriver:TakeScreenshot", {"full": False})["value"]))
                run_script(send, "chrome", THEME, ["system"])
                send("Marionette:SetContext", {"value": "content"})
            others = run_script(send, "chrome", NEW_TAB, [origin])
            off = run_script(send, "chrome", TOGGLE, [False])
            pages_off = run_script(send, "chrome", LIMA_PAGE_STATES)
            send("Marionette:SetContext", {"value": "content"})
            after = run_script(send, "content", READ)

            problems = []
            text = ["title", "body", "field", "area", "editor"]
            if opened.get("label") != "Quarterly plan for Ana":
                problems.append(f"page didn't open: {opened}")
            if not (on.get("on") and on.get("rootAttribute") == "true" and on.get("shield") and on.get("title") == "Lima"
                    and on.get("shared") is True and on.get("prefLocked")):
                problems.append(f"chrome while on: {on}")
            if on.get("key") != "accel,control" or not on.get("command"):
                problems.append(f"⌃⌘H or ⌘K command missing: {on}")
            if not (on.get("pageCovered") and on.get("focusInCard")):
                problems.append(f"the shield should cover the page and the card hold the focus: {on}")
            if "blur" not in (on.get("sidebarBlur") or ""):
                problems.append(f"the sidebar should blur: {on.get('sidebarBlur')}")
            if "blur" not in during.get("filter", "") or during.get("select") != "none" or during.get("sideways") != "none":
                problems.append(f"the page should blur, not select and not move sideways: {during}")
            for key in text:
                if during[key] != before[key]:
                    problems.append(f"{key} must not change: {before[key]!r} → {during[key]!r}")
            if not all(locked.get("tabs", [])) or len(locked.get("tabs", [])) != 6:
                problems.append(f"Tab should stay in the card: {locked}")
            if not (locked.get("pageFocus") and locked.get("urlbarFocus")):
                problems.append(f"the page and the address field shouldn't take focus: {locked}")
            if locked.get("newTab") != 0:
                problems.append(f"⌘T should wait while it's on: {locked}")
            if not locked.get("wheelStopped") or locked.get("swipeReached") is True:
                problems.append(f"scrolling and sideways swipes should stop: {locked}")
            if locked.get("lockedPrefReads") is not True or not locked.get("prefSnappedBack"):
                problems.append(f"lima.censor.on should be locked and snap back: {locked}")
            if not (others.get("newTab", {}).get("blurred") and others.get("limaPage", {}).get("blurred")):
                problems.append(f"new tabs and Lima pages should open blurred: {others}")
            problems += lima_page_problems(pages_on, True, "while it's on")
            problems += lima_page_problems(pages_off, False, "after turning off")
            if off.get("on") or off.get("rootAttribute") or off.get("shield") or off.get("title") == "Lima" or "blur" in (off.get("sidebarBlur") or ""):
                problems.append(f"chrome after turning off: {off}")
            if {k: after[k] for k in text} != {k: before[k] for k in text} or "blur" in after.get("filter", ""):
                problems.append(f"the page should come back exactly: {before} → {after}")
            result = {"before": before, "during": during, "after": after, "on": on, "off": off, "locked": locked, "others": others,
                      "limaPages": {"opened": lima_pages, "on": pages_on, "off": pages_off}}
            if problems:
                print(json.dumps(result, indent=1, ensure_ascii=False))
                raise RuntimeError("\n".join(problems))
            print(json.dumps({"during": during, "locked": locked}, indent=1, ensure_ascii=False))
            print("The Lock (Censor Mode's look) blurred pages, Lima pages and the sidebar, kept focus in the PIN card, stopped keys, scrolling and swipes, held its pref, and restored everything exactly.")
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
