#!/usr/bin/env python3
"""The Lima Menu (round 8, D4) in packaged Lima, against a local page.

The check proves:

- the button at the top right of the toolbar is still Firefox's
  #PanelUI-menu-button, in the toolbar at the same size, wearing Lima's mark
  and called "Lima Menu";
- a click, PanelUI.show() and Return on the focused button open Lima's menu
  (#lima-app-menu), never Firefox's #appMenu-popup;
- the menu has the chosen items in five groups, each mapped to a real
  window command, Lima Search command or Lima action, with its shortcut;
- items run: New Tab, Zoom In, Zoom Out and Actual Size (the menu stays
  open and shows the zoom), Find in Page (Lima's find pill, not Firefox's
  find bar), Downloads, History (recent pages, Reopen Closed Tab), Settings
  (Lima's Settings), Lima Help, More Tools → Task Manager; Bookmarks, New Tab
  in Container and Help fill their submenus;
- keyboard: Return opens it, arrows move through it, Escape closes it and
  leaves focus on the button;
- items the old menu had and Lima left out stay reachable elsewhere: ⇧⌘N
  still opens Zen's blank window, the toolbar's right-click menu still has
  Customize Toolbar, Firefox's panel still exists for its notifications;
- a private window has the menu too, without Notebook, Rewind, Clean Up,
  Mini Lima and containers;
- the Lock (Lock Now and ⌃⌘H) keeps it shut, and closes it when it starts;
- screenshots of the button in light and dark go to build/app-menu/ (popups
  aren't part of a headless window's screenshot, so the menu is described
  by the checks above).

    python3 browser/tests/app_menu.py build/Lima.app
"""
import base64
import http.server
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script

ROOT = Path(__file__).resolve().parents[2]
SHOTS = ROOT / "build" / "app-menu"


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = (b"<!doctype html><html lang=en><title>Menu Test Page</title><body><h1>Lima menu</h1>"
                b"<p>needle in a page about menus</p></body></html>")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


PRELUDE = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const win = Services.wm.getMostRecentWindow("navigator:browser");
const doc = win.document;
const { LimaAppMenu } = ChromeUtils.importESModule("resource://lima/LimaAppMenu.sys.mjs");
const AppMenu = ChromeUtils.importESModule("resource://lima/ui/app-menu.sys.mjs");
const wait = ms => new Promise(r => win.setTimeout(r, ms));
const until = async (test, ms = 8000) => { const start = Date.now(); while (Date.now() - start < ms) { const v = await test(); if (v) return v; await wait(50); } return null; };
const menu = () => doc.getElementById("lima-app-menu");
const state = () => menu()?.state ?? "missing";
const button = () => doc.getElementById("PanelUI-menu-button");
const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
const press = (target, key, code, keyCode) => {
  tip.beginInputTransactionForTests(target);
  const event = new target.KeyboardEvent("", { key, code, keyCode });
  tip.keydown(event);
  tip.keyup(event);
};
const active = popup => [...popup.children].find(node => node.hasAttribute("_moz-menuactive"))?.id ?? null;
const openMenu = async () => { LimaAppMenu.open(win); return until(() => state() === "open"); };
const closeMenu = async () => { LimaAppMenu.close(win); return until(() => state() === "closed"); };
const openSub = async id => {
  const node = doc.getElementById(`lima-app-menu-${id}`);
  node.openMenu(true);
  const popup = await until(() => node.menupopup?.state === "open" && node.menupopup);
  return popup;
};
(async () => {
"""

POSTLUDE = r"""
})().then(done, error => done({ error: String(error), stack: error?.stack }));
"""

CHECKS = r"""
const result = {};
win.resizeTo(1280, 860);
await wait(400);
const tab = win.gBrowser.addTrustedTab(args.base + "/page", { inBackground: false });
await until(() => tab.linkedBrowser.currentURI.spec.startsWith(args.base) && !tab.hasAttribute("busy"), 15000);
await wait(300);
// Lima Search can greet a fresh profile; it covers the toolbar.
const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
const closeSearch = async () => { const panel = LimaSearchPanel.panelFor(win); if (panel?.isOpen) panel.close({ restoreFocus: false }); await wait(250); };
await closeSearch();

