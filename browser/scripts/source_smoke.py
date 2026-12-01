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
  for (let attempt = 0; attempt < 120 && !document.getElementById("lima-assistant-toggle"); attempt++) {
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
  const tasks = await LimaBridge.request("task.list", { limit: 5 }).catch(() => null);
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
  const prefsTab = gBrowser.addTab("about:preferences", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = prefsTab;
  await new Promise(resolve => window.setTimeout(resolve, 2500));
  const prefsDoc = prefsTab.linkedBrowser.contentDocument;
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
  // A question keeps ordinary web search first and offers Ask Lima second.
  LimaSearchPanel.open(window, "what is a browser?");
  await sleep(400);
  const input = document.getElementById("lima-search-input");
  const question = rows().map(row => row.dataset.key);
  const aria = input?.getAttribute("role") === "combobox" && input.getAttribute("aria-activedescendant") === selected()?.id &&
    document.getElementById("lima-search-results")?.getAttribute("role") === "listbox";
  // Keyboard: Down moves the selection (and the active descendant), Up returns.
  press("ArrowDown");
  const moved = selected()?.dataset.key === question[1] && input.getAttribute("aria-activedescendant") === selected()?.id;
  press("ArrowUp");
  const back = selected()?.dataset.key === question[0];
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
  // Pressing ⌘T again keeps the query; Escape closes and returns focus.
  LimaSearchPanel.open(window);
  const kept = input.value === "browser" && document.activeElement === input;
  const metrics = LimaSearchPanel.metrics(window);
  press("Escape");
  const closed = document.getElementById("lima-search-scrim")?.hidden === true && document.activeElement !== input;
  const footer = document.getElementById("lima-search-foot")?.textContent ?? "";
  const rightEdge = [...document.querySelectorAll("[id^='lima-']")].filter(node => {
    if (node.closest("#lima-search-scrim")) return false;
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.left > window.innerWidth * 0.6;
  }).map(node => node.id);
  const checks = {
    commandsOnce: uuidRuns === 1 && rendered && stored?.status === "completed" && stored.result?.text === ran.text && directRuns === 2 && recorded
      || { uuidRuns, rendered, status: stored?.status, directRuns, recorded },
    search: (question[0] === "web" && question[1] === "ask" && question.length <= 16 && aria && moved && back &&
      url === "nav:https://example.com" && plain[0] === "web" && plain.indexOf("ask") > 0 && !plain.includes("delegate") &&
      tool && commandScope && mute && unscoped && kept && closed && /Scope/.test(footer) &&
      !document.querySelector("#lima-search button:not(.lima-s-chip-remove, .lima-s-button, #lima-search-where, #lima-search-scope, .lima-s-hint-scope, .lima-s-close)"))
      || { question, aria, moved, back, url, plain, tool, commandScope, mute, unscoped, kept, closed, footer },
    searchSpeed: metrics.open < 100 || metrics,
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
      const filter = tab => win.getComputedStyle(tab.querySelector(".tab-icon-image")).filter;
      const result = { sleeping: filter(sleeping), loaded: filter(loaded), image: loaded.getAttribute("image") };
      // Lima's mark, shown before a page sets its icon, turns light as well.
      win.gBrowser.setIcon(loaded, "resource://lima-ui/marks/lima-mark.svg");
      result.mark = filter(loaded);
      win.gBrowser.removeTab(sleeping);
      win.gBrowser.removeTab(loaded);
      Services.prefs.setStringPref("lima.theme", before);
      return (/invert/.test(result.sleeping) && /invert/.test(result.loaded) && /invert/.test(result.mark)) || result;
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
      window.limaMemorySweep?.();
      const unloaded = idle.hasAttribute("pending") || !idle.linkedPanel;
      gBrowser.removeTab(idle);
      return (before && !selected && !playing && unloaded) || { before, selected, playing, unloaded, installed: !!window.limaMemorySweep };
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
    // Right-click menus: a short sidebar menu (with New Folder), and the tab
    // menu grouped with the rest under More.
    menus: (() => {
      const side = document.getElementById("lima-sidebar-menu");
      const tab = document.getElementById("tabContextMenu");
      const ok = !!side?.querySelector("#lima-sidebar-new-folder") && !!tab?.querySelector(":scope > #lima-tabctx-more")
        && !!tab.querySelector("#lima-tabctx-more #context_bookmarkTab") && tab.querySelector(":scope > #context_closeTab") !== null;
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
    terminalGone: !(await LimaBridge.request("host.hello")).methods.some(method => method.startsWith("terminal.") || method === "workspace.run")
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
    dockFrames: (await Promise.all(["dock-light-0", "dock-light-11", "dock-dark-0", "dock-dark-done"].map(name =>
      fetch(`resource://lima-ui/marks/${name}.png`).then(response => response.ok, () => false)))).every(Boolean),
    // First launch: the walkthrough has the window and the sidebar waits to the left.
    welcomeSidebar: (() => {
      const intro = [...gBrowser.tabs].some(tab => tab.linkedBrowser?.currentURI?.spec === "about:lima?view=welcome");
      const tucked = Services.prefs.getBoolPref("lima.welcome.sidebarTucked", false);
      return !intro || (tucked && window.gZenCompactModeManager?.preference === true && !Services.prefs.getBoolPref("zen.tabs.vertical.right-side"))
        || { intro, tucked, compact: window.gZenCompactModeManager?.preference };
    })(),
    pageActions: ["lima-tabctx-add", "lima-tabctx-ask", "lima-tabctx-send", "lima-page-summarize", "lima-page-save", "lima-page-ask",
      "lima-folder-reveal", "lima-folder-rename"].every(id => document.getElementById(id)),
    rightEdgeClear: rightEdge.length ? rightEdge.join(",") : true,
    orchestrator: Array.isArray(tasks),
    limaUpdaterOnly: (/Lima|updates are off/.test(aboutText) && !/organization|Zen/.test(aboutText) && !firefoxUpdates.length && !!prefsDoc)
      || { aboutText, firefoxUpdates },
    branding: Services.appinfo.name === "Lima" && Services.appinfo.vendor === "Lima",
    profileIdentity: !compiled || (AppConstants.MOZ_APP_NAME === "lima" && AppConstants.MOZ_MACBUNDLE_ID === "dev.lima.browser"),
    noZenServices: !Services.prefs.getStringPref("zen.share.base-url", "") && !/zen-browser\\.app/.test(Services.prefs.getStringPref("zen.injections.match-urls", "")),
    brandStrings: (await new Localization(["branding/brand.ftl", "browser/aboutDialog.ftl"]).formatValue("update-noUpdatesFound")) === "Lima is up to date",
    noZenStrings: !/\bZen\b/.test(await new Localization(["browser/zen-general.ftl"]).formatValue("zen-window-sync-migration-dialog-message")),
    noAutoConfig: !compiled || !Services.prefs.getStringPref("general.config.filename", ""),
    noZenWelcome: Services.prefs.prefIsLocked("zen.welcome-screen.always-show") &&
      !Services.prefs.getBoolPref("zen.welcome-screen.always-show") &&
      Services.prefs.prefIsLocked("browser.shell.checkDefaultBrowser") &&
      !Services.prefs.getBoolPref("browser.shell.checkDefaultBrowser"),
    companion: !!document.getElementById("lima-assistant-toggle"),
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
  const workspace = await LimaBridge.request("workspace.create", { name: "Smoke workspace", provider: "claude" });
  const chat = await LimaBridge.request("chat.create", { provider: "claude", companion: true });
  await LimaBridge.request("chat.record", {
    id: chat.id, role: "assistant",
    text: "```lima-report\\n" + JSON.stringify({ status: "completed", summary: "Smoke report", verification: ["Local fixture"] }) + "\\n```",
  });
  const image = await LimaBridge.request("notes.attachment.put", {
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  });
  const note = await LimaBridge.request("notes.create", { title: "Smoke notebook", markdown:
    `A zebra thermos\\n\\n![Smoke attachment](lima-attachment:${image.id})\\n\\n` + "```calculator\\n" + JSON.stringify({
      title: "Quantities", inputs: [{ id: "n", label: "Amount", value: 4 }], rows: [{ label: "Total", value: "n * 2" }],
    }) + "\\n```",
  });
  window.gZenCompactModeManager.preference = false;
  const folderFor = () => document.querySelector(`zen-folder[lima-workspace="${workspace.id}"]`);
  for (let tries = 0; tries < 50 && !folderFor(); tries++) await wait(100);
  const folder = folderFor();
  // Making a workspace never moves you to the Workspaces space; go there to look at it.
  const startedIn = gZenWorkspaces.activeWorkspace;
  const { LimaSpaces: spaces } = ChromeUtils.importESModule("resource://lima/LimaSpaces.sys.mjs");
  const leftAlone = startedIn !== spaces.aiSpace(window);
  await gZenWorkspaces.changeWorkspaceWithID(spaces.aiSpace(window));
  await wait(800);
  const label = folder?.querySelector(":scope > .tab-group-label-container");
  await wait(1000);
  // Workspaces have a plain icon, never Pip, and still show their status.
  const slot = label?.querySelector(".tab-group-folder-icon");
  const plainIcon = !!slot && !slot.querySelector(".lima-sidebar-pip") &&
    getComputedStyle(slot, "::after").maskImage.includes("workspace.svg") && getComputedStyle(slot, "::after").maskSize === "contain" && getComputedStyle(slot, "::after").backgroundImage === "none" && getComputedStyle(slot, "::after").display !== "none";
  folder.setAttribute("lima-attention", "");
  folder.setAttribute("lima-status", "approval");
  const mark = getComputedStyle(slot, "::before");
  const statusShown = mark.content !== "none" && mark.display !== "none" && mark.backgroundColor !== "rgba(0, 0, 0, 0)";
  folder.removeAttribute("lima-attention");
  folder.removeAttribute("lima-status");
  const before = folder?.collapsed;
  label?.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
  await wait(250);
  const sidebar = plainIcon && statusShown && label.getAttribute("aria-keyshortcuts")?.includes("F2") &&
    before !== folder.collapsed && label.title.includes("Smoke workspace");
  const sibling = gZenFolders.createFolder([], { label: "Other sidebar folder" });
  label?.dispatchEvent(new MouseEvent("dblclick", { button: 0, bubbles: true }));
  const breadcrumb = document.getElementById("lima-workspace-breadcrumb");
  const focused = breadcrumb && !breadcrumb.hidden && breadcrumb.textContent.includes("Smoke workspace") &&
    getComputedStyle(folder).display !== "none" && getComputedStyle(sibling).display === "none";
  breadcrumb?.querySelector("button").click();
  const workspaceFocus = !!focused && breadcrumb.hidden && getComputedStyle(sibling).display !== "none";
  const summary = document.getElementById("lima-workspace-summary");
  label?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  const delayed = summary?.hidden;
  for (let tries = 0; tries < 20 && summary?.hidden; tries++) await wait(100);
  const shown = summary && !summary.hidden && summary.textContent.includes("Smoke workspace");
  label?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: sibling }));
  // The card stays open briefly so the pointer can reach its buttons.
  const gracePeriod = summary && !summary.hidden;
  for (let tries = 0; tries < 10 && summary && !summary.hidden; tries++) await wait(100);
  const workspaceSummary = !!delayed && !!shown && !!gracePeriod && summary.hidden;
  const { writeSidebarPref } = ChromeUtils.importESModule("resource://lima/LimaSidebarActions.sys.mjs");
  const createSpace = document.querySelector('#zenCreateNewPopup > [command="cmd_zenOpenWorkspaceCreation"]');
  // Zen's own Spaces controls are optional; Browse and Workspaces stay either way.
  const spacesShown = () => !createSpace?.hidden && document.documentElement.hasAttribute("lima-spaces");
  const spacesOff = !!createSpace?.hidden && !spacesShown();
  writeSidebarPref("spaces", true);
  const spacesOn = spacesShown();
  writeSidebarPref("spaces", false);
  const spacesOptIn = spacesOff && spacesOn && !spacesShown() &&
    !document.getElementById("lima-space-switcher").hidden;
  const twoSpaces = await (async () => {
    const { LimaSpaces } = ChromeUtils.importESModule("resource://lima/LimaSpaces.sys.mjs");
    const ai = LimaSpaces.aiSpace(window);
    const home = gZenWorkspaces.getWorkspaces().find(space => space.uuid !== ai)?.uuid;
    const spaceOf = node => node.closest("zen-workspace")?.id;
    const viewStayed = leftAlone;
    // A new profile has nothing to move, so it never sees the review.
    const newProfile = Services.prefs.getStringPref("lima.spaces.review", "") === "" && !LimaSpaces.plan(window).length &&
      ![...gBrowser.tabs].some(item => item.linkedBrowser.currentURI.spec === "about:lima?view=layout");
    const bar = document.getElementById("lima-space-switcher");
    const pick = async name => { bar.querySelector(`[data-space=${name}]`).click(); await wait(1200); };
    const pressed = () => bar.querySelector("[aria-pressed=true]")?.dataset.space;
    const essentials = () => getComputedStyle(document.getElementById("zen-essentials")).display !== "none";
    await pick("workspaces");
    const inWorkspaces = gZenWorkspaces.activeWorkspace === ai && pressed() === "workspaces" && !essentials();
    await pick("browse");
    const switcher = inWorkspaces && gZenWorkspaces.activeWorkspace === home && pressed() === "browse" && essentials() &&
      Math.round(bar.getBoundingClientRect().height) === 32 &&
      bar.getBoundingClientRect().bottom <= document.getElementById("lima-notebook-row").getBoundingClientRect().top;
    const born = !!ai && spaceOf(folder) === ai && folder.getAttribute("zen-workspace-id") === ai;
    const plain = gZenFolders.createFolder([], { label: "Plain" });
    const stayed = spaceOf(plain) === home;
    // The layout before this version: workspaces among your own folders.
    const tab = () => gBrowser.addTab("about:blank", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true });
    const old = (id, tabs) => {
      const made = gZenFolders.createFolder(tabs, { label: id, workspaceId: home });
      made.setAttribute("lima-workspace", id);
      return made;
    };
    const own = tab();
    const only = old("smoke-only", [tab()]);
    const mixed = old("smoke-mixed", [tab()]);
    const group = gZenFolders.createFolder([], { label: "Workspaces only", workspaceId: home });
    const shared = gZenFolders.createFolder([own], { label: "Mixed", workspaceId: home });
    group.groupContainer.append(only);
    shared.groupContainer.append(mixed);
    gBrowser.tabContainer._invalidateCachedTabs();
    const active = gZenWorkspaces.activeWorkspace;
    // Nothing moves until you choose, and only clear things are chosen for you.
    const planned = LimaSpaces.plan(window);
    const find = node => planned.find(item => item.id === node.id);
    const reviewFirst = spaceOf(group) === home && spaceOf(mixed) === home && find(group)?.reason === null && find(group).folder &&
      /Mixed/.test(find(mixed)?.reason) && find(mixed).parentLabel === "Mixed" && !find(only);
    // If the record can't be saved, nothing moves.
    // The module has its own IOUtils, so changing this window's does nothing.
    const { IOUtils: files } = Cu.getGlobalForObject(LimaSpaces);
    const write = files.writeJSON;
    let refused = "";
    try {
      files.writeJSON = async () => { throw new Error("made-up full disk"); };
      await LimaSpaces.move(window, [group.id]);
    } catch (error) { refused = String(error); } finally { files.writeJSON = write; }
    const needsBackup = /Nothing moved/.test(refused) && spaceOf(group) === home && LimaSpaces.plan(window).length === planned.length;
    // If placing it fails after Zen has changed its Space, it goes back, and
    // it's still in the review. Nothing is left for the next start to retry.
    const { SessionSaver } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs");
    const newest = async () => IOUtils.readJSON((await IOUtils.getChildren(PathUtils.profileDir)).filter(path => /lima-spaces-backup-[0-9]+[.]json$/.test(path)).sort().at(-1));
    const place = gBrowser.zenHandleTabMove;
    let broken = "", failures = 0;
    try {
      gBrowser.zenHandleTabMove = function (...args) {
        if (!failures++) throw new Error("made-up failure");
        return place.apply(this, args);
      };
      await LimaSpaces.move(window, [group.id]);
    } catch (error) { broken = String(error); } finally { gBrowser.zenHandleTabMove = place; }
    const wentBack = /back where they were/.test(broken) && spaceOf(group) === home && group.getAttribute("zen-workspace-id") === home &&
      only.group === group && group.nextElementSibling === shared && LimaSpaces.plan(window).length === planned.length &&
      (await newest()).state === "done" && await LimaSpaces.recover(window) === 0;
    // A session that can't be saved leaves the record open for the next start.
    const spare = old("smoke-unsaved", [tab()]);
    const save = SessionSaver.run;
    let unsaved;
    try {
      SessionSaver.run = async () => { throw new Error("made-up full disk"); };
      unsaved = await LimaSpaces.move(window, [spare.id]) === 1 && spaceOf(spare) === ai && (await newest()).state === "moving";
    } finally { SessionSaver.run = save; }
    await LimaSpaces.recover(window);
    const settledLater = unsaved && (await newest()).state === "done" && spaceOf(spare) === ai;
    spare.removeAttribute("lima-workspace");
    await spare.delete();
    // Two requests at once (two windows) never move anything twice.
    const [first, second] = await Promise.allSettled([LimaSpaces.move(window, [group.id, mixed.id, "missing"]), LimaSpaces.move(window, [group.id])]);
    const movedOnce = first.value === 2 && second.status === "rejected" && await LimaSpaces.move(window, [group.id, mixed.id]) === 0;
    const migrated = spaceOf(group) === ai && only.group === group && spaceOf(mixed) === ai && spaceOf(shared) === home &&
      own.group === shared && own.getAttribute("zen-workspace-id") === home &&
      [...only.tabs].every(item => item.getAttribute("zen-workspace-id") === ai);
    const viewKept = gZenWorkspaces.activeWorkspace === active;
    const backup = (await IOUtils.getChildren(PathUtils.profileDir)).some(path => /lima-spaces-backup-[0-9]+[.]json$/.test(path));
    // Moved back by hand, it stays.
    gZenWorkspaces.workspaceElement(home).pinnedTabsContainer.prepend(mixed);
    gZenFolders.changeFolderToSpace(mixed, home, { hasDndSwitch: true });
    const respected = !LimaSpaces.plan(window).length && !(await LimaSpaces.offer(window)) && spaceOf(mixed) === home;
    // Put back beside what it was next to, as a whole folder, and only once.
    const listed = await LimaSpaces.review(window);
    const reviewed = listed.some(item => item.id === group.id && item.from === null) && !listed.some(item => item.id === mixed.id || item.id === only.id);
    const putBack = await LimaSpaces.restore(window, [group.id, mixed.id, "missing"]);
    const restoredGroup = putBack === 1 && spaceOf(group) === home && only.group === group && group.getAttribute("zen-workspace-id") === home &&
      [...only.tabs].every(item => item.getAttribute("zen-workspace-id") === home) &&
      group.nextElementSibling === shared;
    await LimaSpaces.offer(window);
    const notAgain = spaceOf(group) === home && !(await LimaSpaces.review(window)).some(item => item.id === group.id);
    const row = document.getElementById("lima-notebook-row");
    const notebook = row?.textContent === "Notebook" && row.getBoundingClientRect().height >= 28 &&
      getComputedStyle(row.querySelector(".lima-notebook-icon")).maskImage.includes("notebook.svg") &&
      (await fetch("resource://lima-ui/icons/notebook.svg").then(reply => reply.ok, () => false));
    // Only the page you're on shows under a closed workspace folder.
    await gZenWorkspaces.changeWorkspaceWithID(ai);
    const pages = [tab(), tab(), tab(), tab()];
    const closed = old("smoke-closed", pages);
    gZenWorkspaces.workspaceElement(ai).pinnedTabsContainer.prepend(closed);
    gZenFolders.changeFolderToSpace(closed, ai, { hasDndSwitch: true });
    gBrowser.tabContainer._invalidateCachedTabs();
    closed.collapsed = true;
    await wait(700);
    for (const page of pages.slice(0, 2)) { gBrowser.selectedTab = page; await wait(900); }
    const current = pages.filter(page => page.hasAttribute("folder-active"));
    const oneShown = closed.collapsed && current.length === 1 && current[0] === pages[1];
    // A note an agent writes goes to the Notebook, without a tab of its own.
    const note = await LimaBridge.request("notes.create", { title: "Smoke workspace note" });
    const url = `about:lima?note=${note.id}`;
    await LimaBridge.request("workspace.openTab", { id: workspace.id, url, title: note.title });
    await wait(1200);
    const { LimaNotesBookmarks } = ChromeUtils.importESModule("resource://lima/LimaNotesBookmarks.sys.mjs");
    const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaWorkspaces.sys.mjs");
    const noteFiled = !!(await LimaNotesBookmarks.location(note.id)) && ![...gZenWorkspaces.allStoredTabs].some(item => tabURL(item) === url);
    await gZenWorkspaces.changeWorkspaceWithID(active);
    for (const made of [plain, closed, mixed, group, shared]) { try { await made.delete(); } catch {} }
    const result = { viewStayed, newProfile, switcher, born, stayed, reviewFirst, needsBackup, movedOnce, migrated, viewKept, backup, wentBack, settledLater, respected, reviewed, restoredGroup, notAgain, notebook, oneShown, noteFiled };
    return Object.values(result).every(Boolean) || { ...result, planned, refused, second: String(second.reason), broken, failures, listed, putBack, after: group.nextElementSibling?.label, shown: current.map(page => pages.indexOf(page)), collapsed: closed.collapsed };
  })();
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
    const item = document.getElementById("lima-cleanup-clear");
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
    const { LimaSpaces } = ChromeUtils.importESModule("resource://lima/LimaSpaces.sys.mjs");
    const home = gZenWorkspaces.getWorkspaces().find(space => space.uuid !== LimaSpaces.aiSpace(window)).uuid;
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
    const [one, two, loading, saved, filed] = ["one", "two", "loading", "saved", "filed"].map(add);
    gBrowser.pinTab(saved);
    const folder = gZenFolders.createFolder([filed], { label: "Kept" });
    const selected = gBrowser.selectedTab;
    await wait(600);
    const getList = Downloads.getList;
    const row = document.querySelector(".lima-tabs-bar-clean").getBoundingClientRect();
    let result, kept, layer;
    try {
      Downloads.getList = async () => ({ getAll: async () => [{ stopped: false, source: { url: "https://cdn.example.net/file.zip",
        referrerInfo: { originalReferrer: Services.io.newURI("https://example.com/clear-loading") } } }] });
      result = await LimaTabCleanup.clear(window);
      kept = [loading, saved, filed, selected].every(tab => tab.isConnected && !tab.closing) && filed.group === folder &&
        [one, two].every(tab => !tab.isConnected || tab.closing);
      layer = document.querySelectorAll(".lima-motion-layer").length;
    } finally { Downloads.getList = getList; }
    const urls = () => [...gBrowser.tabs].filter(tab => !tab.closing).map(tabURL);
    await LimaTabCleanup.undo(window, result.id);
    await wait(900);
    const restored = ["one", "two"].every(name => urls().includes(`https://example.com/clear-${name}`));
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
    // Clear one folder: its web pages only, never another workspace's.
    const [inFolder, inNested, inOther, outside] = ["folder-a", "folder-b", "folder-c", "folder-out"].map(name => add(name));
    const nested = gZenFolders.createFolder([inNested], { label: "Nested" });
    const foreign = gZenFolders.createFolder([inOther], { label: "Foreign" });
    foreign.setAttribute("lima-workspace", "smoke-foreign");
    const scope = gZenFolders.createFolder([inFolder], { label: "Scope" });
    scope.groupContainer.append(nested, foreign);
    gBrowser.tabContainer._invalidateCachedTabs();
    await wait(500);
    const open = tab => tab.isConnected && !tab.closing;
    const before = await LimaTabCleanup.clearable(window, scope);
    const scoped = await LimaTabCleanup.clearFolder(window, scope);
    const folderCleared = before.changes.length === 2 && scoped.closed === 2 && !open(inFolder) && !open(inNested) &&
      open(inOther) && open(outside) && scope.isConnected;
    await LimaTabCleanup.undo(window, scoped.id);
    await wait(900);
    const folderRestored = ["a", "b"].every(name => urls().includes(`https://example.com/clear-folder-${name}`));
    foreign.removeAttribute("lima-workspace");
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
    const checks = { folderCleared, folderRestored, everyday: Object.values(everyday).every(Boolean), undoOrder, closed: result.closed >= 2, kept, faded: reduced || layer > 0, restored, tidied, moved, settled, row: row.height === 28 && row.width > 60 };
    return Object.values(checks).every(Boolean) || { ...checks, scopedBefore: before.changes.length, scopedClosed: scoped.closed, everydayChecks: everyday, captureTime, reordered, original, after, rest, gap, ended, now, left: [first, second].map(tab => tab.getAnimations().map(animation => JSON.stringify(animation.effect.getKeyframes().map(({ translate, transform, opacity }) => ({ translate, transform, opacity }))))), result, layer };
  })();
  LimaSearchPanel.open(window, "@notes zebra");
  for (let tries = 0; tries < 20 && !document.querySelector("#lima-search-results mark"); tries++) await wait(100);
  const highlight = [...document.querySelectorAll("#lima-search-results mark")].some(mark => mark.textContent === "zebra");
  const input = document.getElementById("lima-search-input");
  const noted = document.getElementById("lima-search-scope")?.dataset.target === "notes" && input.value === "zebra";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  const scope = noted && document.getElementById("lima-search-scope")?.dataset.target === "files" && input.value === "zebra";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  done({ sidebar, workspaceFocus, workspaceSummary, spacesOptIn, twoSpaces, menuIcons, clearTabs, highlight, scope, note: note.id, chat: chat.id });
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
  external("https://example.com/from-mail");
  let mini;
  for (let i = 0; i < 60 && !(mini = windows().find(win => win.limaMini && win.document.getElementById("lima-mini-bar"))); i++) await wait(100);
  if (!mini) return { opened: false };
  const doc = mini.document;
  // Only the sidebar's corner with the close, minimize and zoom buttons shows.
  const buttons = doc.querySelector(".titlebar-buttonbox-container")?.getBoundingClientRect();
  const result = { opened: true, sidebarHidden: doc.getElementById("navigator-toolbox").getBoundingClientRect().width <= 80
      && !doc.getElementById("tabbrowser-arrowscrollbox")?.getClientRects().length,
    windowButtons: !!buttons && buttons.width > 0 && buttons.height > 0,
    mainUntouched: main.gBrowser.tabs.length === before, toolbar: doc.getElementById("lima-mini-bar").getBoundingClientRect().height <= 48,
    compact: mini.outerWidth <= 980 && mini.outerHeight <= 740 };
  for (let i = 0; i < 40 && doc.querySelector(".lima-mini-host").textContent !== "example.com"; i++) await wait(100);
  result.domain = doc.querySelector(".lima-mini-host").textContent === "example.com";
  // A second link reuses this Mini Lima, as a temporary tab with a strip.
  mini.limaMiniState.dirty = true;
  external("https://example.org/second");
  for (let i = 0; i < 40 && mini.gBrowser.tabs.length < 2; i++) await wait(100);
  result.reused = windows().filter(win => win.limaMini).length === 1 && mini.gBrowser.tabs.length === 2;
  await wait(200);
  result.strip = !doc.getElementById("lima-mini-tabs").hidden;
  // Open in Lima hands both pages over, live, and the window closes.
  for (let i = 0; i < 40 && doc.querySelector(".lima-mini-handoff").disabled; i++) await wait(100);
  doc.querySelector(".lima-mini-handoff").click();
  for (let i = 0; i < 40 && !mini.closed; i++) await wait(100);
  result.moved = mini.closed && main.gBrowser.tabs.length === before + 2;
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


