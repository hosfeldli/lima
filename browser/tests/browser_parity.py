#!/usr/bin/env python3
"""Browser parity: Lima keeps Zen's shortcuts, menus and address-bar flows.

Zen is the baseline. Every standard shortcut is pressed as a trusted key
event (nsITextInputProcessor) and must reach Zen's command, which proves both
the binding and that no Lima keydown listener swallows it. Commands are caught
in the capture phase, so nothing actually prints, saves or opens a window.
Then ⌘L, Esc, Return, ⌥Return and ⌘T are exercised for real against a
loopback page: in Lima Search, which ⌘T, ⌘K, ⌘L and ⌘Space all open
(decided 2026-12-04; ⌘L opens it on this page's address and opens what you
choose in this tab, the others open a new tab), and in Zen's own address
field once Settings → Browsing → Advanced gives ⌘T and ⌘L back to Zen. The
menu bar is checked, and both context menus must keep Lima's items together
at the bottom, at most three. Last, with ad blocking
on (uBlock Origin, built in and on by default), sign-in and payment pages
load every script and frame they need (adblock_pages).
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import time
import threading

from lima_fixture import Lima, run_script
import adblock_pages
from adblock_pages import ProviderPages, check_pages


PAGES = {
    "/a": "<title>Page A</title><p id=text>Alpha page with some text to select.</p>",
    "/b": "<title>Page B</title><p>Bravo</p>",
    "/c": "<title>Page C</title><p>Charlie</p>",
    "/d": "<title>Page D</title><p>Delta</p>",
    "/image": "<title>Image</title><img id=picture src=/pixel.svg width=200 height=200>",
    "/pixel.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
}


class Pages(BaseHTTPRequestHandler):
    def do_GET(self):
        body = PAGES.get(self.path)
        if body is None:
            self.send_response(404)
            self.end_headers()
            return
        data = body.encode()
        self.send_response(200)
        self.send_header("Content-Type", "image/svg+xml" if self.path.endswith(".svg") else "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_):
        pass


COMMON = r"""
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(test, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(25)) if (test()) return true;
  return !!test();
}
const CODES = { "[": ["BracketLeft", 219], "]": ["BracketRight", 221], "=": ["Equal", 61], "-": ["Minus", 173],
  ".": ["Period", 190], " ": ["Space", 32], Tab: ["Tab", 9], Escape: ["Escape", 27], Enter: ["Enter", 13] };
