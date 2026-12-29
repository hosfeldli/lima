#!/usr/bin/env python3
"""Exercise a built Lima.app and its runtime through an isolated macOS profile.

A source build must also carry no Zen executable or identifier. A repack
(Contents/MacOS/zen present) skips those compiled-identity checks.
"""
import http.server
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time



# LIMA_TEST_VISIBLE=1 shows the test browser's windows on screen instead of running headless,
# so you can watch a test. CI and release runs leave it unset.
VISIBLE = os.environ.get("LIMA_TEST_VISIBLE") == "1"


def headless_env(environment):
    """The test browser's environment, without MOZ_HEADLESS when the run is visible."""
    if VISIBLE:
        environment.pop("MOZ_HEADLESS", None)
    return environment


def headless_args():
    return [] if VISIBLE else ["-headless"]


# A visible test window often sits behind other windows, and Gecko throttles an
# occluded window like a background tab: one frame a second and budgeted timers.
# Headless windows are never occluded, so visible runs lift those throttles to match.
VISIBLE_PREFS = {
    "layout.throttled_frame_rate": 60,
    "dom.timeout.enable_budget_timer_throttling": False,
    "dom.min_background_timeout_value": 4,
    "dom.min_background_timeout_value_without_budget_throttling": 4,
    "dom.suspend_inactive.enabled": False,
}


# Keyboard input and focus need the test browser in front, so a visible run brings
# it forward once it starts (it stays there unless you click another app).
BRING_FORWARD = """
const done = arguments[arguments.length - 1];
try {
  Cc["@mozilla.org/widget/macdocksupport;1"].getService(Ci.nsIMacDockSupport).activateApplication(true);
} catch {}
const bring = () => Services.wm.getMostRecentWindow("navigator:browser")?.focus();
bring();
setTimeout(() => { bring(); done(true); }, 500);
"""


def bring_forward(send):
    """In a visible run, make the test browser the front app."""
    if VISIBLE:
        run_script(send, "chrome", BRING_FORWARD)


def test_prefs(port):
    """The test profile's user.js: Marionette's port, plus VISIBLE_PREFS when visible."""
    prefs = {"marionette.port": port, **(VISIBLE_PREFS if VISIBLE else {})}
    return "".join(f"user_pref({json.dumps(k)}, {json.dumps(v)});\n" for k, v in prefs.items())


def read_packet(stream):
    prefix = bytearray()
    while byte := stream.read(1):
        if byte == b":":
            return json.loads(stream.read(int(prefix)))
        prefix.extend(byte)
    raise EOFError("Marionette closed its connection")


def marionette(socket_handle):
    stream = socket_handle.makefile("rb")
    read_packet(stream)
    request = 0

    def send(method, params):
        nonlocal request
        request += 1
        data = json.dumps([0, request, method, params]).encode()
        socket_handle.sendall(str(len(data)).encode() + b":" + data)
        _, _, error, response = read_packet(stream)
        if error:
            raise RuntimeError(error["message"])
        return response

    send("WebDriver:NewSession", {"capabilities": {"alwaysMatch": {}}})
    return send


def run_script(send, context, script, arguments=()):
    send("Marionette:SetContext", {"value": context})
    return send("WebDriver:ExecuteAsyncScript", {
        "script": script, "args": arguments, "newSandbox": True,
        "sandbox": "system" if context == "chrome" else "default",
    })["value"]


def chrome(socket_handle, script):
    return run_script(marionette(socket_handle), "chrome", script)