# Settings → Help, with Firefox's simulated camera and microphone. "Create
# report" isn't clicked: it opens an email draft.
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
  const all = rows().length;
  const issues = rows().filter(node => node.dataset.state !== "ok").length;
  const filter = [...document.querySelectorAll("label")].find(node => node.textContent === "Show issues only").querySelector("input");
  filter.click();
  result.filter = rows().length === issues && rows().every(node => node.dataset.state !== "ok") && issues < all;
  filter.click();
  const note = document.querySelector('textarea[aria-label="What happened"]');
  note.value = "Smoke report text";
  note.dispatchEvent(new Event("input", { bubbles: true }));
  button("Preview").click();
  const preview = document.querySelector(".support-preview");
  await until(() => !preview.hidden, 300);
  result.preview = /Smoke report text/.test(preview.textContent) && /— Diagnostics —/.test(preview.textContent) &&
    /Links from other apps/.test(preview.textContent);
  note.value = "Changed";
  note.dispatchEvent(new Event("input", { bubbles: true }));
  result.stalePreviewHidden = preview.hidden;
  note.value = "";
  note.dispatchEvent(new Event("input", { bubbles: true }));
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
PROJECT = """
const done = arguments[arguments.length - 1];
const [first, second] = arguments;
(async () => {
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const { LimaWorkspaces, tabURL } = ChromeUtils.importESModule("resource://lima/LimaWorkspaces.sys.mjs");
  const { LimaSpaces } = ChromeUtils.importESModule("resource://lima/LimaSpaces.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const until = async test => { for (let i = 0; i < 80 && !test(); i++) await wait(100); return !!test(); };
  const request = (method, params) => LimaBridge.request(method, params);
  const refused = async (method, params) => { try { await request(method, params); return false; } catch { return true; } };
  const ai = LimaSpaces.aiSpace(window);
  const home = gZenWorkspaces.getWorkspaces().find(space => space.uuid !== ai).uuid;
  const workspace = await request("workspace.create", { name: "Project smoke", provider: "claude" });
  const other = await request("workspace.create", { name: "Other project", provider: "claude" });
  await until(() => LimaWorkspaces.folderFor(workspace.id, "folder", window));
  const folder = LimaWorkspaces.folderFor(workspace.id, "folder", window);
  await gZenWorkspaces.changeWorkspaceWithID(ai);
  await wait(900);
  const result = {};
  const visible = key => {
    const node = folder.querySelector(`.lima-workspace-extras > [data-key="${key}"]`);
    return !!node && node.getBoundingClientRect().height >= 20;
  };

  // Two at work, under a finished parent that stays to show the chain.
  const agent = (id, parentAgentID, status) => ({ id, parentAgentID, name: id, status, provider: "codex", rootChatID: workspace.conversationID });
  let agents = [agent("parent", "chat", "completed"), agent("child", "parent", "working"),
    agent("waiting", "chat", "attention"), agent("finished", "chat", "completed"), agent("lost", "chat", "disconnected")];
  const real = LimaBridge.request;
  LimaBridge.request = function (method, params) {
    return method === "agents.list" && params?.chatID === workspace.conversationID ? Promise.resolve(agents) : real.call(this, method, params);
  };
  try {
    await LimaWorkspaces.refreshProviderAgents(workspace.conversationID);
    folder.collapsed = true;
    await wait(700);
    result.closedShowsWorking = ["parent", "child", "waiting"].every(id => visible(`agent:${id}`)) && folder.collapsed;
    result.closedHidesFinished = !visible("agent:finished") && !visible("agent:lost");
    folder.collapsed = false;
    await wait(700);
    const panel = folder.querySelector(".lima-provider-subagents");
    const row = id => [...(panel?.querySelectorAll("button") ?? [])].find(node => node.querySelector("strong")?.textContent === id);
    const shown = id => (row(id)?.getBoundingClientRect().height ?? 0) >= 20;
    result.openShowsWorking = ["parent", "child", "waiting"].every(shown) && !visible("agent:child");
    result.historyClosed = !!row("finished")?.closest("details:not([open])") && !!row("lost")?.closest("details:not([open])");
    result.nested = !!row("parent")?.parentElement.contains(row("child"));
    agents = [];
    await LimaWorkspaces.refreshProviderAgents(workspace.conversationID);
    result.cleared = !folder.querySelector('[data-key^="agent:"]');
  } finally { delete LimaBridge.request; if (LimaBridge.request !== real) LimaBridge.request = real; }

  // Notes are counted from their links, which closing a tab doesn't change.
  await request("workspace.note", { id: workspace.id, title: "Counted", markdown: "x" });
  result.notes = await until(() => visible("notes")) && folder.querySelector('[data-key="notes"]').textContent.includes("1");

  // Last viewed follows you, and never an agent's background pages.
  for (const name of ["one", "two"]) await request("workspace.openTab", { id: workspace.id, url: `${first}/${name}`, title: name });
  const page = name => [...gBrowser.tabs].find(tab => tabURL(tab) === `${first}/${name}`);
  await until(() => page("one") && page("two"));
  const viewed = () => JSON.parse(Services.prefs.getStringPref("lima.workspaces.lastViewed", "{}"))[workspace.id]?.url;
  result.notSetByAgent = viewed() === undefined;
  gBrowser.selectedTab = page("one");
  await wait(600);
  result.lastViewed = viewed() === `${first}/one`;
  await request("workspace.openTab", { id: workspace.id, url: `${first}/three`, title: "three" });
  await request("workspace.readTab", { id: workspace.id, url: `${first}/two` });
  result.agentNeverChangesIt = viewed() === `${first}/one` && tabURL(gBrowser.selectedTab) === `${first}/one`;

  // A Browse tab: unseen until you share it, then used where it is.
  await gZenWorkspaces.changeWorkspaceWithID(home);
  await wait(900);
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const tab = gBrowser.addTab(`${first}/private`, { triggeringPrincipal: principal, inBackground: true });
  const at = url => tab.linkedBrowser.browsingContext?.currentWindowGlobal?.documentURI.spec === url && !tab.linkedBrowser.webProgress.isLoadingDocument;
  await until(() => at(`${first}/private`));
  const listed = async (id, url) => (await request("workspace.listTabs", { id })).some(entry => entry.url === url);
  const copies = () => [...gZenWorkspaces.allStoredTabs].filter(item => tabURL(item) === `${first}/private`).length;
  const parent = tab.parentElement;
  result.hiddenUntilShared = !(await listed(workspace.id, `${first}/private`));
  await LimaWorkspaces.shareTab(window, workspace.id, tab);
  result.sharedListed = await listed(workspace.id, `${first}/private`) && !(await listed(other.id, `${first}/private`));
  const read = await request("workspace.readTab", { id: workspace.id, url: `${first}/private` });
  result.sharedRead = JSON.stringify(read).includes("Smoke page /private");
  // Opening it, as an agent would, uses this tab instead of a second copy.
  await request("workspace.openTab", { id: workspace.id, url: `${first}/private`, title: "private" });
  await wait(1500);
  result.leftInPlace = copies() === 1 && tab.parentElement === parent && tab.getAttribute("zen-workspace-id") === home &&
    gZenWorkspaces.activeWorkspace === home;
  // On another site it isn't shared, and it is again once it's back.
  const go = async url => {
    tab.linkedBrowser.loadURI(Services.io.newURI(url), { triggeringPrincipal: principal });
    return until(() => at(url));
  };
  await go(`${second}/elsewhere`);
  result.stopsOnOtherSite = !LimaWorkspaces.isShared(tab, workspace.id) && !(await listed(workspace.id, `${second}/elsewhere`));
  await go(`${first}/private`);
  result.sharedAgain = await listed(workspace.id, `${first}/private`);
  await LimaWorkspaces.stopSharing(tab);
  result.stopped = !(await listed(workspace.id, `${first}/private`)) && !LimaWorkspaces.hasShares(tab) &&
    !(await request("workspace.resources", { id: workspace.id, kind: "page" })).length;
  result.tabMenu = !!document.getElementById("lima-tabctx-share") && !!document.getElementById("lima-tabctx-unshare");
  // A tab already in a workspace is the agent's already.
  let sharedInside = true;
  try { await LimaWorkspaces.shareTab(window, other.id, page("one")); } catch { sharedInside = false; }
  result.onlyFromBrowse = !sharedInside;
  gBrowser.removeTab(tab, { animate: false });
  result.workspace = workspace.id;
  return result;
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

# The Notebook, showing one workspace's notes.
NOTEBOOK = """
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async test => { for (let i = 0; i < 80 && !test(); i++) await wait(100); return !!test(); };
  const titles = () => [...document.querySelectorAll(".folder .list strong")].map(node => node.textContent);
  const show = async id => { document.querySelector(`[data-collection="${id}"]`).click(); await wait(700); return titles(); };
  const button = text => [...document.querySelectorAll(".folder .list button")].find(node => node.textContent === text);
  const result = {};
  result.filtered = await until(() => titles().length === 1 && titles()[0] === "Counted") || titles();
  result.chosen = document.querySelector('select[aria-label="Workspace"]').selectedOptions[0]?.textContent === "Project smoke";
  result.recent = (await show("recent")).join() === "Counted";
  result.notFavorite = (await show("favorites")).length === 0;
  result.notUnfiled = (await show("unfiled")).length === 0;
  await show("all");
  button("☆").click();
  await until(() => button("★"));
  result.favorite = (await show("favorites")).join() === "Counted";
  button("Pin").click();
  result.pinned = await until(() => button("Unpin"));
  document.querySelector(".folder .list button[aria-expanded]").click();
  await until(() => document.querySelector(".notebook-workspaces input"));
  const boxes = () => [...document.querySelectorAll(".notebook-workspaces label")];
  const box = name => boxes().find(label => label.textContent === name)?.querySelector("input");
  result.linked = box("Project smoke")?.checked === true && box("Other project")?.checked === false;
  box("Other project").click();
  result.sharedNote = await until(() => box("Other project")?.checked && box("Project smoke")?.checked);
  // Out of this workspace, it's still in the other one and the Notebook.
  box("Project smoke").click();
  result.unlinked = await until(() => titles().length === 0);
  const select = document.querySelector('select[aria-label="Workspace"]');
  select.value = "";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await show("all");
  result.kept = titles().filter(title => title === "Counted").length === 1;
  return result;
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""