// The button: Firefox's, in place, Lima's mark and name.
const b = button();
const rect = b.getBoundingClientRect();
result.button = {
  marked: b.getAttribute("lima-app-menu") === "true",
  label: b.getAttribute("aria-label"), tooltip: b.getAttribute("tooltiptext"),
  image: win.getComputedStyle(b).listStyleImage,
  toolbar: b.closest("toolbar")?.id ?? null,
  width: Math.round(rect.width), height: Math.round(rect.height),
  right: Math.round(win.innerWidth - rect.right), top: Math.round(rect.top),
  focusable: b.tabIndex >= -1,
};

// A click (Firefox's own mousedown handler, then PanelUI.toggle).
const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
win.synthesizeMouseEvent("mousedown", center.x, center.y, { button: 0, buttons: 1, clickCount: 1 }, { toWindow: true, isDOMEventSynthesized: false });
win.synthesizeMouseEvent("mouseup", center.x, center.y, { button: 0, buttons: 0, clickCount: 1 }, { toWindow: true, isDOMEventSynthesized: false });
await until(() => state() === "open");
result.click = { lima: state(), firefox: doc.getElementById("appMenu-popup")?.state ?? "closed", buttonOpen: b.hasAttribute("open"),
  target: doc.elementFromPoint(center.x, center.y)?.closest?.("[id]")?.id ?? null };
await closeMenu();
// Anything calling PanelUI.show() gets Lima's menu.
win.PanelUI.show();
await until(() => state() === "open");
result.panelShow = { lima: state(), firefox: doc.getElementById("appMenu-popup")?.state ?? "closed" };
await wait(250);

// The items, by group, and what each runs.
const items = [...menu().children].filter(node => node.localName !== "menuseparator");
result.items = items.map(node => ({ id: node.dataset.item ?? node.id, kind: node.localName, label: node.getAttribute("label") ?? "",
  accel: node.getAttribute("acceltext") ?? "", hidden: node.hidden, group: node.dataset.group }));
result.separators = [...menu().children].filter(node => node.localName === "menuseparator").length;
const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
const allItems = [...AppMenu.APP_MENU.flatMap(group => group.items), ...Object.values(AppMenu.SUBMENUS).flat(), ...Object.values(AppMenu.ZOOM)];
result.unmapped = allItems.filter(item => {
  if (item.kind === "zoom" || item.submenu) return false;
  if (item.command) return !doc.getElementById(item.command);
  if (item.lima) return !LimaCommands.get(item.lima);
  if (item.run) return !LimaAppMenu.runs.includes(item.run);
  return true;
}).map(item => item.id ?? item.label);
result.missingKeys = allItems.filter(item => item.key && !doc.getElementById(item.key)).map(item => `${item.id ?? item.label}:${item.key}`);

// Zoom: the row stays open and shows the page's zoom.
const zoomOf = () => Math.round(win.ZoomManager.getZoomForBrowser(win.gBrowser.selectedBrowser) * 100);
const resetLabel = () => doc.getElementById("lima-app-menu-zoom-reset").getAttribute("label");
const before = zoomOf();
doc.getElementById("lima-app-menu-zoom-enlarge").doCommand();
await until(() => zoomOf() > before);
result.zoomIn = { before, after: zoomOf(), label: resetLabel(), open: state() };
doc.getElementById("lima-app-menu-zoom-reduce").doCommand();
doc.getElementById("lima-app-menu-zoom-reduce").doCommand();
await until(() => zoomOf() < before);
await until(() => resetLabel() === `${zoomOf()}%`, 2000);
result.zoomOut = { after: zoomOf(), label: resetLabel(), open: state() };
doc.getElementById("lima-app-menu-zoom-reset").doCommand();
await until(() => zoomOf() === 100);
await until(() => resetLabel() === "100%", 2000);
result.zoomReset = { after: zoomOf(), label: resetLabel(), open: state() };
result.fullScreen = { label: doc.getElementById("lima-app-menu-zoom-fullScreen").getAttribute("aria-label"), command: !!doc.getElementById("View:FullScreen") };

