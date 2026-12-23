/* The Lima Menu's layout (round 8, D4): what the button at the top right of
 * the toolbar opens, in place of Firefox's and Zen's app menu (⋯).
 *
 * Pure data, read by LimaAppMenu.sys.mjs, which builds a menupopup from it,
 * and by app-menu.test.mjs. Each item does what the menu bar, a shortcut or
 * Lima Search does, through the same command:
 *
 *   command   a <command> in the browser window (Firefox's, Zen's or one of
 *             Lima's cmd_lima* commands), run with doCommand();
 *   lima      a Lima Search command (LimaCommands), run as ⌘K runs it;
 *   run       one of LimaAppMenu's own actions (RUNS there);
 *   submenu   a submenu filled as it opens (SUBMENUS there);
 *   key       the <key> whose shortcut the item shows.
 *
 * `private: false` hides an item in private windows, as Lima Search does.
 *
 * Items of the old menu Lima leaves out, and where they still are, are in
 * DROPPED (help: "Lima Menu"). */

export const BUTTON_LABEL = "Lima Menu";
export const MENU_ID = "lima-app-menu";

export const APP_MENU = [
  { group: "new", items: [
    { id: "new-tab", label: "New Tab", icon: "plus", command: "cmd_newNavigatorTab", key: "key_newNavigatorTab" },
    { id: "new-window", label: "New Window", icon: "window", command: "cmd_newNavigator", key: "key_newNavigator" },
    { id: "new-private-window", label: "New Private Window", icon: "eye-off", command: "Tools:PrivateBrowsing", key: "key_privatebrowsing" },
    { id: "new-mini", label: "New Mini Lima", icon: "mini", lima: "mini", private: false },
    { id: "new-container-tab", label: "New Tab in Container", icon: "container", submenu: "containers", private: false },
  ] },
  { group: "lima", items: [
    { id: "search", label: "Lima Search", icon: "search", command: "cmd_limaCommands", key: "lima-key-commands" },
    { id: "notebook", label: "Notebook", icon: "notebook", lima: "notebook", private: false },
    { id: "rewind", label: "Browsing Rewind", icon: "history", lima: "rewind", private: false },
    { id: "cleanup", label: "Clean Up Tabs…", icon: "broom", lima: "cleanup", private: false },
    { id: "clear-all", label: "Clear All Tabs", icon: "sweep", lima: "clear-all", key: "zen-close-all-unpinned-tabs" },
  ] },
  { group: "library", items: [
    { id: "bookmarks", label: "Bookmarks", icon: "bookmark", submenu: "bookmarks" },
    { id: "history", label: "History", icon: "clock", submenu: "history" },
    { id: "downloads", label: "Downloads", icon: "download", command: "cmd_limaDownloads", key: "lima-key-downloads" },
    { id: "passwords", label: "Passwords", icon: "key", run: "passwords" },
    { id: "extensions", label: "Extensions and Themes", icon: "puzzle", command: "Tools:Addons", key: "key_openAddons" },
  ] },
  { group: "page", items: [
    { id: "find", label: "Find in Page…", icon: "search", command: "cmd_find", key: "key_find" },
    { id: "translate", label: "Translate Page", icon: "globe", run: "translate" },
    { id: "zoom", label: "Zoom", kind: "zoom" },
    { id: "print", label: "Print…", icon: "print", command: "cmd_print", key: "printKb" },
    { id: "save-page", label: "Save Page As…", icon: "file", command: "Browser:SavePage", key: "key_savePage" },
    { id: "inspect", label: "Inspect Page", icon: "code", command: "View:PageInfo", key: "key_viewInfo" },
  ] },
  { group: "app", items: [
    { id: "more-tools", label: "More Tools", icon: "terminal", submenu: "tools" },
    { id: "settings", label: "Settings…", icon: "settings", run: "settings", key: "key_preferences" },
    { id: "help", label: "Help", icon: "help", submenu: "help" },
    { id: "quit", label: "Quit Lima", icon: "power", command: "cmd_quitApplication", key: "key_quitApplication" },
  ] },
];

/** The zoom row: − 100% + and full screen, each its window command. */
export const ZOOM = {
  reduce: { label: "Zoom Out", icon: "minus", command: "cmd_fullZoomReduce", key: "key_fullZoomReduce" },
  reset: { label: "Actual Size", command: "cmd_fullZoomReset", key: "key_fullZoomReset" },
  enlarge: { label: "Zoom In", icon: "plus", command: "cmd_fullZoomEnlarge", key: "key_fullZoomEnlarge" },
  fullScreen: { label: "Full Screen", icon: "expand", command: "View:FullScreen", key: "key_enterFullScreen" },
};

