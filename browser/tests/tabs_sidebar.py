#!/usr/bin/env python3
"""Sidebar, tabs and motion (the December 4 requests), in the packaged browser:

- The calmer Tabs header: 28 px tall, 8 px between controls, "Tabs" where
  the favicons start and Clear All ending where the close buttons do, one
  24 px Cleanup button (broom, hairline, arrow), matching 11 px semibold
  muted ink, a count of temporary tabs that follows opens and closes, and
  the arrow's menu (Review Cleanup, Group Tabs, Archive Inactive Tabs,
  Cleanup Settings).
- The signal light: Group Tabs flashes the new group's row, a folder rule's
  match flashes its folder, a snoozed tab glows until you look at it.
- One set of row states, a single badge at most.
- Find in the sidebar, the recent-tabs switcher (a quick ⌃Tab is still
  Zen's), speculative pre-connecting from the link under the pointer,
  per-tab energy, learned folder suggestions (accepting moves, and only then).
- Shift-click opens a link in Glance from where the link was; ⌘-click still
  opens a background tab; Back is served from the back-forward cache with
  Lima's page actors loaded.

  python3 browser/tests/tabs_sidebar.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import sys
import tempfile
import threading
import time

from lima_fixture import Lima, run_script

PAGE = """<!doctype html><meta charset="utf-8"><title>Links</title>
<style>body{margin:0;font:16px system-ui} a{position:absolute;display:block;width:240px;height:40px}</style>
<a id="glance" style="left:120px;top:200px" href="/article?one">An article</a>
<a id="next" style="left:120px;top:300px" href="/article?two">Next page</a>
<script>addEventListener("pageshow", event => { document.title = event.persisted ? "Links (cached)" : "Links"; });</script>"""
ARTICLE = """<!doctype html><meta charset="utf-8"><title>Article</title><link rel="canonical" href="/article">
<article><p>""" + "The city council voted on Tuesday to expand the bike lane network across the downtown core. " * 12 + "</p></article>"


class Pages(BaseHTTPRequestHandler):
    def do_GET(self):
        body = (ARTICLE if self.path.startswith("/article") else PAGE).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


CHROME = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (test, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(25)) if (test()) return true; return !!test(); };
  for (let i = 0; i < 200 && !(window.limaAttached && document.querySelector(".lima-tabs-bar-clear")); i++) await wait(100);
  await gZenWorkspaces.promiseInitialized;
  const result = {};
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const space = gZenWorkspaces.activeWorkspace;
  const add = (url, title) => {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, createLazyBrowser: true, inBackground: true, lazyTabTitle: title ?? url });
    tab.setAttribute("zen-workspace-id", space);
    return tab;
  };
  const rect = node => node?.getBoundingClientRect();
  Services.prefs.setStringPref("lima.sidebar.closeButtons", "always");
  const tabs = ["https://example.com/a", "https://example.org/b", "https://example.net/c"].map(url => add(url));
  await wait(800);

  // The header's geometry and weights.
  const bar = [...document.querySelectorAll(".pinned-tabs-container-separator[lima-tabs-bar]")].find(node => node.closest("zen-workspace[active]"));
  const label = bar.querySelector(".lima-tabs-head-label");
  const clear = bar.querySelector(".lima-tabs-bar-clear");
  const split = bar.querySelector(".lima-tabs-bar-split");
  const icon = tabs[0].querySelector(".tab-icon-image");
  const close = tabs[0].querySelector(".tab-close-button");
  const style = node => { const s = getComputedStyle(node); return [s.fontSize, s.fontWeight, s.color].join(" "); };
  const near = (a, b, slack = 1.5) => Math.abs(a - b) <= slack;
  result.headerHeight = near(rect(bar).height, 28, 0.5) || rect(bar).height;
  result.gap = getComputedStyle(bar).columnGap === "8px" || getComputedStyle(bar).columnGap;
  result.tabsAlignsWithIcons = near(rect(label).left, rect(icon).left) || [rect(label).left, rect(icon).left];
  result.clearAlignsWithClose = near(rect(clear).right, rect(close).right) || [rect(clear).right, rect(close).right];
  result.oneCleanupButton = near(rect(split).height, 24, 0.5) && !!split.querySelector(".lima-tabs-bar-hairline") &&
    split.querySelectorAll("button").length === 2 || rect(split).height;
  result.weights = style(label) === style(clear) && style(label).startsWith("11px 600") || [style(label), style(clear)];
  const broomGlyph = bar.querySelector(".lima-tabs-bar-clean .lima-glyph");
  result.broom14 = rect(broomGlyph).width === 14 || rect(broomGlyph).width;
  // The count follows the temporary tabs.
  const pill = () => bar.querySelector(".lima-tabs-head-count").textContent;
  const temporary = () => [...bar.closest("zen-workspace").querySelectorAll(".zen-workspace-normal-tabs-section .tabbrowser-tab")]
    .filter(tab => !tab.closing && !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab")).length;
  const before = pill();
  const extra = add("https://example.com/extra");
  await until(() => pill() === String(temporary()));
  const grown = pill();
  gBrowser.removeTab(extra, { animate: false });
  await until(() => pill() === String(temporary()));
  result.count = Number(grown) === Number(before) + 1 && pill() === before || { before, grown, after: pill() };
  // The arrow's menu.
  const menu = document.getElementById("lima-cleanup-menu");
  const shown = new Promise(resolve => menu.addEventListener("popupshown", resolve, { once: true }));
  bar.querySelector(".lima-tabs-bar-more").click();
  await Promise.race([shown, wait(2000)]);
  const items = [...menu.children].filter(node => node.localName === "menuitem" && !node.hidden).map(node => node.getAttribute("label"));
  menu.hidePopup();
  result.menu = ["Review Cleanup…", "Group Tabs", "Archive Inactive Tabs", "Cleanup Settings…"].every((name, index) => items[index] === name) || items;

  // The signal light: Group Tabs flashes the group it makes.
  const loaded = [];
  for (const url of ["https://docs.example/guide/one", "https://docs.example/guide/two"]) {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: true });
    tab.setAttribute("zen-workspace-id", space);
    loaded.push(tab);
  }
  await wait(600);
  const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  const flashes = [];
  const watch = new MutationObserver(records => {
    for (const record of records) if (record.target.getAttribute("lima-signal")) flashes.push([record.target.parentElement?.localName, record.target.getAttribute("lima-signal")]);
  });
  watch.observe(gNavToolbox, { subtree: true, attributes: true, attributeFilter: ["lima-signal"] });
  const grouped = await LimaTabCleanup.tidy(window, { groupOnly: true });
  await until(() => flashes.length > 0, 2000);
  result.groupFlash = flashes.some(([host, strength]) => host === "tab-group" && strength === "flash") || { grouped, flashes };
  const group = loaded[0].group;
  if (group) await LimaTabCleanup.undo(window, grouped.id);
  // A folder rule's flash is the same light.
  const folder = gZenFolders.createFolder([add("https://example.com/in-folder")], { label: "Lit", workspaceId: space });
  await wait(300);
  flashes.length = 0;
  ChromeUtils.importESModule("resource://lima/LimaFolderRules.sys.mjs").flashRuleFolder(window, folder);
  await wait(50);
  result.ruleFlash = flashes.some(([host, strength]) => host === "zen-folder" && strength === "flash") || flashes;
  await until(() => !folder.querySelector(":scope > .tab-group-label-container").hasAttribute("lima-signal"), 2500);
  result.flashEnds = !folder.querySelector(":scope > .tab-group-label-container").hasAttribute("lima-signal");
  watch.disconnect();

  // Row states: one badge at most; a snoozed tab back glows until you look.
  const { LimaSignal } = ChromeUtils.importESModule("resource://lima/LimaSignal.sys.mjs");
  tabs[1].setAttribute("lima-woke", "");
  LimaSignal.glow(tabs[1], { until: () => tabs[1].selected });
  window.limaPaintRowStates();
  await wait(100);
  const badges = tab => [...tab.querySelectorAll(".lima-row-badge")].filter(node => getComputedStyle(node).display !== "none").length;
  result.rowStates = tabs[0].getAttribute("lima-row-state") === "unloaded" && tabs[1].getAttribute("lima-row-state") === "snoozed"
    && badges(tabs[1]) <= 1 && badges(tabs[0]) === 0 || { states: tabs.map(tab => tab.getAttribute("lima-row-state")), badge: badges(tabs[1]) };
  result.glow = LimaSignal.of(tabs[1]) === "glow";
  gBrowser.selectedTab = tabs[1];
  await wait(100);
  result.glowEnds = LimaSignal.of(tabs[1]) === null || LimaSignal.of(tabs[1]);

  // Find in the sidebar.
  window.limaSidebarFind.start("example.org");
  await wait(100);
  const matches = window.limaSidebarFind.matches();
  result.find = matches.length === 1 && matches[0] === tabs[1] && tabs[0].hasAttribute("lima-find-miss") && !tabs[1].hasAttribute("lima-find-miss")
    || matches.map(tab => tab.label);
  window.limaSidebarFind.stop();
  result.findEnds = !gNavToolbox.querySelector("[lima-find-miss]") && !document.getElementById("lima-sidebar-find");

  // Speculative loading: the link under the pointer, after a moment.
  window.limaPreconnected = [];
  // The pointer rests on a link; Firefox may report it more than once.
  for (let i = 0; i < 60 && !window.limaPreconnected.length; i++) { XULBrowserWindow.setOverLink("https://preconnect.example/page"); await wait(50); }
  XULBrowserWindow.setOverLink("");
  result.preconnect = window.limaPreconnected.includes("https://preconnect.example") || window.limaPreconnected;

  // Energy, from Gecko's per-process counters.
  const { LimaEnergy } = ChromeUtils.importESModule("resource://lima/LimaEnergy.sys.mjs");
  const energy = await LimaEnergy.measure(window);
  result.energy = [...energy.values()].every(item => ["low", "medium", "high"].includes(item.level)) && energy.size > 0 || energy.size;

  // Low-power awareness: on battery, idle tabs unload sooner and a toast says so, once.
  const { LimaPower } = ChromeUtils.importESModule("resource://lima/LimaPower.sys.mjs");
  const { unloadAfterMs } = ChromeUtils.importESModule("resource://lima/LimaMemory.sys.mjs");
  LimaPower.apply({ onBattery: false, lowPower: false, saving: false }, window);
  LimaPower.apply({ onBattery: true, lowPower: false, saving: true }, window);
  await wait(300);
  const toast = document.getElementById("lima-action-notice")?.textContent ?? "";
  const savingAfter = unloadAfterMs();
  LimaPower.apply({ onBattery: false, lowPower: false, saving: false }, window);
  LimaPower.apply({ onBattery: true, lowPower: false, saving: true }, window);
  await wait(300);
  const again = [...document.querySelectorAll("#lima-toasts .lima-toast")].filter(node => /saving energy/.test(node.textContent)).length;
  LimaPower.apply({ onBattery: false, lowPower: false, saving: false }, window);
  result.lowPower = /saving energy/.test(toast) && savingAfter === 30 * 60_000 && unloadAfterMs() === 0 && again <= 1
    || { toast, savingAfter, after: unloadAfterMs(), again };

  // A learned folder suggestion moves the tab only when you accept.
  const { LimaFolderSuggest } = ChromeUtils.importESModule("resource://lima/LimaFolderSuggest.sys.mjs");
  const stray = add("https://example.com/stray");
  await wait(200);
  result.suggestNeverMoves = !stray.group;
  LimaFolderSuggest.accept(window, stray, folder);
  await wait(300);
  result.suggestAccept = stray.group === folder;

  // ⌃Tab: a quick press is Zen's next tab; holding shows the recent tabs.
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  tip.beginInputTransactionForTests(window);
  const ctrl = new KeyboardEvent("", { key: "Control", code: "ControlLeft" });
  const tabKey = new KeyboardEvent("", { key: "Tab", code: "Tab", keyCode: 9 });
  Services.focus.clearFocus(window);
  gBrowser.selectedTab = tabs[0];
  await wait(100);
  gBrowser.selectedTab = tabs[2];
  await wait(100);
  tip.keydown(ctrl); tip.keydown(tabKey); tip.keyup(tabKey);
  await wait(500);
  const panel = document.getElementById("lima-tab-switcher");
  result.switcherShows = !!panel && panel.querySelectorAll(".lima-switcher-card").length >= 2;
  tip.keyup(ctrl);
  await wait(200);
  result.switcherPicksRecent = gBrowser.selectedTab === tabs[0] && !document.getElementById("lima-tab-switcher")
    || gBrowser.selectedTab.label;
  done(result);
})().catch(error => done({ error: `${error}\n${error.stack}` }));
"""

