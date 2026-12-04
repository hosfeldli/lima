/* The last 20 Lima and browser actions that can be undone, each with its
 * own Undo, so nothing depends on catching a toast in time (Lima Search →
 * "undo", or @undo), and ⌘Z when you're not typing (one stack: ⌘Z undoes
 * the newest entry of this list).
 *
 * What lands here:
 * - every toast with Undo (LimaToast): Clear All, Cleanup, moves, grouping,
 *   snoozes, highlights;
 * - tabs you close, reopened where they were, in their folder, with their
 *   history (SessionStore's closed-tab data);
 * - windows you close (SessionStore's closed-window data);
 * - edits connected apps made to notes and canvases, which Lima Search reads
 *   from the runtime's activity log (not ⌘Z).
 *
 * ⌘Z is Lima's only while nothing you type in has focus: a text field, the
 * address field, Lima Search, the Notebook's editor or any field or editor
 * in a web page keeps its own undo (the page is asked through the
 * LimaPastePlain actor; a page that handles ⌘Z itself never lets it reach
 * the browser). ⌘⇧Z redoes a reopened tab or window by closing it again.
 *
 * Kept in memory for this session only; private windows keep their own. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaOps: "resource://lima/LimaOps.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const LIMIT = 20;
// Tabs a Lima action closes (Clear All, Cleanup, Snooze, Read Later) are
// already in its toast's Undo: a toast arriving this soon after takes them over.
const MERGE_MS = 2000;
// How long a page may take to say whether something you type in is focused.
const ASK_MS = 250;
const entries = [];
const redos = [];
let counter = 0;

const SKIP_URL = /^(about:(blank|newtab|home|privatebrowsing)|$)/;
const isPrivate = win => lazy.PrivateBrowsingUtils.isWindowPrivate(win);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function add(entry) {
  entries.unshift(entry);
  entries.splice(LIMIT);
  return entry.id;
}

function newEntry(fields) {
  return { id: `undo-${++counter}`, at: Date.now(), detail: "", done: false, running: null, dismiss: null, redo: null, kind: "action", ...fields };
}

/** The URL a closed tab's saved state shows. */
const closedURL = data => {
  const state = data?.state ?? data;
  return state?.entries?.[(state.index ?? state.entries?.length ?? 1) - 1]?.url ?? state?.entries?.at?.(-1)?.url ?? "";
};

// MARK: Tabs

/** Reopens tabs closed together, each where it was and in its folder. */
async function reopenTabs(win, saved, at) {
  const reopened = [];
  for (const item of [...saved].reverse()) {
    const closed = lazy.SessionStore.getClosedTabDataForWindow(win);
    const index = closed.findIndex(data => closedURL(data) === item.url && (data.closedAt ?? at) >= at - 5000);
    if (index < 0) continue;
    const tab = lazy.SessionStore.undoCloseTab(win, index);
    if (!tab) continue;
    reopened.push(tab);
    // Back in its folder or group (Zen's folders are tab groups).
    const group = item.groupId ? win.document.getElementById(item.groupId) : null;
    if (group && tab.group !== group) {
      try {
        if (group.isZenFolder && !tab.pinned) win.gBrowser.pinTab(tab);
        group.addTabs([tab]);
      } catch (error) { console.error("[lima] undo: back into its folder", error); }
    } else if (item.pinned && !tab.pinned) {
      win.gBrowser.pinTab(tab);
    }
  }
  if (!reopened.length) throw new Error("Those tabs can't be reopened any more.");
  const last = reopened.at(-1);
  if (last && !last.closing) win.gBrowser.selectedTab = last;
  return reopened;
}

