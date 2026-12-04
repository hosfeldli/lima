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
 *
 * The first three are taken from Zen or Firefox; nothing else is. Shortcuts
 * you changed in about:keyboard are left alone.
 * See docs/architecture/browser-overrides.md. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  CustomKeys: "moz-src:///browser/components/customkeys/CustomKeys.sys.mjs",
  LimaNotebook: "resource://lima/LimaNotebook.sys.mjs",
  LimaCensor: "resource://lima/LimaCensor.sys.mjs",
  LimaHangWatch: "resource://lima/LimaHangWatch.sys.mjs",
  LimaOps: "resource://lima/LimaOps.sys.mjs",
  LimaPastePlain: "resource://lima/LimaPastePlain.sys.mjs",
  LimaSearchPanel: "resource://lima/LimaSearchPanel.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  failed: "resource://lima/LimaSidebar.sys.mjs",
});

/** Zen and Firefox keys that give way to Lima's: id → attributes (null removes). */
export const YIELDED_KEYS = {
  // Override: ⌘K is Lima's commands (Firefox's web-search focus keeps ⌥⌘F).
  key_search: { key: null, modifiers: null },
  // Override: ⌥⌘N is Lima's Quick Note (the brief reserves it; Zen's little window loses only its shortcut).
  "zen-new-little-window": { key: null, modifiers: null },
  // Override: ⌥⌘S is Lima's Save to Notebook (the brief reserves it; Zen's compact-mode sidebar peek loses only its shortcut).
  "zen-compact-mode-show-sidebar": { key: null, modifiers: null },
};

/** Lima's own shortcuts. `command: null` means "whatever ⌘T runs". */
export const LIMA_KEYS = [
  { id: "lima-key-commands", command: "cmd_limaCommands", key: "K", modifiers: "accel" },
  { id: "lima-key-quick-note", command: "cmd_limaQuickNote", key: "N", modifiers: "accel,alt" },
  { id: "lima-key-save-notebook", command: "cmd_limaSaveToNotebook", key: "S", modifiers: "accel,alt" },
  { id: "lima-key-censor", command: "cmd_limaCensor", key: "H", modifiers: "accel,control" },
  { id: "lima-key-paste-plain", command: "cmd_limaPastePlain", key: "V", modifiers: "accel,shift" },
  { id: "lima-key-clipboard", command: "cmd_limaClipboard", key: "V", modifiers: "accel,control" },
  { id: "lima-key-new-tab", command: null, key: " ", modifiers: "accel" },
];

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
      if (isPrivate && !["cmd_limaCommands", "cmd_limaCensor", "cmd_limaPastePlain"].includes(command)) node.setAttribute("disabled", "true");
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