OPEN = r"""
const [url] = arguments; const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (const tab of [...gBrowser.tabs]) if (tab.hasAttribute("zen-glance-tab")) gBrowser.removeTab(tab, { animate: false });
  const tab = gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = tab;
  await wait(1500);
  window.limaProbeTabs = gBrowser.tabs.length;
  done(String(tab.linkedBrowser.browserId));
})();
"""

STATE = r"""
const done = arguments[arguments.length - 1];
const glance = [...gBrowser.tabs].find(tab => tab.hasAttribute("zen-glance-tab"));
done({ glance: glance?.linkedBrowser.currentURI.spec ?? null, click: gZenGlanceManager.lastLinkClickData,
  tabs: gBrowser.tabs.length, before: window.limaProbeTabs, selected: gBrowser.selectedTab.linkedBrowser.currentURI.spec,
  title: gBrowser.selectedTab.label, activation: Services.prefs.getStringPref("zen.glance.activation-method", "") });
"""

CLOSE_GLANCE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const glance = [...gBrowser.tabs].find(tab => tab.hasAttribute("zen-glance-tab"));
  if (glance) { gZenGlanceManager.closeGlance({ noAnimation: true, skipPermitUnload: true }); }
  await new Promise(resolve => setTimeout(resolve, 600));
  for (const tab of [...gBrowser.tabs]) if (/\/article/.test(tab.linkedBrowser.currentURI.spec)) gBrowser.removeTab(tab, { animate: false });
  done(true);
})();
"""

BACK = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  gBrowser.goBack();
  for (let i = 0; i < 80 && !/^Links/.test(gBrowser.selectedTab.label); i++) await wait(50);
  await wait(300);
  done({ title: gBrowser.selectedTab.label, url: gBrowser.selectedTab.linkedBrowser.currentURI.spec });
})();
"""