CHECK = """
const done = arguments[arguments.length - 1];
const compiled = COMPILED;
(async () => {
  for (let attempt = 0; attempt < 120 && !window.limaAttached; attempt++) {
    await new Promise(resolve => window.setTimeout(resolve, 250));
  }
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const hello = await LimaBridge.request("host.hello");
  const note = await LimaBridge.request("notes.create", { title: "Source smoke", markdown: "Verified" });
  const persisted = await LimaBridge.request("notes.get", { id: note.id });
  const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");
  await SessionStore.promiseInitialized;
  await gZenStartup.promiseInitialized;
  // Search runs a command once; its result tab (opened, then reloaded) only
  // displays the stored result.
  const executionId = Services.uuid.generateUUID().toString().slice(1, -1);
  const ran = await LimaBridge.request("capabilities.run", { id: "uuid.generate", input: "", executionId });
  const tab = gBrowser.addTab(`about:lima?run=uuid.generate&execution=${executionId}`,
    { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = tab;
  const loaded = () => new Promise(resolve => {
    const poll = () => tab.linkedBrowser?.webProgress?.isLoadingDocument === false && tab.linkedBrowser.currentURI?.spec.startsWith("about:lima")
      ? resolve() : window.setTimeout(poll, 100);
    window.setTimeout(poll, 300);
  });
  await loaded();
  await new Promise(resolve => window.setTimeout(resolve, 1500));
  tab.linkedBrowser.reload();
  await loaded();
  await new Promise(resolve => window.setTimeout(resolve, 1500));
  const countRuns = async () => (await LimaBridge.request("capabilities.runs", { limit: 200 })).filter(run => run.capability === "uuid.generate").length;
  const uuidRuns = await countRuns();
  const rendered = tab.label === "Generate UUID";
  const stored = await LimaBridge.request("capabilities.execution", { executionId });
  // Opened without an execution, the Run page runs once and records it, so
  // a reload shows the same result.
  tab.linkedBrowser.loadURI(Services.io.newURI("about:lima?run=uuid.generate"), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  await loaded();
  await new Promise(resolve => window.setTimeout(resolve, 1500));
  tab.linkedBrowser.reload();
  await loaded();
  await new Promise(resolve => window.setTimeout(resolve, 1500));
  const directRuns = await countRuns();
  const recorded = /[?&#]execution=/.test(tab.linkedBrowser.currentURI.spec);
  gBrowser.removeTab(tab);
  const runtimeMethods = (await LimaBridge.request("host.hello")).methods;
  // Zen's and Firefox's updaters never appear: the About window shows Lima's
  // updater, and Settings hides Firefox's update section and policy banner.
  const about = await new Promise(resolve => {
    const opened = { observe(subject, topic) {
      if (topic !== "domwindowopened") return;
      Services.obs.removeObserver(opened, "domwindowopened");
      subject.addEventListener("load", () => window.setTimeout(() => resolve(subject), 1500), { once: true });
    } };
    Services.obs.addObserver(opened, "domwindowopened");
    window.openAboutDialog();
    window.setTimeout(() => resolve(null), 8000);
  });
  const aboutText = about?.document.getElementById("zen-about-update-text")?.textContent ?? "";
  about?.close();
  // about:preferences opens Lima's Settings (LimaSettingsRoute); support's
  // escape hatch still reaches Firefox's page, whose update section stays hidden.
  const redirected = gBrowser.addTab("about:preferences", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = redirected;
  await new Promise(resolve => window.setTimeout(resolve, 2500));
  const settingsRedirect = redirected.linkedBrowser.currentURI.spec.startsWith("about:lima?view=integrations");
  gBrowser.removeTab(redirected);
  ChromeUtils.importESModule("resource://lima/LimaSettingsRoute.sys.mjs").LimaSettingsRoute.openOriginal(window, "firefox");
  await new Promise(resolve => window.setTimeout(resolve, 2500));
  const prefsTab = gBrowser.selectedTab;
  const prefsDoc = prefsTab.linkedBrowser.currentURI.spec.startsWith("about:preferences") ? prefsTab.linkedBrowser.contentDocument : null;
  const shown = id => { const node = prefsDoc?.getElementById(id); return !!node && prefsDoc.defaultView.getComputedStyle(node).display !== "none"; };
  const firefoxUpdates = ["updateApp", "policies-container"].filter(shown);
  gBrowser.removeTab(prefsTab);
  // Lima's own surfaces never sit on the right edge of the window.
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const sleep = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const rows = () => [...document.querySelectorAll("#lima-search-results [role=option]")];
  const selected = () => document.querySelector('#lima-search-results [aria-selected="true"]');
  const press = (key, modifiers = {}) => document.getElementById("lima-search-input")
    .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }));
  const type = async text => {
    const field = document.getElementById("lima-search-input");
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(400);
  };
  // A question keeps ordinary web search first.
  LimaSearchPanel.open(window, "what is a browser?");
  await sleep(400);
  const input = document.getElementById("lima-search-input");
  const question = rows().map(row => row.dataset.key);
  const aria = input?.getAttribute("role") === "combobox" && input.getAttribute("aria-activedescendant") === selected()?.id &&
    document.getElementById("lima-search-results")?.getAttribute("role") === "listbox";
  // Keyboard: Down moves the selection (and the active descendant), Up returns.
  await type(">");
  const commands = rows().map(row => row.dataset.key);
  press("ArrowDown");
  const moved = selected()?.dataset.key === commands[1] && input.getAttribute("aria-activedescendant") === selected()?.id;
  press("ArrowUp");
  const back = selected()?.dataset.key === commands[0];
  input.setSelectionRange(0, 0);
  press("Backspace");
  // A URL opens first; a plain word searches the web without AI rows.
  await type("example.com");
  const url = rows()[0]?.dataset.key;
  await type("browser");
  const plain = rows().map(row => row.dataset.key);
  // A calculation answers natively in row one; > starts a command search
  // whose aliases match ("mute"); Backspace at the start drops the scope.
  await type("2100 / 2");
  const tool = rows()[0]?.dataset.key === "tool:calc" && /1,050/.test(rows()[0]?.textContent ?? "");
  await type(">mute");
  const token = document.getElementById("lima-search-scope");
  const commandScope = token?.dataset.target === "commands" && !token.hidden && input.value === "mute";
  const mute = rows()[0]?.dataset.key === "cmd:mute";
  input.setSelectionRange(0, 0);
  press("Backspace");
  const unscoped = token.hidden && !document.getElementById("lima-search-scope").dataset.target;
  await type("browser");
  // Pressing ⌘T again keeps the query; one Escape closes and returns focus,
  // as the address field does (the text isn't wiped first).
  LimaSearchPanel.open(window);
  const kept = input.value === "browser" && document.activeElement === input;
  const metrics = LimaSearchPanel.metrics(window);
  press("Escape");
  const closed = document.getElementById("lima-search-scrim")?.hidden === true && document.activeElement !== input;
  const queryCleared = closed;
  const footer = document.getElementById("lima-search-foot")?.textContent ?? "";
  const rightEdge = [...document.querySelectorAll("[id^='lima-']")].filter(node => {
    if (node.closest("#lima-search-scrim")) return false;
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.left > window.innerWidth * 0.6;
  }).map(node => node.id);
  // Search's own controls only (the teach token is a button before the field).
  const extraButtons = [...document.querySelectorAll("#lima-search button:not(.lima-s-chip-remove, .lima-s-button, #lima-search-where, #lima-search-scope, .lima-s-hint-scope, .lima-s-close, #lima-search-teach-chip)")]
    .map(node => node.id || node.className || node.textContent.trim());
  const checks = {
    commandsOnce: uuidRuns === 1 && rendered && stored?.status === "completed" && stored.result?.text === ran.text && directRuns === 2 && recorded
      || { uuidRuns, rendered, status: stored?.status, directRuns, recorded },
    search: (question[0] === "web" && !question.includes("ask") && question.length <= 16 && aria && moved && back &&
      url === "nav:https://example.com" && plain[0] === "web" && !plain.includes("ask") && !plain.includes("delegate") &&
      tool && commandScope && mute && unscoped && kept && queryCleared && closed && /scope/i.test(footer) &&
      !extraButtons.length)
      || { question, aria, moved, back, url, plain, tool, commandScope, mute, unscoped, kept, queryCleared, closed, footer, extraButtons },
    // A sanity bound on a possibly busy machine; perf_budgets.py measures
    // the real, calibrated budget.
    searchSpeed: metrics.open < 250 || metrics,
    // macOS light/dark comes from the runtime; windows carry the resolved
    // theme and switch with the setting.
    appearance: await (async () => {
      const { LimaAppearance } = ChromeUtils.importESModule("resource://lima/LimaAppearance.sys.mjs");
      const root = Services.wm.getMostRecentWindow("navigator:browser")?.document.documentElement;
      if (typeof (await LimaBridge.request("system.appearance"))?.dark !== "boolean") return "no runtime appearance";
      if (root?.getAttribute("lima-theme") !== LimaAppearance.theme()) return `window ${root?.getAttribute("lima-theme")}`;
      const before = Services.prefs.getStringPref("lima.theme", "system");
      Services.prefs.setStringPref("lima.theme", "dark");
      const dark = root.getAttribute("lima-theme");
      Services.prefs.setStringPref("lima.theme", "light");
      const light = root.getAttribute("lima-theme");
      Services.prefs.setStringPref("lima.theme", before);
      return (dark === "dark" && light === "light") || { dark, light };
    })(),
    // Lima's graphite tab icons (Terminal, Notes…) turn light in the dark
    // theme, whether set on a sleeping tab or as a loaded page's favicon.
    darkTabIcons: await (async () => {
      const win = Services.wm.getMostRecentWindow("navigator:browser");
      const before = Services.prefs.getStringPref("lima.theme", "system");
      Services.prefs.setStringPref("lima.theme", "dark");
      const principal = Services.scriptSecurityManager.getSystemPrincipal();
      const sleeping = win.gBrowser.addTab("about:lima?note=smoke", { triggeringPrincipal: principal, inBackground: true, createLazyBrowser: true });
      win.gBrowser.setIcon(sleeping, "resource://lima-ui/icons/note.svg");
      const loaded = win.gBrowser.addTab("about:lima?view=notes", { triggeringPrincipal: principal, inBackground: true });
      // Wait for the page's own icon (a slow machine briefly shows Lima's mark first).
      for (let i = 0; i < 100 && !/lima-ui\\/icons\\//.test(loaded.getAttribute("image") ?? ""); i++) await new Promise(resolve => win.setTimeout(resolve, 100));
      // One icon file in both themes: the chrome passes its ink in as context-stroke.
      const filter = tab => win.getComputedStyle(tab.querySelector(".tab-icon-image")).filter;
      // The stroke is the dark theme's secondary ink (#c3c6cc), not the file's graphite.
      const ink = tab => { const stroke = win.getComputedStyle(tab.querySelector(".tab-icon-image")).stroke; return stroke === "rgb(195, 198, 204)" && stroke; };
      const light = win.getComputedStyle(win.document.documentElement).getPropertyValue("--lima-secondary").trim();
      const result = { sleeping: ink(sleeping), loaded: ink(loaded), image: loaded.getAttribute("image"), light };
      // Lima's mark, shown before a page sets its icon, is the app icon in
      // miniature (graphite, white and lime), so it stays as drawn in both themes.
      win.gBrowser.setIcon(loaded, "resource://lima-ui/marks/lima-mark.svg");
      result.mark = filter(loaded);
      win.gBrowser.removeTab(sleeping);
      win.gBrowser.removeTab(loaded);
      Services.prefs.setStringPref("lima.theme", before);
      const svg = await (await fetch("resource://lima-ui/icons/note.svg")).text();
      result.contextStroke = svg.includes('stroke="context-stroke');
      return (!!result.sleeping && result.sleeping === result.loaded && result.contextStroke && !/invert/.test(result.mark)) || result;
    })(),
    // Downloads live in the sidebar rail; Zen's animation and Firefox's panel are off.
    downloadsRail: (() => {
      const button = document.getElementById("lima-downloads");
      const animation = Services.prefs.getBoolPref("zen.downloads.download-animation", true);
      const panel = Services.prefs.getBoolPref("browser.download.alwaysOpenPanel", true);
      return (!!button && !animation && !panel) || { button: !!button, animation, panel };
    })(),
    // Search results without AI answers or ads; Lima Search stands in for the address bar.
    searchCleanup: (() => {
      const { engineFor, stylesheet, safeToHide, aiBlock } = ChromeUtils.importESModule("resource://lima/actors/LimaSearchCleanChild.sys.mjs");
      const css = stylesheet("google", { ai: true, ads: true });
      // A filter must never hide the results themselves.
      const page = new DOMParser().parseFromString(`<body><div id="rcnt"><div id="center_col">
        <div id="ai"><h2>AI Overview</h2><a href="/x"><h3>One source</h3></a></div>
        <div id="rso"><div id="wrap"><a href="/a"><h3>A</h3></a><a href="/b"><h3>B</h3></a></div></div></div></div>
        <div id="outer"><div id="frame"><div id="label"><span id="sparkle"></span><span id="ovw">AI Overview</span></div><div data-subtree="aimc">x</div></div>
        <div id="m"><a href="/c"><h3>C</h3></a><a href="/d"><h3>D</h3></a></div></div></body>`, "text/html");
      const guarded = safeToHide(page.getElementById("ai")) && !safeToHide(page.getElementById("center_col"))
        && !safeToHide(page.getElementById("rcnt")) && !safeToHide(page.getElementById("wrap")) && !safeToHide(page.body)
        // A plain-label heading takes its whole frame with it, not the results beside it.
        && aiBlock(page.getElementById("ovw"), "#none")?.id === "frame";
      return (engineFor("https://www.google.com/search?q=x") === "google" && engineFor("https://example.com/search") === null &&
        css.includes("#tads") && css.includes(":not(:has(#rso") && guarded) || { css, guarded };
    })(),
    // Deleted notes stay deleted (with their folder, alone, or from Notes), even
    // after making a note and reconciling; search hides them and archived notes.
    notesStayDeleted: await (async () => {
      const { LimaNotesBookmarks: books } = ChromeUtils.importESModule("resource://lima/LimaNotesBookmarks.sys.mjs");
      const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
      const outer = await books.createFolder("Doomed");
      const inner = await books.createFolder("Inner", outer.guid);
      const make = (name, folderGuid) => books.createNote({ title: `Quokka ${name}`, folderGuid });
      const [foldered, nested, loose, button, archived, kept] = [await make("foldered", outer.guid), await make("nested", inner.guid),
        await make("loose"), await make("button"), await make("archived"), await make("kept")];
      await books.archiveNote(archived.id);
      await PlacesUtils.bookmarks.remove(outer.guid);
      await PlacesUtils.bookmarks.remove((await books.noteBookmarks()).find(mark => mark.noteId === loose.id).guid);
      await books.trashNote(button.id);
      const deleted = [foldered, nested, loose, button].map(note => note.id);
      // Reconciling before the delay ends is what a quit and relaunch does.
      await books.reconcile();
      const early = (await books.noteBookmarks()).filter(mark => deleted.includes(mark.noteId)).length;
      await sleep(2500);
      const fresh = await make("fresh");
      await sleep(500);
      await books.reconcile();
      await sleep(500);
      const back = (await books.noteBookmarks()).filter(mark => deleted.includes(mark.noteId)).map(mark => mark.title);
      const trashed = (await LimaBridge.request("notes.list")).filter(note => deleted.includes(note.id) && note.trashed).length;
      const search = async () => [...new Set((await LimaBridge.request("search.query", { query: "quokka", limit: 50 })).results
        .filter(result => ["note", "context"].includes(result.source)).map(result => result.title))].sort().join();
      const found = await search();
      await books.unarchiveNote(archived.id);
      await books.restoreNote(loose.id);
      await sleep(500);
      const restored = await search();
      for (const note of [archived, kept, fresh, loose]) await books.trashNote(note.id);
      return (!early && !back.length && trashed === 4 && found === "Quokka fresh,Quokka kept" &&
        restored === "Quokka archived,Quokka fresh,Quokka kept,Quokka loose") || { early, back, trashed, found, restored };
    })(),
    // Every startup step worked, and links from other apps reach Mini Lima
    // (browser/scripts/forwarding_check.py opens some for real).
    startup: (() => {
      const { LimaStartup } = ChromeUtils.importESModule("resource://lima/LimaStartup.sys.mjs");
      const { gZenSpaceRoutingManager } = ChromeUtils.importESModule("resource:///modules/zen/spacerouting/ZenSpaceRoutingManager.sys.mjs");
      const route = gZenSpaceRoutingManager.routeUri("https://example.com/", { fromExternal: true });
      return (!LimaStartup.failures.length && route === "most-recent-space") || { failures: LimaStartup.failures, route };
    })(),
    addressBar: window.limaAddressBar === true || "not installed",
    // Memory: an idle background tab is unloaded; the selected one, or one
    // playing sound, never is.
    idleTabsUnload: await (async () => {
      const { canUnload } = ChromeUtils.importESModule("resource://lima/LimaMemory.sys.mjs");
      // As on mains power, so a laptop on battery checks the same defaults (LimaPower).
      ChromeUtils.importESModule("resource://lima/LimaPower.sys.mjs").LimaPower.apply({ onBattery: false, lowPower: false, saving: false });
      const idle = gBrowser.addTab("data:text/html,<title>Idle</title>idle", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true });
      for (let i = 0; i < 50 && (idle.linkedBrowser.currentURI.spec === "about:blank" || idle.hasAttribute("busy")); i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      idle.updateLastAccessed(Date.now() - 3600_000);
      const before = canUnload(idle, { after: 30 * 60_000 });
      const selected = canUnload(gBrowser.selectedTab, { after: 1 });
      idle.setAttribute("soundplaying", "true");
      const playing = canUnload(idle, { after: 30 * 60_000 });
      idle.removeAttribute("soundplaying");
      // Firefox's low-memory unloading is the default; the idle timer runs only once set.
      window.limaMemorySweep?.();
      const keptByDefault = !idle.hasAttribute("pending") && !!idle.linkedPanel;
      Services.prefs.setIntPref("lima.tabs.unloadAfterMinutes", 30);
      window.limaMemorySweep?.();
      Services.prefs.clearUserPref("lima.tabs.unloadAfterMinutes");
      const unloaded = idle.hasAttribute("pending") || !idle.linkedPanel;
      gBrowser.removeTab(idle);
      return (before && !selected && !playing && keptByDefault && unloaded) ||
        { before, selected, playing, keptByDefault, unloaded, installed: !!window.limaMemorySweep };
    })(),
    // The top toolbar's icons follow Lima's theme (they sit outside the
    // sidebar, so Zen's own colours used to keep them dark in dark mode).
    toolbarFollowsTheme: await (async () => {
      const icon = document.querySelector("#back-button .toolbarbutton-icon");
      if (!icon) return "no back button";
      const prefs = Services.prefs, before = prefs.getStringPref("lima.theme", "system");
      const read = async theme => { prefs.setStringPref("lima.theme", theme); await new Promise(r => setTimeout(r, 400)); return getComputedStyle(icon).color; };
      const light = await read("light"), dark = await read("dark");
      prefs.setStringPref("lima.theme", before);
      return light !== dark || { light, dark };
    })(),
    // A saved tab's line unloads it in place; it doesn't close or reset it.
    lineUnloads: await (async () => {
      const page = gBrowser.addTab("data:text/html,<title>Saved</title>saved", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true });
      gBrowser.pinTab(page);
      for (let i = 0; i < 50 && (page.linkedBrowser.currentURI.spec === "about:blank" || page.hasAttribute("busy")); i++) await new Promise(r => setTimeout(r, 100));
      const line = page.querySelector(".tab-reset-button");
      line?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
      for (let i = 0; i < 30 && !page.hasAttribute("pending"); i++) await new Promise(r => setTimeout(r, 100));
      const result = { line: !!line, kept: page.isConnected && !page.closing, unloaded: page.hasAttribute("pending") };
      gBrowser.removeTab(page);
      return Object.values(result).every(Boolean) || result;
    })(),
    autoPictureInPicture: Services.prefs.getBoolPref("media.videocontrols.picture-in-picture.enable-when-switching-tabs.enabled", false),
    // Settings and What's New reopen in a working tab even after Lima
    // unloaded the shared one for memory.
    utilityAfterUnload: await (async () => {
      const { LimaTabs, isMiniWindow } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
      const previous = gBrowser.selectedTab;
      const first = LimaTabs.openOrFocus(window, "about:lima?view=help", { background: true });
      for (let i = 0; i < 50 && (first.linkedBrowser.currentURI.spec === "about:blank" || first.hasAttribute("busy")); i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      gBrowser.discardBrowser(first, true);
      const discarded = first.hasAttribute("pending") || !first.linkedPanel;
      const tab = LimaTabs.openOrFocus(window, "about:lima?view=whats-new");
      const state = { panel: !!tab.linkedPanel, pending: tab.hasAttribute("pending"), selected: gBrowser.selectedTab === tab,
        replaced: !gBrowser.tabs.includes(first) || first.closing };
      const live = state.panel && !state.pending && state.selected && state.replaced;
      gBrowser.selectedTab = previous;
      gBrowser.removeTab(tab);
      return (discarded && live && !isMiniWindow(window)) || { discarded, ...state };
    })(),
    // Right-click menus: a short sidebar menu (with New Folder), and Zen's
    // tab menu with its items where Zen puts them.
    menus: (() => {
      const side = document.getElementById("lima-sidebar-menu");
      const tab = document.getElementById("tabContextMenu");
      const ok = !!side?.querySelector("#lima-sidebar-new-folder") && !tab?.querySelector("#lima-tabctx-more")
        && tab?.querySelector(":scope > #context_bookmarkTab")?.getAttribute("collapsed") === "true" && tab.querySelector(":scope > #context_closeTab") !== null;
      return ok || { side: !!side, more: !!tab?.querySelector("#lima-tabctx-more") };
    })(),
    shortsHidden: (() => {
      const { engineFor, shortsWatchURL, stylesheet } = ChromeUtils.importESModule("resource://lima/actors/LimaSearchCleanChild.sys.mjs");
      return (engineFor("https://www.youtube.com/") === "youtube" && shortsWatchURL("https://www.youtube.com/shorts/abcDEF12345") === "https://www.youtube.com/watch?v=abcDEF12345"
        && stylesheet("youtube", { shorts: true }).includes("ytd-reel-shelf-renderer") && stylesheet("youtube", { shorts: false }) === ""
        // Every rule parses, including the locked Shorts menu entry.
        && (() => { const sheet = new window.CSSStyleSheet(); sheet.replaceSync(stylesheet("youtube", { shorts: true }));
          return sheet.cssRules.length === 4 && [...sheet.cssRules].some(rule => rule.cssText.includes("pointer-events")); })()) || "shorts rules";
    })(),
    // Lima keeps no usage statistics: nothing to count, nothing to send.
    usageGone: !(await LimaBridge.request("host.hello")).methods.some(method => method.startsWith("usage."))
      || "usage methods still registered",
    terminalGone: !(await LimaBridge.request("host.hello")).methods.some(method => method.startsWith("terminal.") || ["workspace.run", "workspace.ensureTerminal"].includes(method))
      || "terminal methods still registered",
    // Zen's own site never opens in Lima.
    zenBlocked: await (async () => {
      const { isBlockedURL } = ChromeUtils.importESModule("resource://lima/LimaBlockedSites.sys.mjs");
      const matches = isBlockedURL("https://zen-browser.app/welcome/") && isBlockedURL("https://docs.zen-browser.app/") &&
        !isBlockedURL("https://example.com/") && !isBlockedURL("https://notzen-browser.app/");
      if (!matches) return "matching";
      // A tab opened just for a Zen page closes instead of loading it.
      const win = Services.wm.getMostRecentWindow("navigator:browser");
      const tab = win.gBrowser.addTab("https://zen-browser.app/welcome/", {
        triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true });
      for (let i = 0; i < 40 && tab.isConnected; i++) await new Promise(resolve => win.setTimeout(resolve, 100));
      const spec = tab.isConnected ? tab.linkedBrowser.currentURI.spec : "closed";
      if (tab.isConnected) win.gBrowser.removeTab(tab);
      return spec === "closed" || { spec };
    })(),
    noAgentDockBadge: !(await fetch("resource://lima-ui/marks/dock-light-0.png").then(response => response.ok, () => false)),
    // First launch lets users browse with the sidebar visible.
    welcomeSidebar: (() => {
      const intro = [...gBrowser.tabs].some(tab => tab.linkedBrowser?.currentURI?.spec === "about:lima?view=welcome");
      const tucked = Services.prefs.getBoolPref("lima.welcome.sidebarTucked", false);
      return !intro || (!tucked && window.gZenCompactModeManager?.preference !== true)
        || { intro, tucked, compact: window.gZenCompactModeManager?.preference };
    })(),
    pageActions: ["lima-page-save", "lima-page-send", "lima-tabctx-save-tabs"].every(id => document.getElementById(id)) &&
      ["lima-tabctx-ask", "lima-tabctx-send", "lima-page-summarize", "lima-page-ask", "lima-create-workspace"].every(id => !document.getElementById(id)),
    rightEdgeClear: rightEdge.length ? rightEdge.join(",") : true,
    // The agent stack, activity recording, dictation, Image Studio and the
    // Messages and Google integrations are retired; only their export and
    // cleanup methods (legacy.*) remain.
    retiredServicesGone: !runtimeMethods.some(method =>
      /^(chat|task|schedule|workspace|agents?|journal|briefing|context|dictation|messages|image|vector|animation|studio|project|fs|background)\\./.test(method)
      || method.startsWith("integrations.google.")) && runtimeMethods.includes("legacy.exportActivity")
      || runtimeMethods.filter(method => /^(chat|task|schedule|workspace|context|dictation|image|vector)\\./.test(method)).slice(0, 8).join(","),
    limaUpdaterOnly: (/Lima|updates are off/.test(aboutText) && !/organization|Zen/.test(aboutText) && !firefoxUpdates.length && !!prefsDoc)
      || { aboutText, firefoxUpdates, prefsDoc: !!prefsDoc },
    settingsRedirect: settingsRedirect || "about:preferences didn't open Lima's Settings",
    branding: Services.appinfo.name === "Lima" && Services.appinfo.vendor === "Lima",
    // lima.cfg drops Gecko's startup caches once per Lima build in source
    // builds only; a repack never records it (its autoconfig runs before the
    // profile's prefs, so the check would fire, and clear the caches, every launch).
    startupCacheOnce: compiled
      ? Services.prefs.getStringPref("lima.startup.cacheBuild", "") === Services.prefs.getStringPref("lima.buildID", "-")
      : !Services.prefs.prefHasUserValue("lima.startup.cacheBuild"),
    profileIdentity: !compiled || (AppConstants.MOZ_APP_NAME === "lima" && AppConstants.MOZ_MACBUNDLE_ID === "dev.lima.browser"),
    noZenServices: !Services.prefs.getStringPref("zen.share.base-url", "") && !/zen-browser\\.app/.test(Services.prefs.getStringPref("zen.injections.match-urls", "")),
    brandStrings: (await new Localization(["branding/brand.ftl", "browser/aboutDialog.ftl"]).formatValue("update-noUpdatesFound")) === "Lima is up to date",
    noZenStrings: !/\bZen\b/.test(await new Localization(["browser/zen-general.ftl"]).formatValue("zen-window-sync-migration-dialog-message")),
    noAutoConfig: !compiled || !Services.prefs.getStringPref("general.config.filename", ""),
    noZenWelcome: Services.prefs.prefIsLocked("zen.welcome-screen.always-show") &&
      !Services.prefs.getBoolPref("zen.welcome-screen.always-show") &&
      Services.prefs.prefIsLocked("browser.shell.checkDefaultBrowser") &&
      !Services.prefs.getBoolPref("browser.shell.checkDefaultBrowser"),
    upstreamAIControls: ["browser.smartwindow.enabled", "browser.smartwindow.isDefaultWindow", "browser.smartwindow.agent.enabled",
      "browser.smartwindow.autoTabGrouping.enabled", "browser.ml.chat.enabled", "browser.ml.pageAssist.enabled"]
      .every(pref => Services.prefs.prefIsLocked(pref) && !Services.prefs.getBoolPref(pref)),
    assistantRemoved: !document.getElementById("lima-assistant-toggle") && !document.getElementById("lima-assistant-panel") &&
      !hello.methods.some(method => method === "quickAsk" || method.startsWith("assistant.") || method.startsWith("integrations.grammar.")),
    runtime: typeof hello.hostVersion === "string" && hello.pid > 1,
    note: persisted.markdown === "Verified"
  };
  return checks;
})().then(done, error => done({error: String(error)}));
"""