/** Fixed parts of the submenus; the rest (recent pages, bookmarks, containers, tools) is filled as each opens. */
export const SUBMENUS = {
  bookmarks: [
    { id: "bookmark-page", label: "Bookmark This Page…", icon: "bookmark", lima: "bookmark" },
    { id: "manage-bookmarks", label: "Manage Bookmarks", icon: "list", command: "Browser:ShowAllBookmarks" },
    { id: "import-bookmarks", label: "Import Bookmarks…", icon: "inbox", lima: "import-bookmarks", private: false },
  ],
  history: [
    { id: "reopen-tab", label: "Reopen Closed Tab", icon: "undo", command: "History:UndoCloseTab", key: "key_undoCloseTab" },
    { id: "reopen-window", label: "Reopen Closed Window", icon: "window", command: "History:UndoCloseWindow", key: "key_undoCloseWindow" },
    { id: "clear-history", label: "Clear Recent History…", icon: "trash", command: "Tools:Sanitize", key: "key_sanitize_mac" },
  ],
  help: [
    { id: "lima-help", label: "Lima Help", icon: "help", run: "limaHelp" },
    { id: "welcome-tour", label: "Welcome Tour", icon: "spark", lima: "welcome-tour" },
    { id: "report-issue", label: "Report Issue…", icon: "send", lima: "report-issue" },
    { id: "troubleshooting", label: "Troubleshooting Information", icon: "activity", run: "troubleshooting" },
    { id: "about", label: "About Lima", icon: "lima", run: "about", separatorBefore: true },
  ],
};

/** The help site's Lima Help page. */
export const HELP_URL = "https://lima.liamhosfeld.com/help/";

/** Firefox's Browser Tools that More Tools shows, in order: the menu bar's
 * item when it's there (DevTools adds its items only once it has started),
 * otherwise the DevTools key, which starts it. Others stay in the menu bar. */
export const TOOLS = [
  { id: "task-manager", label: "Task Manager", menu: "menu_taskManager", key: "key_aboutProcesses" },
  { id: "devtools", label: "Web Developer Tools", menu: "menu_devToolbox", key: "key_toggleToolbox" },
  { id: "browser-console", label: "Browser Console", menu: "menu_browserConsole", key: "key_browserConsole" },
  { id: "responsive", label: "Responsive Design Mode", menu: "menu_responsiveUI", key: "key_responsiveDesignMode" },
  { id: "page-source", label: "Page Source", menu: "menu_pageSource", key: "key_viewSource" },
];

/** The old menu's items Lima leaves out, and where each still is. */
export const DROPPED = [
  { item: "Sync and Save Data, Sign In", why: "A Firefox account. Lima syncs with its own encrypted sync, in Settings → Sync." },
  { item: "New Blank Window", why: "Zen's window without synced Spaces; Lima has no Spaces to leave out. ⇧⌘N still opens one." },
  { item: "New Little Window", why: "Replaced by New Mini Lima, Lima's small window." },
  { item: "More Tools → Customize Toolbar", why: "Drag any button to move it. The toolbar's right-click menu still has Customize Toolbar…" },
  { item: "More Tools → Edit PDF, About Translations", why: "Edit a PDF from the PDF viewer's own toolbar; Lima translates on this Mac (Translate Page)." },
  { item: "Help → Get Help, Share Ideas, Report Broken Site, Report Deceptive Site, Switching Devices, Troubleshoot Mode",
    why: "Mozilla's pages. Lima Help and Report Issue take their place; the menu bar's Help menu keeps the rest." },
];

/** Every item id, submenu parts included (for checks). */
export function itemIds() {
  return [...APP_MENU.flatMap(group => group.items.map(item => item.id)), ...Object.values(SUBMENUS).flat().map(item => item.id)];
}

/** Whether `item` shows in a private window. */
export function shownIn(item, { isPrivate = false } = {}) {
  return !(isPrivate && item.private === false);
}

/** "100%" for a zoom of 1, rounded as Firefox rounds it. */
export function zoomLabel(zoom) {
  const value = Number(zoom);
  return `${Math.round((Number.isFinite(value) && value > 0 ? value : 1) * 100)}%`;
}

/** Title Case as Lima's menus write it: small words stay lower case. */
const SMALL = new Set(["a", "an", "and", "as", "at", "for", "in", "of", "on", "or", "the", "to"]);
export function isTitleCase(label) {
  return label.replace(/[….]+$/, "").split(/\s+/).every((word, index) => {
    if (!/^[a-z]/i.test(word)) return true;
    if (index > 0 && SMALL.has(word)) return true;
    return word[0] === word[0].toUpperCase();
  });
}
