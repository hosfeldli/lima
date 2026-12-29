/* One search bar: Lima Search is the only one there is.
 *
 * Zen's floating address panel never opens in a Lima window. The field in
 * the toolbar still shows where you are, with its site buttons, but every
 * way into it opens Lima Search instead:
 *
 *   ⌘L and a click on the address        Search on this page's address
 *   ⌘T, New Tab, the startup empty tab   Search, for a new tab
 *   New Empty Split                      Search, for the split's other half
 *   Firefox's menus that search the bar  Search, in the scope they mean
 *   typing or pasting into the field     Search, with what you typed
 *
 * There is no setting for it. `lima.search.zenAddressBar`, which gave ⌘T and
 * ⌘L back to Zen, used to sync between Macs, so turning it on for one could
 * bring Zen's bar back on the others; it's cleared at startup.
 *
 * This is installed on its own, before the sidebar and the rest, and never
 * switched off (ui/boundary.sys.mjs), so nothing else failing brings Zen's
 * bar back or stops ⌘Space. Each part is separate for the same reason. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaSearchPanel: "resource://lima/LimaSearchPanel.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
});

const log = message => dump(`[lima] one search: ${message}\n`);
const RETIRED = ["lima.search.zenAddressBar", "lima.search.replaceAddressBar", "lima.search.replaceNewTab"];
/** What became of the global shortcut: "works" once it has opened Search,
 * "told" once Lima has said that something else has its keys. */
const SHORTCUT_STATE = "lima.search.globalShortcut";
/** Firefox's one-character scopes ("% " in List All Tabs), as Lima's. */
const SCOPES = { "%": "tabs", "*": "bookmarks", "^": "history" };
const SUMMONS = new Set(["ui.clipboardOpen", "ui.extractOpen", "ui.searchOpen"]);

/** "% words" → { text: "words", target: "tabs" }. */
export function scopedText(value) {
  const text = String(value ?? "");
  const target = /^\s*[%*^](?:\s|$)/.test(text) ? SCOPES[text.trim()[0]] : null;
  return target ? { text: text.trim().slice(1).trim(), target } : { text: text.trim(), target: null };
}

/** The window a global shortcut lands in: the front main window, else any
 * other, never a Mini Lima. A private one only for Search. */
function summonWindow(event) {
  const isPrivate = win => lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  const wins = [Services.wm.getMostRecentWindow("navigator:browser"), ...Services.wm.getEnumerator("navigator:browser")]
    .filter(win => win?.limaAddressBar && !win.closed);
  return wins.find(win => !isPrivate(win)) ?? (event === "ui.searchOpen" ? wins[0] : null) ?? null;
}

/** Runs `part`, so one that fails leaves the others working. */
function each(parts) {
  for (const [name, part] of Object.entries(parts)) {
    try { part(); } catch (error) { log(`${name}: ${error}\n${error?.stack ?? ""}`); }
  }
}

function installAddress(win) {
  // Override: ⌘L (Browser:OpenLocation) and everything of Zen's that calls openLocation().
  win.openLocation = () => lazy.LimaSearchPanel.openAddress(win);
}

function installField(win) {
  const bar = win.gURLBar;
  // Override: the field never searches by itself, so its panel of results,
  // which is what floats over the page, has nothing to open for.
  bar.search = value => {
    const { text, target } = scopedText(value);
    lazy.LimaSearchPanel.open(win, text, { target });
  };
  bar.startQuery = () => {};
  bar.view.autoOpen = () => false;
  const box = win.document.getElementById("urlbar");
  // A click on the address. The buttons in the field (site controls,
  // translation, reader view) keep their clicks.
  box.addEventListener("mousedown", event => {
    if (event.button > 0 || !event.target.closest?.(".urlbar-input-box, #urlbar-input")) return;
    event.preventDefault();
    event.stopPropagation();
    lazy.LimaSearchPanel.openAddress(win);
  }, true);
  // Firefox can focus the field on its own (a blank tab): what you type or
  // paste there goes to Lima Search.
  const hand = (event, text) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    lazy.LimaSearchPanel.typed(win, text);
  };
  box.addEventListener("beforeinput", event => {
    if (event.inputType?.startsWith("delete") || event.inputType?.startsWith("history")) return;
    hand(event, event.data ?? event.dataTransfer?.getData("text/plain") ?? "");
  }, true);
  box.addEventListener("compositionstart", event => hand(event, ""), true);
}

