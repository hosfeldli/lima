/* Containers: a folder whose tabs keep their own cookies, site data, cache
 * and sign-ins, so you can be signed in to one site with two accounts side
 * by side. Each is a Zen folder paired with one of Firefox's contextual
 * identities (a userContextId); Gecko keys cookies, storage, the HTTP cache
 * and HTTP sign-ins by it, and pages a container tab opens (links, sign-in
 * popups, redirects) stay in it.
 *
 *  - Made like a folder (＋, the sidebar's menu, ⌘K): Zen's folder with its
 *    name field, a colour strip in the container's colour and a small mark.
 *  - A tab dragged or moved in is reopened in the container at the same
 *    address (a page can't change containers in place), with Undo. A tab in
 *    a call is never reopened.
 *  - Its menu: New Tab in Container, Rename, Change Icon, Container Color,
 *    Clear Container Data…, Close Tabs, Delete Container… (which asks; its
 *    sign-ins, data and identity go once Undo is no longer offered, or at
 *    the next launch). Links and tabs have Open in Container ▸.
 *  - The folder ↔ container map is a pref (folder ids are kept across
 *    restarts); the tabs' containers are restored by Firefox's session store.
 *
 * Private windows have no containers. Nothing here runs in the background:
 * it reacts to tabs moving and to the menus. */
import { CONTAINER_ICON, containerColor, containerName, DEFAULT_NAME, movesIntoContainer, nextColor, parseContainers, uniqueName } from "resource://lima-ui/containers.sys.mjs";
import { setFolderColor } from "resource://lima/LimaFolderIcons.sys.mjs";
import { callProtection } from "resource://lima/LimaCallProtection.sys.mjs";
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ContextualIdentityService: "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
  LimaContainerRules: "resource://lima/LimaContainerRules.sys.mjs",
  TabStateFlusher: "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs",
  LimaSearchPanel: "resource://lima/LimaSearchPanel.sys.mjs",
  LimaTabCleanup: "resource://lima/LimaBrowsingRewind.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

export const CONTAINERS_PREF = "lima.containers";
/** Deleted containers whose Undo window hasn't closed yet (their ids). */
export const DELETING_PREF = "lima.containers.deleting";
let swept = false;
const MENU_ICON = name => `resource://lima-ui/icons/menu/${name}.svg`;
const system = () => Services.scriptSecurityManager.getSystemPrincipal();
const plural = (count, noun = "tab") => `${count} ${noun}${count === 1 ? "" : "s"}`;
const log = message => Services.console.logStringMessage(`[lima] containers: ${message}`);
/** A failed action says so where it started, as every sidebar action does. */
const failure = win => (label, error) => {
  log(`${label}: ${error}`);
  lazy.showToast(win, { title: "Couldn't complete this action.", detail: `${label}: ${error?.message ?? error}`, tone: "bad" });
};

function saved() {
  return parseContainers(Services.prefs.getStringPref(CONTAINERS_PREF, "{}"));
}
function save(map) {
  Services.prefs.setStringPref(CONTAINERS_PREF, JSON.stringify(map));
}

/** The Firefox identity behind a container id, or null once it's gone. */
function identity(id) {
  if (!id) return null;
  try { return lazy.ContextualIdentityService.getPublicIdentityFromId(id) ?? null; } catch { return null; }
}

const contextOf = tab => Number(tab?.getAttribute?.("usercontextid")) || 0;
const isPrivate = win => lazy.PrivateBrowsingUtils.isWindowPrivate(win);
const windows = () => [...Services.wm.getEnumerator("navigator:browser")].filter(win => !win.closed && win.gBrowser && !isPrivate(win));
/** The folder a tab sits in (through a split view), or null. */
const folderOfTab = tab => {
  const group = tab?.group;
  if (!group) return null;
  return group.isZenFolder ? group : group.parentElement?.closest?.("zen-folder") ?? null;
};
const parentFolder = folder => folder?.parentElement?.closest?.("zen-folder") ?? null;
/** Firefox's saved form data holds text you typed. */
const hasInput = form => !!(form && (Object.keys(form.id ?? {}).length || Object.keys(form.xpath ?? {}).length ||
  form.innerHTML || form.children?.some(child => hasInput(child))));

/** Tabs `reopen` made or put back, which mustn't be reopened again. */
const settled = new WeakSet();
/** Where a tab was before a drag or move: { folderId, pinned, nextId, at }. */
const before = new WeakMap();