# The file explorer on a real folder, including a link that leads outside it.
FILES = """
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async test => { for (let i = 0; i < 80 && !test(); i++) await wait(100); return !!test(); };
  const row = path => document.querySelector(`.file-row[data-path="${path}"]`);
  const button = (text, inside = document) => [...inside.querySelectorAll("button")].find(node => node.textContent === text);
  const result = {};
  result.listed = await until(() => row("src") && row("page.html") && row("outside"));
  result.linkClosed = row("outside").querySelector(".file-open").disabled && row("outside").dataset.kind === "link";
  row("page.html").querySelector(".file-open").click();
  // Its markup is shown as text and never becomes part of this page.
  result.textOnly = await until(() => document.querySelector(".file-text")?.textContent.includes("<img src=x")) &&
    !document.querySelector(".file-text *") && window.wrappedJSObject?.hacked === undefined;
  document.querySelector('[aria-label="Back"]').click();
  result.back = await until(() => row("src"));
  row("src").querySelector(".file-open").click();
  result.folder = await until(() => row("src/app.js")) && document.querySelector(".files-crumbs [aria-current]")?.textContent === "src";
  button("Grid").click();
  result.grid = await until(() => document.querySelector(".file-grid")) && !!button("List");
  button("List").click();
  await until(() => !document.querySelector(".file-grid"));
  const search = document.querySelector('input[aria-label="Search files"]');
  const find = text => { search.value = text; search.dispatchEvent(new Event("input", { bubbles: true })); };
  find("app");
  result.names = await until(() => document.querySelectorAll(".file-row").length === 1 && row("src/app.js"));
  [...document.querySelectorAll("label")].find(node => node.textContent === "Search inside files").querySelector("input").click();
  find("needle");
  result.contents = await until(() => row("src/app.js")?.textContent.includes("const needle"));
  find("outside-secret");
  result.staysInside = await until(() => document.querySelector(".files-body")?.textContent.includes("Nothing matches"));
  find("");
  await until(() => row("src"));
  row("page.html").querySelector("summary").click();
  button("Ask in Chat", row("page.html")).click();
  return result;
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""


# A workspace's other chats in the sidebar, then a long chat's reading place.
CHATS = """
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const { LimaWorkspaces, tabURL } = ChromeUtils.importESModule("resource://lima/LimaWorkspaces.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const until = async test => { for (let i = 0; i < 80 && !test(); i++) await wait(100); return !!test(); };
  const request = (method, params) => LimaBridge.request(method, params);
  const workspace = await request("workspace.create", { name: "Chats smoke", provider: "claude" });
  await until(() => LimaWorkspaces.folderFor(workspace.id, "folder", window));
  const rows = id => [...gZenWorkspaces.allStoredTabs].filter(tab => !tab.closing && tabURL(tab) === `about:lima?chat=${id}` && LimaWorkspaces.workspaceForTab(tab) === workspace.id);
  const result = {};
  // The main chat's row can be seen once its workspace is open.
  const { LimaSpaces } = ChromeUtils.importESModule("resource://lima/LimaSpaces.sys.mjs");
  const home = gZenWorkspaces.activeWorkspace;
  await gZenWorkspaces.changeWorkspaceWithID(LimaSpaces.aiSpace(window));
  const folder = LimaWorkspaces.folderFor(workspace.id, "folder", window);
  folder.collapsed = false;
  const shown = tab => !!tab && getComputedStyle(tab).display !== "none" && tab.getBoundingClientRect().height >= 20;
  result.mainShown = await until(() => shown(rows(workspace.conversationID)[0]));
  const header = node => node.querySelector(":scope > .tab-group-label-container");
  const click = node => header(node).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  const wasOpen = !folder.collapsed;
  click(folder);
  result.headerOverview = await until(() => tabURL(gBrowser.selectedTab) === `about:lima?workspace=${workspace.id}`) && folder.collapsed !== wasOpen;
  folder.querySelector(".lima-workspace-disclosure").click();
  result.chevron = folder.collapsed === wasOpen && tabURL(gBrowser.selectedTab) === `about:lima?workspace=${workspace.id}`;
  // Without a chat: no chat row, and the header still opens its overview.
  const quiet = await request("workspace.create", { name: "Quiet smoke", provider: "claude", chat: false });
  const quietFolder = await until(() => LimaWorkspaces.folderFor(quiet.id, "folder", window)) && LimaWorkspaces.folderFor(quiet.id, "folder", window);
  result.noChat = !quiet.conversationID && !quietFolder.tabs.some(tab => tabURL(tab)?.startsWith("about:lima?chat="));
  click(quietFolder);
  result.quietOverview = await until(() => tabURL(gBrowser.selectedTab) === `about:lima?workspace=${quiet.id}`);
  result.oneOverview = [...gBrowser.tabs].filter(tab => !tab.closing && tabURL(tab)?.startsWith("about:lima?workspace=")).length === 1;
  // A group is an ordinary folder, made where the workspace was.
  const group = LimaWorkspaces.groupInFolder(window, quiet.id);
  await wait(400);
  await request("workspace.rename", { id: quiet.id, name: "Quiet two" });
  result.grouped = await until(() => quietFolder.label === "Quiet two") && quietFolder.group === group && group.isZenFolder &&
    !group.hasAttribute("lima-workspace") && group.closest("zen-workspace")?.id === LimaSpaces.aiSpace(window);
  // Its first chat appears in the same folder.
  const firstChat = await request("workspace.newChat", { id: quiet.id });
  result.firstChat = await until(() => [...gZenWorkspaces.allStoredTabs].some(tab => tabURL(tab) === `about:lima?chat=${firstChat.id}` &&
    LimaWorkspaces.workspaceForTab(tab) === quiet.id)) && quietFolder.group === group;
  const copy = await request("workspace.duplicate", { id: quiet.id });
  result.duplicated = copy.name === "Quiet two copy" && await until(() => LimaWorkspaces.folderFor(copy.id, "folder", window));
  await gZenWorkspaces.changeWorkspaceWithID(home);
  const before = gBrowser.selectedTab;
  const second = await request("workspace.newChat", { id: workspace.id });
  result.row = await until(() => rows(second.id).length === 1) && rows(workspace.conversationID).length === 1;
  result.quiet = gBrowser.selectedTab === before;
  await request("workspace.renameChat", { id: workspace.id, chatId: second.id, title: "Design  review" });
  result.renamed = (await request("workspace.chats", { id: workspace.id })).some(chat => chat.id === second.id && chat.title === "Design review");
  // Closing its tab keeps the chat, and its row comes back.
  gBrowser.removeTab(rows(second.id)[0], { animate: false });
  await wait(600);
  result.kept = (await request("workspace.chats", { id: workspace.id })).some(chat => chat.id === second.id);
  await request("workspace.rename", { id: workspace.id, name: "Chats smoke two" });
  result.rowBack = await until(() => rows(second.id).length === 1);
  let refused = false;
  try { await request("workspace.renameChat", { id: workspace.id, chatId: workspace.conversationID, title: "x" }); } catch { refused = true; }
  result.mainStays = refused;
  // Only Companion chats take recorded messages; the page is the same one.
  const long = await request("chat.create", { provider: "claude", companion: true });
  for (let i = 0; i < 12; i++) {
    await request("chat.record", { id: long.id, role: i % 2 ? "assistant" : "user", text: `Message ${i}. ` + "A longer line of text to read. ".repeat(40) });
  }
  const note = await request("notes.create", { title: "Overview note", kind: "classic" });
  const spare = await request("workspace.create", { name: "Overview smoke", provider: "claude", chat: false });
  for (const [kind, reference] of [["note", note.id], ["page", "https://example.com/overview"]]) {
    await request("workspace.linkResource", { id: spare.id, kind, reference });
  }
  return { result, quiet: spare.id, workspace: workspace.id, main: workspace.conversationID, second: second.id, long: long.id };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

CHAT_HEAD = """
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const names = () => [...document.querySelectorAll(".chat-actions button")].map(node => node.textContent).join();
  for (let i = 0; i < 80 && !names(); i++) await wait(100);
  await wait(500);
  const title = document.querySelector(".chat-title").textContent;
  const context = document.querySelector(".chat-context");
  return { actions: names() === "New chat,Rename,Delete chat" || names(),
    title: title === "Chats smoke two / Design review" || title,
    noTabs: !document.querySelector(".chat-tabs"),
    context: (!context.hidden && context.textContent.startsWith("This Mac")) || context.textContent };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

OVERVIEW = """
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async test => { for (let i = 0; i < 80 && !test(); i++) await wait(100); return !!test(); };
  const section = key => document.querySelector(`.overview-section[data-section="${key}"]`);
  const result = {};
  result.overviewLinks = await until(() => section("notes")?.textContent.includes("Overview note") && section("pages")?.textContent.includes("example.com/overview"));
  result.overviewActivity = section("activity").textContent.includes("Overview note");
  // Nothing about an agent where there's no chat.
  result.overviewQuiet = document.querySelector(".story-now").getBoundingClientRect().height === 0 && document.querySelector(".story").hidden &&
    [...document.querySelectorAll(".workspace-sections button")].map(node => node.textContent.trim()).join() === "Start a Chat,Project Files,Notes";
  section("pages").querySelector("li > button:last-child").click();
  result.overviewUnlink = await until(() => !section("pages").textContent.includes("example.com/overview")) && section("notes").textContent.includes("Overview note");
  return result;
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""


READING = """
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async test => { for (let i = 0; i < 80 && !test(); i++) await wait(100); return !!test(); };
  const list = () => document.querySelector(".messages");
  const atEnd = () => list().scrollHeight - list().scrollTop - list().clientHeight < 60;
  const result = {};
  result.loaded = await until(() => list()?.children.length === 12) && await until(atEnd);
  result.markers = document.querySelectorAll(".chat-markers button").length === 12;
  const width = document.querySelector(".msg.assistant").getBoundingClientRect().width;
  result.width = width > 300 && width <= 840;
  document.querySelector(".chat-markers button").click();
  await wait(300);
  const jump = document.querySelector(".chat-latest");
  result.jumped = list().scrollTop < 60 && !jump.hidden;
  return result;
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

# After a new message arrives while you're reading further up.
STILL_READING = """
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const list = document.querySelector(".messages");
  for (let i = 0; i < 80 && list.children.length < 13; i++) await wait(100);
  const result = { arrived: list.children.length === 13, held: list.scrollTop < 60 };
  const jump = document.querySelector(".chat-latest");
  result.offered = !jump.hidden;
  jump.click();
  await wait(300);
  result.latest = list.scrollHeight - list.scrollTop - list.clientHeight < 60 && jump.hidden;
  return result;
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""


class SmokePage(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(f"<title>Smoke</title><p>Smoke page {self.path}</p>".encode())

    def log_message(self, *_):
        pass


def verify_project(send):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), SmokePage)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        port = server.server_port
        result = run_script(send, "chrome", PROJECT, [f"http://127.0.0.1:{port}", f"http://localhost:{port}"])
    finally:
        server.shutdown()
        server.server_close()
    workspace = result.pop("workspace", None)
    notebook = None
    if workspace:
        send("Marionette:SetContext", {"value": "content"})
        send("WebDriver:Navigate", {"url": f"about:lima?view=notes&project={workspace}"})
        notebook = run_script(send, "content", NOTEBOOK)
    good = lambda checks: bool(checks) and all(value is True for value in checks.values())
    return good(result) or result, good(notebook) or notebook