let sessions = 0;
/** New Empty Split waits for Zen's bar to close, and asks what was picked. */
function openForSplit(win, closeToken) {
  const id = closeToken.id = -(++sessions);
  const before = win.gBrowser.selectedTab;
  const say = onElementPicked => win.dispatchEvent(new win.CustomEvent("ZenURLBarClosed",
    { detail: { closeSeq: id, onElementPicked, onSwitch: !onElementPicked && win.gBrowser.selectedTab !== before } }));
  lazy.LimaSearchPanel.open(win, "", { onClosed: async picked => {
    // What you chose opens a moment after Search closes.
    for (let i = 0; picked && i < 60 && !win.closed && win.gBrowser.selectedTab === before; i++) {
      await new Promise(resolve => lazy.setTimeout(resolve, 50));
    }
    if (!win.closed) say(picked && win.gBrowser.selectedTab !== before);
  } });
}

function installNewTab(win) {
  const ui = win.gZenUIManager;
  const original = ui.handleNewTab.bind(ui);
  // Override: ⌘T, Zen's New Tab and its empty split open Lima Search, and
  // no tab opens until you choose a page.
  ui.handleNewTab = (werePassedURL, searchClipboard, where, forced, closeToken) => {
    if (forced) openForSplit(win, closeToken ?? {});
    else if (werePassedURL || searchClipboard || where !== "tab") return original(werePassedURL, searchClipboard, where);
    else lazy.LimaSearchPanel.open(win);
    return true;
  };
}

/** Zen's New Little Window is a window with nothing but its search bar. */
function retireLittleWindow(win) {
  const doc = win.document;
  for (const id of ["menu_new_zen_little_window", "appMenu-new-zen-little-window-button"]) doc.getElementById(id)?.setAttribute("hidden", "true");
  doc.getElementById("cmd_zenNewLittleWindow")?.setAttribute("disabled", "true");
}

/** Zen opened its bar before Lima was ready (a new window's empty tab): Lima
 * Search takes its place. */
function takeOver(win) {
  const bar = win.gURLBar;
  const asked = bar.hasAttribute("zen-newtab");
  if (!asked && !bar.view.isOpen) return;
  bar._zenHandleUrlbarClose?.();
  bar.view.close();
  bar.blur();
  if (asked) lazy.LimaSearchPanel.open(win);
}

export const LimaOneSearch = {
  /** A browser window, private ones included. */
  install(win) {
    if (win.limaAddressBar) return;
    win.limaAddressBar = true;
    each({
      address: () => installAddress(win),
      field: () => installField(win),
      "new tab": () => installNewTab(win),
      "little window": () => retireLittleWindow(win),
      "bar already open": () => takeOver(win),
    });
  },

  /** Once, at startup: Lima's global shortcuts (⌘Space for Search, ⌃⌘V for
   * the clipboard, ⇧⌘2 to read the screen), from the runtime's helper. */
  start() {
    for (const pref of RETIRED) Services.prefs.clearUserPref(pref);
    lazy.LimaBridge.onEvent(message => {
      if (SUMMONS.has(message.event)) this.summon(message).catch(error => log(`${message.event}: ${error}`));
    });
  },

  async summon(message) {
    if (message.event === "ui.searchOpen") Services.prefs.setStringPref(SHORTCUT_STATE, "works");
    let win = summonWindow(message.event);
    if (!win) {
      // Every window is closed, but Lima is still running.
      win = await lazy.BrowserWindowTracker.promiseOpenWindow();
      for (let i = 0; i < 100 && !win.closed && !win.limaAddressBar; i++) await new Promise(resolve => lazy.setTimeout(resolve, 50));
    }
    if (win.limaAddressBar && !win.closed) lazy.LimaSearchPanel.summon(win, message);
  },

  /** Says so, once, when macOS or another app has the Search shortcut: a
   * macOS update can give ⌘Space back to Spotlight. */
  async checkShortcut() {
    if (Services.prefs.getStringPref(SHORTCUT_STATE, "") === "told") return null;
    const { search } = await lazy.LimaBridge.request("shortcuts.status", {});
    if (!search?.shortcut || (search.registered && !search.spotlight)) return null;
    const win = summonWindow();
    if (!win) return null;
    Services.prefs.setStringPref(SHORTCUT_STATE, "told");
    const keys = search.shortcut === "cmd+space" ? "⌘Space" : "Lima Search's shortcut";
    const actions = [];
    if (search.spotlight) actions.push(["Open Keyboard Settings", () => lazy.LimaBridge.request("system.openSettings", { pane: "keyboard" })]);
    if (search.shortcut !== "alt+space") actions.push(["Use ⌥Space", () => lazy.LimaBridge.request("shortcuts.search", { value: "alt+space" })]);
    return lazy.showToast(win, {
      title: search.spotlight ? `Spotlight is using ${keys}` : `Another app is using ${keys}`,
      detail: search.spotlight ? "To open Lima Search with it, turn off Spotlight's shortcut: Keyboard Shortcuts, then Spotlight." : "Choose other keys for Lima Search in Settings, Shortcuts.",
      tone: "warn", duration: 20000, actions,
    });
  },
};
