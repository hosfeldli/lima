/* @-mentions in notes: the tabs and folders a note can mention, what each
 * is like now (its title, whether it's open and loaded, how many tabs a
 * folder holds), and opening one. Notes keep a mention as
 * `[@Title](lima-tab:ID)` or `lima-folder:ID` (note-nodes.sys.mjs), so the
 * id has to outlive a restart: a tab keeps the id it was mentioned by in its
 * session data. A tab's id is the one apps see in `tabs_list`, so an app
 * that mentions a tab writes the same thing a person does.
 *
 * Only regular windows: a private window's tabs are never offered, never
 * described and never opened from a note. Titles and addresses only. */

import { tabId } from "resource://lima/LimaSidebarPlaces.sys.mjs";
import { mainWindow, tabURL } from "resource://lima/LimaTabs.sys.mjs";
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
});

const KEY = "limaMentionId";

function regularWindows() {
  const out = [];
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (!win.closed && win.gBrowser && !lazy.PrivateBrowsingUtils.isWindowPrivate(win) && !win.document.documentElement.hasAttribute("lima-mini")) out.push(win);
  }
  const main = mainWindow();
  return main && out.includes(main) ? [main, ...out.filter(win => win !== main)] : out;
}

const realTabs = win => [...win.gBrowser.tabs].filter(tab => !tab.closing && !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab"));

/** The id a mention keeps for a tab: the one it was first mentioned by. */
function mentionId(tab) {
  let id = "";
  try { id = lazy.SessionStore.getCustomTabValue(tab, KEY) ?? ""; } catch {}
  if (!id) {
    id = tabId(tab);
    try { lazy.SessionStore.setCustomTabValue(tab, KEY, id); } catch {}
  }
  return id;
}

function findTab(id) {
  for (const win of regularWindows()) {
    for (const tab of [...LimaZen.allTabs(win)].filter(tab => !tab.closing && !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab"))) {
      if (tabId(tab) === id) { mentionId(tab); return { win, tab }; }
      let kept = "";
      try { kept = lazy.SessionStore.getCustomTabValue(tab, KEY) ?? ""; } catch {}
      if (kept === id) return { win, tab };
    }
  }
  return null;
}

function findFolder(id) {
  for (const win of regularWindows()) {
    const folder = win.document.getElementById(id);
    if (folder?.isZenFolder) return { win, folder };
  }
  return null;
}

const describeTab = (tab, win) => {
  const folder = tab.group?.isZenFolder ? tab.group : null;
  return { kind: "tab", id: mentionId(tab), title: tab.label || tabURL(tab), url: tabURL(tab), exists: true,
    loaded: !!tab.linkedPanel && !tab.hasAttribute("pending"), selected: tab.selected && win === mainWindow(),
    pinned: !!tab.pinned || tab.hasAttribute("zen-essential"), folder: folder ? String(folder.label ?? "") : null,
    audible: tab.hasAttribute("soundplaying") };
};
const describeFolder = folder => ({ kind: "folder", id: folder.id, title: String(folder.label ?? ""), exists: true,
  tabs: folder.querySelectorAll("tab").length, collapsed: !!folder.collapsed, live: !!folder.isLiveFolder });

export const LimaNoteMentions = {
  /** What `@` offers: the current space's tabs and every folder. */
  targets() {
    const win = mainWindow();
    if (!win || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return { tabs: [], folders: [] };
    const tabs = realTabs(win).filter(tab => LimaZen.inActiveSpace(win, tab)).map(tab => describeTab(tab, win))
      .filter(tab => /^https?:/.test(tab.url) || tab.url.startsWith("about:lima"));
    const folders = [...win.document.querySelectorAll("zen-folder")].map(describeFolder);
    return { tabs, folders };
  },

  /** How each mention is now. One that's gone says so (`exists: false`). */
  status(items) {
    return (Array.isArray(items) ? items : []).slice(0, 200).map(item => {
      const kind = String(item?.kind ?? ""), id = String(item?.id ?? "");
      if (kind === "tab") {
        const found = findTab(id);
        return found ? describeTab(found.tab, found.win) : { kind, id, exists: false };
      }
      if (kind === "folder") {
        const found = findFolder(id);
        return found ? describeFolder(found.folder) : { kind, id, exists: false };
      }
      return { kind, id, exists: false };
    });
  },

  /** Clicking a mention: a tab is selected (in its window), a folder opens
   * and its first tab is selected. False when it's gone. */
  open({ kind, id } = {}) {
    if (kind === "tab") {
      const found = findTab(String(id ?? ""));
      if (!found) return false;
      // A tab in another Space: that Space first, as the sidebar would.
      const space = found.tab.getAttribute("zen-workspace-id");
      const select = () => { found.win.gBrowser.selectedTab = found.tab; };
      if (space && !LimaZen.inActiveSpace(found.win, found.tab)) Promise.resolve(LimaZen.changeSpace(found.win, space)).then(select, select);
      else select();
      found.win.focus();
      return true;
    }
    if (kind === "folder") {
      const found = findFolder(String(id ?? ""));
      if (!found) return false;
      if (found.folder.collapsed) found.folder.collapsed = false;
      const first = found.folder.querySelector("tab");
      if (first) found.win.gBrowser.selectedTab = first;
      found.win.focus();
      return true;
    }
    return false;
  },
};