// Submenus.
const sub = async id => {
  const popup = await openSub(id);
  const list = popup ? [...popup.children].filter(n => n.localName !== "menuseparator").map(n => ({ id: n.id, label: n.getAttribute("label"), accel: n.getAttribute("acceltext") ?? "", disabled: n.hasAttribute("disabled") })) : null;
  popup?.hidePopup();
  await wait(150);
  return list;
};
result.history = await sub("history");
result.bookmarks = await sub("bookmarks");
result.containers = await sub("new-container-tab");
result.tools = await sub("more-tools");
result.help = await sub("help");

// Running items: New Tab does what ⌘T does (Lima Search for a new tab, or a tab).
const tabs = win.gBrowser.tabs.length;
doc.getElementById("lima-app-menu-new-tab").doCommand();
const searchPanel = () => LimaSearchPanel.panelFor(win);
await until(() => win.gBrowser.tabs.length > tabs || searchPanel()?.isOpen);
result.newTab = { added: win.gBrowser.tabs.length - tabs, search: !!searchPanel()?.isOpen, mode: searchPanel()?.mode ?? null, ran: LimaAppMenu.lastRun?.id };
await closeSearch();
await wait(400);
// Back to the page.
win.gBrowser.selectedTab = tab;
await wait(300);

// Find in Page: Lima's pill, not Firefox's find bar.
const { LimaFind } = ChromeUtils.importESModule("resource://lima/LimaFind.sys.mjs");
await openMenu();
menu().activateItem(doc.getElementById("lima-app-menu-find"));
const session = await until(() => LimaFind.session(tab.linkedBrowser)?.isOpen && LimaFind.session(tab.linkedBrowser));
result.find = { pill: !!session, findbar: !!(win.gBrowser.isFindBarInitialized?.(tab) && !win.gBrowser.getCachedFindBar?.(tab)?.hidden), closed: state() };
session?.close?.({ focus: false });
await wait(200);

// Downloads: Lima's panel (or about:downloads with the sidebar hidden).
await openMenu();
menu().activateItem(doc.getElementById("lima-app-menu-downloads"));
result.downloads = await until(() => {
  const panel = doc.querySelector(".lima-downloads-panel");
  if (panel && !panel.hidden) return "panel";
  if (win.gBrowser.selectedBrowser.currentURI.spec === "about:downloads") return "about:downloads";
  return null;
}, 5000);
result.libraryWindow = !!Services.wm.getMostRecentWindow("Places:Organizer");
doc.querySelector(".lima-downloads-panel:not([hidden])") && press(win, "Escape", "Escape", 27);
await wait(300);

// Settings: Lima's Settings, not about:preferences.
await openMenu();
menu().activateItem(doc.getElementById("lima-app-menu-settings"));
result.settings = await until(() => win.gBrowser.tabs.find(t => t.linkedBrowser.currentURI.spec.startsWith("about:lima?view=integrations"))?.linkedBrowser.currentURI.spec, 8000);
result.preferencesTab = win.gBrowser.tabs.some(t => /^about:(preferences|settings)/.test(t.linkedBrowser.currentURI.spec));

// Lima Help: the help site, in a tab (caught before it reaches the network).
const openLink = win.openTrustedLinkIn;
let helpURL = null;
win.openTrustedLinkIn = (url, where, params) => { if (/lima\.liamhosfeld\.com/.test(url)) { helpURL = `${where}:${url}`; return null; } return openLink.call(win, url, where, params); };
await openMenu();
let helpPopup = await openSub("help");
helpPopup.activateItem(doc.getElementById("lima-app-menu-lima-help"));
await until(() => helpURL);
win.openTrustedLinkIn = openLink;
result.limaHelp = helpURL;