UI_SETUP = """
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const { LimaTabs } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const image = await LimaBridge.request("notes.attachment.put", {
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  });
  const note = await LimaBridge.request("notes.create", { title: "Smoke notebook", markdown:
    `A zebra thermos\\n\\n![Smoke attachment](lima-attachment:${image.id})\\n\\n` + "```calculator\\n" + JSON.stringify({
      title: "Quantities", inputs: [{ id: "n", label: "Amount", value: 4 }], rows: [{ label: "Total", value: "n * 2" }],
    }) + "\\n```",
  });
  window.gZenCompactModeManager.preference = false;
  const startedIn = gZenWorkspaces.activeWorkspace;
  await wait(800);
  const ordinary = gZenFolders.createFolder([], { label: "Smoke folder", collapsed: false });
  await wait(1000);
  const label = ordinary.querySelector(":scope > .tab-group-label-container");
  label?.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
  await wait(250);
  const sidebar = label.getAttribute("aria-keyshortcuts")?.includes("F2") && ordinary.collapsed &&
    ordinary.closest("zen-workspace")?.id === startedIn;
  await ordinary.delete();
  const createSpace = document.querySelector('#zenCreateNewPopup > [command="cmd_zenOpenWorkspaceCreation"]');
  const spaceShortcut = document.getElementById("cmd_zenWorkspaceForward");
  const noSpaceUI = !document.getElementById("lima-folder-chat") && gZenWorkspaces.getWorkspaces().length === 1 &&
    !document.getElementById("lima-space-switcher") && !document.getElementById("lima-workspace-breadcrumb") &&
    document.getElementById("zen-spaces-menubar").hidden && !!createSpace?.hidden &&
    spaceShortcut?.getAttribute("disabled") === "true";
  // Menu icons: pure black alone (macOS tints those), the menu's colour inside one.
  const menuIcons = await (async () => {
    const html = "http://www.w3.org/1999/xhtml";
    const source = "resource://lima-ui/icons/menu/trash.svg";
    const image = document.createElementNS(html, "img");
    image.src = source;
    await image.decode();
    const canvas = document.createElementNS(html, "canvas");
    canvas.width = canvas.height = 48;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0, 48, 48);
    const { data } = context.getImageData(0, 0, 48, 48);
    let drawn = 0, black = true;
    for (let i = 0; i < data.length; i += 4) if (data[i + 3]) { drawn++; black &&= !data[i] && !data[i + 1] && !data[i + 2]; }
    const popup = document.getElementById("lima-cleanup-menu");
    popup.openPopup(document.querySelector(".lima-tabs-bar-more"), "after_end", 0, 0, false, false);
    await wait(500);
    const item = document.getElementById("lima-cleanup-review");
    const icon = item.querySelector(".menu-icon");
    const look = icon && getComputedStyle(icon);
    const inherits = !!look && look.stroke === getComputedStyle(item).color && look.filter === "none";
    const height = item.getBoundingClientRect().height;
    popup.hidePopup();
    // Every menu in the window, whoever made it.
    const items = [...document.querySelectorAll("menupopup :is(menuitem, menu)")]
      .filter(node => /lima-ui.icons./.test((node.getAttribute("image") ?? "") + getComputedStyle(node).listStyleImage));
    const old = items.filter(node => !/icons.menu./.test((node.getAttribute("image") ?? "") + getComputedStyle(node).listStyleImage))
      .map(node => node.id || node.getAttribute("label"));
    const shared = items.length > 5 && !old.length;
    return (drawn > 50 && black && inherits && shared && height >= 30) ||
      { old, height, drawn, black, inherits, stroke: look?.stroke, color: getComputedStyle(item).color, shared };
  })();
  // Clear closes temporary tabs only, protects those in use, and can be undone.
  const clearTabs = await (async () => {
    const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
    const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
    const { captureSidebar } = ChromeUtils.importESModule("resource://lima/LimaSidebarMotion.sys.mjs");
    const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
    const home = gZenWorkspaces.activeWorkspace;
    await gZenWorkspaces.changeWorkspaceWithID(home);
    await wait(800);
    const principal = Services.scriptSecurityManager.getSystemPrincipal();
    const add = (name, _index, _all, url = `https://example.com/clear-${name}`) => {
      const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: true, createLazyBrowser: true, lazyTabTitle: name });
      tab.setAttribute("lima-url", url);
      // As session restore does; a never-loaded tab gets no Space from Zen.
      tab.setAttribute("zen-workspace-id", home);
      return tab;
    };
    const directClear = document.querySelector(".lima-tabs-bar-clear")?.textContent === "Clear All";
    const [one, two, loading, saved, filed] = ["one", "two", "loading", "saved", "filed"].map(add);
    const clearGroup = gBrowser.addTabGroup([one, two], { label: "Temporary research", color: "blue", insertBefore: one });
    clearGroup.collapsed = true;
    gBrowser.pinTab(saved);
    const folder = gZenFolders.createFolder([filed], { label: "Kept" });
    const selected = gBrowser.selectedTab;
    await wait(600);
    const getList = Downloads.getList;
    const row = document.querySelector(".pinned-tabs-container-separator[lima-tabs-bar]").getBoundingClientRect();
    let result, kept, layer = 0;
    const monitor = new MutationObserver(() => { layer = Math.max(layer, document.querySelectorAll(".lima-motion-layer").length); });
    monitor.observe(document.documentElement, { childList: true });
    try {
      Downloads.getList = async () => ({ getAll: async () => [{ stopped: false, source: { url: "https://cdn.example.net/file.zip",
        referrerInfo: { originalReferrer: Services.io.newURI("https://example.com/clear-loading") } } }] });
      result = await LimaTabCleanup.clear(window);
      // A download in progress keeps its page (work in progress, as in
      // Cleanup), and so do the tab you're on, pinned tabs and folders.
      kept = [saved, filed, selected, loading].every(tab => tab.isConnected && !tab.closing) && filed.group === folder &&
        [one, two].every(tab => !tab.isConnected || tab.closing) && result.keptKinds?.downloading === 1;
    } finally { Downloads.getList = getList; monitor.disconnect(); }
    const urls = () => [...gBrowser.tabs].filter(tab => !tab.closing).map(tabURL);
    // Exercise the persisted recovery path independently of the in-window undo stack.
    await LimaTabCleanup.restoreCleared(window, result.id);
    await wait(900);
    const restoredGroup = [...document.querySelectorAll("tab-group")].find(group => group.label === "Temporary research");
    const restored = restoredGroup?.collapsed &&
      [...restoredGroup.tabs].map(tabURL).join(",") === "https://example.com/clear-one,https://example.com/clear-two";
    const tidied = !document.querySelector(".lima-motion-layer");
    // Sorting tabs into groups, then Undo, gives back the exact order.
    const mixed = [["amazon.com", "a"], ["github.com", "b"], ["amazon.com", "c"], ["github.com", "d"], ["amazon.com", "e"], ["github.com", "f"]].map(([host, name]) => {
      return add(name, 0, [], `https://${host}/${name}`);
    });
    await wait(400);
    const sequence = () => [...gBrowser.tabs].filter(tab => mixed.includes(tab)).map(tab => mixed.indexOf(tab)).join("");
    const original = sequence();
    const sorted = await LimaTabCleanup.tidy(window);
    const grouped = mixed.some(tab => tab.group);
    await LimaTabCleanup.undo(window, sorted.id);
    await wait(500);
    const after = sequence();
    const reordered = { grouped, sameOrder: after === original, loose: mixed.every(tab => tab.isConnected && !tab.group) };
    const undoOrder = Object.values(reordered).every(Boolean);
    for (const tab of mixed) if (tab.isConnected && !tab.closing) gBrowser.removeTab(tab, { animate: false });
    // Motion starts where a row was, and never changes where it ends up.
    const order = () => [...gBrowser.tabs].map(tab => tab.index + tabURL(tab)).join();
    const [first, second] = [add("first"), add("second")];
    await wait(400);
    const moving = tab => tab.getAnimations().some(animation => animation.effect.getKeyframes().some(frame => frame.translate && frame.translate !== "0px" && frame.translate !== "none"));
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let moved = reduced;
    for (let i = 0; i < 5; i++) {
      const play = captureSidebar(window);
      gBrowser.moveTabBefore(i % 2 ? first : second, i % 2 ? second : first);
      play();
      moved ||= moving(first) || moving(second);
      await wait(40);
    }
    const ended = order();
    const inPlace = second.index < first.index;
    await wait(700);
    const gap = first.getBoundingClientRect().top - second.getBoundingClientRect().top;
    const rest = { sameOrder: order() === ended, inPlace, firstStill: !moving(first), secondStill: !moving(second), belowIt: gap > 10 };
    const settled = Object.values(rest).every(Boolean);
    const now = order();
    // Review's Clear is Clear All: it offers only temporary tabs, never a
    // folder's (nested or live), and closes only the ones it showed.
    const [inFolder, inNested, inOther, outside] = ["folder-a", "folder-b", "folder-c", "folder-out"].map(name => add(name));
    const nested = gZenFolders.createFolder([inNested], { label: "Nested" });
    const foreign = gZenFolders.createFolder([inOther], { label: "Foreign" });
    foreign.isLiveFolder = true;
    const scope = gZenFolders.createFolder([inFolder], { label: "Scope" });
    scope.groupContainer.append(nested, foreign);
    gBrowser.tabContainer._invalidateCachedTabs();
    await wait(500);
    const open = tab => tab.isConnected && !tab.closing;
    const before = await LimaTabCleanup.clearPlan(window);
    const offered = new Set(before.changes.map(change => change.url));
    const scoped = await LimaTabCleanup.clear(window, { only: before.changes.filter(change => change.url.endsWith("folder-out")).map(change => change.tabId) });
    const folderCleared = offered.has("https://example.com/clear-folder-out") && ["a", "b", "c"].every(name => !offered.has(`https://example.com/clear-folder-${name}`)) &&
      scoped.closed === 1 && open(inFolder) && open(inNested) && open(inOther) && !open(outside) && scope.isConnected;
    await LimaTabCleanup.undo(window, scoped.id);
    await wait(900);
    const folderRestored = urls().includes("https://example.com/clear-folder-out");
    foreign.isLiveFolder = false;
    for (const tab of [...gBrowser.tabs].filter(item => /clear-folder-/.test(tabURL(item)))) if (open(tab)) gBrowser.removeTab(tab, { animate: false });
    for (const made of [foreign, nested, scope]) { try { if (made.isConnected) await made.delete(); } catch {} }
    // Everyday moves animate on their own; many in one frame play once.
    const { LimaSidebarMotion: motion } = ChromeUtils.importESModule("resource://lima/LimaSidebarMotion.sys.mjs");
    const frames = async count => { for (let i = 0; i < count; i++) await new Promise(resolve => requestAnimationFrame(resolve)); };
    let played = motion.played;
    gBrowser.moveTabBefore(first, second);
    await frames(1);
    const everyday = { move: reduced || (motion.played === played + 1 && (moving(first) || moving(second))) };
    await wait(400);
    gZenPinnedTabManager.addToEssentials(first);
    await frames(1);
    everyday.essential = reduced || (first.hasAttribute("zen-essential") && moving(first));
    await wait(500);
    gZenPinnedTabManager.removeEssentials(first);
    await wait(500);
    const many = Array.from({ length: 60 }, (_, index) => add(`many-${index}`));
    await wait(800);
    played = motion.played;
    let captureTime = performance.now();
    captureSidebar(window)();
    captureTime = performance.now() - captureTime;
    for (const tab of many) gBrowser.moveTabAfter(tab, many.at(-1));
    await frames(2);
    everyday.once = reduced || motion.played === played + 1;
    // One frame, with room for a slow CI machine.
    everyday.quick = captureTime < 50;
    for (const tab of many) gBrowser.removeTab(tab, { animate: false });
    for (const tab of [first, second, loading, saved, ...[...gBrowser.tabs].filter(tab => /clear-(one|two)$/.test(tabURL(tab)))]) {
      if (tab.isConnected && !tab.closing) gBrowser.removeTab(tab, { animate: false });
    }
    await folder.delete();
    const checks = { directClear, folderCleared, folderRestored, everyday: Object.values(everyday).every(Boolean), undoOrder, closed: result.closed >= 2, kept, faded: reduced || layer > 0, restored, tidied, moved, settled, row: row.height === 28 && row.width > 60 };
    return Object.values(checks).every(Boolean) || { ...checks, scopedBefore: before.changes.length, scopedClosed: scoped.closed, everydayChecks: everyday, captureTime, reordered, original, after, rest, gap, ended, now, keptKinds: result?.keptKinds, left: [first, second].map(tab => tab.getAnimations().map(animation => JSON.stringify(animation.effect.getKeyframes().map(({ translate, transform, opacity }) => ({ translate, transform, opacity }))))), result: result && { ...result, keptTabs: result.keptTabs?.length }, layer };
  })();
  LimaSearchPanel.open(window, "@notes zebra");
  for (let tries = 0; tries < 20 && !document.querySelector("#lima-search-results mark"); tries++) await wait(100);
  const highlight = [...document.querySelectorAll("#lima-search-results mark")].some(mark => mark.textContent === "zebra");
  const input = document.getElementById("lima-search-input");
  const noted = document.getElementById("lima-search-scope")?.dataset.target === "notes" && input.value === "zebra";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  // ⇥ moves to the next scope after Notes: the Cookbook.
  const scope = noted && document.getElementById("lima-search-scope")?.dataset.target === "cookbook" && input.value === "zebra";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  done({ sidebar, noSpaceUI, menuIcons, clearTabs, highlight, scope, note: note.id });
})().catch(error => done({ error: String(error) }));
"""