def verify_chats(send):
    setup = run_script(send, "chrome", CHATS)
    if "error" in setup:
        return setup
    result = setup["result"]
    send("Marionette:SetContext", {"value": "content"})
    send("WebDriver:Navigate", {"url": f"about:lima?workspace={setup['quiet']}"})
    result.update(run_script(send, "content", OVERVIEW))
    send("Marionette:SetContext", {"value": "content"})
    send("WebDriver:Navigate", {"url": f"about:lima?chat={setup['second']}"})
    result.update(run_script(send, "content", CHAT_HEAD))
    send("Marionette:SetContext", {"value": "content"})
    send("WebDriver:Navigate", {"url": f"about:lima?chat={setup['long']}"})
    result.update(run_script(send, "content", READING))
    run_script(send, "chrome", """
      const done = arguments[arguments.length - 1];
      const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
      LimaBridge.request("chat.record", { id: arguments[0], role: "assistant", text: "A new reply" }).then(() => done(true), () => done(false));
    """, [setup["long"]])
    result.update(run_script(send, "content", STILL_READING))
    # The main chat keeps its own page, with nothing to rename or delete.
    send("Marionette:SetContext", {"value": "content"})
    send("WebDriver:Navigate", {"url": f"about:lima?chat={setup['main']}"})
    result["mainChat"] = run_script(send, "content", """
      const done = arguments[arguments.length - 1];
      (async () => {
        const names = () => [...document.querySelectorAll(".chat-actions button")].map(node => node.textContent).join();
        for (let i = 0; i < 80 && !names(); i++) await new Promise(resolve => setTimeout(resolve, 100));
        return names() === "New chat" || names();
      })().then(done, error => done(String(error)));
    """)
    result["deleted"] = run_script(send, "chrome", """
      const done = arguments[arguments.length - 1];
      const [workspace, chat] = arguments;
      (async () => {
        const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
        const { LimaWorkspaces, tabURL } = ChromeUtils.importESModule("resource://lima/LimaWorkspaces.sys.mjs");
        await LimaBridge.request("workspace.closeChat", { id: workspace, chatId: chat });
        const row = () => [...gZenWorkspaces.allStoredTabs].some(tab => !tab.closing && tabURL(tab) === `about:lima?chat=${chat}` && LimaWorkspaces.workspaceForTab(tab) === workspace);
        for (let i = 0; i < 60 && row(); i++) await new Promise(resolve => window.setTimeout(resolve, 100));
        return !row();
      })().then(done, error => done(String(error)));
    """, [setup["workspace"], setup["second"]])
    return True if all(value is True for value in result.values()) else result