// More Tools → Task Manager.
await wait(300);
await openMenu();
const toolsPopup = await openSub("more-tools");
const taskManager = doc.getElementById("lima-app-menu-tool-task-manager");
if (taskManager) toolsPopup.activateItem(taskManager);
result.taskManager = await until(() => win.gBrowser.tabs.some(t => t.linkedBrowser.currentURI.spec === "about:processes"), 6000);
await until(() => state() === "closed", 2000);

// History: the page we opened is among recent pages; Reopen Closed Tab works.
const extra = win.gBrowser.addTrustedTab(args.base + "/closed", { inBackground: false });
await until(() => extra.linkedBrowser.currentURI.spec.endsWith("/closed") && !extra.hasAttribute("busy"), 10000);
await wait(500);
win.gBrowser.removeTab(extra);
await wait(500);
await openMenu();
const historyPopup = await openSub("history");
result.historyRecent = [...historyPopup.querySelectorAll(".lima-app-menu-page")].map(n => n.dataset.url);
const reopen = doc.getElementById("lima-app-menu-reopen-tab");
result.reopenEnabled = !reopen.hasAttribute("disabled");
const count = win.gBrowser.tabs.length;
historyPopup.activateItem(reopen);
result.reopened = await until(() => win.gBrowser.tabs.length > count && win.gBrowser.tabs.some(t => t.linkedBrowser.currentURI.spec.endsWith("/closed")), 6000);
await until(() => state() === "closed", 2000);

// Keyboard: Return on the focused button opens it; arrows move; Escape closes.
win.gBrowser.selectedTab = tab;
await wait(300);
b.setAttribute("tabindex", "-1");
b.focus();
await wait(100);
result.focusedButton = doc.activeElement === b;
press(win, "Enter", "Enter", 13);
const keyboardOpen = await until(() => state() === "open", 3000);
await wait(200);
press(win, "ArrowDown", "ArrowDown", 40);
await wait(150);
const first = active(menu());
press(win, "ArrowDown", "ArrowDown", 40);
await wait(150);
const second = active(menu());
press(win, "Escape", "Escape", 27);
await until(() => state() === "closed", 3000);
await wait(150);
result.keyboard = { opened: !!keyboardOpen, first, second, closed: state(), focusBack: doc.activeElement === b || doc.activeElement?.id === "PanelUI-menu-button" };

// Dropped items stay reachable: Zen's blank window keeps ⇧⌘N, the toolbar's
// context menu keeps Customize Toolbar, Firefox's panel stays for notifications.
const blank = doc.getElementById("zen-new-unsynced-window");
result.dropped = {
  blankWindowKey: blank ? `${blank.getAttribute("modifiers")}+${blank.getAttribute("key")}` : null,
  customize: !!doc.querySelector("#toolbar-context-menu .viewCustomizeToolbar, #toolbar-context-menu [command='cmd_CustomizeToolbars']") || !!doc.getElementById("cmd_CustomizeToolbars"),
  firefoxPanel: !!doc.getElementById("appMenu-popup") && typeof win.limaFirefoxAppMenu?.show === "function",
  littleWindow: !!doc.getElementById("cmd_zenNewLittleWindow"),
};

// Reduce Motion: it opens at once.
result.motion = { open: ChromeUtils.importESModule("resource://lima/LimaSidebarMotion.sys.mjs").MOTION.open };