export const LimaContainers = {
  /** The container a folder is (or sits inside), or 0. */
  containerOfFolder(folder) {
    const map = saved();
    for (let node = folder; node; node = parentFolder(node)) {
      const id = map[node.id];
      if (id && identity(id)) return id;
    }
    return 0;
  },

  /** Whether this folder is itself a container. */
  isContainer(folder) {
    const id = folder?.id ? saved()[folder.id] : 0;
    return !!id && !!identity(id);
  },

  /** Drops a container from the folder map (a throwaway container that
   * went with its last tab). */
  forget(id) {
    const map = saved();
    for (const [folderId, value] of Object.entries(map)) if (value === id) delete map[folderId];
    save(map);
  },

  /** The container's own folder in `win`, or null. */
  folderFor(win, id) {
    for (const [folderId, value] of Object.entries(saved())) {
      if (value !== id) continue;
      const folder = win.document.getElementById(folderId);
      if (folder?.isZenFolder) return folder;
    }
    return null;
  },

  /** Every container with a folder in `win`, in sidebar order:
   * { id, name, color, folder }. */
  list(win) {
    if (!win?.document || isPrivate(win)) return [];
    const map = saved();
    return [...LimaZen.activeSpace(win)?.querySelectorAll("zen-folder") ?? []].filter(folder => map[folder.id]).flatMap(folder => {
      const found = identity(map[folder.id]);
      return found ? [{ id: found.userContextId, name: String(folder.label ?? found.name), color: containerColor(found.color), folder }] : [];
    });
  },

  /** The name and colour Lima shows for a tab's container, or null. */
  describe(tab) {
    const id = contextOf(tab);
    const found = id && identity(id);
    if (!found) return null;
    return { id, name: found.name, color: containerColor(found.color) };
  },

  /** New Container: a folder (with Zen's name field open) and a fresh
   * identity. `tabs` are reopened into it. Returns the folder. */
  create(win, { label = DEFAULT_NAME, tabs = [], rename = true } = {}) {
    if (isPrivate(win)) throw new Error("Private windows don't have containers.");
    if (!win.gZenFolders) throw new Error("Open a Lima window first.");
    const used = Object.values(saved()).map(id => identity(id)?.color).filter(Boolean);
    const color = nextColor(used);
    const name = uniqueName(label, Object.values(saved()).map(id => identity(id)?.name).filter(Boolean));
    const made = lazy.ContextualIdentityService.create(name, CONTAINER_ICON, color);
    const folder = win.gZenFolders.createFolder([], { label: name, renameFolder: rename });
    save({ ...saved(), [folder.id]: made.userContextId });
    setFolderColor(folder, color);
    this.paintAll(win);
    if (tabs.length) this.moveInto(win, tabs, folder);
    return folder;
  },

  /** Keeps the identity's name with the folder's. */
  renamed(folder) {
    const id = folder?.id ? saved()[folder.id] : 0;
    const found = identity(id);
    if (!found) return;
    const name = containerName(folder.label);
    if (name !== found.name) lazy.ContextualIdentityService.update(id, name, found.icon || CONTAINER_ICON, found.color);
  },

  /** Container Color: the folder's colour and the identity's together. */
  recolor(folder, color) {
    const id = folder?.id ? saved()[folder.id] : 0;
    const found = identity(id);
    if (!found) return;
    color = containerColor(color);
    lazy.ContextualIdentityService.update(id, found.name, found.icon || CONTAINER_ICON, color);
    setFolderColor(folder, color);
    for (const win of windows()) this.paintAll(win);
  },

  /** Marks container folders and container tabs: the colour strip and the
   * container's mark come from these attributes (sidebar-layouts.css). */
  paintAll(win) {
    if (!win?.gBrowser || isPrivate(win)) return;
    const map = saved();
    for (const folder of win.gBrowser.tabContainer.querySelectorAll("zen-folder")) {
      const found = map[folder.id] && identity(map[folder.id]);
      if (!found) {
        folder.removeAttribute("lima-container");
        continue;
      }
      folder.setAttribute("lima-container", String(found.userContextId));
      if (folder.getAttribute("lima-color") !== containerColor(found.color)) setFolderColor(folder, containerColor(found.color));
      const row = folder.querySelector(":scope > .tab-group-label-container");
      row?.setAttribute("tooltiptext", `${folder.label} · container: its own cookies and sign-ins`);
    }
    for (const tab of LimaZen.allTabs(win)) this.paintTab(tab);
  },

  paintTab(tab) {
    const found = this.describe(tab);
    if (found && !tab.hasAttribute("zen-empty-tab")) tab.setAttribute("lima-container-color", found.color);
    else tab.removeAttribute("lima-container-color");
  },

  /**
   * Opens `tabs`' pages in container `id` (0: no container). `copy` keeps
   * the originals (Open in Container); otherwise each is replaced where it
   * stands (a tab moved into a container's folder). Tabs in a call, split
   * views and Lima's own pages stay as they are. Returns { opened, inCall,
   * kept, undo }: `inCall` of the `kept` tabs stayed because of a call.
   */
  reopen(win, tabs, id, { copy = false, folder = null, select = null } = {}) {
    const gBrowser = win.gBrowser;
    const made = [];
    let kept = 0, inCall = 0;
    for (const tab of tabs) {
      if (!tab?.isConnected || tab.closing || tab.hasAttribute("zen-empty-tab") || tab.hasAttribute("zen-glance-tab")) continue;
      const url = lazy.tabURL(tab);
      if (!copy && callProtection(tab)) { kept++; inCall++; continue; }
      if (!movesIntoContainer(url) || (!copy && tab.group?.hasAttribute?.("split-view-group"))) { kept++; continue; }
      const state = (() => { try { return JSON.parse(lazy.SessionStore.getTabState(tab)); } catch { return null; } })();
      const fresh = gBrowser.addTab(url, { triggeringPrincipal: system(), userContextId: id, inBackground: true, skipAnimation: true,
        createLazyBrowser: !copy && !tab.linkedPanel, lazyTabTitle: tab.label });
      settled.add(fresh);
      LimaZen.moveTabToSpace(win, fresh, tab.getAttribute("zen-workspace-id") || LimaZen.activeSpaceId(win));
      // A tab already in the folder is replaced where it stands; otherwise
      // the new one goes to the end of the folder.
      const current = folderOfTab(tab);
      const inPlace = !copy && (!folder || (current && (current === folder || folder.contains(current))));
      const home = inPlace ? current : folder;
      if (home?.isZenFolder) {
        home.collapsed = false;
        home.addTabs([fresh]);
      } else if (inPlace && tab.pinned) gBrowser.pinTab(fresh);
      if (inPlace) {
        try { gBrowser.moveTabBefore(fresh, tab); } catch {}
      } else if (!home) {
        try { gBrowser.moveTabAfter(fresh, tab); } catch {}
      }
      made.push({ fresh, source: copy ? null : tab, original: copy ? null : { url, label: tab.label, state, userContextId: contextOf(tab), selected: tab.selected,
        place: before.get(tab) ?? { folderId: null, pinned: false, nextId: null } } });
    }
    const chosen = select ?? (copy ? made.length === 1 : true);
    for (const { fresh, original } of made) if ((original?.selected || (copy && chosen)) && fresh.isConnected) gBrowser.selectedTab = fresh;
    const sources = made.map(item => item.source).filter(tab => tab?.isConnected && !tab.closing);
    if (sources.length) gBrowser.removeTabs(sources, { animate: false });
    for (const { fresh } of made) this.paintTab(fresh);
    return { opened: made.length, inCall, kept, undo: () => this.undoReopen(win, made) };
  },

  /** Undo for reopen: the copies close and the originals come back, with
   * their history and container, where they were. */
  undoReopen(win, made) {
    const gBrowser = win.gBrowser;
    let selected = null;
    for (const { fresh, original } of made.toReversed()) {
      const wasSelected = fresh.selected;
      if (fresh.isConnected && !fresh.closing) gBrowser.removeTab(fresh, { animate: false });
      if (!original) continue;
      const back = gBrowser.addTab(original.url, { triggeringPrincipal: system(), userContextId: original.userContextId, inBackground: true,
        skipAnimation: true, createLazyBrowser: true, lazyTabTitle: original.label });
      settled.add(back);
      if (original.state?.entries?.length) {
        try { lazy.SessionStore.setTabState(back, { ...original.state, userContextId: original.userContextId, groupId: undefined, hidden: false }); } catch {}
      }
      const { folderId, pinned, nextId } = original.place;
      const home = folderId && win.document.getElementById(folderId);
      if (home?.isZenFolder) home.addTabs([back]);
      else if (pinned) gBrowser.pinTab(back);
      const next = nextId && win.document.getElementById(nextId);
      if (next?.localName === "tab" && next !== back && next.pinned === back.pinned && folderOfTab(next) === folderOfTab(back)) {
        try { gBrowser.moveTabBefore(back, next); } catch {}
      }
      if (wasSelected || original.selected) selected = back;
      this.paintTab(back);
    }
    if (selected) gBrowser.selectedTab = selected;
  },

  /** Tabs moved into a container's folder (or chosen in a menu): reopened
   * in it, said in one toast with Undo. */
  async moveInto(win, tabs, folder, { force = false } = {}) {
    const id = this.containerOfFolder(folder);
    const found = identity(id);
    if (!found) return null;
    let moving = tabs.filter(tab => contextOf(tab) !== id);
    if (!moving.length) return null;
    // A page with text you typed would lose it: ask, or open a copy instead.
    const typed = force ? [] : await this.withInput(moving);
    if (typed.length) {
      moving = moving.filter(tab => !typed.includes(tab));
      this.askAboutInput(win, typed, folder);
      if (!moving.length) return { opened: 0, kept: typed.length, asked: typed.length };
    }
    const { opened, inCall, kept, undo } = this.reopen(win, moving, id, { folder });
    const name = String(folder.label || found.name);
    // Why some stayed as they were: a call, or a page that isn't a website.
    const why = inCall ? (inCall === 1 ? "A tab in a call isn't reopened" : `${inCall} tabs in a call aren't reopened`)
      : kept ? "Only websites move into a container" : "";
    if (opened) {
      lazy.showToast(win, { title: opened === 1 ? `Reopened in ${name}` : `${plural(opened)} reopened in ${name}`,
        detail: why ? `Same address, with ${name}'s sign-ins · ${why}` : `Same address, with ${name}'s cookies and sign-ins`, undo });
    } else if (inCall) {
      lazy.showToast(win, { title: "Kept in its own container", detail: why });
    }
    return { opened, kept };
  },

  /** Tabs among `tabs` holding text you typed (Firefox's saved form data,
   * flushed first so it's current). */
  async withInput(tabs) {
    const out = [];
    for (const tab of tabs) {
      if (!tab.linkedPanel || !/^https?:/.test(lazy.tabURL(tab) ?? "")) continue;
      try { await Promise.race([lazy.TabStateFlusher.flush(tab.linkedBrowser), new Promise(resolve => lazy.setTimeout(resolve, 500))]); } catch {}
      let state = null;
      try { state = JSON.parse(lazy.SessionStore.getTabState(tab)); } catch {}
      if (hasInput(state?.formdata)) out.push(tab);
    }
    return out;
  },

  /** Moving a page with typed text in: it goes back where it was until you
   * choose Open a Copy (the original keeps your text) or Move Anyway. */
  askAboutInput(win, tabs, folder) {
    const id = this.containerOfFolder(folder);
    const name = String(folder.label || identity(id)?.name || "the container");
    for (const tab of tabs) this.putBack(win, tab);
    const one = tabs.length === 1;
    const toast = lazy.showToast(win, { title: one ? "This page has text you typed" : `${plural(tabs.length)} have text you typed`,
      detail: `Moving to ${name} reopens ${one ? "it" : "them"}, and the text would be lost`, tone: "ask",
      actions: [["Open a Copy", () => {
        const live = tabs.filter(tab => tab.isConnected && !tab.closing);
        this.reopen(win, live, id, { copy: true, folder, select: live.length === 1 });
        lazy.showToast(win, { title: one ? `Opened a copy in ${name}` : `${plural(live.length)} copied to ${name}`, detail: "The original keeps your text" });
      }], ["Move Anyway", () => this.moveInto(win, tabs.filter(tab => tab.isConnected && !tab.closing), folder, { force: true })],
      ["Cancel", () => {}]], onError: failure(win) });
    toast?.querySelector(".lima-toast-actions button")?.classList.add("lima-toast-primary");
    return toast;
  },

  /** A tab dragged into a container's folder goes back where it was. */
  putBack(win, tab) {
    const { folderId = null, pinned = false, nextId = null } = before.get(tab) ?? {};
    settled.add(tab);
    try {
      const home = folderId && win.document.getElementById(folderId);
      if (home?.isZenFolder && !this.containerOfFolder(home)) home.addTabs([tab]);
      else {
        win.gBrowser.ungroupTab?.(tab);
        if (pinned && !tab.pinned) win.gBrowser.pinTab(tab);
      }
      const next = nextId && win.document.getElementById(nextId);
      if (next?.localName === "tab" && next !== tab && folderOfTab(next) === folderOfTab(tab)) win.gBrowser.moveTabBefore(tab, next);
    } catch (error) { log(`put back: ${error}`); }
    win.setTimeout(() => settled.delete(tab), 1000);
  },

  /** Open in Container ▸ for a link or tab: a new tab in the container's
   * folder (or a plain tab for no container). */
  openURL(win, url, id, { background = false } = {}) {
    if (!movesIntoContainer(url)) throw new Error("Only web pages open in a container.");
    const folder = id ? this.folderFor(win, id) : null;
    const tab = win.gBrowser.addTab(url, { triggeringPrincipal: system(), userContextId: id, inBackground: true, skipAnimation: true });
    settled.add(tab);
    LimaZen.moveTabToSpace(win, tab, LimaZen.activeSpaceId(win));
    if (folder) {
      folder.collapsed = false;
      folder.addTabs([tab]);
    } else {
      try { win.gBrowser.moveTabAfter(tab, win.gBrowser.selectedTab); } catch {}
    }
    if (!background) win.gBrowser.selectedTab = tab;
    this.paintTab(tab);
    return tab;
  },

  /** New Tab in Container: a blank tab in its folder, with Lima Search
   * opening what you choose in it. */
  newTab(win, folder) {
    const id = this.containerOfFolder(folder);
    const tab = win.gBrowser.addTab("about:blank", { triggeringPrincipal: system(), userContextId: id, skipAnimation: true });
    settled.add(tab);
    folder.collapsed = false;
    folder.addTabs([tab]);
    win.gBrowser.selectedTab = tab;
    this.paintTab(tab);
    lazy.LimaSearchPanel.open(win, "", { mode: "here" });
    return tab;
  },

  /** Clears everything sites stored in the container: cookies, site data,
   * caches and HTTP sign-ins. Resolves once Gecko has. */
  clearData(id) {
    if (!id) throw new Error("That isn't a container.");
    return new Promise(resolve => {
      let finished = false;
      const end = () => { if (!finished) { finished = true; resolve(); } };
      try {
        Services.clearData.deleteDataFromOriginAttributesPattern({ userContextId: id }, { onDataDeleted: end });
      } catch {
        Services.clearData.deleteDataFromOriginAttributesPattern({ userContextId: id });
        end();
      }
      // In case a cleaner never calls back: Gecko has started them all by now.
      lazy.setTimeout(end, 5000);
    });
  },

  /** Clear Container Data…: asks, then clears. */
  async confirmClear(win, folder) {
    const id = this.containerOfFolder(folder);
    const name = String(folder.label);
    const toast = lazy.showToast(win, { title: `Clear ${name}'s data?`, detail: "Its cookies, site data and cache go, so you're signed out of its sites",
      tone: "ask", actions: [["Clear Data", async () => {
        await this.clearData(id);
        lazy.showToast(win, { title: `${name}'s data cleared`, detail: "Cookies, site data and cache" });
      }], ["Cancel", () => {}]], onError: failure(win) });
    toast?.querySelector(".lima-toast-actions button")?.classList.add("lima-toast-primary");
  },

  /** Delete Container…: asks once. Its tabs close and the folder goes at
   * once; its cookies, sign-ins and site data go, with the identity, when
   * Undo is no longer offered (see remove). */
  async confirmDelete(win, folder) {
    const name = String(folder.label);
    const count = [...folder.tabs ?? []].filter(tab => !tab.hasAttribute("zen-empty-tab")).length;
    const toast = lazy.showToast(win, { title: `Delete ${name}?`,
      detail: `${count ? `${plural(count)} close, and its` : "Its"} cookies, sign-ins and site data go too`, tone: "ask",
      actions: [["Delete Container", () => this.remove(win, folder)], ["Cancel", () => {}]], onError: failure(win) });
    toast?.querySelector(".lima-toast-actions button")?.classList.add("lima-toast-primary");
    return toast;
  },

  /** Containers deleted but still undoable, saved so a quit or crash inside
   * the Undo window still clears them at the next launch. */
  pendingDeletes() {
    try { return [...new Set(JSON.parse(Services.prefs.getStringPref(DELETING_PREF, "[]")))].filter(id => Number.isInteger(id) && id > 0); } catch { return []; }
  },
  setPending(id, on) {
    const ids = new Set(this.pendingDeletes());
    if (on) ids.add(id); else ids.delete(id);
    if (ids.size) Services.prefs.setStringPref(DELETING_PREF, JSON.stringify([...ids]));
    else Services.prefs.clearUserPref(DELETING_PREF);
  },

  /** The end of a deleted container: its data cleared and its identity
   * removed, unless Undo brought it back. A tab still open in it (one in a
   * call stays) keeps running until you close it, without its sign-ins. */
  async finalize(id) {
    if (Object.values(saved()).includes(id)) { this.setPending(id, false); return; }
    for (const win of windows()) {
      const left = LimaZen.allTabs(win).filter(tab => contextOf(tab) === id && !tab.closing && !callProtection(tab));
      if (left.length) win.gBrowser.removeTabs(left, { animate: false });
    }
    await this.clearData(id);
    try { lazy.ContextualIdentityService.remove(id); } catch (error) { log(`remove ${id}: ${error}`); }
    this.setPending(id, false);
  },

  async remove(win, folder) {
    const map = saved();
    const id = map[folder.id];
    const name = String(folder.label);
    const folderId = folder.id;
    if (!id) throw new Error("That isn't a container.");
    // You leave its tabs as you would a closing tab's, for one outside it.
    const gBrowser = win.gBrowser;
    if (folder.contains(gBrowser.selectedTab)) {
      const outside = gBrowser.visibleTabs.find(tab => !folder.contains(tab) && !tab.hasAttribute("zen-empty-tab") && !tab.closing);
      gBrowser.selectedTab = outside ?? gBrowser.addTab("about:blank", { triggeringPrincipal: system() });
    }
    // Its tabs close as an ordinary folder's do, with Undo.
    delete map[folderId];
    save(map);
    folder.removeAttribute("lima-container");
    const restore = () => {
      save({ ...saved(), [folderId]: id });
      for (const other of windows()) this.paintAll(other);
    };
    let done;
    try {
      done = await lazy.LimaTabCleanup.closeFolder(win, folder);
    } catch (error) {
      restore();
      throw error;
    }
    // A tab in a call or with unsaved input stays, and so does its container.
    if (folder.isConnected) {
      restore();
      lazy.showToast(win, { title: `${name} kept`, detail: `${plural(done.kept)} in use stayed open · ${done.closed ? `${plural(done.closed)} closed` : "close it first"}`,
        undo: done.id && done.closed ? () => lazy.LimaTabCleanup.undo(win, done.id) : null });
      return done;
    }
    for (const other of windows()) this.paintAll(other);
    // Undo works while the toast is up; when it goes (or this window
    // closes), the data and identity go too. Saved first, for a quit.
    this.setPending(id, true);
    let state = "waiting";
    const end = () => {
      if (state !== "waiting") return;
      state = "gone";
      this.finalize(id).catch(error => log(`finalize ${id}: ${error}`));
    };
    const toast = lazy.showToast(win, { title: `${name} deleted`,
      detail: [done.closed && plural(done.closed), "its sign-ins and data go when this closes"].filter(Boolean).join(" · "),
      undo: async () => {
        if (state === "gone") throw new Error(`${name}'s sign-ins and data are already gone.`);
        state = "undone";
        this.setPending(id, false);
        if (done.id) await lazy.LimaTabCleanup.undo(win, done.id);
        save({ ...saved(), [folderId]: id });
        for (const other of windows()) this.paintAll(other);
      }, onError: failure(win) });
    // Undo's click closes the toast first, so the end waits a turn for it.
    if (toast) toast.limaClosed = () => win.setTimeout(end, 0);
    else end();
    // Closing this window ends Undo too; quitting leaves it to the next launch.
    win.addEventListener("unload", () => { if (windows().some(other => other !== win)) end(); }, { once: true });
    return done;
  },

  /** Fills an Open in Container ▸ list: each container, No Container, and
   * New Container…. `current` is ticked; `choose(id)` acts. */
  fillMenu(win, list, { current = -1, choose, allowNone = true }) {
    const doc = win.document;
    list.replaceChildren();
    const item = (label, id, color = null) => {
      const node = doc.createXULElement("menuitem");
      node.setAttribute("label", id === current ? `${label} (current)` : label);
      node.classList.add("menuitem-iconic", "lima-menuitem", "lima-container-item");
      node.setAttribute("image", MENU_ICON(id ? "container" : "tab"));
      if (color) node.setAttribute("lima-container-color", color);
      node.disabled = id === current;
      // Firefox's link list opens the link itself on any command inside it.
      node.addEventListener("command", event => { event.stopPropagation(); choose(id); });
      return node;
    };
    for (const { id, name, color } of this.list(win)) list.append(item(name, id, color));
    if (allowNone && current !== 0) list.append(item("No Container", 0));
    if (list.children.length) list.append(doc.createXULElement("menuseparator"));
    const make = doc.createXULElement("menuitem");
    make.setAttribute("label", "New Container…");
    make.setAttribute("image", MENU_ICON("plus"));
    make.classList.add("menuitem-iconic", "lima-menuitem");
    make.addEventListener("command", event => {
      event.stopPropagation();
      const folder = this.create(win);
      choose(this.containerOfFolder(folder));
    });
    list.append(make);
  },

  /** After Open in Container: "Always for github.com" makes a site rule. */
  offerRule(win, url, id) {
    let host = "";
    try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { return null; }
    const name = identity(id)?.name ?? "the container";
    if (!host || lazy.LimaContainerRules.ruleFor(url)) return null;
    return lazy.showToast(win, { title: `Opened in ${name}`, detail: `Open ${host} in ${name} every time?`,
      actions: [[`Always for ${host}`, () => {
        lazy.LimaContainerRules.addRule(host, id, "site");
        lazy.showToast(win, { title: `${host} opens in ${name}`, detail: "Change it in the site panel or Settings → Browsing" });
      }]], onError: failure(win) });
  },

  /** Open in Container ▸ on tabs (LimaSidebar places it beside Move to
   * Folder) and in place of Firefox's container list on links. Both show
   * only once you have a container. */
  installMenus(win) {
    const doc = win.document;
    const submenu = (id, label) => {
      const menu = doc.createXULElement("menu");
      menu.id = id;
      menu.setAttribute("label", label);
      menu.setAttribute("image", MENU_ICON("container"));
      menu.classList.add("menu-iconic", "lima-menuitem");
      const list = doc.createXULElement("menupopup");
      menu.append(list);
      return [menu, list];
    };
    const tabMenu = doc.getElementById("tabContextMenu");
    if (tabMenu && !doc.getElementById("lima-tabctx-container")) {
      const [menu, list] = submenu("lima-tabctx-container", "Open in Container");
      const contextTabs = () => {
        const target = win.TabContextMenu?.contextTab;
        return target?.multiselected ? win.gBrowser.selectedTabs : [target].filter(Boolean);
      };
      tabMenu.append(menu);
      tabMenu.addEventListener("popupshowing", event => {
        if (event.target !== tabMenu) return;
        const tabs = contextTabs();
        menu.hidden = !this.list(win).length || !tabs.length || !tabs.some(tab => /^https?:/.test(lazy.tabURL(tab)));
      });
      list.addEventListener("popupshowing", event => {
        if (event.target !== list) return;
        const tabs = contextTabs().filter(tab => /^https?:/.test(lazy.tabURL(tab)));
        const shared = new Set(tabs.map(contextOf));
        this.fillMenu(win, list, { current: shared.size === 1 ? [...shared][0] : -1,
          choose: id => {
            const known = new Set(win.gBrowser.tabs);
            const { opened } = this.reopen(win, tabs, id, { copy: true, folder: id ? this.folderFor(win, id) : null, select: tabs.length === 1 });
            const name = id ? identity(id)?.name ?? "the container" : "no container";
            for (const tab of win.gBrowser.tabs.filter(item => !known.has(item))) if (id) lazy.LimaContainerRules.taught(win, tab, id);
            if (opened > 1) lazy.showToast(win, { title: `${plural(opened)} opened in ${name}` });
            else if (opened === 1 && id) this.offerRule(win, lazy.tabURL(tabs[0]), id);
          } });
      });
    }
    const content = doc.getElementById("contentAreaContextMenu");
    const linkMenu = doc.getElementById("context-openlinkinusercontext-menu");
    if (content && linkMenu && !linkMenu.limaContainers) {
      linkMenu.limaContainers = true;
      linkMenu.setAttribute("label", "Open Link in Container");
      linkMenu.removeAttribute("data-l10n-id");
      const list = linkMenu.menupopup ?? linkMenu.querySelector("menupopup");
      let link = null;
      // After Firefox's own handler, which shows the item for links.
      content.addEventListener("popupshowing", event => {
        if (event.target !== content) return;
        link = win.gContextMenu?.linkURL ?? null;
        if (!linkMenu.hidden || link) linkMenu.hidden = !link || !/^https?:/.test(link) || !this.list(win).length;
      });
      // Firefox fills the list from a listener on the page menu; this one
      // runs after it and replaces it with Lima's containers.
      content.addEventListener("popupshowing", event => {
        if (!list || event.target !== list) return;
        const from = contextOf(win.gContextMenu?.browser ? win.gBrowser.getTabForBrowser(win.gContextMenu.browser) : null);
        this.fillMenu(win, list, { current: -1, allowNone: from !== 0,
          choose: id => {
            if (!link) return;
            const tab = this.openURL(win, link, id, { background: Services.prefs.getBoolPref("browser.tabs.loadInBackground", true) });
            if (id) { lazy.LimaContainerRules.taught(win, tab, id); this.offerRule(win, link, id); }
          } });
      });
    }
  },

  install(win) {
    if (win.limaContainers || isPrivate(win) || !win.gBrowser) return;
    win.limaContainers = true;
    try { this.installMenus(win); } catch (error) { log(`menus: ${error}`); }
    try { lazy.LimaContainerRules.install(win); } catch (error) { log(`rules: ${error}`); }
    const tabs = win.gBrowser.tabContainer;
    let ready = false;
    Promise.all([LimaZen.ready(win), lazy.SessionStore.promiseAllWindowsRestored]).then(() => {
      // Containers deleted just before Lima last quit: their Undo has ended.
      if (!swept) {
        swept = true;
        for (const id of this.pendingDeletes()) this.finalize(id).catch(error => log(`finalize ${id}: ${error}`));
      }
      this.paintAll(win);
      // Restored tabs settle into their folders first.
      win.setTimeout(() => { ready = true; this.paintAll(win); }, 1000);
    }).catch(error => log(error));

    // Where tabs were before a drag, for Undo.
    const remember = tab => before.set(tab, { folderId: folderOfTab(tab)?.id ?? null, pinned: tab.pinned,
      nextId: tab.nextElementSibling?.localName === "tab" ? tab.nextElementSibling.id : null, at: Date.now() });
    tabs.addEventListener("dragstart", event => {
      const tab = event.target?.closest?.(".tabbrowser-tab");
      if (!tab) return;
      for (const each of tab.multiselected ? win.gBrowser.selectedTabs : [tab]) remember(each);
    }, true);
    tabs.addEventListener("TabUngrouped", event => {
      const tab = event.detail;
      if (tab?.localName === "tab" && !(before.get(tab)?.at > Date.now() - 2000)) {
        before.set(tab, { folderId: event.target?.isZenFolder ? event.target.id : null, pinned: true, nextId: null, at: Date.now() });
      }
    });

    // A tab moved into a container's folder runs in that container.
    let queued = new Map();
    tabs.addEventListener("TabGrouped", event => {
      const tab = event.detail;
      if (!ready || tab?.localName !== "tab" || settled.has(tab) || tab.hasAttribute("zen-empty-tab") || tab.hasAttribute("zen-glance-tab")) return;
      const folder = folderOfTab(tab);
      const id = folder && this.containerOfFolder(folder);
      if (!id || contextOf(tab) === id) return;
      if (!before.has(tab) || before.get(tab).at < Date.now() - 5000) before.set(tab, { folderId: null, pinned: false, nextId: null, at: Date.now() });
      const key = folder.id;
      if (!queued.size) {
        win.setTimeout(() => {
          const batches = queued;
          queued = new Map();
          for (const [, { folder: into, list }] of batches) {
            this.moveInto(win, list.filter(item => item.isConnected), into).catch(error => log(error));
          }
        }, 50);
      }
      const entry = queued.get(key) ?? { folder, list: [] };
      entry.list.push(tab);
      queued.set(key, entry);
    });
    tabs.addEventListener("TabOpen", event => this.paintTab(event.target));
    tabs.addEventListener("TabGroupCreate", () => win.setTimeout(() => this.paintAll(win), 0));
    tabs.addEventListener("SSTabRestoring", event => this.paintTab(event.target));
    win.document.addEventListener("ZenFolderRenamed", event => {
      if (!event.target?.isZenFolder) return;
      this.renamed(event.target);
      this.paintAll(win);
    });
    const observer = () => this.paintAll(win);
    for (const topic of ["contextual-identity-updated", "contextual-identity-deleted"]) Services.obs.addObserver(observer, topic);
    win.addEventListener("unload", () => {
      for (const topic of ["contextual-identity-updated", "contextual-identity-deleted"]) Services.obs.removeObserver(observer, topic);
    }, { once: true });
  },
};