UI_PAGE = """
const [selector, expected, buttonText] = arguments;
const node = document.querySelector(selector);
if (!node || !(node.textContent.includes(expected) || node.value === expected)) return false;
if (!buttonText) return true;
const button = [...document.querySelectorAll("button")].find(item => item.textContent === buttonText);
button?.click();
return Boolean(document.querySelector(".calc-editor")?.textContent.includes("Formula"));
"""


MINI = """
const done = arguments[arguments.length - 1];
(async () => {
  const windows = () => [...Services.wm.getEnumerator("navigator:browser")];
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const main = windows().find(win => !win.limaMini);
  const before = main.gBrowser.tabs.length;
  const external = url => main.browserDOMWindow.openURI(Services.io.newURI(url), null, Ci.nsIBrowserDOMWindow.OPEN_NEWTAB,
    Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL, Services.scriptSecurityManager.getSystemPrincipal());
  // Off by default: a link from another app is an ordinary tab in the last-used window.
  external("https://example.com/plain-tab");
  const plain = () => main.gBrowser.tabs.find(tab => tab.linkedBrowser?.currentURI?.spec === "https://example.com/plain-tab");
  for (let i = 0; i < 60 && !plain(); i++) await wait(100);
  const offByDefault = !!plain() && !windows().some(win => win.limaMini);
  if (!offByDefault) return { offByDefault };
  main.gBrowser.removeTab(plain());
  Services.prefs.setBoolPref("lima.mini.externalLinks", true);
  external("https://example.com/from-mail");
  let mini;
  for (let i = 0; i < 60 && !(mini = windows().find(win => win.limaMini && win.document.getElementById("lima-mini-bar"))); i++) await wait(100);
  if (!mini) { Services.prefs.clearUserPref("lima.mini.externalLinks"); return { opened: false }; }
  const doc = mini.document;
  // Only the sidebar's corner with the close, minimize and zoom buttons shows.
  const buttons = doc.querySelector(".titlebar-buttonbox-container")?.getBoundingClientRect();
  const result = { opened: true, sidebarHidden: doc.getElementById("navigator-toolbox").getBoundingClientRect().width <= 80
      && !doc.getElementById("tabbrowser-arrowscrollbox")?.getClientRects().length,
    windowButtons: !!buttons && buttons.width > 0 && buttons.height > 0,
    mainUntouched: main.gBrowser.tabs.length === before, toolbar: doc.getElementById("lima-mini-bar").getBoundingClientRect().height <= 48,
    compact: mini.outerWidth <= 980 && mini.outerHeight <= 740 };
  for (let i = 0; i < 40 && doc.querySelector(".lima-mini-site").textContent !== "example.com"; i++) await wait(100);
  result.domain = doc.querySelector(".lima-mini-site").textContent === "example.com";
  // A second link reuses this Mini Lima, and its pages row appears.
  mini.limaMiniState.dirty = true;
  external("https://example.org/second");
  for (let i = 0; i < 40 && mini.gBrowser.tabs.length < 2; i++) await wait(100);
  result.reused = windows().filter(win => win.limaMini).length === 1 && mini.gBrowser.tabs.length === 2;
  await wait(200);
  result.stack = !doc.getElementById("lima-mini-pages").hidden;
  // Open in Lima hands both pages over, live, and the window closes.
  for (let i = 0; i < 40 && doc.querySelector(".lima-mini-handoff").disabled; i++) await wait(100);
  doc.querySelector(".lima-mini-handoff").click();
  for (let i = 0; i < 40 && !mini.closed; i++) await wait(100);
  result.moved = mini.closed && main.gBrowser.tabs.length === before + 2;
  Services.prefs.clearUserPref("lima.mini.externalLinks");
  return Object.values(result).every(Boolean) || result;
})().then(done, error => done({ error: String(error) }));
"""

