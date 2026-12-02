/* Presentation and keyboard actions for Zen's native tab and folder rows. */
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";
import { tabURL } from "resource://lima/LimaTabs.sys.mjs";
import { failed } from "resource://lima/LimaSidebar.sys.mjs";
import { LimaBridge } from "resource://lima/LimaBridge.sys.mjs";
import { callProtection } from "resource://lima/LimaCallProtection.sys.mjs";

const STATE_KEY = "lima-folder-disclosure";
const rowSelector = ".tab-group-label-container, .tabbrowser-tab";
const labelOf = folder => folder?.querySelector(":scope > .tab-group-label-container");
const folderKey = folder => folder.id ? `folder:${folder.id}` : null;

/** A tab row's two buttons: the line unloads the page (the tab stays where
 * it is, ready to reload when you click it) and the × deletes the tab, or
 * a saved (pinned) tab, for good. Zen's line instead reset a saved tab to
 * its first address and tucked it away, which read as closing it. */
export async function unloadTabs(win, tabs) {
  const gBrowser = win.gBrowser;
  tabs = tabs.filter(tab => !tab.closing && !tab.hasAttribute("pending") && !callProtection(tab));
  if (!tabs.length) return false;
  // The page you're on can't unload while you're on it, so Lima moves you
  // to the tab you'd land on after closing it, as the line always has.
  if (tabs.includes(gBrowser.selectedTab)) {
    const next = gBrowser._findTabToBlurTo(gBrowser.selectedTab, tabs);
    if (next) gBrowser.selectedTab = next;
  }
  if (typeof gBrowser.explicitUnloadTabs === "function") return gBrowser.explicitUnloadTabs(tabs);
  for (const tab of tabs) gBrowser.discardBrowser(tab, true);
  return true;
}

function installTabButtons(win) {
  const gBrowser = win.gBrowser;
  const root = gBrowser.tabContainer;
  root.addEventListener("click", event => {
    const line = event.target.closest?.(".tab-reset-button");
    // ⌘-click keeps Zen's "reset to its saved address".
    if (!line || event.button !== 0 || event.getModifierState("Accel")) return;
    const tab = line.closest(".tabbrowser-tab");
    if (!tab) return;
    event.stopPropagation();
    event.preventDefault();
    root._blockDblClick = true;
    unloadTabs(win, tab.multiselected ? gBrowser.selectedTabs : [tab]).catch(error => failed(win, "Couldn’t unload the tab", error));
  }, true);
}

/** A note's tab and its title are one name. Renaming the tab (F2, double-
 * click, or an agent's short name) retitles the note; retitling the note
 * renames its tabs, loaded or not, in every window. The tab then follows the
 * page's title again instead of keeping a custom label. */