def verify_files(send):
    setup = run_script(send, "chrome", """
      const done = arguments[arguments.length - 1];
      const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
      LimaBridge.request("workspace.create", { name: "Files smoke", provider: "claude" }).then(done, error => done({ error: String(error) }));
    """)
    if "error" in setup:
        return setup
    root = Path(setup["directory"])
    (root / "src").mkdir()
    (root / "src/app.js").write_text("const needle = 1;\n")
    (root / "page.html").write_text("<img src=x onerror=\"window.hacked = true\">")
    outside = root.parent / "outside-the-project"
    outside.mkdir(exist_ok=True)
    (outside / "secret.txt").write_text("outside-secret")
    (root / "outside").symlink_to(outside)
    send("Marionette:SetContext", {"value": "content"})
    send("WebDriver:Navigate", {"url": f"about:lima?view=files&project={setup['id']}"})
    result = run_script(send, "content", FILES)
    # Ask in Chat fills in the message and sends nothing.
    result["asked"] = run_script(send, "chrome", """
      const done = arguments[arguments.length - 1];
      const chat = arguments[0];
      (async () => {
        const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
        const url = `about:lima?chat=${chat}`;
        for (let i = 0; i < 80 && gBrowser.selectedBrowser.currentURI.spec !== url; i++) await new Promise(resolve => window.setTimeout(resolve, 100));
        await new Promise(resolve => window.setTimeout(resolve, 2500));
        return gBrowser.selectedBrowser.currentURI.spec === url && (await LimaBridge.request("chat.get", { id: chat })).messages.length === 0;
      })().then(done, error => done(String(error)));
    """, [setup["conversationID"]])
    send("Marionette:SetContext", {"value": "content"})
    send("WebDriver:Navigate", {"url": f"about:lima?chat={setup['conversationID']}"})
    result["drafted"] = run_script(send, "content", """
      const done = arguments[arguments.length - 1];
      (async () => {
        const field = () => document.querySelector("textarea");
        for (let i = 0; i < 80 && !field()?.value; i++) await new Promise(resolve => setTimeout(resolve, 100));
        return field()?.value === "`page.html` " || String(field()?.value);
      })().then(done, error => done(String(error)));
    """)
    # Unsent text comes back after a reload, after what was already there.
    run_script(send, "content", """
      const done = arguments[arguments.length - 1];
      const field = document.querySelector("textarea");
      field.value += "half-written";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      setTimeout(() => done(true), 50);
    """)
    send("Marionette:SetContext", {"value": "content"})
    send("WebDriver:Navigate", {"url": f"about:lima?view=files&project={setup['id']}"})
    send("WebDriver:Navigate", {"url": f"about:lima?chat={setup['conversationID']}"})
    result["draftKept"] = run_script(send, "content", """
      const done = arguments[arguments.length - 1];
      (async () => {
        const field = () => document.querySelector("textarea");
        for (let i = 0; i < 80 && !field()?.value; i++) await new Promise(resolve => setTimeout(resolve, 100));
        return field()?.value === "`page.html` half-written" || String(field()?.value);
      })().then(done, error => done(String(error)));
    """)
    return True if all(value is True for value in result.values()) else result