A11Y = """
const problems = [];
const visible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden";
const name = node => (node.getAttribute("aria-label") || node.getAttribute("aria-labelledby") || node.title || node.textContent || "").trim();
for (const node of document.querySelectorAll("button, [role=button], a[href]")) {
  if (visible(node) && !name(node) && !node.querySelector("img[alt]:not([alt=''])")) problems.push(`unnamed ${node.localName}.${node.className}`);
}
for (const node of document.querySelectorAll("input:not([type=hidden]), select, textarea")) {
  if (visible(node) && !(node.getAttribute("aria-label") || node.labels?.length || node.getAttribute("aria-labelledby") || node.title || node.placeholder)) {
    problems.push(`unlabelled ${node.localName}.${node.className}`);
  }
}
for (const node of document.querySelectorAll("img")) if (visible(node) && !node.hasAttribute("alt")) problems.push("image without alt");
return problems.slice(0, 12);
"""


# Settings → Help, with Firefox's simulated camera and microphone. "Send"
# isn't clicked in Report Issue: it would upload the report.
HELP = """
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (test, tries = 100) => { for (let i = 0; i < tries && !test(); i++) await wait(100); return !!test(); };
  const button = text => [...document.querySelectorAll("button")].find(node => node.textContent === text);
  const result = {};
  if (!await until(() => button("Run checks"))) return { page: false };
  button("Run checks").click();
  const rows = () => [...document.querySelectorAll(".diagnostics-list > li")];
  result.listed = await until(() => rows().length > 8, 300) || rows().map(node => node.textContent);
  const row = id => document.querySelector(`.diagnostics-list [data-check="${id}"]`)?.dataset.state;
  result.links = row("links") === "ok";
  result.startup = row("startup") === "ok";
  result.signature = ["ok", "warn"].includes(row("signature"));
  const media = document.querySelector('.diagnostics-list [data-check="mediaIdentity"]');
  result.mediaIdentity = media?.dataset.state === "ok" || media?.textContent || false;
  const reset = button("Reset Media Permissions…");
  result.permissionRecovery = !!reset?.closest("details:not([open])") && !!button("Open Screen Recording Settings");
  const all = rows().length;
  const issues = rows().filter(node => node.dataset.state !== "ok").length;
  const filter = [...document.querySelectorAll("label")].find(node => node.textContent === "Show issues only").querySelector("input");
  filter.click();
  result.filter = rows().length === issues && rows().every(node => node.dataset.state !== "ok") && issues < all;
  filter.click();
  // Report Issue: Preview shows every line it would send (nothing is sent).
  button("Report Issue…").click();
  const sheet = () => document.querySelector("dialog.report-sheet[open]");
  await until(sheet);
  const note = sheet().querySelector('textarea[aria-label="What happened"]');
  note.value = "Smoke report text";
  note.dispatchEvent(new Event("input", { bubbles: true }));
  sheet().querySelector(".report-next").click();
  await until(() => sheet()?.dataset.step === "preview", 300);
  const preview = sheet().querySelector(".report-lines");
  result.preview = /Smoke report text/.test(preview.textContent) && !!preview.querySelector('[data-part="diagnostics"]') &&
    /Links from other apps/.test(preview.textContent) && !!preview.querySelector('[data-part="operations"]');
  button("Back").click();
  result.stalePreviewHidden = sheet().querySelector('[data-step="preview"]').hidden;
  note.value = "";
  note.dispatchEvent(new Event("input", { bubbles: true }));
  sheet().close();
  return result;
})().then(done, error => done({ error: String(error) }));
"""


# Start or stop one device test, as a click does.
DEVICE = """
const done = arguments[arguments.length - 1];
const [id, label, starting] = arguments;
(async () => {
  const button = text => [...document.querySelectorAll("button")].find(node => node.textContent === text);
  const status = document.querySelector(`[data-device="${id}"]`);
  const view = () => document.querySelector(id === "camera" ? ".device-view video" : ".device-view meter");
  const ready = () => starting ? /is on/.test(status.textContent) && view() : button(label) && !view();
  button(starting ? label : "Stop")?.click();
  for (let i = 0; i < 100 && !ready(); i++) await new Promise(resolve => setTimeout(resolve, 100));
  return ready() ? true : status.textContent;
})().then(done, error => done(String(error)));
"""

# Run in the page itself, not Marionette's sandbox, so it sees every stream the
# page opens. Firefox's media service doesn't count simulated devices.
WATCH = """
window.smokeStreams = [];
const open = MediaDevices.prototype.getUserMedia;
MediaDevices.prototype.getUserMedia = function (constraints) {
  return open.call(this, constraints).then(stream => { window.smokeStreams.push(stream); return stream; });
};
return true;
"""
TRACKS = "return window.smokeStreams.flatMap(stream => stream.getTracks().map(track => `${track.kind} ${track.readyState}`));"


def verify_devices(send):
    def in_page(script):
        send("Marionette:SetContext", {"value": "content"})
        return send("WebDriver:ExecuteScript", {"script": script, "args": [], "sandbox": None})["value"]

    results = {}
    in_page(WATCH)
    expected = []
    for device, label, kind in (("microphone", "Test microphone", "audio"), ("camera", "Test camera", "video")):
        before = in_page(TRACKS)
        started = run_script(send, "content", DEVICE, [device, label, True])
        during = in_page(TRACKS)
        stopped = run_script(send, "content", DEVICE, [device, label, False])
        after = in_page(TRACKS)
        good = (before == expected and started is True and during == [*expected, f"{kind} live"]
                and stopped is True and after == [*expected, f"{kind} ended"])
        expected = after
        results[device] = good or {"before": before, "started": started, "during": during, "stopped": stopped, "after": after}
    return results