// The Lock (Lock Now, away, asleep): shut while locked, and closed when it starts.
const { LimaAppLock } = ChromeUtils.importESModule("resource://lima/LimaAppLock.sys.mjs");
const { LimaCensor } = ChromeUtils.importESModule("resource://lima/LimaCensor.sys.mjs");
await LimaAppLock.manage(win, "setPIN", { pin: "2468" });
await openMenu();
LimaAppLock.lockAll();
await until(() => doc.getElementById("lima-censor-shield"));
const closedByLock = await until(() => state() === "closed", 3000);
const openedWhileLocked = LimaAppMenu.open(win);
win.PanelUI.toggle();
await wait(300);
result.appLock = { closedByLock: !!closedByLock, opened: openedWhileLocked, state: state() };
await LimaCensor.setUnchecked(false);
await until(() => !doc.documentElement.hasAttribute("lima-censor"), 3000);

// ⌃⌘H's lock: the same.
await openMenu();
await LimaCensor.setUnchecked(true);
const closedByCensor = await until(() => state() === "closed", 3000);
const openedWhileCensored = LimaAppMenu.open(win);
win.PanelUI.show();
await wait(300);
result.censor = { closedByCensor: !!closedByCensor, opened: openedWhileCensored, state: state() };
await LimaCensor.setUnchecked(false);
await wait(300);
result.afterUnlock = await openMenu() ? "open" : state();
await closeMenu();