# Cleanup: every kind of suggestion applies and undoes exactly, Undo leaves
# newer changes alone, and a failure can be tried again. Made-up tabs.
CLEANUP = r"""
const done = arguments[arguments.length - 1];
const server = arguments[0];
(async () => {
  const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  const { LimaSpaces } = ChromeUtils.importESModule("resource://lima/LimaSpaces.sys.mjs");
  const { tabId, contents } = ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs");
  const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
  const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const home = gZenWorkspaces.getWorkspaces().find(space => space.uuid !== LimaSpaces.aiSpace(window)).uuid;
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
  add("https://dup.example/page", "Kept", 0);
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
  const lima = folder("Workspace group");
  const kept = folder("Trips");
  kept.setAttribute("lima-workspace", "smoke-cleanup");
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
  // Clearing the whole Space keeps pinned pages until you say otherwise.
  const pin = add("https://pin.example/", "Pinned page");
  gBrowser.pinTab(pin);
  const cautious = await LimaTabCleanup.clearable(window, null);
  const bold = await LimaTabCleanup.clearable(window, null, { pinned: true });
  const has = (found, tab) => found.changes.some(change => change.tabId === tabId(tab));
  const pinOrder = layout();
  const cleared = await LimaTabCleanup.clearFolder(window, null, { pinned: true, only: bold.changes.map(change => change.tabId) });
  await wait(500);
  const gone = !pin.isConnected || pin.closing;
  const foldersStay = [reading, trips, kept].every(node => node.isConnected);
  await LimaTabCleanup.undo(window, cleared.id);
  await wait(900);
  const clearedBack = layout();
  result.clearSpace = (!has(cautious, pin) && cautious.protected.some(item => item.reason === "Pinned") && has(bold, pin) && gone && foldersStay && clearedBack === pinOrder) ||
    { cautious: has(cautious, pin), bold: has(bold, pin), gone, foldersStay, difference: difference(pinOrder, clearedBack) };
  // With a page in a folder, that folder is what gets cleaned up.
  gBrowser.selectedTab = live(tabId(sofa)) ?? [...gBrowser.tabs].find(tab => tabURL(tab) === "https://www.sofas.example/guide");
  await wait(300);
  const scoped = LimaTabCleanup.analyze(window);
  const menu = document.getElementById("lima-cleanup-menu");
  menu.openPopup(document.querySelector(".lima-tabs-bar-more"), "after_end", 0, 0, false, false);
  await wait(400);
  const shown = [...menu.children].filter(item => !item.hidden && item.getBoundingClientRect().height > 0).map(item => item.id);
  const label = document.getElementById("lima-cleanup-clear-folder").getAttribute("label");
  menu.hidePopup();
  result.scope = (scoped.scope === reading.id && scoped.scopes[0].id === null && shown.includes("lima-cleanup-clear-folder") && shown.includes("lima-cleanup-clear-space") &&
    !shown.includes("lima-cleanup-clear-workspace") && label.includes("Reading")) || { scope: scoped.scope, scopes: scoped.scopes, shown, label };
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
  const section = await until(() => document.querySelector('[data-group="empty"]'));
  if (!section) return { page: document.body.innerText.slice(0, 900) };
  const boxes = [...document.querySelectorAll(".cleanup-group input")];
  const unticked = boxes.length > 1 && boxes.every(box => !box.checked);
  const apply = [...document.querySelectorAll("header button")].find(button => button.textContent.startsWith("Apply"));
  const blocked = apply.disabled;
  const [all, one] = section.querySelectorAll("input");
  one.focus();
  const focusable = document.activeElement === one;
  one.click();
  const counted = apply.textContent === "Apply 1 change" && !apply.disabled && all.checked;
  const named = boxes.every(box => box.labels[0]?.textContent.trim()) && !!document.getElementById(section.getAttribute("aria-labelledby"));
  const seen = node => { const box = node.getBoundingClientRect(); return box.width > 40 && box.height > 10; };
  const parts = [section, ...section.querySelectorAll(".cleanup-title, .cleanup-action, .cleanup-copy .muted"), document.querySelector(".cleanup-clear button"), document.querySelector(".cleanup-clear h2")];
  const visible = parts.length === 6 && parts.every(seen);
  apply.click();
  const message = await until(() => { const node = document.querySelector(".cleanup-message"); return !node.hidden && /Removed 1 folder/.test(node.textContent) && node; });
  const undo = message && message.querySelector("button");
  const focused = !!undo && document.activeElement === undo && seen(message);
  const removed = !document.querySelector('[data-group="empty"]');
  undo?.click();
  const back = !!(await until(() => /Undone/.test(document.querySelector(".cleanup-message").textContent) && document.querySelector('[data-group="empty"]')));
  const clearText = document.querySelector(".cleanup-clear").innerText;
  const clear = /Keep pinned pages/.test(clearText) && /Notes, chats, workspaces, folders and files stay/.test(clearText) && /would close/.test(clearText);
  const result = { unticked, blocked, focusable, counted, named, visible, focused, removed, back, clear };
  return Object.values(result).every(Boolean) || result;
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
        const labels = ["Maps", "Reading", "Nothing here", "Trips", "trips", "Hotels", "Recipes", "Recipe box", "Workspace group", "Example Wood", "Example Pin"];
        const left = () => [...document.querySelectorAll("zen-folder")].filter(node => labels.includes(node.label));
        for (const node of left()) if (node.getAttribute("lima-workspace") === "smoke-cleanup") node.removeAttribute("lima-workspace");
        for (const node of left().reverse()) { try { if (node.isConnected) await node.delete(); } catch {} }
        await new Promise(resolve => window.setTimeout(resolve, 700));
        for (const node of left()) node.remove();
        gBrowser.tabContainer._invalidateCachedTabs();
        return !left().length;
      })().then(done, error => done(String(error)));
    """)
    return True if all(value is True for value in result.values()) else result