function watchTabs(win) {
  let pending = null;
  const flush = () => {
    const batch = pending;
    pending = null;
    if (!batch?.tabs.length || win.closing || win.closed) return;
    // A Lima action that closed them already offers their Undo.
    if (entries.some(entry => entry.kind === "action" && entry.win === win && entry.at >= batch.at - 100 && entry.at - batch.at < MERGE_MS)) return;
    const { tabs } = batch;
    const title = tabs.length === 1 ? `Closed “${tabs[0].title}”` : `Closed ${plural(tabs.length, "tab")}`;
    let reopened = [];
    const entry = newEntry({ kind: "tabs", win, title, isPrivate: isPrivate(win), at: batch.at,
      undo: async () => {
        reopened = await reopenTabs(win, tabs, batch.at);
        return reopened.length === 1 ? `Reopened ${tabs.at(-1).title}` : `Reopened ${plural(reopened.length, "tab")}`;
      },
      redo: () => {
        for (const tab of reopened) if (tab.isConnected && !tab.closing) win.gBrowser.removeTab(tab, { animate: false });
      } });
    // Closed again by ⌘⇧Z: it's a fresh close, recorded by this same watcher.
    add(entry);
  };
  win.gBrowser.tabContainer.addEventListener("TabClose", event => {
    const tab = event.target;
    if (win.closing || tab.hasAttribute("zen-empty-tab") || tab.hasAttribute("zen-glance-tab")) return;
    const url = lazy.tabURL(tab) ?? tab.linkedBrowser?.currentURI?.spec ?? "";
    if (SKIP_URL.test(url)) return;
    pending ??= { at: Date.now(), tabs: [] };
    pending.tabs.push({ url, title: tab.label || url, groupId: tab.group?.id ?? null, pinned: tab.pinned });
    if (pending.tabs.length === 1) win.setTimeout(flush, 0);
  });
}

// MARK: Windows

function watchWindow(win) {
  win.addEventListener("SSWindowClosing", () => {
    if (isPrivate(win)) return;
    const tabs = [...win.gBrowser.tabs].filter(tab => !tab.hasAttribute("zen-empty-tab")).length;
    if (!tabs) return;
    const at = Date.now();
    add(newEntry({ kind: "window", title: `Closed a window with ${plural(tabs, "tab")}`, isPrivate: false, at,
      undo: async () => {
        const closed = lazy.SessionStore.getClosedWindowData();
        const index = closed.findIndex(data => (data.closedAt ?? at) >= at - 5000);
        if (index < 0) throw new Error("That window can't be reopened any more.");
        lazy.SessionStore.undoCloseWindow(index);
        return "Reopened the window";
      } }));
  }, { once: true });
}

// MARK: ⌘Z

/** Something you type in has focus in Lima's own window (a field, the
 * address field, Lima Search, a contenteditable). */
function chromeEditable(win) {
  const focused = win.document.commandDispatcher?.focusedElement ?? win.document.activeElement;
  if (!focused || focused.localName === "browser") return false;
  if (focused.isContentEditable || focused.localName === "textarea") return true;
  return focused.localName === "input" && !["button", "checkbox", "radio", "range", "color", "file", "submit"].includes(focused.type);
}

/** The page or frame with focus, if any: null when focus is in Lima's chrome. */
function focusedPage(win) {
  const focused = win.document.commandDispatcher?.focusedElement ?? win.document.activeElement;
  if (focused?.localName !== "browser") return null;
  let context = Services.focus.focusedContentBrowsingContext;
  if (!context || context.top !== focused.browsingContext) context = focused.browsingContext;
  return context;
}

/** Does the focused page want ⌘Z for itself? Unknown counts as yes, so a
 * page's undo is never taken. */
async function pageWantsUndo(context) {
  let actor = null;
  try { actor = context?.currentWindowGlobal?.getActor("LimaPastePlain"); } catch {}
  if (!actor) return true;
  const answer = await Promise.race([actor.sendQuery("editable").catch(() => true), new Promise(resolve => context.topChromeWindow?.setTimeout(() => resolve(true), ASK_MS))]);
  return answer !== false;
}

async function shortcut(win, redo) {
  const done = redo ? await LimaUndoHistory.redoLatest(win) : await LimaUndoHistory.undoLatest(win);
  if (!done) return;
  const message = done.message ?? (redo ? "Redone" : `Undone: ${done.title}`);
  lazy.showToast(win, { title: message, actions: done.canRedo ? [["Redo", () => LimaUndoHistory.redoLatest(win).then(again => {
    if (again) lazy.showToast(win, { title: "Redone" });
  })]] : [] });
}