// A private window has the menu, without the items Lima keeps out of private windows.
const priv = win.OpenBrowserWindow({ private: true });
await until(() => priv.limaAppMenu && priv.document.getElementById("lima-app-menu"), 15000);
await wait(500);
LimaAppMenu.open(priv);
await until(() => priv.document.getElementById("lima-app-menu")?.state === "open", 4000);
const privMenu = priv.document.getElementById("lima-app-menu");
result.private = {
  installed: !!privMenu, state: privMenu?.state,
  label: priv.document.getElementById("PanelUI-menu-button")?.getAttribute("aria-label"),
  hidden: [...(privMenu?.children ?? [])].filter(n => n.hidden && n.localName !== "menuseparator").map(n => n.dataset.item),
};
LimaAppMenu.close(priv);
await wait(200);
priv.close();
await wait(500);
return result;
"""

SHOT_OPEN = r"""
win.resizeTo(1280, 860);
await wait(500);
const b = button();
b.setAttribute("open", "true");
await wait(200);
return { image: win.getComputedStyle(b).listStyleImage, open: b.hasAttribute("open") };
"""

SHOT_CLOSE = r"""
button().removeAttribute("open");
await wait(200);
return { closed: true };
"""


def check(failures, ok, message):
    print(("ok   " if ok else "FAIL ") + message)
    if not ok:
        failures.append(message)


def run(lima, body, args):
    out = run_script(lima.send, "chrome", PRELUDE + body + POSTLUDE, [args])
    if not isinstance(out, dict) or "error" in out:
        raise RuntimeError(json.dumps(out, indent=2))
    return out


def shoot(lima, name):
    SHOTS.mkdir(parents=True, exist_ok=True)
    png = lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
    (SHOTS / name).write_bytes(base64.b64decode(png))


def session(app, theme, base, folder, full):
    root = Path(folder) / theme
    root.mkdir()
    lima = Lima(app, root)
    try:
        lima.start()
        lima.run(f'const d = arguments[arguments.length - 1]; Services.prefs.setStringPref("lima.theme", "{theme}"); '
                 'Services.prefs.setCharPref("layout.css.devPixelsPerPx", "2"); setTimeout(() => d(true), 2500);')
        shot = run(lima, SHOT_OPEN, {"base": base})
        shoot(lima, f"button-open-{theme}.png")
        run(lima, SHOT_CLOSE, {"base": base})
        shoot(lima, f"button-{theme}.png")
        result = run(lima, CHECKS, {"base": base}) if full else {}
        result["shot"] = shot
        return result
    finally:
        if getattr(lima, "process", None) is not None:
            lima.shut_down()


EXPECTED = ["new-tab", "new-window", "new-private-window", "new-mini", "new-container-tab",
            "search", "notebook", "rewind", "cleanup", "clear-all",
            "bookmarks", "history", "downloads", "passwords", "extensions",
            "find", "translate", "lima-app-menu-zoom", "print", "save-page", "inspect",
            "more-tools", "settings", "help", "quit"]
SHORTCUTS = {"new-tab": "⌘T", "new-window": "⌘N", "new-private-window": "⇧⌘P", "search": "⌘K", "downloads": "⌘J",
             "find": "⌘F", "print": "⌘P", "inspect": "⌘I", "settings": "⌘,", "quit": "⌘Q"}


def main(app):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    failures = []
    with tempfile.TemporaryDirectory(prefix="lima-app-menu-", dir="/tmp") as folder:
        out = session(app, "light", base, folder, full=True)
        dark = session(app, "dark", base, folder, full=False)
    server.shutdown()
    print(json.dumps(out, indent=1, ensure_ascii=False))

    button = out["button"]
    check(failures, button["marked"] and button["label"] == "Lima Menu" and button["tooltip"] == "Lima Menu",
          f"the top-right button is called Lima Menu ({button['label']})")
    check(failures, "lima-ui/icons/lima.svg" in button["image"] and "lima.svg" in dark["shot"]["image"],
          f"it wears Lima's mark in light and dark, not three dots ({button['image']})")
    check(failures, button["toolbar"] == "nav-bar" and 24 <= button["width"] <= 44 and 24 <= button["height"] <= 40 and button["right"] < 60,
          f"it stays at the toolbar's top right at its size ({button})")
    check(failures, out["click"]["lima"] == "open" and out["click"]["firefox"] == "closed" and out["click"]["buttonOpen"],
          f"a click opens Lima's menu, not Firefox's app menu ({out['click']})")
    check(failures, out["panelShow"]["lima"] == "open" and out["panelShow"]["firefox"] == "closed",
          f"PanelUI.show() opens Lima's menu too ({out['panelShow']})")

    ids = [item["id"] for item in out["items"]]
    check(failures, ids == EXPECTED, f"the menu has the chosen items in order ({ids})")
    groups = [item["group"] for item in out["items"]]
    check(failures, out["separators"] == 4 and groups[0] == "new" and groups[-1] == "app", f"in five groups ({out['separators']} separators)")
    accels = {item["id"]: item["accel"] for item in out["items"]}
    wrong = {key: accels.get(key) for key, value in SHORTCUTS.items() if accels.get(key) != value}
    check(failures, not wrong, f"shortcuts show beside their items ({wrong or 'all as expected'})")
    check(failures, not out["unmapped"], f"every item maps to a real command or action ({out['unmapped']})")
    check(failures, not out["missingKeys"], f"every shortcut it shows is a real key ({out['missingKeys']})")

    check(failures, out["zoomIn"]["after"] > out["zoomIn"]["before"] and out["zoomIn"]["label"] == f"{out['zoomIn']['after']}%"
          and out["zoomIn"]["open"] == "open", f"Zoom In zooms and the menu stays open showing it ({out['zoomIn']})")
    check(failures, out["zoomOut"]["after"] < 100 and out["zoomOut"]["label"] == f"{out['zoomOut']['after']}%", f"Zoom Out ({out['zoomOut']})")
    check(failures, out["zoomReset"]["after"] == 100 and out["zoomReset"]["label"] == "100%", f"Actual Size ({out['zoomReset']})")
    check(failures, out["fullScreen"]["command"] and out["fullScreen"]["label"] == "Full Screen", "the zoom row has Full Screen")

    check(failures, out["newTab"]["ran"] == "new-tab" and (out["newTab"]["added"] == 1 or (out["newTab"]["search"] and out["newTab"]["mode"] == "new")),
          f"New Tab does what ⌘T does: Lima Search for a new tab ({out['newTab']})")
    check(failures, out["find"]["pill"] and not out["find"]["findbar"] and out["find"]["closed"] == "closed",
          f"Find in Page opens Lima's find pill ({out['find']})")
    check(failures, out["downloads"] in ("panel", "about:downloads") and not out["libraryWindow"],
          f"Downloads opens Lima's Downloads, not the Library ({out['downloads']})")
    check(failures, bool(out["settings"]) and not out["preferencesTab"], f"Settings… opens Lima's Settings ({out['settings']})")
    check(failures, out["limaHelp"] == "tab:https://lima.liamhosfeld.com/help/", f"Help → Lima Help opens the help site ({out['limaHelp']})")
    check(failures, bool(out["taskManager"]), "More Tools → Task Manager opens about:processes")
    tools = [item["id"] for item in out["tools"] or []]
    check(failures, "lima-app-menu-tool-task-manager" in tools and "lima-app-menu-tool-page-source" in tools and "lima-app-menu-tool-devtools" in tools,
          f"More Tools has Firefox's browser tools ({tools})")
    history = {item["id"]: item for item in out["history"] or []}
    check(failures, {"lima-app-menu-reopen-tab", "lima-app-menu-reopen-window", "lima-app-menu-clear-history"} <= set(history),
          f"History has Reopen Closed Tab, Reopen Closed Window and Clear Recent History ({list(history)})")
    check(failures, any(url.startswith(base) for url in out["historyRecent"]), f"History lists recent pages ({out['historyRecent'][:3]})")
    check(failures, out["reopenEnabled"] and bool(out["reopened"]), "History → Reopen Closed Tab brings the tab back")
    bookmarks = [item["id"] for item in out["bookmarks"] or []]
    check(failures, {"lima-app-menu-bookmark-page", "lima-app-menu-manage-bookmarks", "lima-app-menu-import-bookmarks"} <= set(bookmarks),
          f"Bookmarks has Bookmark This Page, Manage Bookmarks and Import ({bookmarks})")
    containers = [item["label"] for item in out["containers"] or []]
    check(failures, "New Container…" in containers, f"New Tab in Container lists containers and New Container… ({containers})")
    help_items = [item["label"] for item in out["help"] or []]
    check(failures, help_items == ["Lima Help", "Welcome Tour", "Report Issue…", "Troubleshooting Information", "About Lima"],
          f"Help has Lima's help items ({help_items})")

    keyboard = out["keyboard"]
    check(failures, keyboard["opened"] and keyboard["first"] == "lima-app-menu-new-tab" and keyboard["second"] == "lima-app-menu-new-window",
          f"Return opens it and the arrows move through it ({keyboard})")
    check(failures, keyboard["closed"] == "closed" and keyboard["focusBack"], f"Escape closes it and leaves focus on the button ({keyboard})")

    dropped = out["dropped"]
    check(failures, dropped["blankWindowKey"] == "accel,shift+N" and dropped["customize"] and dropped["firefoxPanel"] and dropped["littleWindow"],
          f"what the menu left out is still reachable elsewhere ({dropped})")
    check(failures, out["motion"]["open"] == 140, "it opens with LimaSidebarMotion's open timing")

    check(failures, out["appLock"]["closedByLock"] and not out["appLock"]["opened"] and out["appLock"]["state"] == "closed",
          f"App Lock closes it and keeps it shut ({out['appLock']})")
    check(failures, out["censor"]["closedByCensor"] and not out["censor"]["opened"] and out["censor"]["state"] == "closed",
          f"Censor Mode closes it and keeps it shut ({out['censor']})")
    check(failures, out["afterUnlock"] == "open", "it opens again once unlocked")

    private = out["private"]
    check(failures, private["installed"] and private["state"] == "open" and private["label"] == "Lima Menu",
          f"a private window has the Lima Menu ({private})")
    check(failures, sorted(private["hidden"]) == ["cleanup", "new-container-tab", "new-mini", "notebook", "rewind"],
          f"without Notebook, Rewind, Clean Up, Mini Lima and containers ({private['hidden']})")
    print(f"screenshots: {SHOTS}")
    if failures:
        print(f"\n{len(failures)} failed")
        sys.exit(1)
    print("\nall passed")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: app_menu.py build/Lima.app")
    main(Path(sys.argv[1]))