def handles(send):
    value = send("WebDriver:GetWindowHandles", {})
    return set(value if isinstance(value, list) else value.get("value", []))


def open_page(lima, url):
    send = lima.send
    send("Marionette:SetContext", {"value": "content"})
    known = handles(send)
    browser_id = run_script(send, "chrome", OPEN, [url])
    send("Marionette:SetContext", {"value": "content"})
    current = handles(send)
    send("WebDriver:SwitchToWindow", {"handle": browser_id if browser_id in current else (current - known).pop()})


def click(lima, selector, key=None):
    send = lima.send
    element = send("WebDriver:FindElement", {"using": "css selector", "value": selector})["value"]
    reference = {"element-6066-11e4-a52e-4f735466cecf": next(iter(element.values()))}
    keys = [{"type": "keyDown", "value": key}, {"type": "pause", "duration": 0}, {"type": "pause", "duration": 0}, {"type": "keyUp", "value": key}] \
        if key else [{"type": "pause", "duration": 0}] * 4
    send("WebDriver:PerformActions", {"actions": [
        {"type": "key", "id": "keys", "actions": keys},
        {"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": [
            {"type": "pointerMove", "origin": reference, "x": 0, "y": 0},
            {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
    send("WebDriver:ReleaseActions", {})


SHIFT, META = "", ""


def main(app):
    problems = []
    with tempfile.TemporaryDirectory(prefix="lima-tabs-sidebar-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}"
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1200, "height": 800})
            chrome = lima.run(CHROME)
            problems += [f"{key}: {json.dumps(value)}" for key, value in chrome.items() if value is not True]

            # Shift-click: Glance, from where the link was.
            open_page(lima, f"{base}/links")
            click(lima, "#glance", SHIFT)
            time.sleep(2)
            state = run_script(lima.send, "chrome", STATE)
            if not (state["glance"] or "").endswith("/article?one"):
                problems.append(f"Shift-click didn't open Glance: {state}")
            spot = state["click"] or {}
            if not (100 <= spot.get("clientX", 0) <= 420 and 150 <= spot.get("clientY", 0) <= 320):
                problems.append(f"Glance doesn't grow from the link: {spot}")
            run_script(lima.send, "chrome", CLOSE_GLANCE)
            # ⌘-click: a background tab, as before.
            open_page(lima, f"{base}/links")
            click(lima, "#next", META)
            time.sleep(1.5)
            state = run_script(lima.send, "chrome", STATE)
            if state["glance"] or state["tabs"] != state["before"] + 1 or not state["selected"].endswith("/links"):
                problems.append(f"⌘-click didn't open a background tab: {state}")
            run_script(lima.send, "chrome", CLOSE_GLANCE)
            # Back is served from the back-forward cache.
            open_page(lima, f"{base}/links")
            click(lima, "#next")
            time.sleep(1.2)
            back = run_script(lima.send, "chrome", BACK)
            if back["title"] != "Links (cached)":
                problems.append(f"Back missed the back-forward cache: {back}")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    if problems:
        raise RuntimeError("\n".join(problems))
    print("The Tabs header, the signal light, row states, find, the switcher, pre-connecting, energy, suggestions, Shift-click Glance and Back passed.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