# The layout before Workspaces: made-up nested, mixed, empty and grouped
# folders. browser/tests/layout_restart.py builds the same one.
OLD_LAYOUT = r"""
const { LimaSpaces } = ChromeUtils.importESModule("resource://lima/LimaSpaces.sys.mjs");
const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
const ai = () => LimaSpaces.aiSpace(window);
const home = () => gZenWorkspaces.getWorkspaces().find(space => space.uuid !== ai()).uuid;
const spaceOf = node => node?.closest("zen-workspace")?.id;
const named = label => [...document.querySelectorAll("zen-folder")].filter(folder => folder.label === label);
const page = () => gBrowser.addTab("https://example.com/", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  inBackground: true, createLazyBrowser: true, lazyTabTitle: "Page" });
async function buildOldLayout() {
  await gZenWorkspaces.changeWorkspaceWithID(home());
  const folder = (label, tabs = [], workspace = null) => {
    const made = gZenFolders.createFolder(tabs, { label, workspaceId: home() });
    if (workspace) made.setAttribute("lima-workspace", workspace);
    return made;
  };
  const inside = (parent, ...children) => parent.groupContainer.append(...children);
  const alone = folder("Alone", [page()], "layout-alone");
  inside(folder("All workspaces"), folder("First", [page()], "layout-first"), folder("Second", [page()], "layout-second"));
  const deep = folder("Deep");
  const deeper = folder("Deeper");
  inside(deeper, folder("Third", [page()], "layout-third"));
  inside(deep, deeper, folder("Spare"));
  inside(folder("Personal", [page()]), folder("Mixed in", [page()], "layout-mixed"));
  folder("Empty one");
  gBrowser.tabContainer._invalidateCachedTabs();
  await wait(1200);
  return alone;
}
const LABELS = ["Alone", "All workspaces", "First", "Second", "Deep", "Deeper", "Third", "Spare", "Personal", "Mixed in", "Empty one"];
const where = () => Object.fromEntries(LABELS.map(label => [label, named(label).map(node => [spaceOf(node) === ai() ? "Workspaces" : "Browse", node.group?.isZenFolder ? node.group.label : null].join()).join(" and ")]));
"""

LAYOUT = OLD_LAYOUT + r"""
const done = arguments[arguments.length - 1];
(async () => {
  const REVIEW = "lima.spaces.review";
  const pages = () => [...gBrowser.tabs].filter(tab => !tab.closing && tab.linkedBrowser.currentURI.spec === "about:lima?view=layout");
  // With nothing to move, it doesn't open or count as shown.
  Services.prefs.clearUserPref(REVIEW);
  const first = await LimaSpaces.offer(window);
  const none = !first && !pages().length && Services.prefs.getStringPref(REVIEW, "") === "";
  const alone = await buildOldLayout();
  const before = JSON.stringify(where());
  // It opens once, and nothing moves. Closing it counts as Not now.
  const offered = await LimaSpaces.offer(window);
  await wait(800);
  const walkthrough = /view=welcome/.test(gBrowser.selectedBrowser.currentURI.spec);
  const opened = offered && pages().length === 1 && pages()[0].selected !== walkthrough && JSON.stringify(where()) === before;
  for (const tab of pages()) gBrowser.removeTab(tab, { animate: false });
  const once = !(await LimaSpaces.offer(window)) && !pages().length;
  const plan = LimaSpaces.plan(window);
  const reasons = Object.fromEntries(plan.map(item => [item.label, item.reason]));
  const classified = plan.length === 4 && reasons.Alone === null && reasons["All workspaces"] === null && /folder of yours/.test(reasons.Deep) &&
    /Personal/.test(reasons["Mixed in"]) && plan.find(item => item.label === "All workspaces").workspaces.join() === "First,Second";
  // Lima stopped after saving a move you chose, before making it: it finishes
  // at the next start, moves nothing else, and makes no copies.
  const path = PathUtils.join(PathUtils.profileDir, `lima-spaces-backup-${Date.now()}.json`);
  await IOUtils.writeJSON(path, { version: 2, savedAt: Date.now(), state: "moving", moved: [
    { id: alone.id, label: "Alone", space: home(), parent: null, before: [], after: [], workspaces: ["layout-alone"] },
    { id: named("Personal")[0].id, label: "Personal", space: home(), parent: null, before: [], after: [], workspaces: [] }] });
  await LimaSpaces.offer(window);
  const now = where();
  const recovered = now.Alone === "Workspaces," && now.Personal === "Browse," && now["All workspaces"] === "Browse," &&
    (await IOUtils.readJSON(path)).state === "done" && await LimaSpaces.recover(window) === 0;
  const result = { none, opened, once, classified, recovered };
  return Object.values(result).every(Boolean) || { ...result, plan, now };
})().then(done, error => done({ error: `${error}\\n${error.stack}` }));
"""