# Agents at work, Last viewed and Notes under a workspace's name, then a
# Browse tab you share. The tab requests are the ones an agent makes. `first`
# and `second` are the same test page on two different sites.
class SmokePage(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(f"<title>Smoke</title><p>Smoke page {self.path}</p>".encode())

    def log_message(self, *_):
        pass


CLEANUP = r"""
const done = arguments[arguments.length - 1];
const server = arguments[0];
(async () => {
  const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  const { tabId, contents } = ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs");
  const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
  const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const home = gZenWorkspaces.activeWorkspace;
  await gZenWorkspaces.changeWorkspaceWithID(home);
  await wait(800);
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const made = [];
  const add = (url, title = url, days = 0) => {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: true, createLazyBrowser: true, lazyTabTitle: title });
    tab.setAttribute("zen-workspace-id", home);
    tab.updateLastAccessed(Date.now() - days * 86400000 - 60000);
    gBrowser._setTabLabel(tab, title, { _zenChangeLabelFlag: true });
    made.push(tab);
    return tab;
  };
  const folder = (label, tabs = [], options = {}) => gZenFolders.createFolder(tabs, { label, workspaceId: home, ...options });
  const old = "https://old.example.org/read";
  add("https://dup.example/page?utm_source=a", "Copy", 1);
  add("https://dup.example/page", "Copy", 0);
  const unused = add(old, "Unused", 30);
  for (const name of ["a", "b", "c"]) add(`https://wood.example/${name}`, `Wood ${name}`);
  const loose = add("https://maps.example/three", "Loose map");
  folder("Maps", [add("https://maps.example/one", "Map one"), add("https://maps.example/two", "Map two")]);
  const sofa = add("https://www.sofas.example/guide", "How to choose a sofa that lasts for years | Sofas Example");
  const loaded = gBrowser.addTab(server, { triggeringPrincipal: principal, inBackground: true });
  made.push(loaded);
  for (let i = 0; i < 60 && (loaded.hasAttribute("busy") || tabURL(loaded) !== server); i++) await wait(100);
  loaded.updateLastAccessed(Date.now() - 20 * 86400000);
  const reading = folder("Reading", [sofa, loaded]);
  const empty = folder("Nothing here", [], { collapsed: true });
  gZenFolders.setFolderUserIcon(empty, "chrome://browser/skin/zen-icons/selectable/star.svg");
  reading.groupContainer.append(empty);
  const trips = folder("Trips", [add("https://trips.example/paris", "Paris")]);
  const inner = folder("Hotels", [add("https://hotels.example/1", "Hotel")]);
  const twin = folder("trips", [add("https://trains.example/rome", "Rome"), add("https://planes.example/oslo", "Oslo")], { collapsed: true });
  twin.groupContainer.append(inner);
  const within = folder("Recipes", [add("https://soup.example/1", "Soup"), add("https://bread.example/1", "Bread")]);
  const wrapper = folder("Recipe box");
  wrapper.groupContainer.append(within);
  const lima = folder("Live folder collection");
  const kept = folder("Trips");
  kept.isLiveFolder = true;
  lima.groupContainer.append(kept);
  gBrowser.tabContainer._invalidateCachedTabs();
  await wait(1200);
  // Everything in Browse: order, folders, open or closed, names, pins, Space.
  const space = () => gZenWorkspaces.workspaceElement(home);
  const row = node => node.isZenFolder || node.localName === "tab-group"
    ? { id: node.id, label: node.label, collapsed: node.collapsed, icon: node.iconURL ?? "", space: node.getAttribute("zen-workspace-id"), items: contents(node).map(row) }
    : { id: tabId(node), label: node.label, name: node.zenStaticLabel ?? null, url: tabURL(node), pinned: node.pinned, space: node.getAttribute("zen-workspace-id"), where: node.group?.id ?? null };
  const list = container => [...container.children].filter(node => node.isZenFolder || node.localName === "tab-group" ||
    (node.localName === "tab" && !node.closing && !node.hasAttribute("zen-empty-tab"))).map(row);
  const layout = () => JSON.stringify([list(space().pinnedTabsContainer), list(space().tabsContainer)], null, 1);
  const before = layout();
  const suggestions = () => Object.fromEntries(LimaTabCleanup.analyze(window, null).suggestions.map(entry => [entry.id, entry.changes]));
  const keysOf = changes => changes.map(change => change.key);
  const result = {};
  const found = suggestions();
  const actions = Object.values(found).flat().map(change => change.action);
  result.everyKind = ["close", "archive", "unload", "group", "file", "rename", "removeFolder", "mergeFolder", "unwrapFolder"].every(action => actions.includes(action)) || { actions };
  result.reasons = Object.values(found).flat().every(change => change.reason && change.title);
  result.neverLimas = !JSON.stringify(found).includes(kept.id) && !JSON.stringify(found).includes(lima.id);
  const difference = (a, b) => { const [x, y] = [a.split("\\n"), b.split("\\n")]; const at = x.findIndex((line, i) => line !== y[i]); return [x.slice(at, at + 6), y.slice(at, at + 6)]; };
  for (const [id, changes] of Object.entries(found)) {
    if (!["duplicates", "archive", "inactive", "related", "file", "titles", "empty", "folders"].includes(id)) continue;
    const run = await LimaTabCleanup.applySuggestions(window, null, keysOf(changes));
    await wait(500);
    // Unloading changes nothing you can see in the sidebar.
    const changed = run.skipped === 0 && (id === "inactive" ? !loaded.linkedPanel : layout() !== before);
    await LimaTabCleanup.undo(window, run.id);
    await wait(700);
    const after = layout();
    result[id] = (changed && after === before && (id !== "inactive" || !!loaded.linkedPanel)) || { changed, run, difference: difference(before, after) };
  }
  // All at once, with a failure part-way through Undo that a second try fixes.
  const all = await LimaTabCleanup.applySuggestions(window, null, keysOf(Object.values(suggestions()).flat()));
  await wait(600);
  const tidied = suggestions();
  const move = gBrowser.zenHandleTabMove;
  let count = 0;
  gBrowser.zenHandleTabMove = function (...args) {
    if (++count === 6) throw new Error("made-up failure");
    return move.apply(this, args);
  };
  let failed = "";
  try { await LimaTabCleanup.undo(window, all.id); } catch (error) { failed = String(error); } finally { gBrowser.zenHandleTabMove = move; }
  const offered = LimaTabCleanup.recent(window)[0]?.id === all.id;
  await LimaTabCleanup.undo(window, all.id);
  await wait(800);
  const afterAll = layout();
  result.allAtOnce = (all.skipped === 0 && /made-up failure/.test(failed) && offered && afterAll === before) || { all, failed, offered, left: Object.keys(tidied), difference: difference(before, afterAll) };
  // Undo leaves alone what you've changed since.
  const live = id => [...gBrowser.tabs].find(tab => tab.limaId === id && !tab.closing);
  const again = suggestions();
  // The same things are suggested again, so Undo kept titles and times too.
  const ids = object => Object.entries(object).map(([id, changes]) => id + changes.length).join();
  if (ids(again) !== ids(found)) return { ...result, undoneSuggestions: [ids(found), ids(again)] };
  const newer = await LimaTabCleanup.applySuggestions(window, null, keysOf(["related", "titles", "archive", "folders"].flatMap(id => again[id] ?? [])));
  await wait(600);
  if (result.everyKind !== true) return result;
  const [movedTab] = again.related.map(change => live(change.tabId));
  const groupMade = movedTab.group;
  reading.addTabs([movedTab]);
  gBrowser._setTabLabel(sofa, sofa.zenStaticLabel = "My own name", { _zenChangeLabelFlag: true });
  const closedAt = SessionStore.getClosedTabDataForWindow(window).findIndex(entry => JSON.stringify(entry.state).includes(old));
  const reopened = SessionStore.undoCloseTab(window, closedAt);
  made.push(reopened);
  const paris = [...gBrowser.tabs].find(tab => tabURL(tab) === "https://planes.example/oslo");
  reading.addTabs([paris]);
  await wait(500);
  const undone = await LimaTabCleanup.undo(window, newer.id);
  await wait(800);
  const newerKept = { counted: undone.kept === 4, moved: movedTab.group === reading, name: sofa.zenStaticLabel === "My own name", once: [...gBrowser.tabs].filter(tab => !tab.closing && tabURL(tab) === old).length === 1,
    oslo: paris.group === reading, others: again.related.slice(1).every(change => !live(change.tabId).group), emptied: !groupMade.isConnected,
    trips: !!document.getElementById(twin.id) && contents(document.getElementById(twin.id)).length === 2 };
  result.newerKept = Object.values(newerKept).every(Boolean) || { ...newerKept, undone };
  // Checked again right before applying: a suggestion that's out of date is skipped.
  const stale = suggestions();
  gBrowser.removeTab([...gBrowser.tabs].find(tab => !tab.closing && tabURL(tab) === "https://dup.example/page"), { animate: false });
  const skipped = await LimaTabCleanup.applySuggestions(window, null, keysOf(stale.duplicates));
  result.rechecked = (skipped.skipped === 1 && skipped.closed === 0) || skipped;
  // Review's Clear never offers or closes a pinned page.
  const pin = add("https://pin.example/", "Pinned page");
  gBrowser.pinTab(pin);
  const plan = await LimaTabCleanup.clearPlan(window);
  const has = (found, tab) => found.changes.some(change => change.tabId === tabId(tab));
  const pinOrder = layout();
  // Even asked by id, Clear leaves a pinned page alone.
  // (Not the about:lima tab this check drives: Undo would bring it back as a new page.)
  const cleared = await LimaTabCleanup.clear(window, { only: [tabId(pin), ...plan.changes.filter(change => !/^about:/.test(change.url ?? "")).map(change => change.tabId)] });
  await wait(500);
  const gone = !pin.isConnected || pin.closing;
  const foldersStay = [reading, trips, kept].every(node => node.isConnected);
  await LimaTabCleanup.undo(window, cleared.id);
  await wait(900);
  const clearedBack = layout();
  result.clearSpace = (!has(plan, pin) && !gone && foldersStay && clearedBack === pinOrder) ||
    { offered: has(plan, pin), gone, foldersStay, difference: difference(pinOrder, clearedBack) };
  // With a page in a folder, that folder is what gets cleaned up.
  gBrowser.selectedTab = live(tabId(sofa)) ?? [...gBrowser.tabs].find(tab => tabURL(tab) === "https://www.sofas.example/guide");
  await wait(300);
  const scoped = LimaTabCleanup.analyze(window);
  const menu = document.getElementById("lima-cleanup-menu");
  menu.openPopup(document.querySelector(".lima-tabs-bar-more"), "after_end", 0, 0, false, false);
  await wait(400);
  const shown = [...menu.children].filter(item => !item.hidden && item.getBoundingClientRect().height > 0).map(item => item.id);
  menu.hidePopup();
  // The broom's arrow offers Review; closing a folder's tabs is on the folder's own menu.
  result.scope = (scoped.scope === reading.id && scoped.scopes[0].id === null && shown.includes("lima-cleanup-review") &&
    !shown.includes("lima-cleanup-clear-space") && !shown.includes("lima-cleanup-clear-workspace")) || { scope: scoped.scope, scopes: scoped.scopes, shown };
  return result;
})().then(done, error => done({ error: `${error}\\n${error.stack}` }));
"""

# The review page itself, as someone with a keyboard would use it.
CLEANUP_PAGE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async check => { for (let i = 0; i < 80 && !check(); i++) await wait(100); return check(); };
  await until(() => document.querySelector(".cleanup-group, .cleanup-tidy"));
  const select = document.querySelector(".cleanup-scope select");
  select.value = "";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  // The window's review is drawn once its Clear section is there.
  const section = await until(() => document.querySelector(".cleanup-clear h2") && document.querySelector('[data-group="empty"]'));
  if (!section) return { page: document.body.innerText.slice(0, 900) };
  // The panel's model: ✓ and ✕ on each suggestion, Approve All for the rest.
  const unticked = !document.querySelector(".cleanup-group input[type=checkbox]");
  const approveAll = [...document.querySelectorAll("header button")].find(button => button.textContent.startsWith("Approve All"));
  const blocked = !!approveAll && !approveAll.disabled;
  const row = section.querySelector("li");
  const one = row?.querySelector(".cleanup-approve");
  one?.focus();
  const focusable = !!one && document.activeElement === one;
  const counted = !!row?.querySelector(".cleanup-dismiss");
  const named = [...document.querySelectorAll(".cleanup-approve, .cleanup-dismiss")].every(button => button.getAttribute("aria-label")?.trim()) &&
    !!document.getElementById(section.getAttribute("aria-labelledby"));
  const seen = node => { const box = node?.getBoundingClientRect(); return !!box && box.width > 10 && box.height > 10; };
  const parts = [section, section.querySelector(".cleanup-title"), section.querySelector(".cleanup-action"), one, document.querySelector(".cleanup-clear button"), document.querySelector(".cleanup-clear h2")];
  const unseen = parts.map((node, index) => seen(node) ? null : `${index}:${node?.className ?? "missing"}:${JSON.stringify(node?.getBoundingClientRect())}`).filter(Boolean);
  const visible = !unseen.length;
  one?.click();
  // The change is made (its toast, with Undo, is the window's), and Recent changes can undo it.
  const removed = !!(await until(() => !document.querySelector('[data-group="empty"]')));
  const undo = await until(() => document.querySelector(".cleanup-undo"));
  const focused = !!undo;
  undo?.click();
  const back = !!(await until(() => document.querySelector('[data-group="empty"]')));
  const clearText = document.querySelector(".cleanup-clear").innerText;
  const clear = !/Keep pinned pages/.test(clearText) && /Pinned tabs, folders and Essentials stay/.test(clearText) && /would close/.test(clearText);
  const result = { unticked, blocked, focusable, counted, named, visible, focused, removed, back, clear };
  return Object.values(result).every(Boolean) || { ...result, unseen };
})().then(done, error => done(String(error)));
"""


def verify_cleanup(send):
    send("WebDriver:SetTimeouts", {"script": 110000})
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), SmokePage) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        result = run_script(send, "chrome", CLEANUP, [f"http://127.0.0.1:{server.server_port}/"])
        server.shutdown()
    send("Marionette:SetContext", {"value": "chrome"})
    send("WebDriver:ExecuteAsyncScript", {"sandbox": "system", "newSandbox": True, "args": [], "script": """
      const done = arguments[arguments.length - 1];
      gBrowser.selectedTab = gBrowser.addTab("about:blank", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      window.setTimeout(() => done(true), 500);
    """})
    send("Marionette:SetContext", {"value": "content"})
    send("WebDriver:Navigate", {"url": "about:lima?view=cleanup"})
    result["page"] = run_script(send, "content", CLEANUP_PAGE)
    result["pageNames"] = not send("WebDriver:ExecuteScript", {"script": A11Y, "args": [], "newSandbox": True})["value"]
    # Leaves nothing for the checks after this one.
    result["tidied"] = run_script(send, "chrome", r"""
      const done = arguments[arguments.length - 1];
      (async () => {
        const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
        for (const tab of [...gBrowser.tabs]) {
          if (!tab.closing && /^https?:.*([.]example|old[.]example[.]org|127[.]0[.]0[.]1:[0-9]+)[/]/.test(tabURL(tab))) gBrowser.removeTab(tab, { animate: false });
        }
        const labels = ["Maps", "Reading", "Nothing here", "Trips", "trips", "Hotels", "Recipes", "Recipe box", "Live folder collection", "Example Wood", "Example Pin"];
        const left = () => [...document.querySelectorAll("zen-folder")].filter(node => labels.includes(node.label));
        for (const node of left()) if (node.isLiveFolder) node.isLiveFolder = false;
        for (const node of left().reverse()) { try { if (node.isConnected) await node.delete(); } catch {} }
        await new Promise(resolve => window.setTimeout(resolve, 700));
        for (const node of left()) node.remove();
        gBrowser.tabContainer._invalidateCachedTabs();
        return !left().length;
      })().then(done, error => done(String(error)));
    """)
    return True if all(value is True for value in result.values()) else result


# Motion: the addendum's times, the right result after quick or interrupted
# changes and while workspaces open tabs, Reduce Motion, and nothing when idle.
MOTION = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { captureSidebar } = ChromeUtils.importESModule("resource://lima/LimaSidebarMotion.sys.mjs");
  const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const home = gZenWorkspaces.activeWorkspace;
  await gZenWorkspaces.changeWorkspaceWithID(home);
  Services.prefs.setIntPref("ui.prefersReducedMotion", 0);
  await wait(1200);
  const system = Services.scriptSecurityManager.getSystemPrincipal();
  const add = name => {
    const tab = gBrowser.addTab(`https://${name}.example/`, { triggeringPrincipal: system, inBackground: true, createLazyBrowser: true, skipAnimation: true });
    tab.setAttribute("zen-workspace-id", home);
    return tab;
  };
  const rows = ["one", "two", "three", "four", "five", "six"].map(name => add(`motion-${name}`));
  await wait(600);
  const result = {}, seen = {};
  const times = node => node.getAnimations().map(animation => animation.effect.getTiming().duration);
  const visible = node => { const box = node.getBoundingClientRect(); return box.height > 10 && box.width > 40; };
  // A folder grows around its tabs, and they travel to their places.
  const folder = gZenFolders.createFolder(rows.slice(2, 5), { label: "Motion", workspaceId: home });
  await frame(); await frame();
  seen.create = [times(folder.querySelector(".tab-group-label-container")), rows.slice(2, 5).map(times), getComputedStyle(folder).opacity];
  result.create = seen.create[0].includes(140) && seen.create[1].every(list => list.includes(220)) && seen.create[2] === "1";
  await wait(600);
  const inside = () => folder.getAnimations({ subtree: true }).filter(animation => !(animation instanceof CSSTransition) && !(animation instanceof CSSAnimation))
    .map(animation => animation.effect.getTiming().duration);
  folder.collapsed = true;
  await frame();
  seen.collapse = inside();
  await wait(500);
  const closed = folder.groupContainer.hasAttribute("hidden");
  folder.collapsed = false;
  await frame();
  seen.expand = inside();
  await wait(500);
  result.folders = seen.collapse.length > 0 && seen.collapse.every(time => time === 140) && closed && seen.expand.length > 0 && seen.expand.every(time => time === 140) &&
    rows.slice(2, 5).every(visible);
  // Opened and closed faster than it can animate, it still ends up right.
  for (let i = 0; i < 7; i++) { folder.collapsed = !folder.collapsed; await wait(35); }
  await wait(700);
  const endedClosed = folder.collapsed && !rows.slice(2, 5).some(visible);
  for (let i = 0; i < 3; i++) { folder.collapsed = !folder.collapsed; await wait(20); }
  await wait(700);
  result.rapid = endedClosed && !folder.collapsed && rows.slice(2, 5).every(visible) && rows.slice(2, 5).every(tab => tab.group === folder);
  // A tab that goes into a closed folder travels to it.
  folder.collapsed = true;
  await wait(600);
  const play = captureSidebar(window);
  folder.creating = true;
  folder.addTabs([rows[5]]);
  play();
  const ghost = document.querySelector(".lima-motion-ghost");
  const last = ghost?.getAnimations()[0]?.effect.getKeyframes().at(-1);
  seen.travel = [last?.translate, ghost && times(ghost)];
  await wait(50);
  folder.creating = false;
  result.travel = !!last && !["none", "0px", "0px 0px"].includes(last.translate) && seen.travel[1].includes(180);
  await wait(800);
  result.noGhosts = !document.querySelector(".lima-motion-layer");
  // Closing one tab takes 140 ms, and it's really closed.
  // Zen's close returns a promise, so the animation is caught as it starts.
  const motionLib = gZenUIManager.motion, animate = motionLib.animate;
  let playing = null;
  motionLib.animate = function (...args) { return playing = animate.apply(this, args); };
  try { gBrowser.removeTab(rows[0], { animate: true }); } finally { motionLib.animate = animate; }
  seen.close = [playing?.duration, playing?.speed];
  result.close = typeof playing?.speed === "number" && Math.abs(playing.duration * 1000 / playing.speed - 140) < 1;
  await wait(700);
  result.closed = !rows[0].isConnected;
  // Cleanup and Undo while unrelated background tabs open.
  const loose = ["a", "b", "c"].map(name => add("busy").setAttribute("label", name) ?? null).length && [...gBrowser.tabs].filter(tab => tab.linkedBrowser && tab.getAttribute("label")?.match(/^[abc]$/) && !tab.group);
  await wait(900);
  const order = () => [...gZenWorkspaces.workspaceElement(home).querySelectorAll(".tabbrowser-tab:not([zen-empty-tab])")].filter(tab => !tab.closing && !tab.hasAttribute("lima-motion-unrelated")).map(tab => `${tab.limaId ?? tab.id}:${tab.group?.id ?? ""}:${tab.pinned}`).join();
  for (const tab of gBrowser.tabs) ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs").tabId(tab);
  const before = order();
  const opening = Promise.all(Array.from({ length: 8 }, (_, index) => wait(index * 60).then(() => {
    const tab = add(`motion-unrelated-${index}`);
    tab.setAttribute("lima-motion-unrelated", "");
    return tab;
  })));
  for (let i = 0; i < 4; i++) {
    const run = await LimaTabCleanup.apply(window, loose.map(tab => ({ tabId: tab.limaId, action: "group", destination: "Busy" })));
    await wait(40);
    await LimaTabCleanup.undo(window, run.id);
  }
  const unrelated = await opening;
  await wait(1500);
  seen.busy = [loose.length, unrelated.filter(tab => tab.isConnected && !tab.closing && !tab.group).length, order() === before];
  result.busy = seen.busy[0] === 3 && seen.busy[1] === 8 && seen.busy[2];
  // Nothing in the sidebar keeps moving once everything has settled.
  await wait(1500);
  seen.idle = document.getAnimations().filter(animation => animation.playState === "running" && gNavToolbox.contains(animation.effect?.target))
    .map(animation => `${animation.animationName ?? ""} ${animation.effect.target.className || animation.effect.target.id}`);
  result.idle = seen.idle.length === 0;
  // Reduce Motion: the same changes, with no movement.
  Services.prefs.setIntPref("ui.prefersReducedMotion", 1);
  for (let i = 0; i < 30 && !matchMedia("(prefers-reduced-motion: reduce)").matches; i++) await wait(100);
  folder.collapsed = !folder.collapsed;
  await frame(); await frame();
  seen.reduced = inside();
  const still = captureSidebar(window);
  gBrowser.moveTabAfter(rows[1], gBrowser.tabs.at(-1));
  still();
  result.reduced = matchMedia("(prefers-reduced-motion: reduce)").matches && seen.reduced.every(time => time === 0) && !times(rows[1]).length && !document.querySelector(".lima-motion-layer");
  Services.prefs.clearUserPref("ui.prefersReducedMotion");
  await wait(500);
  for (const tab of [...rows, ...loose, ...unrelated]) if (tab.isConnected && !tab.closing) gBrowser.removeTab(tab, { animate: false });
  if (folder.isConnected) await folder.delete();
  return Object.values(result).every(Boolean) || { ...result, seen };
})().then(done, error => done({ error: `${error}\\n${error.stack}` }));
"""


def verify_motion(send):
    send("WebDriver:SetTimeouts", {"script": 90000})
    return run_script(send, "chrome", MOTION)


# Menus Firefox draws: one size, and icons the colour of their text in light
# and dark, in nested menus too. Headless tests can't see menus macOS draws.
MENUS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const problems = [];
  const colors = [];
  let icons = 0;
  const check = (popup, dark) => {
    for (const item of popup.querySelectorAll(":scope > :is(menuitem, menu)")) {
      const box = item.getBoundingClientRect();
      if (!box.height) continue;
      const look = getComputedStyle(item);
      const name = item.id || item.getAttribute("label");
      if (box.height < 30 || box.height > 32 || look.fontSize !== "13px" || look.borderRadius !== "6px") problems.push([name, box.height, look.fontSize, look.borderRadius]);
      const icon = item.querySelector(":scope > .menu-icon");
      if (!icon?.getBoundingClientRect().width || !/lima-ui.icons.menu/.test(icon.srcset)) continue;
      icons++;
      const { width, height } = icon.getBoundingClientRect();
      const gap = item.querySelector(":scope > .menu-text").getBoundingClientRect().left - icon.getBoundingClientRect().right;
      const drawn = getComputedStyle(icon);
      if (width !== 16 || height !== 16 || gap !== 10 || drawn.stroke !== look.color || drawn.filter !== "none") problems.push([name, dark, width, height, gap, drawn.stroke, look.color, drawn.filter]);
    }
  };
  for (const dark of [0, 1]) {
    Services.prefs.setIntPref("ui.systemUsesDarkTheme", dark);
    await wait(900);
    const anchor = document.querySelector(".lima-tabs-bar-more");
    for (const id of ["lima-sidebar-menu", "lima-cleanup-menu", "zenCreateNewPopup"]) {
      const popup = document.getElementById(id);
      popup.openPopup(anchor, "after_start", 0, 0, false, false);
      await wait(500);
      check(popup, dark);
      if (id === "lima-cleanup-menu") colors.push(getComputedStyle(document.getElementById("lima-cleanup-review")).color);
      const nested = [...popup.querySelectorAll(":scope > menu")].find(menu => menu.getBoundingClientRect().height);
      if (nested) {
        nested.open = true;
        await wait(400);
        check(nested.menupopup, dark);
        nested.open = false;
      }
      popup.hidePopup();
      await wait(200);
    }
  }
  Services.prefs.clearUserPref("ui.systemUsesDarkTheme");
  const delay = Services.prefs.getIntPref("ui.submenuDelay", 0);
  return (!problems.length && icons > 15 && colors[0] !== colors[1] && delay === 180) || { problems: problems.slice(0, 8), icons, colors, delay };
})().then(done, error => done(`${error}\\n${error.stack}`));
"""


def verify_menu_look(send):
    send("WebDriver:SetTimeouts", {"script": 60000})
    return run_script(send, "chrome", MENUS)


def front(send):
    """Brings Marionette's tab to the front. Earlier checks select other tabs
    (Welcome, What's New), and a page in a background tab has its timers
    slowed to once a second, which can run a check past its time limit."""
    send("Marionette:SetContext", {"value": "content"})
    found = send("WebDriver:GetWindowHandle", {})
    send("WebDriver:SwitchToWindow", {"handle": found["value"] if isinstance(found, dict) else found, "focus": True})


def verify_settings(send):
    front(send)
    send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=appearance"})
    return run_script(send, "content", r"""
      const done = arguments[arguments.length - 1];
      (async () => {
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        const nav = () => [...document.querySelectorAll(".settings-nav button")];
        for (let i = 0; i < 60 && !nav().length; i++) await wait(100);
        const expected = ["General", "Appearance", "Browsing", "Organization", "Notes", "Shortcuts",
          "Integrations", "Privacy & Security", "Sync", "Data & Backup", "About Lima"];
        const names = nav().map(button => button.textContent);
        const active = document.querySelector(".settings-nav [aria-current=true]")?.textContent;
        const theme = document.querySelector("select[aria-label=Theme]");
        const search = document.querySelector("input[aria-label='Search settings']");
        if (!search) return { names, active };
        search.value = "clipboard";
        search.dispatchEvent(new Event("input", { bubbles: true }));
        const results = [...document.querySelectorAll(".settings-pane:not([hidden])")].map(pane => pane.getAttribute("aria-label"));
        nav().find(button => button.textContent === "Integrations").click();
        const mcp = () => [...document.querySelectorAll(".settings-pane:not([hidden]) label")].find(label => label.textContent.includes("Let AI apps use Lima"));
        for (let i = 0; i < 50 && !mcp(); i++) await wait(100);
        const off = mcp()?.querySelector("input")?.checked === false;
        return JSON.stringify(names) === JSON.stringify(expected) && active === "Appearance" &&
          theme?.value === "system" && results.includes("Privacy & Security") && off || { names, active, results, theme: theme?.value, off };
      })().then(done, error => done(String(error)));
    """)


def verify_help(send):
    send("WebDriver:SetTimeouts", {"script": 90000})
    prefs = ["media.navigator.streams.fake", "media.navigator.permission.disabled"]
    run_script(send, "chrome", "const done = arguments[arguments.length - 1];"
               "for (const pref of arguments[0]) Services.prefs.setBoolPref(pref, true); done(true);", [prefs])
    try:
        front(send)
        send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=help"})
        result = {**run_script(send, "content", HELP), **verify_devices(send)}
    finally:
        run_script(send, "chrome", "const done = arguments[arguments.length - 1];"
                   "for (const pref of arguments[0]) Services.prefs.clearUserPref(pref); done(true);", [prefs])
    return True if result and all(value is True for value in result.values()) else result


def verify_browser(connection, compiled):
    send = marionette(connection)
    # The first look waits for the runtime's first start, which a build
    # machine takes far longer over than a Mac.
    send("WebDriver:SetTimeouts", {"script": 120000})
    bring_forward(send)
    started = time.monotonic()
    checks = run_script(send, "chrome", CHECK.replace("COMPILED", "true" if compiled else "false"))
    print(f"browser checks took {time.monotonic() - started:.1f} s", file=sys.stderr)
    if not checks or not all(value is True for value in checks.values()):
        return checks
    setup = run_script(send, "chrome", UI_SETUP)
    if "error" in setup:
        return {**checks, "uiSetup": setup}
    checks.update({name: setup[name] for name in ("sidebar", "noSpaceUI", "menuIcons", "clearTabs", "highlight", "scope")})
    # Work in each about page's content process, as a keyboard user would.
    for kind, selector, expected, button in [
        ("note", ".page-title", "Smoke notebook", "Edit"),
        ("notesHelp", ".notes-help h1", "Values & formulas in notes", None),
        ("whatsNew", ".whats-new h1", "What's new", None),
    ]:
        url = {"notesHelp": "about:lima?view=notes-help", "whatsNew": "about:lima?view=whats-new"}.get(kind) or f"about:lima?{kind}={setup[kind]}"
        send("Marionette:SetContext", {"value": "content"})
        send("WebDriver:Navigate", {"url": url})
        ready = False
        for _ in range(20):
            ready = send("WebDriver:ExecuteScript", {
                "script": UI_PAGE, "args": [selector, expected, button], "newSandbox": True,
            })["value"]
            if ready:
                break
            time.sleep(0.2)
        checks[f"{kind}UI"] = ready
        # Every visible control has a name a screen reader can say.
        problems = send("WebDriver:ExecuteScript", {"script": A11Y, "args": [], "newSandbox": True})["value"] if ready else ["page not ready"]
        checks[f"{kind}A11y"] = not problems
        if problems:
            print(f"{kind} accessibility: {problems}", file=sys.stderr)
        if kind == "note" and ready:
            checks["noteAttachment"] = run_script(send, "content", """
              const done = arguments[arguments.length - 1];
              const image = document.querySelector('img[alt="Smoke attachment"]');
              if (!image) done(false);
              else if (image.naturalWidth) done(image.src.startsWith("blob:"));
              else {
                image.addEventListener("load", () => done(image.src.startsWith("blob:")), { once: true });
                image.addEventListener("error", () => done(false), { once: true });
                setTimeout(() => done(false), 2000);
              }
            """)
    connection.settimeout(120)
    checks["settings"] = verify_settings(send)
    checks["help"] = verify_help(send)
    for name, verify in [("cleanup", verify_cleanup), ("motion", verify_motion), ("menuLook", verify_menu_look)]:
        # A check that reused a name would hide the first one's result.
        if name in checks:
            raise RuntimeError(f"Two checks are named {name}")
        checks[name] = verify(send)
    # Mini Lima: a link from another app opens in a small window, and Open in Lima moves it home.
    checks["miniLima"] = run_script(send, "chrome", MINI)
    run_script(send, "chrome", """
      const done = arguments[arguments.length - 1];
      const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
      LimaBridge.request("host.shutdown").then(() => done(true), () => done(false));
    """)
    return checks


def check_bundle(app):
    """The packaged bundle carries no Zen executable, helper or identifier."""
    import plistlib
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    problems = []
    if info.get("CFBundleIdentifier") != "dev.lima.browser" or info.get("CFBundleExecutable") != "lima":
        problems.append("Info.plist identity")
    for path in app.rglob("*"):
        if "zen" in path.name.lower() and path.suffix in ("", ".app", ".dylib"):
            problems.append(str(path.relative_to(app)))
    if problems:
        raise RuntimeError("Zen identity remains in the bundle: " + ", ".join(problems[:20]))
    # Files Lima writes (a file opened from a ZIP, say) must carry macOS's
    # quarantine, so Gatekeeper checks them before they run.
    if info.get("LSFileQuarantineEnabled") is not True:
        raise RuntimeError("Info.plist must quarantine the files Lima writes (LSFileQuarantineEnabled)")


def main(app, verify=verify_browser):
    compiled = not (app / "Contents/MacOS/zen").exists()
    if compiled:
        check_bundle(app)
    with tempfile.TemporaryDirectory(prefix="lima-source-qa-", dir="/tmp") as temp:
        root = Path(temp)
        profile = root / "profile"
        profile.mkdir()
        key = root / "key"
        key.write_bytes(os.urandom(32))
        key.chmod(0o600)
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        (profile / "user.js").write_text(test_prefs(port))
        environment = dict(os.environ, MOZ_HEADLESS="1", MOZ_REMOTE_ALLOW_SYSTEM_ACCESS="1",
                           LIMA_DATA_DIR=str(root / "runtime"), LIMA_KEY_FILE=str(key),
                           LIMA_WORKSPACES_ROOT=str(root / "workspaces"), LIMA_TRACE_EXIT="1")
        headless_env(environment)
        with (root / "browser.log").open("w+b") as log:
            process = subprocess.Popen([app / "Contents/MacOS/lima", "-profile", profile, "-no-remote",
                                        *headless_args(), "--marionette"], env=environment, stdout=log, stderr=log)
            try:
                for _ in range(120):
                    if process.poll() is not None:
                        raise RuntimeError("Lima exited before the smoke test")
                    try:
                        connection = socket.create_connection(("127.0.0.1", port), timeout=1)
                        break
                    except OSError:
                        time.sleep(.25)
                else:
                    raise RuntimeError("Marionette did not start")
                with connection:
                    connection.settimeout(45)
                    result = verify(connection, compiled)
                print(json.dumps(result, indent=2))
                if not result or not all(value is True for value in result.values()):
                    raise RuntimeError("Compiled browser smoke check failed")
            except Exception:
                log.seek(0)
                sys.stderr.write(log.read().decode(errors="replace")[-8000:])
                # The runtime runs detached and writes here, not to the browser's log.
                runtime_log = Path.home() / "Library/Logs/Lima/runtime.log"
                if runtime_log.exists():
                    sys.stderr.write("\n--- runtime.log ---\n" + runtime_log.read_text(errors="replace")[-6000:])
                try:
                    system = subprocess.run(["log", "show", "--last", "3m", "--style", "compact", "--predicate",
                                             'process == "lima-host" OR eventMessage CONTAINS "lima-host"'],
                                            capture_output=True, text=True, timeout=60).stdout
                    sys.stderr.write("\n--- system log ---\n" + system[-8000:])
                except Exception as error:
                    sys.stderr.write(f"\n(system log unavailable: {error})\n")
                # A crash leaves no log line, only macOS's crash report.
                reports = sorted((Path.home() / "Library/Logs/DiagnosticReports").glob("lima-host*"), key=lambda path: path.stat().st_mtime)
                if reports:
                    sys.stderr.write(f"\n--- {reports[-1].name} ---\n" + reports[-1].read_text(errors="replace")[:12000])
                raise
            finally:
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=15)


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