const MODIFIERS = { meta: ["Meta", "MetaLeft"], shift: ["Shift", "ShiftLeft"], alt: ["Alt", "AltLeft"], ctrl: ["Control", "ControlLeft"] };
const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
tip.beginInputTransactionForTests(window);
function press(key, modifiers = []) {
  const [code, keyCode] = CODES[key] ?? (/^[0-9]$/.test(key) ? [`Digit${key}`, 48 + Number(key)] : [`Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)]);
  for (const name of modifiers) tip.keydown(new KeyboardEvent("", { key: MODIFIERS[name][0], code: MODIFIERS[name][1] }));
  const event = new KeyboardEvent("", { key: key.length === 1 && modifiers.includes("shift") ? key.toUpperCase() : key, code, keyCode });
  tip.keydown(event);
  tip.keyup(event);
  for (const name of [...modifiers].reverse()) tip.keyup(new KeyboardEvent("", { key: MODIFIERS[name][0], code: MODIFIERS[name][1] }));
}
function type(text) {
  tip.commitCompositionWith(text);
}
const run = task => task().then(done, error => done({ error: String(error), stack: error.stack }));
async function ready() {
  if (!await until(() => window.limaAttached && document.getElementById("limaKeyset"), 30000)) throw new Error("Lima did not attach");
  await gZenStartup?.promiseInitialized;
  await document.l10n?.ready;
  await wait(500);
}
"""

# (label, key, modifiers, expected command or key id). Zen's binding wins
# wherever Zen differs from Firefox (⌘S, ⌥⇧⌘S, no Escape for Stop).
BINDINGS = [
    ("⌘N", "n", ["meta"], "cmd_newNavigator"),
    ("⇧⌘P", "p", ["meta", "shift"], "Tools:PrivateBrowsing"),
    ("⌘T", "t", ["meta"], "cmd_newNavigatorTabNoEvent"),
    ("⌘W", "w", ["meta"], "cmd_close"),
    ("⇧⌘T", "t", ["meta", "shift"], "History:RestoreLastClosedTabOrWindowOrSession"),
    *[(f"⌘{n}", str(n), ["meta"], f"key_selectTab{n}") for n in range(1, 9)],
    ("⌘9", "9", ["meta"], "key_selectLastTab"),
    ("⌘L", "l", ["meta"], "Browser:OpenLocation"),
    ("⌘R", "r", ["meta"], "Browser:Reload"),
    ("⇧⌘R", "r", ["meta", "shift"], "Browser:ReloadSkipCache"),
    ("⌘.", ".", ["meta"], "Browser:Stop"),
    ("⌘[", "[", ["meta"], "Browser:Back"),
    ("⌘]", "]", ["meta"], "Browser:Forward"),
    ("⌘+", "=", ["meta"], "cmd_fullZoomEnlarge"),
    ("⌘−", "-", ["meta"], "cmd_fullZoomReduce"),
    ("⌘0", "0", ["meta"], "cmd_fullZoomReset"),
    ("⌘F", "f", ["meta"], "cmd_find"),
    ("⌘G", "g", ["meta"], "cmd_findAgain"),
    ("⇧⌘G", "g", ["meta", "shift"], "cmd_findPrevious"),
    ("⌘E", "e", ["meta"], "cmd_findSelection"),
    ("⌘P", "p", ["meta"], "cmd_print"),
    # Zen: ⌘S toggles compact mode and Save Page As is ⌥⇧⌘S.
    ("⌘S (Zen compact mode)", "s", ["meta"], "cmd_toggleCompactModeIgnoreHover"),
    ("⌥⇧⌘S (Zen Save Page As)", "s", ["meta", "alt", "shift"], "Browser:SavePage"),
    ("⇧⌘S", "s", ["meta", "shift"], "Browser:Screenshot"),
    ("⇧⌘C (Zen copy URL)", "c", ["meta", "shift"], "cmd_zenCopyCurrentURL"),
    ("⌥⌘G (Zen split view)", "g", ["meta", "alt"], "cmd_zenSplitViewGrid"),
    # Lima's additions.
    ("⌘K", "k", ["meta"], "cmd_limaCommands"),
    ("⌥⌘N", "n", ["meta", "alt"], "cmd_limaQuickNote"),
    ("⌥⌘S", "s", ["meta", "alt"], "cmd_limaSaveToNotebook"),
    ("⌘Space", " ", ["meta"], "cmd_limaSearch"),
    # ⌘J: Lima's Downloads panel instead of the Library window.
    ("⌘J", "j", ["meta"], "cmd_limaDownloads"),
    # No key opens Firefox's bookmark dialogs, sidebar, toolbar or Library
    # window (Liam, round 7): these run nothing.
    ("⌘D (Lima's Bookmark This Page, no dialog)", "d", ["meta"], "cmd_limaBookmark"),
    ("⌘B (no bookmarks sidebar)", "b", ["meta"], None),
    ("⇧⌘B (no bookmarks toolbar)", "b", ["meta", "shift"], None),
    ("⇧⌘O (no Library)", "o", ["meta", "shift"], None),
    ("⌘Y (Lima Search in history, no Library)", "y", ["meta"], "cmd_limaHistory"),
    ("⇧⌘H (no history sidebar)", "h", ["meta", "shift"], None),
]

KEYS = COMMON + r"""
const bindings = BINDINGS;
run(async () => {
  await ready();
  // Keys are checked from an ordinary tab: first launch now shows Welcome in
  // front, a Lima page that handles ⌘K itself (ui/app.js).
  gBrowser.selectedTab = gBrowser.addTrustedTab("about:blank");
  await wait(300);
  const seen = [];
  const trap = event => {
    const target = event.target;
    if (!["key", "command"].includes(target?.localName)) return;
    seen.push(target.localName === "key" ? target.getAttribute("command") || target.id : target.id);
    event.stopImmediatePropagation();
    event.preventDefault();
  };
  window.addEventListener("command", trap, true);
  const failures = [];
  try {
    Services.focus.clearFocus(window);
    for (const [label, key, modifiers, expected] of bindings) {
      seen.length = 0;
      // Back, Reload, Stop and Reset Zoom are disabled on a fresh tab; a
      // disabled command never fires, so enable it for the press (the trap
      // keeps it from running).
      const command = expected && document.getElementById(expected);
      const disabled = command?.localName === "command" && command.getAttribute("disabled") === "true";
      if (disabled) command.removeAttribute("disabled");
      press(key, modifiers);
      await wait(30);
      if (disabled) command.setAttribute("disabled", "true");
      if (expected === null ? seen.length : seen[0] !== expected) failures.push(`${label}: expected ${expected ?? "nothing"}, got ${JSON.stringify(seen)}`);
    }
  } finally {
    window.removeEventListener("command", trap, true);
  }
  // ⌘Space runs Lima Search's own command, never one that could open Zen's bar.
  if (document.getElementById("lima-key-new-tab")?.getAttribute("command") !== "cmd_limaSearch") failures.push("⌘Space does not run Lima Search");
  // ⌃Tab and ⌃⇧Tab move between neighbouring tabs.
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const extra = [gBrowser.addTab("about:blank", { triggeringPrincipal: principal }), gBrowser.addTab("about:blank", { triggeringPrincipal: principal })];
  for (const tab of extra) tab.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
  gBrowser.selectedTab = extra[0];
  await wait(100);
  Services.focus.clearFocus(window);
  const before = gBrowser.selectedTab;
  press("Tab", ["ctrl"]);
  await until(() => gBrowser.selectedTab !== before, 1000);
  const forward = gBrowser.selectedTab;
  press("Tab", ["ctrl", "shift"]);
  await until(() => gBrowser.selectedTab !== forward, 1000);
  if (forward === before || gBrowser.selectedTab !== before) failures.push("⌃Tab / ⌃⇧Tab did not cycle tabs");
  gBrowser.removeTabs(extra);
  // Every Lima key is unique among enabled keys.
  const normal = node => [(node.getAttribute("modifiers") ?? "").split(",").map(part => part.trim()).filter(Boolean)
    .map(part => part === "meta" ? "accel" : part).sort().join(","), (node.getAttribute("key") ?? "").toUpperCase(), node.getAttribute("keycode") ?? ""].join("|");
  const enabled = [...document.querySelectorAll("key")].filter(node => node.getAttribute("disabled") !== "true" &&
    (node.getAttribute("key") || node.getAttribute("keycode")));
  for (const own of document.querySelectorAll("#limaKeyset > key")) {
    const twins = enabled.filter(node => node !== own && normal(node) === normal(own)).map(node => node.id);
    if (twins.length) failures.push(`${own.id} shares its shortcut with ${twins.join(", ")}`);
  }
  const menus = [...document.querySelectorAll("#main-menubar > menu")].filter(menu => !menu.hidden).map(menu => menu.getAttribute("label"));
  for (const name of ["File", "Edit", "View", "History", "Bookmarks", "Window", "Help"]) {
    if (!menus.includes(name)) failures.push(`menu bar lacks ${name} (has ${menus.join(", ")})`);
  }
  return failures.length ? { failures } : true;
});
"""

# Lima Search: ⌘L on this page's address, ⌘T for a new tab, Esc, Return and ⌥Return.
SEARCH_FLOW = COMMON + r"""
const origin = ORIGIN;
run(async () => {
  await ready();
  const failures = [];
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const spec = () => gBrowser.selectedBrowser.currentURI.spec;
  const scrim = () => document.getElementById("lima-search-scrim");
  const input = () => document.getElementById("lima-search-input");
  const isOpen = () => scrim()?.hidden === false;
  const tab = gBrowser.addTab(origin + "/a", { triggeringPrincipal: principal });
  tab.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
  gBrowser.selectedTab = tab;
  if (!await until(() => spec() === origin + "/a" && gBrowser.selectedBrowser.contentTitle === "Page A", 15000)) throw new Error("Page A did not load");
  Services.focus.clearFocus(window);
  // ⌘L opens Lima Search with this page's address, selected; typing replaces it.
  press("l", ["meta"]);
  if (!await until(() => isOpen() && document.activeElement === input(), 2000)) failures.push("⌘L did not open Lima Search");
  if (!input()?.value.endsWith("/a") || input().selectionStart !== 0 || input().selectionEnd !== input().value.length) failures.push(`⌘L: the address isn't selected (${input()?.value})`);
  if (document.getElementById("lima-search-where")?.dataset.mode !== "here") failures.push("⌘L: pages don't open in this tab");
  type("zzz");
  if (input().value !== "zzz") failures.push(`typing replaced the selection with ${JSON.stringify(input().value)}`);
  // One Esc closes it, as the address field does, and leaves the page as it was.
  press("Escape");
  if (!await until(() => !isOpen(), 1000)) failures.push("Esc did not close Lima Search at once");
  if (spec() !== origin + "/a") failures.push(`Esc changed the page (${spec()})`);
  // Return opens the address in this tab.
  press("l", ["meta"]);
  await until(() => isOpen(), 2000);
  type(origin + "/b");
  await wait(150);
  press("Enter");
  if (!await until(() => spec() === origin + "/b", 10000)) failures.push(`Return did not navigate (${spec()})`);
  if (gBrowser.selectedTab !== tab) failures.push("Return opened another tab");
  // ⌥Return opens a new tab and leaves this one.
  press("l", ["meta"]);
  await until(() => isOpen(), 2000);
  type(origin + "/c");
  await wait(150);
  press("Enter", ["alt"]);
  const opened = () => gBrowser.tabs.find(other => other !== tab && other.linkedBrowser?.currentURI?.spec === origin + "/c");
  if (!await until(opened, 10000)) failures.push("⌥Return did not open a new tab");
  if (tab.linkedBrowser.currentURI.spec !== origin + "/b") failures.push("⌥Return changed the current tab");
  // ⌘T: an empty Lima Search; a typed address opens in one new tab.
  gBrowser.selectedTab = tab;
  await wait(500);
  Services.focus.clearFocus(window);
  const count = gBrowser.tabs.length;
  const started = Date.now();
  press("t", ["meta"]);
  if (!await until(() => isOpen() && input().value === "" && document.activeElement === input(), 2000)) failures.push(`⌘T did not open an empty Lima Search (${input()?.value})`);
  const focusMs = Date.now() - started;
  if (gBrowser.tabs.length !== count) failures.push("⌘T opened a tab before you chose anything");
  type(origin + "/d");
  await wait(150);
  press("Enter");
  if (!await until(() => spec() === origin + "/d", 10000)) failures.push(`⌘T: the typed address did not load (${spec()})`);
  if (gBrowser.selectedTab === tab || tab.linkedBrowser.currentURI.spec !== origin + "/b") failures.push("⌘T replaced the current tab");
  if (gBrowser.tabs.length !== count + 1) failures.push(`⌘T: expected one new tab, ${gBrowser.tabs.length - count} opened`);
  // ⌘K opens the same panel.
  Services.focus.clearFocus(window);
  press("k", ["meta"]);
  if (!await until(() => isOpen() && document.getElementById("lima-search-scope").hidden, 2000)) failures.push("⌘K did not open the same Lima Search");
  press("Escape");
  await until(() => !isOpen(), 1000);
  for (const other of [...gBrowser.tabs]) if (other.linkedBrowser?.currentURI?.spec?.startsWith(origin)) gBrowser.removeTab(other);
  return failures.length ? { failures } : { focusMs };
});
"""

# Every way Zen's own search bar could open: Lima Search opens instead, and
# Zen's panel of results never shows (LimaOneSearch).
ONE_SEARCH = COMMON + r"""
const origin = ORIGIN;
run(async () => {
  await ready();
  const failures = [];
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const input = () => document.getElementById("lima-search-input");
  const isOpen = () => document.getElementById("lima-search-scrim")?.hidden === false;
  const zen = () => gURLBar.view.isOpen || gURLBar.hasAttribute("zen-floating-urlbar") || gURLBar.hasAttribute("breakout-extend") || gURLBar.hasAttribute("zen-newtab");
  const settle = async () => {
    if (isOpen()) press("Escape");
    await until(() => !isOpen(), 1000);
    gURLBar.blur();
    Services.focus.clearFocus(window);
    await wait(50);
  };
  // `open` leads to Lima Search, with `value` in it, and never to Zen's bar.
  const leads = async (name, open, value = null) => {
    await settle();
    await open();
    const lima = await until(isOpen, 2000);
    await wait(250);
    if (!lima) failures.push(`${name}: Lima Search did not open`);
    if (zen()) failures.push(`${name}: Zen's bar opened`);
    if (value !== null && input()?.value !== value) failures.push(`${name}: Search has ${JSON.stringify(input()?.value)}, not ${JSON.stringify(value)}`);
  };
  // The old setting, as another Mac's sync may have left it, does nothing.
  Services.prefs.setBoolPref("lima.search.zenAddressBar", true);
  const tab = gBrowser.addTab(origin + "/a", { triggeringPrincipal: principal });
  tab.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
  gBrowser.selectedTab = tab;
  if (!await until(() => gBrowser.selectedBrowser.contentTitle === "Page A", 15000)) throw new Error("Page A did not load");
  await leads("⌘L", () => press("l", ["meta"]), origin + "/a");
  await leads("⌘T", () => press("t", ["meta"]), "");
  await leads("⌘K", () => press("k", ["meta"]), "");
  await leads("⌘Space", () => press(" ", ["meta"]), "");
  await leads("New Tab", () => BrowserCommands.openTab(), "");
  await leads("openLocation()", () => openLocation(), origin + "/a");
  await leads("the Open Location command", () => document.getElementById("Browser:OpenLocation").doCommand(), origin + "/a");
  await leads("a search of the bar", () => gURLBar.search("lemon tart"), "lemon tart");
  await leads("Firefox's search in tabs", () => gURLBar.search("% "), "");
  if (document.getElementById("lima-search-scope")?.hidden !== false) failures.push("Firefox's search in tabs: Search isn't in Tabs");
  await leads("a click on the address", () => {
    const at = document.getElementById("urlbar-input").getBoundingClientRect();
    for (const [type, buttons] of [["mousedown", 1], ["mouseup", 0]]) {
      window.synthesizeMouseEvent(type, at.x + 20, at.y + at.height / 2, { button: 0, buttons, clickCount: 1 }, { toWindow: true, isDOMEventSynthesized: false });
    }
  }, origin + "/a");
  await leads("typing in the field", async () => { gURLBar.focus(); gURLBar.select(); await wait(50); press("z"); }, "z");
  await leads("pasting in the field", async () => {
    Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString("pasted words");
    gURLBar.focus(); gURLBar.select(); await wait(50);
    goDoCommand("cmd_paste");
  }, "pasted words");
  // The arrow keys and Return in a focused field open nothing.
  await settle();
  gURLBar.focus();
  press("Enter");
  await wait(200);
  if (zen()) failures.push("Return in the field: Zen's bar opened");
  // An empty tab, as Zen starts with.
  await settle();
  gZenWorkspaces.selectEmptyTab();
  await wait(300);
  await leads("⌘L on an empty tab", () => press("l", ["meta"]), "");
  await settle();
  gBrowser.selectedTab = tab;
  await wait(200);
  // New Empty Split: what you choose is the split's other half.
  await leads("New Empty Split", () => document.getElementById("cmd_zenNewEmptySplit").doCommand());
  type(origin + "/b");
  await wait(200);
  press("Enter");
  const half = () => gBrowser.tabs.find(other => other.linkedBrowser?.currentURI?.spec === origin + "/b");
  if (!await until(() => half()?.splitView && tab.splitView, 8000)) failures.push(`New Empty Split: not split (${!!half()}, ${half()?.splitView}, ${tab.splitView})`);
  if (half()?.splitView) gZenViewSplitter.unsplitCurrentView();
  await wait(300);
  // Closed without a choice: no split, and it works again.
  gBrowser.selectedTab = tab;
  await wait(200);
  await leads("New Empty Split again", () => document.getElementById("cmd_zenNewEmptySplit").doCommand());
  await settle();
  if (!await until(() => !tab.splitView && gBrowser.selectedTab === tab, 5000)) failures.push(`An empty split closed without a choice stayed (${tab.splitView}, ${gBrowser.selectedTab.label})`);
  if (document.getElementById("cmd_zenNewLittleWindow")?.getAttribute("disabled") !== "true") failures.push("New Little Window still opens Zen's bar");
  if (Services.prefs.getBoolPref("zen.keyboard.global-shortcuts.enabled", true)) failures.push("Zen's global shortcut is on");
  for (const other of [...gBrowser.tabs]) if (other.linkedBrowser?.currentURI?.spec?.startsWith(origin)) gBrowser.removeTab(other);
  return failures.length ? { failures } : true;
});
"""

# Shortcuts from any app: with a window, and with every window closed.
SUMMON = COMMON + r"""
run(async () => {
  await ready();
  const { LimaOneSearch } = ChromeUtils.importESModule("resource://lima/LimaOneSearch.sys.mjs");
  const failures = [];
  await LimaOneSearch.summon({ event: "ui.searchOpen", data: { limaFront: true } });
  if (document.getElementById("lima-search-scrim")?.hidden !== false) failures.push("⌘Space from another app did not open Search");
  const other = await ChromeUtils.importESModule("resource:///modules/BrowserWindowTracker.sys.mjs").BrowserWindowTracker.promiseOpenWindow({ private: true });
  if (!await until(() => other.limaAddressBar, 15000)) failures.push("a private window has Zen's bar");
  other.openLocation();
  if (other.document.getElementById("lima-search-scrim")?.hidden !== false) failures.push("⌘L in a private window did not open Lima Search");
  other.close();
  return failures.length ? { failures } : true;
});
"""

MENU_STATE = COMMON + r"""
const [which] = arguments;
run(async () => {
  const menu = document.getElementById(which);
  if (!await until(() => menu.state === "open", 5000)) return { error: `${which} did not open` };
  await wait(300);
  const shown = [...menu.children].filter(node => !node.hidden && !node.collapsed && node.localName !== "menuseparator");
  const ids = shown.map(node => node.id || node.getAttribute("label"));
  menu.hidePopup();
  await until(() => menu.state === "closed", 2000);
  return ids;
});
"""

TAB_MENU = COMMON + r"""
const origin = ORIGIN;
run(async () => {
  await ready();
  const menu = document.getElementById("tabContextMenu");
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const tab = gBrowser.addTab(origin + "/b", { triggeringPrincipal: principal });
  tab.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
  gBrowser.selectedTab = tab;
  if (!await until(() => tab.linkedBrowser.currentURI.spec === origin + "/b", 10000)) return { error: "page B did not load" };
  // The trigger event's target is how Firefox's tab menu finds its tab.
  const trigger = new MouseEvent("contextmenu", { button: 2 });
  tab.dispatchEvent(trigger);
  menu.openPopupAtScreen(window.screenX + 100, window.screenY + 100, true, trigger);
  if (!await until(() => menu.state === "open", 5000)) return { error: "not open", state: menu.state };
  return TabContextMenu.contextTab === tab || { error: "no context tab" };
});
"""



def find_when_loaded(send, selector, tries=300):
    """The element once the page has it: a slow Mac, or ad blocking holding
    loads while its lists start, can take a while after Navigate returns."""
    for _ in range(tries):
        try:
            return send("WebDriver:FindElement", {"using": "css selector", "value": selector})["value"]
        except RuntimeError:
            time.sleep(.1)
    raise RuntimeError(f"{selector} never appeared")

def check_menu(ids, name):
    if not isinstance(ids, list):
        raise RuntimeError(f"{name}: {ids}")
    lima = [index for index, item in enumerate(ids) if str(item).startswith("lima-")]
    if len(lima) > 3:
        raise RuntimeError(f"{name}: {len(lima)} Lima items ({ids})")
    if lima and lima != list(range(len(ids) - len(lima), len(ids))):
        raise RuntimeError(f"{name}: Lima items are not last ({ids})")
    return len(lima)


def right_click(send, element):
    reference = {"element-6066-11e4-a52e-4f735466cecf": next(iter(element.values()))}
    send("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": [
        {"type": "pointerMove", "origin": reference, "x": 0, "y": 0},
        {"type": "pointerDown", "button": 2},
        {"type": "pointerUp", "button": 2},
    ]}]})
    send("WebDriver:ReleaseActions", {})


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-parity-", dir="/tmp") as directory:
        root = Path(directory)
        lima = Lima(app, root)
        with ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server, ThreadingHTTPServer(("127.0.0.1", 0), ProviderPages) as providers:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            threading.Thread(target=providers.serve_forever, daemon=True).start()
            origin = f"http://127.0.0.1:{server.server_port}"
            try:
                lima.start()
                send = lima.send
                keys = lima.run(KEYS.replace("BINDINGS", json.dumps([list(row) for row in BINDINGS])))
                if keys is not True:
                    raise RuntimeError(f"Shortcuts: {keys}")
                # File has no Smart Window (Firefox's AI window), even once opened.
                smart = lima.run('const done = arguments[arguments.length - 1]; const popup = document.getElementById("menu_FilePopup");'
                                 ' popup.dispatchEvent(new Event("popupshowing"));'
                                 ' done(["menu_newAIWindow", "menu_newClassicWindow"].filter(id => { const item = document.getElementById(id); return item && !item.hidden; }));')
                if smart:
                    raise RuntimeError(f"File still offers Firefox's Smart Window: {smart}")
                search = lima.run(SEARCH_FLOW.replace("ORIGIN", json.dumps(origin)))
                if not isinstance(search, dict) or "focusMs" not in search:
                    raise RuntimeError(f"Lima Search: {search}")
                for name, script in (("One search bar", ONE_SEARCH), ("Global shortcut", SUMMON)):
                    result = lima.run(script.replace("ORIGIN", json.dumps(origin)))
                    if result is not True:
                        raise RuntimeError(f"{name}: {result}")
                # Page context menus: on text and on an image.
                counts = {}
                for path, selector in (("/a", "#text"), ("/image", "#picture")):
                    send("Marionette:SetContext", {"value": "content"})
                    send("WebDriver:Navigate", {"url": origin + path})
                    element = find_when_loaded(send, selector)
                    right_click(send, element)
                    ids = run_script(send, "chrome", MENU_STATE, ["contentAreaContextMenu"])
                    counts[path] = check_menu(ids, f"page menu on {path}")
                    if "lima-page-save" not in ids:
                        raise RuntimeError(f"page menu on {path} lacks Save to Notebook ({ids})")
                opened = lima.run(TAB_MENU.replace("ORIGIN", json.dumps(origin)))
                if opened is not True:
                    raise RuntimeError(f"Could not open the tab menu: {opened}")
                tab_ids = run_script(send, "chrome", MENU_STATE, ["tabContextMenu"])
                # The tab menu is grouped, Lima's items beside Zen's; nothing for features Lima lacks.
                gone = [item for item in ("context_reopenInContainer", "context_sendTabToDevice", "context_selectAllTabs",
                        "context_moveTabOptions", "context_zenMoveToFolder", "context_askChat", "context_closeDuplicateTabs") if item in tab_ids]
                if gone or "lima-tabctx-move" not in tab_ids:
                    raise RuntimeError(f"tab menu shows {gone} or lacks Move to Folder ({tab_ids})")
                if not tab_ids.index("lima-tabctx-move") < tab_ids.index("lima-tabctx-save-tabs") < tab_ids.index("context_closeTab"):
                    raise RuntimeError(f"tab menu groups are out of order ({tab_ids})")
                counts["tab"] = len(tab_ids)
                if "lima-tabctx-save-tabs" not in tab_ids:
                    raise RuntimeError(f"tab menu on a web page lacks Save to Notebook ({tab_ids})")
                if "context_closeTab" not in tab_ids:
                    raise RuntimeError(f"tab menu lost Close Tab ({tab_ids})")
                # Sign-in and payment keep working with ad blocking on.
                if run_script(send, "chrome", adblock_pages.SETUP, [adblock_pages.hosts("signin", "payment")]) is not True:
                    raise RuntimeError("Could not map sign-in and payment hosts to loopback")
                ready = lima.run(adblock_pages.READY)
                if not isinstance(ready, dict) or "error" in ready:
                    raise RuntimeError(f"Ad blocking didn't start: {ready}")
                pages = check_pages(lima, providers.server_port, "signin", "payment")
                print(f"{len(BINDINGS)} shortcuts reach Zen's commands and Lima's; ⌃Tab cycles; menu bar complete; "
                      f"⌘L, Esc, Return, ⌥Return, ⌘T and ⌘K behave in Lima Search (⌘T focus {search['focusMs']} ms) "
                      "and Zen's own search bar never opens; "
                      f"Lima context-menu items last: {counts}; with ad blocking on, {len(pages)} sign-in and payment pages load everything.")
            except Exception:
                if (root / "browser.log").exists():
                    sys.stderr.write((root / "browser.log").read_text(errors="replace")[-6000:])
                raise
            finally:
                server.shutdown()
                providers.shutdown()
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