LAYOUT_PAGE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const until = async check => { for (let i = 0; i < 100 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 100)); return check(); };
  const seen = node => { const box = node?.getBoundingClientRect(); return !!box && box.width > 8 && box.height > 8; };
  const button = text => [...document.querySelectorAll(".layout-buttons button")].find(node => node.textContent.startsWith(text) && seen(node));
  const rows = kind => [...document.querySelectorAll(`[data-kind=${kind}] li`)];
  await until(() => button("Not now"));
  const offered = ["Move 1", "Choose", "Not now"].every(button) && rows("layout-clear").length === 1 && rows("layout-ask").length === 2 && rows("layout-ask").every(seen);
  const plain = !rows("layout-clear").some(row => seen(row.querySelector("input")));
  button("Not now").click();
  const later = !!(await until(() => button("Review again"))) && /Settings/.test(document.body.innerText) && document.activeElement.textContent === "Nothing moved";
  button("Review again").click();
  await until(() => button("Choose"));
  button("Choose").click();
  const boxes = [...document.querySelectorAll(".layout-page li input")];
  const ticked = boxes.filter(box => box.checked).length;
  const choosing = boxes.length === 3 && boxes.every(seen) && ticked === 1 && document.activeElement === boxes[0];
  rows("layout-ask").find(row => /Mixed in/.test(row.textContent)).querySelector("input").click();
  const counted = !!button("Move 2");
  button("Move 2").click();
  const moved = !!(await until(() => button("Put them back"))) && /Moved 2/.test(document.body.innerText) && /1 other stayed/.test(document.body.innerText);
  const result = { offered, plain, later, choosing, counted, moved };
  return Object.values(result).every(Boolean) || { ...result, text: document.body.innerText.slice(0, 1500) };
})().then(done, error => done(String(error)));
"""


def verify_layout(send):
    send("WebDriver:SetTimeouts", {"script": 90000})
    result = {"review": run_script(send, "chrome", LAYOUT)}
    send("Marionette:SetContext", {"value": "content"})
    send("WebDriver:Navigate", {"url": "about:lima?view=layout"})
    result["page"] = run_script(send, "content", LAYOUT_PAGE)
    result["pageNames"] = not send("WebDriver:ExecuteScript", {"script": A11Y, "args": [], "newSandbox": True})["value"]
    result["after"] = run_script(send, "chrome", OLD_LAYOUT + r"""
      const done = arguments[arguments.length - 1];
      (async () => {
        const now = where();
        const moved = now["All workspaces"] === "Workspaces," && now.First === "Workspaces,All workspaces" && now.Second === "Workspaces,All workspaces" &&
          now["Mixed in"] === "Workspaces," && now.Personal === "Browse," && now.Deep === "Browse," && now.Third === "Browse,Deeper" && now["Empty one"] === "Browse,";
        const state = Services.prefs.getStringPref("lima.spaces.review", "") === "done";
        // What moved is listed, and goes back where it was.
        const ids = ["All workspaces", "Mixed in"].map(label => named(label)[0].id);
        const listed = (await LimaSpaces.review(window)).filter(item => ids.includes(item.id)).length === 2;
        const back = await LimaSpaces.restore(window, ids) === 2 && where()["Mixed in"] === "Browse,Personal" && where()["All workspaces"] === "Browse,";
        for (const label of LABELS) for (const node of named(label)) { node.removeAttribute("lima-workspace"); }
        for (const label of LABELS) for (const node of named(label)) { try { await node.delete(); } catch {} }
        const result = { moved, state, listed, back };
        return Object.values(result).every(Boolean) || { ...result, now, later: where() };
      })().then(done, error => done(`${error}\\n${error.stack}`));
    """)
    # Settings leads back to the review.
    send("Marionette:SetContext", {"value": "content"})
    send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=sidebar"})
    result["settings"] = run_script(send, "content", """
      const done = arguments[arguments.length - 1];
      (async () => {
        for (let i = 0; i < 80 && !/Workspaces in Browse/.test(document.body.innerText); i++) await new Promise(resolve => setTimeout(resolve, 100));
        return /Workspaces in Browse/.test(document.body.innerText) && !!document.querySelector(".layout-open");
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
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const { LimaSpaces } = ChromeUtils.importESModule("resource://lima/LimaSpaces.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const home = gZenWorkspaces.getWorkspaces().find(space => space.uuid !== LimaSpaces.aiSpace(window)).uuid;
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
  result.create = seen.create[0].includes(240) && seen.create[1].every(list => list.includes(240)) && seen.create[2] === "1";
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
  result.folders = seen.collapse.length > 0 && seen.collapse.every(time => time === 160) && closed && seen.expand.length > 0 && seen.expand.every(time => time === 180) &&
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
  result.travel = !!last && !["none", "0px", "0px 0px"].includes(last.translate) && seen.travel[1].includes(240);
  await wait(800);
  result.noGhosts = !document.querySelector(".lima-motion-layer");
  // Closing one tab takes 160 ms, and it's really closed.
  const close = gZenVerticalTabsManager.animateItemClose;
  let playing = null;
  gZenVerticalTabsManager.animateItemClose = function (...args) { return playing = close.apply(this, args); };
  gBrowser.removeTab(rows[0], { animate: true });
  gZenVerticalTabsManager.animateItemClose = close;
  seen.close = [playing?.duration, playing?.speed];
  result.close = typeof playing?.speed === "number" && Math.abs(playing.duration * 1000 / playing.speed - 160) < 1;
  await wait(700);
  result.closed = !rows[0].isConnected;
  // Cleanup and Undo, again and again, while a workspace opens its own tabs.
  const workspace = await LimaBridge.request("workspace.create", { name: "Motion workspace", provider: "claude" });
  const loose = ["a", "b", "c"].map(name => add("busy").setAttribute("label", name) ?? null).length && [...gBrowser.tabs].filter(tab => tab.linkedBrowser && tab.getAttribute("label")?.match(/^[abc]$/) && !tab.group);
  await wait(900);
  const order = () => [...gZenWorkspaces.workspaceElement(home).querySelectorAll(".tabbrowser-tab:not([zen-empty-tab])")].filter(tab => !tab.closing).map(tab => `${tab.limaId ?? tab.id}:${tab.group?.id ?? ""}:${tab.pinned}`).join();
  for (const tab of gBrowser.tabs) ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs").tabId(tab);
  const before = order();
  const opening = Promise.all(Array.from({ length: 8 }, (_, index) => wait(index * 60).then(() =>
    LimaBridge.request("workspace.openTab", { id: workspace.id, url: `https://agent.example/${index}`, title: `Agent ${index}` }))));
  for (let i = 0; i < 4; i++) {
    const run = await LimaTabCleanup.apply(window, loose.map(tab => ({ tabId: tab.limaId, action: "group", destination: "Busy" })));
    await wait(40);
    await LimaTabCleanup.undo(window, run.id);
  }
  await opening;
  await wait(1500);
  const { LimaWorkspaces, tabURL } = ChromeUtils.importESModule("resource://lima/LimaWorkspaces.sys.mjs");
  const agentTabs = () => [...gZenWorkspaces.allStoredTabs].filter(tab => !tab.closing && /agent[.]example/.test(tabURL(tab)));
  for (let i = 0; i < 40 && agentTabs().length < 8; i++) await wait(100);
  const homes = new Set(agentTabs().map(tab => LimaWorkspaces.workspaceForTab(tab)));
  seen.busy = [loose.length, agentTabs().length, [...homes], order() === before];
  result.busy = loose.length === 3 && agentTabs().length === 8 && homes.size === 1 && homes.has(workspace.id) && order() === before;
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
  for (const tab of [...rows, ...loose]) if (tab.isConnected && !tab.closing) gBrowser.removeTab(tab, { animate: false });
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
      if (id === "lima-cleanup-menu") colors.push(getComputedStyle(document.getElementById("lima-cleanup-smart")).color);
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


def verify_help(send):
    send("WebDriver:SetTimeouts", {"script": 90000})
    prefs = ["media.navigator.streams.fake", "media.navigator.permission.disabled"]
    run_script(send, "chrome", "const done = arguments[arguments.length - 1];"
               "for (const pref of arguments[0]) Services.prefs.setBoolPref(pref, true); done(true);", [prefs])
    try:
        send("Marionette:SetContext", {"value": "content"})
        send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=help"})
        result = {**run_script(send, "content", HELP), **verify_devices(send)}
    finally:
        run_script(send, "chrome", "const done = arguments[arguments.length - 1];"
                   "for (const pref of arguments[0]) Services.prefs.clearUserPref(pref); done(true);", [prefs])
    return True if result and all(value is True for value in result.values()) else result


def verify_browser(connection, compiled):
    send = marionette(connection)
    checks = run_script(send, "chrome", CHECK.replace("COMPILED", "true" if compiled else "false"))
    if not checks or not all(value is True for value in checks.values()):
        return checks
    setup = run_script(send, "chrome", UI_SETUP)
    if "error" in setup:
        return {**checks, "uiSetup": setup}
    checks.update({name: setup[name] for name in ("sidebar", "workspaceFocus", "workspaceSummary", "spacesOptIn", "twoSpaces", "menuIcons", "clearTabs", "highlight", "scope")})
    # Work in each about page's content process, as a keyboard user would.
    for kind, selector, expected, button in [
        ("note", ".page-title", "Smoke notebook", "Edit"),
        ("chat", ".task-report", "Smoke report", None),
        ("notesHelp", ".notes-help h1", "Values & formulas in notes", None),
        ("whatsNew", ".whats-new h1", "What’s new", None),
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
        if kind == "chat" and ready:
            reply = "Routed live smoke reply"
            delivered = run_script(send, "chrome", """
              const done = arguments[arguments.length - 1];
              const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
              LimaBridge.request("chat.record", { id: arguments[0], role: "assistant", text: arguments[1] })
                .then(() => done(true), () => done(false));
            """, [setup["chat"], reply])
            checks["liveChatUpdate"] = delivered and run_script(send, "content", """
              const done = arguments[arguments.length - 1];
              const expected = arguments[0];
              let tries = 0;
              const verify = () => {
                if (document.body.textContent.includes(expected)) done(true);
                else if (++tries < 20) setTimeout(verify, 100);
                else done(false);
              };
              verify();
            """, [reply])
    connection.settimeout(120)
    checks["help"] = verify_help(send)
    checks["project"], checks["notebook"] = verify_project(send)
    checks["files"] = verify_files(send)
    checks["chats"] = verify_chats(send)
    for name, verify in [("cleanup", verify_cleanup), ("layout", verify_layout), ("motion", verify_motion), ("menuLook", verify_menu_look)]:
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
    # Agents' build output (SwiftPM manifests, test binaries) must not be
    # quarantined, or Gatekeeper refuses to run it.
    if info.get("LSFileQuarantineEnabled"):
        raise RuntimeError("Info.plist still quarantines every file Lima and its agents write (LSFileQuarantineEnabled)")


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
        (profile / "user.js").write_text(f'user_pref("marionette.port", {port});\n')
        environment = dict(os.environ, MOZ_HEADLESS="1", MOZ_REMOTE_ALLOW_SYSTEM_ACCESS="1",
                           LIMA_DATA_DIR=str(root / "runtime"), LIMA_KEY_FILE=str(key),
                           LIMA_WORKSPACES_ROOT=str(root / "workspaces"))
        with (root / "browser.log").open("w+b") as log:
            process = subprocess.Popen([app / "Contents/MacOS/lima", "-profile", profile, "-no-remote",
                                        "-headless", "--marionette"], env=environment, stdout=log, stderr=log)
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
                raise
            finally:
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=15)


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
