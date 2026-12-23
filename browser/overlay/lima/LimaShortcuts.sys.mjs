/* Keyboard shortcuts. Lima keeps Zen's shortcuts (Firefox's, plus Zen's own
 * for compact mode, split view, Glance and the rest) and adds a few of its
 * own as ordinary <key> elements, so pages, about:keyboard and the menu bar
 * treat them like any other browser shortcut:
 *
 *   ⌘K      Lima Search, the same panel as ⌘T, ⌘L and ⌘Space
 *   ⌥⌘N     Quick Note
 *   ⌥⌘S     Save to Notebook
 *   ⌃⌘H     Censor Mode (on and off)
 *   ⇧⌘V     paste as plain text (LimaPastePlain), on any page
 *   ⌃⌘V     clipboard history (the runtime's helper takes the same keys
 *           in every app while history is on, so this is for when it's off
 *           or the helper isn't running: the history explains itself)
 *   ⌘Space  the same as ⌘T when it reaches the window (Lima's global
 *           shortcut, Settings → Shortcuts, opens Lima Search instead)
 *   ⌘J      Downloads: Lima's panel in the sidebar, not the Library window
 *   ⌥⌘F     Find in all tabs (LimaFind; ⌘F, ⌘G and ⇧⌘G keep Firefox's
 *           keys and open Lima's find pill instead of the find bar)
 *   ⌘D      Bookmark This Page, Lima's own (LimaBookmarkPage): bookmarked
 *           at once, with a toast and Undo, no dialog
 *   ⌘Y      History: Lima Search looking in your history
 *
 * ⌘K, ⌥⌘N and ⌥⌘S are taken from Zen or Firefox. ⌘D and ⌘Y no longer open
 * Firefox's Add Bookmark dialog or Library window; the other keys that open
 * Firefox's bookmark sidebar and toolbar and Library window (⌘B, ⇧⌘B, ⇧⌘O,
 * ⇧⌘H) do nothing in Lima; their menu items stay. Shortcuts you changed in about:keyboard are left alone.
 * See docs/architecture/browser-overrides.md. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  CustomKeys: "moz-src:///browser/components/customkeys/CustomKeys.sys.mjs",
  LimaNotebook: "resource://lima/LimaNotebook.sys.mjs",
  LimaCensor: "resource://lima/LimaCensor.sys.mjs",
  LimaHangWatch: "resource://lima/LimaHangWatch.sys.mjs",
  LimaOps: "resource://lima/LimaOps.sys.mjs",
  LimaPastePlain: "resource://lima/LimaPastePlain.sys.mjs",
  LimaFind: "resource://lima/LimaFind.sys.mjs",
  LimaBookmarkPage: "resource://lima/LimaBookmarkPage.sys.mjs",
  LimaSearchPanel: "resource://lima/LimaSearchPanel.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  failed: "resource://lima/LimaSidebar.sys.mjs",
});

/** Zen and Firefox keys that give way to Lima's: id → attributes (null removes). */
export const YIELDED_KEYS = {
  // Override: ⌘K is Lima's commands.
  key_search: { key: null, modifiers: null },
  // Override: ⌥⌘F is Find in All Tabs (LimaFind), not focusing a web search
  // field Lima doesn't show (⌘L and ⌘K search the web).
  key_search2: { key: null, modifiers: null },
  // Override: ⌥⌘N is Lima's Quick Note (the brief reserves it; Zen's little window loses only its shortcut).
  "zen-new-little-window": { key: null, modifiers: null },
  // Override: ⌥⌘S is Lima's Save to Notebook (the brief reserves it; Zen's compact-mode sidebar peek loses only its shortcut).
  "zen-compact-mode-show-sidebar": { key: null, modifiers: null },
  // Override: no shortcut opens Firefox's bookmark and Library windows
  // (Liam, round 7). The menu items stay, without a key.
  addBookmarkAsKb: { key: null, modifiers: null }, // ⌘D, the Add Bookmark dialog
  bookmarkAllTabsKb: { key: null, modifiers: null }, // Bookmark All Tabs
  viewBookmarksSidebarKb: { key: null, modifiers: null }, // ⌘B, the bookmarks sidebar
  viewBookmarksToolbarKb: { key: null, modifiers: null }, // ⇧⌘B, the bookmarks toolbar
  manBookmarkKb: { key: null, modifiers: null }, // ⇧⌘O, Library → Bookmarks
  showAllHistoryKb: { key: null, modifiers: null }, // ⌘Y, Library → History
  key_gotoHistory: { key: null, modifiers: null }, // ⇧⌘H, the history sidebar
  // Override: ⌘J opens Lima's Downloads panel (LIMA_KEYS), not Library → Downloads.
  key_openDownloads: { key: null, modifiers: null },
};

/** Keys the Lima Settings and the shortcuts help say are gone. */
export const REMOVED_SHORTCUTS = ["⌘B", "⇧⌘B", "⇧⌘O", "⇧⌘H"];