const noteIdOf = tab => /^about:lima\?note=([^&#]+)/.exec(tabURL(tab) ?? "")?.[1];
function noteTitleFallback(note) {
  return note?.title || (note?.kind === "canvas" ? "Untitled Canvas" : "Untitled");
}
export function syncNoteTitles(win) {
  const gBrowser = win.gBrowser;
  const root = gBrowser.tabContainer;
  const sending = new Map(); // note ID → the title being saved from a tab rename
  const follow = (tab, title) => {
    delete tab.zenStaticLabel;
    if (title && tab.label !== title) {
      try { gBrowser._setTabLabel(tab, title); } catch { tab.label = title; }
    }
  };
  root.addEventListener("TabAttrModified", event => {
    const tab = event.target;
    const label = typeof tab.zenStaticLabel === "string" ? tab.zenStaticLabel.trim() : "";
    const id = label && noteIdOf(tab);
    if (!id) return;
    const noteID = decodeURIComponent(id);
    if (sending.get(noteID) === label) return;
    sending.set(noteID, label);
    LimaBridge.request("notes.apply", { id: noteID, edits: [{ setTitle: { _0: label } }], author: "user" })
      .then(note => {
        // notes.changed renames every tab; this one follows the page now.
        follow(tab, noteTitleFallback(note));
      })
      .catch(error => failed(win, "Couldn’t rename the note", error))
      .finally(() => { if (sending.get(noteID) === label) sending.delete(noteID); });
  });
  const off = LimaBridge.onEvent(message => {
    if (message.event !== "notes.changed" || !message.data?.id) return;
    const title = noteTitleFallback(message.data);
    for (const tab of gBrowser.tabs) {
      const id = noteIdOf(tab);
      if (!id || decodeURIComponent(id) !== message.data.id) continue;
      if (typeof tab.zenStaticLabel === "string" && tab.zenStaticLabel !== title && sending.has(message.data.id)) continue;
      follow(tab, title);
    }
  });
  win.addEventListener("unload", () => off?.(), { once: true });
}

/** Zen marks a saved tab "/" once it leaves the address it was saved with.
 * A tab saved before its page loaded (as Lima's new workspace tabs are) has
 * no address, so it was always marked, with nothing to go back to. Its first
 * real page becomes that address; tabs that have one are left alone. */
function keepSavedAddress(win, tab, url) {
  const state = tab._zenPinnedInitialState;
  if (!tab.pinned || !state?.entry || (state.entry.url && state.entry.url !== "about:blank")) return;
  url ??= tabURL(tab);
  if (!/^(?:https?:|about:lima\?)/.test(url ?? "")) return;
  tab._zenPinnedInitialState = { ...state, entry: { ...state.entry, url, title: tab.label } };
  win.gZenPinnedTabManager?.resetPinChangedUrl?.(tab);
}

export function installSidebarRows(win, { privateWindow = false } = {}) {
  const root = win.gBrowser.tabContainer;
  installTabButtons(win);
  if (!privateWindow) syncNoteTitles(win);
  const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");
  const markResource = (tab, url = tabURL(tab)) => {
    if (!tab?.matches?.(".tabbrowser-tab")) return;
    const type = /^about:lima\?(note|chat)=/.exec(url)?.[1];
    if (type) tab.setAttribute("lima-resource", type);
    else tab.removeAttribute("lima-resource");
  };
  const progress = {
    onLocationChange(browser, webProgress, _request, uri) {
      if (webProgress.isTopLevel) {
        const tab = win.gBrowser.getTabForBrowser(browser);
        if (tab) {
          markResource(tab, uri.spec === "about:blank" && tab.hasAttribute("pending") ? tabURL(tab) : uri.spec);
          keepSavedAddress(win, tab, uri.spec);
        }
      }
    },
  };
  win.gBrowser.addTabsProgressListener(progress);
  for (const type of ["SSTabRestoring", "SSTabRestored"]) root.addEventListener(type, event => markResource(event.target));
  for (const tab of win.gBrowser.tabs) markResource(tab);
  // Zen notes the address a moment after saving a tab, sometimes after its
  // page has loaded; the title or icon that follows is the next chance.
  for (const type of ["TabAttrModified", "SSTabRestored"]) root.addEventListener(type, event => keepSavedAddress(win, event.target));
  const keepAll = () => { for (const tab of LimaZen.allTabs(win)) keepSavedAddress(win, tab); };
  win.addEventListener("AfterWorkspacesSessionRestore", keepAll);
  SessionStore.promiseInitialized.then(() => { if (!win.closed) win.setTimeout(keepAll, 2000); });
  const restored = new WeakSet();
  let ready = false;
  let saved = {};
  let frame = 0;
  const refresh = () => {
    frame = 0;
    for (const folder of root.querySelectorAll("zen-folder")) {
      const row = labelOf(folder);
      if (!row) continue;
      if (!row.hasAttribute("tabindex")) row.setAttribute("tabindex", "0");
      row.setAttribute("aria-keyshortcuts", "F2 Enter Shift+F10");
      const key = folderKey(folder);
      if (ready && key && !restored.has(folder)) {
        restored.add(folder);
        if (Object.hasOwn(saved, key) && folder.collapsed !== saved[key]) folder.collapsed = saved[key];
      }
    }
  };
  const schedule = () => { if (!frame) frame = win.requestAnimationFrame(refresh); };
  const observer = new win.MutationObserver(records => {
    if (records.some(record => [...record.addedNodes].some(node =>
      node.nodeType === 1 && (node.isZenFolder || node.matches?.(".tab-group-label-container") || node.querySelector?.("zen-folder"))))) schedule();
  });
  observer.observe(root, { childList: true, subtree: true });
  SessionStore.promiseInitialized.then(() => {
    if (win.closed || privateWindow) return;
    try { saved = JSON.parse(SessionStore.getCustomWindowValue(win, STATE_KEY) || "{}"); } catch {}
    ready = true;
    schedule();
  });
  for (const type of ["TabGroupCollapse", "TabGroupExpand"]) {
    root.addEventListener(type, ({ target }) => {
      const key = target.isZenFolder && folderKey(target);
      if (!ready || !key || !restored.has(target)) return;
      saved[key] = target.collapsed;
      SessionStore.setCustomWindowValue(win, STATE_KEY, JSON.stringify(saved));
    });
  }

  root.addEventListener("keydown", event => {
    const row = event.target.closest?.(rowSelector);
    if (!row || event.target.matches?.("input, button, textarea")) return;
    const folder = row.matches(".tab-group-label-container") ? row.parentElement : null;
    let action;
    if (folder && event.key === "F2") action = () => folder.rename();
    else if (folder && ["Enter", " "].includes(event.key)) action = () => { folder.collapsed = !folder.collapsed; };
    else if (event.key === "F10" && event.shiftKey) action = () => {
      const menu = folder ? win.document.getElementById("zenFolderActions")
        : win.document.getElementById("tabContextMenu");
      menu?.openPopup(row, "after_start", 0, 0, true, false, event);
    };
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    Promise.resolve().then(action).catch(error => failed(win, "Sidebar action", error));
  }, true);

  win.addEventListener("unload", () => {
    observer.disconnect();
    win.gBrowser.removeTabsProgressListener(progress);
    if (frame) win.cancelAnimationFrame(frame);
  }, { once: true });
  schedule();
}