function watchKeys(win) {
  // Override: ⌘Z and ⌘⇧Z undo Lima and browser actions (a closed tab, Clear All, a closed window) when nothing
  // you type in has focus; Firefox's ⌘Z does nothing there. Typing keeps its undo, and ⇧⌘T stays as it is.
  // Firefox's Undo command is disabled without a text field, so its key never fires: Lima listens for the key
  // itself, after the page (a page that handles ⌘Z keeps it) and after Lima's own fields.
  win.addEventListener("keydown", event => {
    if (event.defaultPrevented || !event.metaKey || event.altKey || event.ctrlKey || event.code !== "KeyZ" || event.repeat) return;
    if (chromeEditable(win)) return;
    const redo = event.shiftKey;
    const page = focusedPage(win);
    // In Lima's own chrome the key is Lima's; in a page, Firefox's Undo still goes to the page.
    if (!page) event.preventDefault();
    (async () => {
      if (page && await pageWantsUndo(page)) return;
      const pending = redo ? redos.some(entry => entry.isPrivate === isPrivate(win))
        : entries.some(entry => !entry.done && entry.isPrivate === isPrivate(win));
      if (pending) await shortcut(win, redo);
    })().catch(error => lazy.showToast(win, { title: "Couldn't undo", detail: String(error?.message ?? error), tone: "bad" }));
  }, { mozSystemGroup: true });
}

export const LimaUndoHistory = {
  LIMIT,

  /** Every main window: its tabs and its own closing, and ⌘Z. */
  install(win) {
    if (win.limaUndoHistory) return;
    win.limaUndoHistory = true;
    watchTabs(win);
    watchWindow(win);
    watchKeys(win);
  },

  /** Adds an action with a toast's Undo; returns its id. `undo` runs once.
   * The tabs that action just closed are its own, so their separate entry
   * goes. */
  record({ title, detail = "", undo, isPrivate: privateEntry = false, dismiss = null, win = null }) {
    if (typeof undo !== "function" || !title) return null;
    const now = Date.now();
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index];
      if (entry.kind === "tabs" && !entry.done && (!win || entry.win === win) && now - entry.at < MERGE_MS) entries.splice(index, 1);
    }
    return add(newEntry({ title: String(title), detail: String(detail ?? ""), undo, isPrivate: !!privateEntry, dismiss, win }));
  },

  /** Newest first: { id, title, detail, at, done }. */
  list({ isPrivate: privateList = false } = {}) {
    return entries.filter(entry => entry.isPrivate === !!privateList)
      .map(({ id, title, detail, at, done }) => ({ id, title, detail, at, done }));
  },

  /** Runs an action's Undo once (a second call waits for the first).
   * Resolves to what to say about it, or false if it was already undone. */
  async undo(id) {
    const entry = entries.find(item => item.id === id);
    if (!entry) throw new Error("That action is no longer in the undo history.");
    if (entry.done) return false;
    // The operations journal (Report Issue): the kind of thing undone, never its title.
    if (!entry.running) lazy.LimaOps.note("undo", `undid ${entry.kind === "tabs" ? "closed tabs" : entry.kind === "window" ? "a closed window" : "an action"}`,
      { isPrivate: entry.isPrivate });
    entry.running ??= Promise.resolve().then(() => entry.undo()).then(message => {
      entry.done = true;
      entry.message = typeof message === "string" ? message : null;
      try { entry.dismiss?.(); } catch {}
      if (entry.redo) redos.unshift(entry);
      return entry.message ?? true;
    }).finally(() => { entry.running = null; });
    return entry.running;
  },

  /** ⌘Z: the newest action not yet undone in `win`'s kind of window. */
  async undoLatest(win) {
    const entry = entries.find(item => !item.done && item.isPrivate === isPrivate(win));
    if (!entry) return null;
    await this.undo(entry.id);
    return { title: entry.title, message: entry.message, canRedo: !!entry.redo };
  },

  /** ⌘⇧Z: does again the newest thing ⌘Z undid, where that means something
   * (closing a reopened tab or window); otherwise nothing. */
  async redoLatest(win) {
    const index = redos.findIndex(item => item.isPrivate === isPrivate(win));
    if (index < 0) return null;
    const [entry] = redos.splice(index, 1);
    await entry.redo();
    // The close it redid is recorded again on its own; this one is spent.
    return { title: entry.title, message: entry.kind === "tabs" ? entry.title : "Redone", canRedo: false };
  },

  /** Its toast's own Undo ran. */
  markDone(id) {
    const entry = entries.find(item => item.id === id);
    if (entry) entry.done = true;
  },

  /** For tests. */
  clear() { entries.length = 0; redos.length = 0; },
};