/** Lima's own shortcuts. `command: null` means "whatever ⌘T runs". */
export const LIMA_KEYS = [
  { id: "lima-key-commands", command: "cmd_limaCommands", key: "K", modifiers: "accel" },
  { id: "lima-key-quick-note", command: "cmd_limaQuickNote", key: "N", modifiers: "accel,alt" },
  { id: "lima-key-save-notebook", command: "cmd_limaSaveToNotebook", key: "S", modifiers: "accel,alt" },
  { id: "lima-key-censor", command: "cmd_limaCensor", key: "H", modifiers: "accel,control" },
  { id: "lima-key-paste-plain", command: "cmd_limaPastePlain", key: "V", modifiers: "accel,shift" },
  { id: "lima-key-clipboard", command: "cmd_limaClipboard", key: "V", modifiers: "accel,control" },
  { id: "lima-key-new-tab", command: null, key: " ", modifiers: "accel" },
  { id: "lima-key-downloads", command: "cmd_limaDownloads", key: "J", modifiers: "accel" },
  { id: "lima-key-find-tabs", command: "cmd_limaFindTabs", key: "F", modifiers: "accel,alt" },
  { id: "lima-key-bookmark", command: "cmd_limaBookmark", key: "D", modifiers: "accel" },
  { id: "lima-key-history", command: "cmd_limaHistory", key: "Y", modifiers: "accel" },
];

/** ⌘J: the sidebar's Downloads panel; with the sidebar hidden, about:downloads in a tab. */
function openDownloads(win) {
  const button = win.document.getElementById("lima-downloads");
  if (button?.checkVisibility?.()) { button.click(); return; }
  win.switchToTabHavingURI("about:downloads", true, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
}

function customized(id) {
  try { return !!lazy.CustomKeys.getDefaultKey(id); } catch { return false; }
}

function yieldKeys(doc) {
  for (const [id, attributes] of Object.entries(YIELDED_KEYS)) {
    const key = doc.getElementById(id);
    if (!key || key.localName !== "key" || customized(id)) continue;
    for (const [name, value] of Object.entries(attributes)) {
      if (value === null) key.removeAttribute(name);
      else key.setAttribute(name, value);
    }
    // Fluent would put the key letter back on the next translation pass.
    key.removeAttribute("data-l10n-id");
  }
}

function addLimaKeys(win) {
  const doc = win.document;
  if (doc.getElementById("limaKeyset")) return;
  const isPrivate = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  const run = {
    cmd_limaCommands: () => lazy.LimaSearchPanel.toggle(win),
    cmd_limaQuickNote: () => {
      if (!isPrivate) lazy.LimaNotebook.quickNote(win).catch(error => lazy.failed(win, "Quick Note", error));
    },
    // The key itself is handled where you type (LimaPastePlain); this is
    // what about:keyboard and the menus show.
    cmd_limaPastePlain: () => {},
    cmd_limaSaveToNotebook: () => {
      if (!isPrivate) lazy.LimaNotebook.capturePage(win).catch(error => lazy.failed(win, "Save to Notebook", error));
    },
    cmd_limaCensor: () => { lazy.LimaCensor.toggle({ win }); },
    cmd_limaClipboard: () => {
      if (!isPrivate) lazy.LimaSearchPanel.open(win, "", { target: "clipboard" });
    },
    cmd_limaDownloads: () => openDownloads(win),
    cmd_limaFindTabs: () => lazy.LimaFind.open(win, { allTabs: true }),
    cmd_limaBookmark: () => lazy.LimaBookmarkPage.run(win),
    // Lima Search, looking in history (a private window has none: all of Search).
    cmd_limaHistory: () => lazy.LimaSearchPanel.open(win, "", { target: "history" }),
  };
  const commands = doc.createXULElement("commandset");
  commands.id = "limaCommands";
  const keyset = doc.createXULElement("keyset");
  keyset.id = "limaKeyset";
  // ⌘Space follows ⌘T, whatever Zen or about:keyboard wires that to.
  const newTab = doc.getElementById("key_newNavigatorTab")?.getAttribute("command") || "cmd_newNavigatorTabNoEvent";
  for (const { id, command, key, modifiers } of LIMA_KEYS) {
    if (command) {
      const node = doc.createXULElement("command");
      node.id = command;
      if (isPrivate && !["cmd_limaCommands", "cmd_limaCensor", "cmd_limaPastePlain", "cmd_limaDownloads", "cmd_limaFindTabs", "cmd_limaBookmark", "cmd_limaHistory"].includes(command)) node.setAttribute("disabled", "true");
      // Named in hang reports (LimaHangWatch), never what it acted on.
      node.addEventListener("command", event => {
        lazy.LimaHangWatch.note("shortcut", command);
        lazy.LimaOps.note("shortcut", command, { win: doc.defaultView });
        return run[command](event);
      });
      commands.append(node);
    }
    const element = doc.createXULElement("key");
    element.id = id;
    element.setAttribute("key", key);
    element.setAttribute("modifiers", modifiers);
    element.setAttribute("command", command ?? newTab);
    keyset.append(element);
  }
  const main = doc.getElementById("mainCommandSet");
  (main?.parentNode ?? doc.documentElement).append(commands);
  const mainKeys = doc.getElementById("mainKeyset");
  (mainKeys?.parentNode ?? doc.documentElement).append(keyset);
}

export const LimaShortcuts = {
  /** Every browser window, Mini Lima included: Lima's keys stay free. */
  restore(win) {
    yieldKeys(win.document);
    // ⇧⌘V in Lima's own fields (pages have the LimaPastePlain actor).
    lazy.LimaPastePlain.install(win);
    // Fluent fills key letters in asynchronously; apply again once it has.
    win.document.l10n?.ready?.then(() => { if (!win.closed) yieldKeys(win.document); }).catch(() => {});
  },

  /** A main window: Lima's shortcuts, with the keys they need freed. */
  install(win) {
    if (win.limaShortcuts) return;
    win.limaShortcuts = true;
    this.restore(win);
    addLimaKeys(win);
  },
};
