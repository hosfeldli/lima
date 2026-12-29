import { UTILITY_SHORTCUTS, utilityLayout } from "resource://lima-ui/sidebar-appearance.sys.mjs";
import { keptWords } from "resource://lima-ui/tab-cleanup.sys.mjs";
import { failureWords } from "resource://lima-ui/failure-words.sys.mjs";
/* Lima in Zen's sidebar (docs/archive/sidebar-workspaces.md):
 *
 *  - Creation, in Zen's bottom ＋ and on right-click (empty sidebar, a
 *    folder, a tab): New Tab and New Note.
 *    From a folder's menu, the new item goes into that folder.
 *  - The dock above Zen's footer: the now-playing pill (4.x music bar). */

import { folderIconURL, offerLimaIcons, paintFolderColor, paintFolderIcon, paintFolderTree, setFolderIcon } from "resource://lima/LimaFolderIcons.sys.mjs";
import { GOOGLE_PREF, googleEnabled, googleEssentialTabs, quietGoogleTabs, refreshGoogleEssentials } from "resource://lima/LimaGoogleEssentials.sys.mjs";
import { isLeaving, popIn, sinkAway } from "resource://lima/LimaMotion.sys.mjs";
import { LISTEN_PREF, attachMusicNotes, openAudioSettings } from "resource://lima/LimaMusicNotes.sys.mjs";
import { openSheet, showToast } from "resource://lima/LimaToast.sys.mjs";
import { sidebarActions, sidebarWidth } from "resource://lima/LimaSidebarActions.sys.mjs";
import { hideSpaceControls, keepInPlace } from "resource://lima/LimaSidebarLayout.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  LimaCleanupPanel: "resource://lima/LimaCleanupPanel.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaLearning: "resource://lima/LimaLearning.sys.mjs",
  LimaCensor: "resource://lima/LimaCensor.sys.mjs",
  LimaReading: "resource://lima/LimaReading.sys.mjs",
  LimaCustomizeDrag: "resource://lima/LimaCustomizeDrag.sys.mjs",
  LimaDownloads: "resource://lima/LimaDownloads.sys.mjs",
  LimaNotebook: "resource://lima/LimaNotebook.sys.mjs",
  LimaOps: "resource://lima/LimaOps.sys.mjs",
  LimaSendTo: "resource://lima/LimaSendTo.sys.mjs",
  LimaWebNotes: "resource://lima/LimaWebNotes.sys.mjs",
  LimaRecipes: "resource://lima/LimaRecipes.sys.mjs",
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
  LimaPasteTab: "resource://lima/LimaPasteTab.sys.mjs",
  LimaSearchPanel: "resource://lima/LimaSearchPanel.sys.mjs",
  LimaUndoHistory: "resource://lima/LimaUndoHistory.sys.mjs",
  prepareTabSimilarity: "resource://lima/LimaBrowsingRewind.sys.mjs",
  scanScreenText: "resource://lima/LimaSearchPanel.sys.mjs",
  LimaSidebarOrganize: "resource://lima/LimaSidebarOrganize.sys.mjs",
  LimaShelf: "resource://lima/LimaShelf.sys.mjs",
  LimaSnooze: "resource://lima/LimaSnooze.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  LimaZen: "resource://lima/LimaZenAdapter.sys.mjs",
  LimaContainers: "resource://lima/LimaContainers.sys.mjs",
  LimaFolderMenu: "resource://lima/LimaFolderMenu.sys.mjs",
  folderTree: "resource://lima/LimaFolderMenu.sys.mjs",
  suggestedFolders: "resource://lima/LimaFolderMenu.sys.mjs",
  recordManualFiling: "resource://lima/LimaFolderRules.sys.mjs",
  openFolderRules: "resource://lima/LimaFolderRules.sys.mjs",
  declineRuleOffer: "resource://lima/LimaFolderRules.sys.mjs",
  act: "resource://lima/LimaFolderMenu.sys.mjs",
  tidySeparators: "resource://lima/LimaFolderMenu.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
const XUL = "http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul";
const ICON = name => `resource://lima-ui/icons/${name}.svg`;
const MENU_ICON = name => `resource://lima-ui/icons/menu/${name}.svg`;
const system = () => Services.scriptSecurityManager.getSystemPrincipal();

function log(message) {
  dump(`[lima] sidebar: ${message}\n`);
}

function el(doc, tag, props = {}, ...children) {
  const node = doc.createElementNS(HTML, tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) if (child) node.append(child);
  return node;
}

function glyph(doc, name) {
  const node = el(doc, "span", { class: "lima-glyph" });
  node.style.maskImage = `url("${ICON(name)}")`;
  return node;
}

// MARK: Notices
//
// Results and failures of sidebar actions appear as toasts at the bottom of
// the sidebar (LimaToast), never only in a log. Failures stay until
// dismissed or retried.

/** A card for a prompt that changes as it goes (confirm, then working, then
 * done), in the same place and style as every other toast. `paint(children)`
 * fills it; `close()` removes it; `closed` resolves once it's gone. */
export function sidebarCard(win, { tone = "ask", label = "" } = {}) {
  return openSheet(win, { tone, label });
}

/** A toast. An action named "Undo" gets the accent; any action closes it. */
export function showSidebarNotice(win, { title, detail = "", tone = "ok", actions = [], duration } = {}) {
  const undo = actions.find(([label]) => label === "Undo")?.[1] ?? null;
  const rest = actions.filter(([label]) => label !== "Undo");
  const toast = showToast(win, { title, detail, tone, undo, actions: rest, duration,
    onError: (label, error, run) => failed(win, label, error, run) });
  if (!toast) log(`${title}: ${detail}`);
  return toast;
}

/** A sidebar action failed: the toast names the action ("Couldn't clear
 * tabs") and says what to do, with Retry when it can be tried again. The
 * error itself goes to the log and the operations journal (Report Issue),
 * not the toast, unless it's one of Lima's own sentences (failureWords). */
export function failed(win, label, error, retry) {
  log(`${label}: ${error}${error?.stack ? `\n${error.stack}` : ""}`);
  try { lazy.LimaOps.note("error", `${label}: ${error?.message ?? error}`, { win, outcome: "failed" }); } catch {}
  showSidebarNotice(win, { ...failureWords(label, error, { retry: !!retry }), tone: "bad",
    actions: retry ? [["Retry", retry]] : [] });
}

// MARK: Creating things

export const LimaCreate = {
  tab(win) {
    lazy.LimaSearchPanel.open(win);
  },

  /** Put a freshly made tab into `folder` (or leave it loose) and select it. */
  place(win, tab, folder) {
    if (folder) {
      folder.collapsed = false;
      folder.addTabs([tab]);
    }
    win.gBrowser.selectedTab = tab;
  },

  async note(win, folder = null) {
    const note = await lazy.LimaNotesBookmarks.createNote({ kind: "classic" });
    const url = `about:lima?note=${encodeURIComponent(note.id)}`;
    const tab = win.gBrowser.addTab(url, { triggeringPrincipal: system() });
    this.place(win, tab, folder);
    return note;
  },

  /** ⌥⌘S: the current page, or its selected text, saved to the Notebook (LimaNotebook). */
  savePage(win) {
    return lazy.LimaNotebook.capturePage(win);
  },
};

// MARK: Menus

/** The tab menu's groups, top to bottom. Firefox shows one of each
 * single/selected pair; ids that aren't there are skipped. */
const TAB_MENU = [
  ["context_openANewTab"],
  ["context_reloadTab", "context_reloadSelectedTabs", "context_duplicateTab", "context_duplicateTabs",
    "context_playTab", "context_playSelectedTabs", "context_toggleMuteTab", "context_toggleMuteSelectedTabs", "context_unloadTab",
    "lima-tabctx-snooze"],
  ["context_pinTab", "context_unpinTab", "context_pinSelectedTabs", "context_unpinSelectedTabs",
    "context_zen-add-essential", "context_zen-remove-essential", "lima-tabctx-shelf", "lima-tabctx-move", "lima-tabctx-container", "lima-tabctx-group",
    "context_zenSplitTabs", "context_moveTabToSplitView", "context_separateSplitView", "context_reverseSplitView", "context_openTabInWindow"],
  ["context_zen-edit-pinned-page", "context_zen-reset-pinned-tab", "context_zen-edit-tab-title", "context_zen-edit-tab-icon"],
  ["lima-tabctx-copy", "lima-tabctx-save-tabs", "context_bookmarkTab", "context_bookmarkSelectedTabs"],
  ["context_closeTab", "context_closeTabOptions", "context_undoCloseTab", "lima-delete-selected-tab"],
  ["context_fullscreenAutohide", "context_fullscreenExit"],
];
/** Items for things Lima doesn't have: containers, devices, Spaces,
 * Firefox's tab groups and AI chat. Cleanup closes duplicates; ⌘-click selects. */
const TAB_MENU_HIDDEN = ["context_moveTabToNewGroup", "context_moveSplitViewToNewGroup", "context_zenMoveToFolder",
  "context_moveTabToGroup", "context_addTabToGroup", "context_ungroupTab", "context_ungroupSplitView", "context_zenShareSplitView",
  "context_askChat", "context_askChatSummarize", "context_createAITab", "context_addNote", "context_editNote",
  "context_moveTabOptions", "context_reopenInContainer", "context_selectAllTabs", "context_shareSelectedTabs",
  "context_sendTabToDevice", "context_closeDuplicateTabs", "context_zen-add-domain-to-routing"];

/** The folder a context menu was opened on (or the folder of the tab). */
function contextFolder(win, popup) {
  const node = popup.triggerNode ?? popup.anchorNode;
  const folder = node?.closest?.("zen-folder");
  if (folder) return folder;
  const tab = win.TabContextMenu?.contextTab;
  return tab?.group?.isZenFolder ? tab.group : null;
}

function installMenus(win) {
  const doc = win.document;
  const item = (id, label, iconName, command) => {
    const node = doc.createElementNS(XUL, "menuitem");
    node.id = id;
    node.setAttribute("label", label);
      if (iconName) node.setAttribute("image", MENU_ICON(iconName));
    node.classList.add("menuitem-iconic", "lima-menuitem");
    node.addEventListener("command", event => Promise.resolve().then(() => command(event)).catch(error => failed(win, label, error, command)));
    return node;
  };
  const separator = id => Object.assign(doc.createElementNS(XUL, "menuseparator"), { id });
  const featureItems = (popup, kinds, target) => {
    for (const node of popup.querySelectorAll(":scope > [lima-sidebar-action]")) node.remove();
    if (!target) return;
    let section;
    for (const action of sidebarActions(...kinds)) {
      if (action.when && !action.when(win, target)) continue;
      if (section !== (action.section ?? 50)) {
        section = action.section ?? 50;
        const divider = separator(`lima-action-section-${popup.id}-${action.id}`);
        divider.setAttribute("lima-sidebar-action", "");
        popup.append(divider);
      }
      const label = typeof action.label === "function" ? action.label(win, target) : action.label;
      let node;
      if (action.submenu) {
        // A short list of choices (Remind Me ▸ In an Hour, Tomorrow Morning…).
        node = doc.createElementNS(XUL, "menu");
        node.id = `lima-action-${action.id}`;
        node.setAttribute("label", label);
        if (action.icon) node.setAttribute("image", MENU_ICON(action.icon));
        node.classList.add("menu-iconic", "lima-menuitem");
        const list = doc.createElementNS(XUL, "menupopup");
        action.submenu(win, target).forEach((choice, index) => list.append(item(`lima-action-${action.id}-${index}`, choice.label, null, choice.run)));
        node.append(list);
      } else node = item(`lima-action-${action.id}`, label, action.icon, () => action.run(win, target));
      node.setAttribute("lima-sidebar-action", "");
      popup.append(node);
    }
  };

  // Zen's bottom ＋.
  const create = doc.getElementById("zenCreateNewPopup");
  if (create && !doc.getElementById("lima-create-note")) {
    create.prepend(
      item("lima-create-note", "New Note", "note", () => LimaCreate.note(win)),
      separator("lima-create-sep"));
    // A container is made the way a folder is, so it sits beside Create Folder.
    if (!lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      const container = item("lima-create-container", "New Container", "container", () => lazy.LimaContainers.create(win));
      const folder = create.querySelector(':scope > [data-l10n-id="zen-panel-ui-folder-create"]');
      if (folder) folder.after(container);
      else create.append(container);
    }
  }

  // Right-click on the sidebar's empty area: one short menu of Lima's own,
  // in place of the toolbar menu.
  if (!doc.getElementById("lima-sidebar-menu")) {
    const menu = doc.createXULElement("menupopup");
    menu.id = "lima-sidebar-menu";
    const settingsURL = "about:lima?view=integrations&section=sidebar";
    const pasteTab = lazy.LimaPasteTab.menuItem(win, item);
    menu.append(
      item("lima-sidebar-new-tab", "New Tab", "plus", () => LimaCreate.tab(win)),
      pasteTab,
      item("lima-sidebar-new-folder", "New Folder", "folder", () => win.gZenFolders.createFolder([], { renameFolder: true })),
      item("lima-sidebar-new-container", "New Container", "container", () => lazy.LimaContainers.create(win)),
      item("lima-sidebar-new-note", "New Note", "note", () => LimaCreate.note(win)),
      separator("lima-sidebar-menu-sep"),
      item("lima-sidebar-reopen", "Reopen Closed Tab", "undo", () => win.SessionWindowUI ? win.SessionWindowUI.undoCloseTab(win) : win.undoCloseTab()),
      item("lima-sidebar-rewind", "Browsing Rewind…", "history", () => lazy.LimaTabs.openOrFocus(win, "about:lima?view=rewind")),
      item("lima-sidebar-cleanup", "Clean Up Tabs…", "check", () => lazy.LimaCleanupPanel.open(win, null)),
      separator("lima-sidebar-menu-sep2"),
      item("lima-sidebar-settings", "Sidebar Settings…", "settings", () => win.switchToTabHavingURI(settingsURL, true, { triggeringPrincipal: system() })));
    menu.addEventListener("popupshowing", event => {
      if (event.target !== menu) return;
      doc.getElementById("lima-sidebar-reopen").disabled = !lazy.SessionStore.getClosedTabCountForWindow?.(win);
      doc.getElementById("lima-sidebar-new-container").hidden = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
      pasteTab.limaRefresh();
    });
    (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(menu);
    let point = null;
    win.addEventListener("contextmenu", event => { point = { x: event.screenX, y: event.screenY }; }, true);
    // On a tab or folder their own menus open; on empty sidebar space, this one.
    const inSidebar = node => !!node?.closest?.("#navigator-toolbox")
      && !!node.closest("#tabbrowser-tabs, zen-workspace, .zen-workspace-tabs-section, #tabbrowser-arrowscrollbox")
      && !node.closest(".tabbrowser-tab, zen-folder, #lima-dock, #lima-music, toolbarbutton:not(.zen-workspaces-actions, #tabs-newtab-button), #urlbar");
    // Override: Zen's toolbar and space menus there are about Spaces, which Lima hides.
    for (const id of ["toolbar-context-menu", "zenWorkspaceMoreActions"]) {
      const original = doc.getElementById(id);
      original?.addEventListener("popupshowing", event => {
        if (event.target !== original || (id === "toolbar-context-menu" && !inSidebar(original.triggerNode))) return;
        event.preventDefault();
        if (point) menu.openPopupAtScreen(point.x, point.y, true);
        else menu.openPopup(original.triggerNode, "after_pointer");
      });
    }
  }

  // Right-click on a folder: LimaFolderMenu, built on Zen's own menu.
  try { lazy.LimaFolderMenu.install(win); } catch (error) { log(`folder menu: ${error}\n${error.stack}`); }

  // Right-click on a tab: Firefox's and Zen's items you'd use in Lima, in
  // short groups (TAB_MENU), with Lima's beside them. Items about
  // containers, devices, Spaces, Firefox's tab groups and the AI chat stay
  // hidden, as Lima has none of them.
  const tabMenu = doc.getElementById("tabContextMenu");
  if (tabMenu && !doc.getElementById("lima-tabctx-save-tabs")) {
    const contextTab = () => win.TabContextMenu?.contextTab;
    const contextTabs = () => {
      const target = contextTab();
      return target?.multiselected ? win.gBrowser.selectedTabs : [target].filter(Boolean);
    };
    const [move, moveList] = (() => {
      const menu = doc.createXULElement("menu");
      menu.id = "lima-tabctx-move";
      menu.setAttribute("label", "Move to Folder");
      menu.setAttribute("image", MENU_ICON("folder"));
      menu.classList.add("menu-iconic", "lima-menuitem");
      const list = doc.createXULElement("menupopup");
      list.id = "lima-tabctx-move-list";
      menu.append(list);
      return [menu, list];
    })();
    // Zen's New Folder makes a folder from the tabs you right-clicked.
    const newFolder = doc.getElementById("zen-context-menu-new-folder");
    newFolder?.setAttribute("label", "New Folder…");
    newFolder?.removeAttribute("data-l10n-id");
    newFolder?.classList.add("menuitem-iconic", "lima-menuitem");
    newFolder?.setAttribute("image", MENU_ICON("plus"));
    if (newFolder) moveList.append(newFolder);
    moveList.addEventListener("popupshowing", event => {
      if (event.target !== moveList) return;
      const tabs = contextTabs();
      const folder = tabs[0]?.group?.isZenFolder ? tabs[0].group : null;
      const sameFolder = !!folder && tabs.every(tab => tab.group === folder);
      // Shelf tiles leave the Shelf for the folder, never for a container's.
      const tiles = tabs.length > 0 && tabs.every(tab => tab.hasAttribute("zen-essential"));
      const choose = async into => {
        if (tiles) { lazy.LimaShelf.moveToFolder(win, tabs, into); return; }
        const before = new Map(tabs.map(tab => [tab, tab.group?.isZenFolder ? tab.group.id : null]));
        await lazy.act(win, "Move to Folder", () => cleanupModule().moveRows(win, tabs,
          { parent: into?.id ?? null, space: lazy.LimaZen.activeSpaceId(win), pinned: into ? true : tabs[0].pinned }),
        () => ({ title: tabs.length === 1 ? "Tab moved" : `${tabs.length} tabs moved`, detail: into ? `into ${into.label}` : "to the top level" }));
        // Where you file tabs teaches on-device learning, when it's on.
        lazy.LimaLearning.moved(win, tabs, before);
        // Filed by hand twice from one site: offer, once, to make it a rule.
        const domain = into && lazy.recordManualFiling(into, tabs);
        if (domain) showSidebarNotice(win, { title: `File ${domain} in ${into.label}?`, detail: "Cleanup can do it for you", duration: 10_000,
          actions: [["Remember Rule…", () => lazy.openFolderRules(win, into, { domain })], ["Not for This Site", () => lazy.declineRuleOffer(domain)]] });
      };
      lazy.folderTree(win, moveList, {
        skip: other => tiles && !lazy.LimaShelf.canHold(other),
        current: other => sameFolder && other === folder,
        top: tabs.some(tab => tab.group?.isZenFolder) ? "Top Level" : null,
        extra: newFolder ? [newFolder] : [],
        choose,
      });
      // The folders that fit these tabs best come first.
      const suggestions = lazy.suggestedFolders(win, tabs).filter(({ folder: into }) => !tiles || lazy.LimaShelf.canHold(into));
      if (suggestions.length) {
        const first = moveList.firstChild;
        for (const { folder: into, reason } of suggestions) {
          const node = doc.createXULElement("menuitem");
          node.setAttribute("label", into.label || "Untitled folder");
          node.setAttribute("acceltext", reason);
          node.setAttribute("image", MENU_ICON("folder"));
          node.classList.add("menuitem-iconic", "lima-menuitem", "lima-folder-suggestion");
          node.addEventListener("command", () => choose(into));
          moveList.insertBefore(node, first);
        }
        moveList.insertBefore(separator("lima-tabctx-move-suggested-sep"), first);
      }
    });
    const own = {
      "lima-tabctx-move": move,
      "lima-tabctx-snooze": lazy.LimaSnooze.menu(win, contextTabs),
      "lima-tabctx-group": item("lima-tabctx-group", "Group Tabs", "folder", () => win.limaGroupSelection?.()),
      "lima-tabctx-copy": item("lima-tabctx-copy", "Copy Link", "copy", () => {
        const clipboard = Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper);
        const links = contextTabs().map(lazy.tabURL).filter(url => /^https?:/.test(url));
        if (links.length) clipboard.copyString(links.join("\n"));
      }),
      "lima-tabctx-save-tabs": item("lima-tabctx-save-tabs", "Save Tabs to Notebook", "note", () => {
        const target = contextTab();
        if (!target) return;
        // A folder keeps its folders as nested lists.
        if (!target.multiselected && target.group?.isZenFolder) return saveFolderToNotebook(win, target.group);
        const tabs = target.multiselected ? win.gBrowser.selectedTabs : target.group?.tabs ?? [target];
        return saveTabsToNotebook(win, tabs, target.multiselected ? "Selected tabs" : target.group?.label ?? target.label);
      }),
    };
    // Move Tab ▸ is gone; its one useful item joins the tab's place group.
    const toWindow = doc.getElementById("context_openTabInWindow");
    if (toWindow) tabMenu.append(toWindow);
    const groups = TAB_MENU.map((ids, index) => [separator(`lima-tabctx-sep-${index}`), ids]);
    const holder = doc.createXULElement("menupopup");
    holder.id = "lima-tabctx-hidden";
    holder.hidden = true;
    (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(holder);
    const known = new Set(TAB_MENU.flat());
    const layOut = () => {
      doc.getElementById("lima-tabctx-sep-others")?.remove();
      // Firefox and Zen look their items up by id, so the hidden ones are kept, unseen.
      for (const id of TAB_MENU_HIDDEN) { const node = doc.getElementById(id); if (node && node.parentElement !== holder) holder.append(node); }
      for (const node of [...tabMenu.children]) {
        if (node.localName === "menuseparator" && !node.id.startsWith("lima-tabctx-sep") && !node.hasAttribute("lima-sidebar-action")) holder.append(node);
      }
      // Items an add-on or Lima feature added go just before the Close group.
      const others = [...tabMenu.children].filter(node => !known.has(node.id) && node.localName !== "menuseparator" && !node.id.startsWith("lima-tabctx-sep"));
      const lastSeparator = groups.at(-2)?.[0];
      for (const [divider, ids] of groups) {
        if (divider === lastSeparator && others.length) tabMenu.append(separator("lima-tabctx-sep-others"), ...others);
        tabMenu.append(divider);
        for (const id of ids) { const node = own[id] ?? doc.getElementById(id); if (node && node.parentElement !== holder) tabMenu.append(node); }
      }
    };
    // Present from the start (Firefox arranges its own items on first show).
    tabMenu.append(...Object.values(own));
    tabMenu.addEventListener("popupshowing", event => {
      if (event.target !== tabMenu) return;
      const target = contextTab();
      featureItems(tabMenu, target && lazy.tabURL(target).startsWith("about:lima?note=") ? ["tab", "note"] : ["tab"], target);
      layOut();
      const web = /^https?:/.test(target?.linkedBrowser?.currentURI?.spec ?? "") && !lazy.PrivateBrowsingUtils.isWindowPrivate(win);
      const foldersSelected = !!doc.querySelector("zen-folder[lima-selected]");
      own["lima-tabctx-group"].hidden = !target?.multiselected || foldersSelected || !win.limaCanGroupSelection?.();
      own["lima-tabctx-copy"].hidden = !web;
      own["lima-tabctx-copy"].setAttribute("label", target?.multiselected ? "Copy Links" : "Copy Link");
      own["lima-tabctx-save-tabs"].hidden = !web;
      own["lima-tabctx-snooze"].hidden = !web || contextTabs().some(tab => tab.hasAttribute("zen-essential"));
      own["lima-tabctx-save-tabs"].setAttribute("label",
        target?.multiselected || target?.group?.isZenFolder ? "Save Tabs to Notebook" : "Save to Notebook");
      // A Shelf tile can go into a folder; not together with other tabs, or from a private window.
      const onShelf = contextTabs().filter(tab => tab.hasAttribute("zen-essential")).length;
      move.hidden = !target || onShelf > 0 && (onShelf < contextTabs().length || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) || contextTabs().some(tab => tab.hasAttribute("zen-live-folder-item-id"));
      // After every handler has shown or hidden its items.
      Promise.resolve().then(() => lazy.tidySeparators(tabMenu));
    });
  }

  // Right-click on a page or a selection: Firefox's items, then at most
  // three of Lima's at the bottom. Save to Notebook saves what you clicked:
  // the image, the PDF, the selection or the page.
  const content = doc.getElementById("contentAreaContextMenu");
  if (content && !doc.getElementById("lima-page-save")) {
    const browser = () => win.gContextMenu?.browser;
    const page = () => pageOf(browser());
    const selection = () => String(win.gContextMenu?.selectionInfo?.fullText ?? win.gContextMenu?.contentData?.selectionInfo?.fullText ?? "").trim();
    const image = () => win.gContextMenu?.onImage && /^https?:/.test(win.gContextMenu.imageURL ?? "") ? win.gContextMenu.imageURL : null;
    const pdf = () => browser()?.documentContentType === "application/pdf" || /\.pdf(?:[?#]|$)/i.test(page().url);
    const items = [
      separator("lima-page-sep"),
      // ⇧ while choosing it picks a note to add to (LimaNotebook).
      item("lima-page-save", "Save to Notebook", "note", event => lazy.LimaNotebook.captureFromMenu(win,
        { browser: browser(), selection: selection(), image: image(), pdf: pdf(), append: !!event?.shiftKey })),
      item("lima-page-save-article", "Save Readable Article", "note", () => lazy.LimaNotebook.captureFromMenu(win, { browser: browser(), article: true })),
      item("lima-page-read-later", "Read Later", "bookmark", () => {
        const tab = win.gBrowser.getTabForBrowser(browser());
        if (tab) lazy.LimaReading.readLater(win, tab).catch(error => failed(win, "Read Later", error));
      }),
      // On a recipe page it takes Save Readable Article's place.
      item("lima-page-save-recipe", "Save Recipe to Cookbook", "note", async () => {
        const result = await lazy.LimaRecipes.importFrom(win, browser());
        if (result?.error) showSidebarNotice(win, { title: "No recipe saved", detail: result.error, tone: "bad" });
      }),
      // Send To ▸: a note, Reminders, Calendar, a QR code, the calculator… (LimaSendTo).
      (() => {
        const menu = doc.createElementNS(XUL, "menu");
        menu.id = "lima-page-send";
        menu.setAttribute("label", "Send To");
        menu.setAttribute("image", MENU_ICON("send"));
        menu.classList.add("menu-iconic", "lima-menuitem");
        const list = doc.createElementNS(XUL, "menupopup");
        list.id = "lima-page-send-list";
        list.addEventListener("popupshowing", event => {
          if (event.target !== list) return;
          lazy.LimaSendTo.fillMenu(win, list, { text: selection(), url: page().url, title: page().title, browser: browser(), image: image(), pdf: pdf() });
        });
        menu.append(list);
        return menu;
      })(),
      // A selection: keep it highlighted on the page, there when you come back.
      item("lima-page-highlight", "Highlight", "rule", () => lazy.LimaWebNotes.highlightSelection(win)),
    ];
    content.append(...items);
    content.addEventListener("popupshowing", event => {
      if (event.target !== content) return;
      content.append(...items);
      const allowed = /^https?:/.test(page().url) && !lazy.PrivateBrowsingUtils.isWindowPrivate(win);
      for (const node of items) node.hidden = !allowed;
      // In a private window Send To still offers the QR code, calculator and copies.
      doc.getElementById("lima-page-send").hidden = !/^https?:/.test(page().url) && !selection();
      const save = doc.getElementById("lima-page-save");
      save.setAttribute("label", image() ? "Save Image to Notebook" : pdf() && !selection() ? "Save PDF to Notebook"
        : selection() ? "Save Selection to Notebook" : "Save to Notebook");
      const recipe = allowed && !image() && !selection() && lazy.LimaRecipes.isRecipePage(browser());
      doc.getElementById("lima-page-save-recipe").hidden = !recipe;
      doc.getElementById("lima-page-save-article").hidden = !allowed || recipe || !!image() || !!selection() || !browser()?.isArticle;
      doc.getElementById("lima-page-highlight").hidden = !allowed || !selection() || pdf();
    });
  }
}

/** The page a browser shows: title and URL only. */
function pageOf(browser) {
  return { url: browser?.currentURI?.spec ?? "", title: String(browser?.contentTitle || browser?.currentURI?.host || "").slice(0, 200) };
}

function markdownURL(url) {
  return `<${url.replace(/[<>\s]/g, encodeURIComponent)}>`;
}

/** A folder as it is in the sidebar: its own pages, then each folder inside. */
export function folderOutline(win, folder) {
  const { childFolders } = ChromeUtils.importESModule("resource://lima/LimaFolderMenu.sys.mjs");
  return { title: folder.label,
    links: (folder.tabs ?? []).filter(tab => tab.group === folder && !tab.hasAttribute("zen-empty-tab"))
      .map(tab => ({ title: String(tab.label ?? ""), url: lazy.tabURL(tab) })),
    folders: childFolders(win, folder).map(child => folderOutline(win, child)) };
}

/** Save to Notebook on a folder: one note, nested as the folder is. */
export async function saveFolderToNotebook(win, folder) {
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
  const { folderMarkdown } = ChromeUtils.importESModule("resource://lima/ui/send-to.sys.mjs");
  const markdown = folderMarkdown(folderOutline(win, folder));
  if (markdown) await lazy.LimaNotebook.saveCapture(win, null, folder.label || "Saved tabs", markdown);
}

export async function saveTabsToNotebook(win, tabs, title) {
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
  const links = [];
  for (const tab of tabs) {
    const url = lazy.tabURL(tab);
    if (!/^https?:/.test(url)) continue;
    const label = tab.label.replace(/[\r\n]+/g, " ").replace(/[\[\]\\]/g, "\\$&");
    links.push(`- [${label}](${markdownURL(url)})`);
  }
  if (links.length) await lazy.LimaNotebook.saveCapture(win, null, title || "Saved tabs", links.join("\n"));
}

// MARK: Dock: music

function attachDock(win) {
  const doc = win.document;
  const title = el(doc, "span", { class: "lima-music-title" });
  const artist = el(doc, "span", { class: "lima-music-artist" });
  function comeBackAfterDJ() {
    const back = () => {
      if (win.closed || Services.focus.activeWindow) return;
      try { Cc["@mozilla.org/widget/macdocksupport;1"].getService(Ci.nsIMacDockSupport).activateApplication(true); } catch {}
      try { win.focus(); } catch {}
    };
    back();
    // Spotify can come forward a moment after the runtime gives up waiting.
    for (const delay of [400, 1200, 2500]) win.setTimeout(back, delay);
  }
  const control = (action, parameters = () => ({})) => async event => {
    event.stopPropagation();
    if (controlBusy) return;
    controlBusy = true;
    music.dataset.gesture = action === "next" || action === "previous" ? "skip" : action === "playpause" ? "tap" : "cue";
    try {
      if (source === "browser") browserControl(action, parameters());
      else await lazy.LimaBridge.request("media.control", { action, player: source, ...parameters() });
      // DJ starts a playlist, which brings Spotify forward; the runtime hides
      // it again, and macOS then picks the next app, often Finder (the
      // desktop). You pressed DJ in Lima, so Lima comes back.
      if (action === "dj") comeBackAfterDJ();
      await refresh(true);
      win.setTimeout(() => { if (music.hasAttribute("data-open")) refresh(true); }, 850);
    } catch (error) { flash(error.message); }
    finally {
      controlBusy = false;
      win.clearTimeout(gestureTimer);
      gestureTimer = win.setTimeout(() => { delete music.dataset.gesture; }, 620);
    }
  };
  const progress = el(doc, "input", { class: "lima-music-progress", type: "range", min: "0", max: "0", step: "0.25", "aria-label": "Track position" });
  const volume = el(doc, "input", { type: "range", min: "0", max: "100", "aria-label": "Audio volume" });
  const outputs = el(doc, "div", { class: "lima-audio-outputs", hidden: true, "aria-label": "Audio outputs" });
  const output = el(doc, "button", { class: "lima-music-btn", title: "Choose audio output", "aria-label": "Choose audio output", "aria-expanded": "false", onclick: toggleOutputs }, glyph(doc, "volume"));
  const elapsedTime = el(doc, "span", { class: "lima-music-time" });
  const durationTime = el(doc, "span", { class: "lima-music-time" });
  const timeline = el(doc, "div", { class: "lima-music-timeline" }, elapsedTime, progress, durationTime);
  const djMascot = el(doc, "img", { class: "lima-dj-mascot", src: "resource://lima-ui/marks/companion.svg#dj", alt: "" });
  const djScene = el(doc, "span", { class: "lima-dj-scene", "aria-hidden": "true" }, djMascot,
    el(doc, "i", { class: "lima-dj-record" }));
  // Spotify DJ exists only for Spotify; a tab playing media gets "Show Tab".
  const dj = el(doc, "button", { class: "lima-music-dj", title: "Play Spotify DJ", "aria-label": "Play Spotify DJ", onclick: control("dj") },
    el(doc, "img", { src: "resource://lima-ui/marks/spotify-dj.svg", alt: "" }));
  const showTab = el(doc, "button", { class: "lima-music-btn", title: "Show the tab that's playing", "aria-label": "Show the tab that's playing", hidden: true,
    onclick: event => { event.stopPropagation(); if (browserTab?.isConnected) win.gBrowser.selectedTab = browserTab; } }, glyph(doc, "tab"));
  // One player in Zen's compact media-card shape: an icon per source that's
  // playing (Spotify shows the DJ mark, a tab its own icon), transport and
  // mute. Clicking the bar, or the selected source's icon, expands Lima's
  // controls: the DJ, the track, its timeline, Spotify DJ or Show Tab,
  // volume and output.
  const sources = el(doc, "span", { class: "lima-music-sources", role: "group", "aria-label": "Playing now" });
  // Other sources playing at the same time stack above the bar, one slim
  // row each; clicking a row makes it the one the bar controls.
  const stack = el(doc, "div", { class: "lima-music-stack", role: "group", "aria-label": "Also playing" });
  const mute = el(doc, "button", { class: "lima-music-btn", title: "Volume", "aria-label": "Volume", "aria-expanded": "false", onclick: toggleMute }, glyph(doc, "volume"));
  // Just the simple controls: what's playing, previous / play / next, Spotify
  // DJ when Spotify plays, and a volume button that springs up a slider.
  const bar = el(doc, "div", { class: "lima-music-bar" },
    sources,
    el(doc, "span", { class: "lima-music-transport" },
      el(doc, "button", { class: "lima-music-btn", title: "Previous", "aria-label": "Previous", onclick: control("previous") }, glyph(doc, "previous")),
      el(doc, "button", { class: "lima-music-btn big", title: "Play / pause", "aria-label": "Play / pause", onclick: control("playpause") }, glyph(doc, "play")),
      el(doc, "button", { class: "lima-music-btn", title: "Next", "aria-label": "Next", onclick: control("next") }, glyph(doc, "next"))),
    dj, mute);
  // The player's buttons (the DJ above all) never take focus from the page
  // with a click: you can start the DJ, skip a song or pause while typing,
  // and keep typing. Tab still reaches them, and Enter or Space still works.
  const keepFocus = event => {
    if (event.button === 0 && event.target.closest?.("button")) event.preventDefault();
  };
  bar.addEventListener("mousedown", keepFocus);
  // The volume slider row, above the bar while it's open.
  // The speaker beside the slider mutes: the tab when a tab plays, else the
  // Mac's volume (and a second click brings back the level it had).
  let unmutedVolume = null;
  const speaker = el(doc, "button", { class: "lima-music-btn lima-volume-speaker", title: "Mute", "aria-label": "Mute", "aria-pressed": "false",
    onclick: event => { event.stopPropagation(); toggleSilence(); } }, glyph(doc, "volume"));
  const volumeLabel = el(doc, "span", { class: "lima-volume-value", "aria-hidden": "true" });
  // The sound popover (the rail's Sound button, or the bar's volume
  // button): what's playing, the volume, and where the sound goes. It floats
  // above the dock, over the tabs.
  const soundTitle = el(doc, "span", { class: "lima-sound-title" });
  const soundOutputs = el(doc, "div", { class: "lima-audio-outputs lima-sound-outputs", role: "group", "aria-label": "Output" });
  // When the notes can't hear the song (DRM, another site's audio), they
  // follow its tempo, and this line says so.
  const soundModeText = el(doc, "span", { text: "Following the tempo" });
  const soundModeAllow = el(doc, "button", { type: "button", class: "lima-sound-allow", hidden: true,
    onclick: event => { event.stopPropagation(); openAudioSettings(); } }, "Allow listening…");
  const soundMode = el(doc, "p", { class: "lima-sound-mode", hidden: true }, soundModeText, soundModeAllow);
  // The notes hear the beat (LimaMusicNotes, live): on, off, or not chosen yet.
  const listenBox = el(doc, "input", { type: "checkbox", class: "lima-sound-listen-box",
    onchange: event => Services.prefs.setStringPref(LISTEN_PREF, event.target.checked ? "on" : "off") });
  const listenRow = el(doc, "label", { class: "lima-sound-listen", title: "Lima listens to how loud your Mac's music is, from any app, to time the notes. Nothing is recorded or kept." },
    listenBox, "Notes follow the beat you hear");
  const paintListen = () => { listenBox.checked = Services.prefs.getStringPref(LISTEN_PREF, "ask") === "on"; };
  paintListen();
  Services.prefs.addObserver(LISTEN_PREF, paintListen);
  win.addEventListener("unload", () => Services.prefs.removeObserver(LISTEN_PREF, paintListen), { once: true });
  const volumePop = el(doc, "div", { class: "lima-volume-pop", hidden: true, role: "group", "aria-label": "Sound" },
    el(doc, "div", { class: "lima-sound-now" }, glyph(doc, "audio"), soundTitle), soundMode,
    el(doc, "div", { class: "lima-volume-row" }, speaker, volume, volumeLabel),
    el(doc, "p", { class: "lima-sound-label", text: "Output" }), soundOutputs, listenRow);
  const playerHeader = el(doc, "div", { class: "lima-music-row" },
    djScene, el(doc, "span", { class: "lima-music-text" }, title, artist),
    el(doc, "span", { class: "lima-music-notes", "aria-hidden": "true" }, el(doc, "i", {}, "♪"), el(doc, "i", {}, "♫")));
  const expanded = el(doc, "div", { class: "lima-music-expanded" }, playerHeader, timeline,
    // The DJ and volume live in the bar and its slider row now.
    el(doc, "div", { class: "lima-music-audio" }, showTab, output), outputs);
  expanded.inert = true;
  const music = el(doc, "div", { id: "lima-music", hidden: true, "aria-label": "Now playing" },
    stack, bar);
  const spotify = el(doc, "button", { id: "lima-spotify", title: "Sound", "aria-label": "Sound", "aria-expanded": "false", onclick: event => toggleMute(event),
    onmousedown: keepFocus }, el(doc, "span", { class: "lima-spotify-icon" }));

  const rail = el(doc, "div", { class: "lima-dock-rail", role: "toolbar", "aria-label": "Sidebar shortcuts" });

  // Cards that come and go (toasts, calls in other tabs, reminders,
  // downloads) float above the dock over the tabs, so nothing in the
  // sidebar moves when one arrives. The music player stays in place.
  const dock = el(doc, "div", { id: "lima-dock" }, el(doc, "div", { id: "lima-dock-float" }, volumePop), el(doc, "div", { id: "lima-dock-main" }, music));

  const foot = doc.getElementById("zen-sidebar-foot-buttons");
  if (foot?.parentNode) {
    foot.before(dock);
    // The shortcuts close the footer row. Its ＋ moved to the bar above the
    // tabs; editing the toolbar no longer leaves the row out of order.
    keepInPlace(win, rail, () => {
      if (foot.lastElementChild !== rail) foot.append(rail);
      return foot;
    });
  } else {
    dock.append(rail);
    (doc.getElementById("navigator-toolbox") ?? doc.documentElement).append(dock);
  }

  // Now playing: Spotify, Apple Music (both reported by the runtime) or a
  // tab playing media (YouTube and any other site), whichever played last.
  let track = null;
  let source = "Spotify";
  const tracks = {};
  let browserTab = null;
  let browserController = null;
  const NAMES = { Spotify: "Spotify", Music: "Music", browser: "Browser audio" };
  // A source the user picked from the icons stays selected while it plays.
  let pinned = null;
  function choose() {
    if (pinned && tracks[pinned]?.state === "Playing") {
      source = pinned;
      track = tracks[pinned];
    } else {
      pinned = null;
      const candidates = Object.values(tracks).filter(item => item?.title || item?.player === "browser");
      // A tab making sound comes first when the Spotify and Music apps aren't
      // shown (Audio Controls off): Spotify's app also reports "Playing" while
      // its web player plays in a tab (Spotify Connect), and picking the
      // hidden app hid the player, and its notes, for the tab you hear.
      const shown = item => musicVisible || item.player === "browser";
      const playing = candidates.filter(item => item.state === "Playing" && shown(item)).sort((a, b) => b.updatedAt - a.updatedAt)[0]
        ?? candidates.filter(item => item.state === "Playing").sort((a, b) => b.updatedAt - a.updatedAt)[0];
      const next = playing ?? tracks[source] ?? candidates.sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (next) { source = next.player; track = next; } else track = null;
    }
  }

  const privateWindow = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  const playingTabs = () => privateWindow ? [] : [...win.gBrowser.tabs].filter(tab => !tab.closing && tab.hasAttribute("soundplaying"));
  function sourceIcon(entry) {
    // Spotify's own logo marks the source; the DJ mark stays on the DJ button.
    if (entry.player === "Spotify") return el(doc, "span", { class: "lima-glyph lima-spotify-mark" });
    if (entry.player === "Music") return el(doc, "span", { class: "lima-glyph lima-music-mark" });
    const image = entry.tab?.getAttribute("image");
    return image ? el(doc, "img", { src: image, alt: "" }) : glyph(doc, "audio");
  }
  const tabKeys = new WeakMap();
  let tabKeySeed = 0;
  const entryKey = entry => entry.player !== "browser" ? entry.player
    : entry.tab ? (tabKeys.get(entry.tab) ?? (tabKeys.set(entry.tab, `tab${++tabKeySeed}`), tabKeys.get(entry.tab))) : "browser";
  /** A slim row for a source that's playing but not in the bar. */
  function stackRow(entry) {
    const text = el(doc, "span", { class: "lima-music-alt-text" });
    const toggle = el(doc, "button", { class: "lima-music-btn", onclick: event => {
      event.stopPropagation();
      const current = row.limaEntry;
      if (current.player === "browser") { current.tab?.toggleMuteAudio(); paintTrack(); return; }
      lazy.LimaBridge.request("media.control", { action: "playpause", player: current.player })
        .then(() => refresh(true)).catch(error => flash(error.message));
    } }, glyph(doc, "pause"));
    const row = el(doc, "div", { class: "lima-music-alt", role: "button", tabindex: "0", "data-key": entryKey(entry),
      onclick: () => select(row.limaEntry),
      onkeydown: event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(row.limaEntry); } } },
    el(doc, "span", { class: "lima-music-alt-icon" }), text, toggle);
    row.limaText = text;
    row.limaToggle = toggle;
    return row;
  }
  function paintStackRow(row, entry) {
    row.limaEntry = entry;
    const item = entry.player === "browser" ? null : tracks[entry.player];
    const label = item ? [item.title, item.artist].filter(Boolean).join(" · ") : entry.label;
    if (row.limaText.textContent !== label) row.limaText.textContent = label;
    const icon = row.firstChild;
    const src = entry.player === "browser" ? entry.tab?.getAttribute("image") ?? "" : entry.player;
    if (icon.dataset.src !== src) { icon.dataset.src = src; icon.replaceChildren(sourceIcon(entry)); }
    const muted = entry.player === "browser" && entry.tab?.hasAttribute("muted");
    const action = entry.player === "browser" ? (muted ? "Unmute" : "Mute") : entry.playing ? "Pause" : "Play";
    row.limaToggle.firstChild.style.maskImage = `url("${ICON(entry.player === "browser" ? (muted ? "mute" : "volume") : entry.playing ? "pause" : "play")}")`;
    row.limaToggle.title = `${action} ${NAMES[entry.player]}`;
    row.limaToggle.setAttribute("aria-label", row.limaToggle.title);
    row.title = `Control ${entry.label}`;
    row.setAttribute("aria-label", row.title);
  }
  /** The selected source's icon sits in the bar; every other source that's
   * playing gets a row in the stack, springing in and sinking away. */
  function paintSources() {
    const open = music.hasAttribute("data-open");
    const entries = [];
    for (const player of ["Spotify", "Music"]) {
      const item = tracks[player];
      if (item?.title && (item.state === "Playing" || source === player)) entries.push({ player, label: `${NAMES[player]}: ${item.title}`, playing: item.state === "Playing" });
    }
    const tabs = playingTabs();
    if (source === "browser" && browserTab?.isConnected && !tabs.includes(browserTab)) tabs.unshift(browserTab);
    for (const tab of tabs) entries.push({ player: "browser", tab, label: tab.label, playing: tab.hasAttribute("soundplaying") });
    if (!entries.length) entries.push({ player: source, tab: source === "browser" ? browserTab : null, label: NAMES[source], playing: false });
    const isSelected = entry => entry.player === source && (entry.player !== "browser" || !entry.tab || entry.tab === browserTab);
    const current = entries.find(isSelected) ?? entries[0];
    const label = `${current.label} — ${open ? "collapse" : "expand"} controls`;
    const key = entryKey(current);
    let button = sources.firstChild;
    if (button?.dataset.key !== key) {
      button = el(doc, "button", { class: "lima-music-source", "data-key": key, onclick: event => {
        event.stopPropagation();
        // A tab playing audio: go to it.
        if (source === "browser" && browserTab?.isConnected) win.gBrowser.selectedTab = browserTab;
      } }, sourceIcon(current));
      sources.replaceChildren(button);
    }
    button.dataset.player = current.player;
    button.title = label;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-expanded", String(open));
    button.toggleAttribute("data-playing", current.playing);

    const rows = new Map([...stack.children].filter(row => !isLeaving(row)).map(row => [row.dataset.key, row]));
    let previous = null;
    for (const entry of entries) {
      if (entry === current) continue;
      let row = rows.get(entryKey(entry));
      rows.delete(entryKey(entry));
      const fresh = !row;
      if (fresh) row = stackRow(entry);
      paintStackRow(row, entry);
      const place = previous ? previous.nextSibling : stack.firstChild;
      if (row !== place) stack.insertBefore(row, place);
      if (fresh) popIn(row, { flow: true, gap: 0 });
      previous = row;
    }
    for (const row of rows.values()) sinkAway(row, { flow: true, gap: 0, done: () => row.remove() });
    music.toggleAttribute("data-stacked", entries.length > 1);
  }
  function select(entry) {
    pinned = entry.player;
    if (entry.player === "browser" && entry.tab !== browserTab) watchTab(entry.tab);
    source = entry.player;
    track = tracks[source] ?? null;
    paintTrack();
    refresh(true);
  }
  /** The volume button: a slider springs up above the bar (and folds away). */
  function toggleMute(event) {
    event?.stopPropagation();
    // The popover says what's playing itself, so a collapsed bar stays
    // collapsed and nothing in the sidebar moves.
    const open = volumePop.hidden || volumePop.limaLeaving;
    if (!open) { closeSound(); return; }
    // The bar's volume button passes its click; the rail's Sound button doesn't.
    soundOpener = event?.currentTarget === mute ? mute : spotify;
    soundOpener.setAttribute("aria-expanded", "true");
    soundTitle.textContent = track?.title ? [track.title, track.artist].filter(Boolean).join(" · ") : "Nothing playing";
    // The popover stays in the float above the dock (cards there come and go).
    const float = doc.getElementById("lima-dock-float");
    if (float && volumePop.parentNode !== float) float.append(volumePop);
    popIn(volumePop);
    fillOutputs(soundOutputs, () => keepVolumeOpen());
    lazy.LimaBridge.request("audio.volume").then(value => {
      volume.value = Math.round((value ?? 0) * 100);
      volumeLabel.textContent = `${volume.value}%`;
      paintSpeaker();
    }).catch(() => {});
    // Opened from the keyboard, the slider takes focus so arrows change the
    // volume; a click leaves focus where it was (the page you're typing in).
    if (event && event.detail === 0) volume.focus();
    keepVolumeOpen();
  }
  const silenced = () => source === "browser" ? !!browserTab?.hasAttribute("muted") : Number(volume.value) === 0;
  function paintSpeaker() {
    const muted = silenced();
    speaker.firstChild.style.maskImage = `url("${ICON(muted ? "mute" : "volume")}")`;
    const label = source === "browser" ? (muted ? "Unmute tab" : "Mute tab") : (muted ? "Unmute" : "Mute");
    speaker.title = label;
    speaker.setAttribute("aria-label", label);
    speaker.setAttribute("aria-pressed", String(muted));
  }
  async function toggleSilence() {
    keepVolumeOpen();
    if (source === "browser") {
      if (browserTab?.isConnected) browserTab.toggleMuteAudio();
      paintTrack();
      paintSpeaker();
      return;
    }
    const current = Number(volume.value);
    const next = current === 0 ? (unmutedVolume || 50) : 0;
    if (current) unmutedVolume = current;
    volume.value = next;
    volumeLabel.textContent = `${next}%`;
    paintSpeaker();
    try { await lazy.LimaBridge.request("audio.volume", { value: next / 100 }); } catch (error) { flash(error.message); }
  }
  let volumeTimer;
  let soundOpener = mute;
  function closeSound() {
    win.clearTimeout(volumeTimer);
    mute.setAttribute("aria-expanded", "false");
    spotify.setAttribute("aria-expanded", String(music.hasAttribute("data-open")));
    sinkAway(volumePop);
  }
  function keepVolumeOpen() {
    win.clearTimeout(volumeTimer);
    volumeTimer = win.setTimeout(() => {
      if (volumePop.matches(":hover, :focus-within")) { keepVolumeOpen(); return; }
      closeSound();
    }, 8000);
  }
  volumePop.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    closeSound();
    // Back to the button that opened it.
    (soundOpener.isConnected ? soundOpener : mute).focus();
  });
  // A click anywhere else closes it.
  doc.addEventListener("mousedown", event => {
    if (volumePop.hidden || volumePop.limaLeaving) return;
    const target = event.composedTarget ?? event.target;
    if (volumePop.contains(target) || mute.contains(target) || spotify.contains(target)) return;
    closeSound();
  }, true);
  /** Lists the Mac's audio outputs in `node`; choosing one switches to it. */
  async function fillOutputs(node, chosen = () => {}) {
    node.textContent = "Loading audio outputs…";
    try {
      const devices = await lazy.LimaBridge.request("audio.outputs");
      node.replaceChildren(...devices.map(device => el(doc, "button", {
        class: "lima-sound-output", "aria-pressed": String(!!device.isDefault), title: device.name, onclick: async event => {
          event.stopPropagation();
          const picked = event.currentTarget;
          try {
            await lazy.LimaBridge.request("audio.setOutput", { id: device.id });
            for (const button of node.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button === picked));
            output.title = device.name;
          } catch (error) { flash(error.message); }
          chosen(device);
        },
      }, glyph(doc, "volume"), el(doc, "span", { text: device.name }))));
      if (!devices.length) node.textContent = "No audio outputs available.";
    } catch (error) { node.textContent = error.message; }
  }
  let flashTimer = null;
  let controlBusy = false;
  let gestureTimer = null;
  let revision = 0;
  let musicVisible = true;
  const IDLE_MS = 5 * 60_000;
  let lastActive = 0;
  let idleTimer = null;
  let scrubbing = false;
  // The notes that leave the playing source's icon keep time with the song.
  const updateNotes = attachMusicNotes(win, { music, sources, state: () => ({
    source, bpm: track?.bpm ?? null, browser: browserTab?.isConnected ? browserTab.linkedBrowser : null,
    // Where the song is, so notes that follow the tempo stay in step with it.
    positionMs: track?.positionMs ?? null, updatedAt: track?.updatedAt ?? null, rate: track?.rate ?? 1,
    track: track?.title ? `${source}|${track.title}|${track.artist ?? ""}` : null,
    // The player's own state: a paused tab keeps "soundplaying" a moment longer.
    playing: track?.state === "Playing" && !!sources.firstElementChild?.hasAttribute("data-playing"),
  }), onMode: (mode, { access } = {}) => {
    // Hearing it live needs no note; following the tempo says so, and says
    // where to allow listening when macOS hasn't.
    soundMode.hidden = mode !== "tempo" && mode !== "heard";
    soundModeText.textContent = mode === "heard" ? "Following the beat you hear" : "Following the tempo";
    soundModeAllow.hidden = !(mode === "tempo" && access === "denied" && Services.prefs.getStringPref(LISTEN_PREF, "ask") === "on");
  } });
  const personality = () => { music.dataset.personality = Services.prefs.getStringPref("lima.personality", "full"); updateNotes(); };
  personality();
  Services.prefs.addObserver("lima.personality", personality);
  win.addEventListener("unload", () => Services.prefs.removeObserver("lima.personality", personality), { once: true });
  const fmt = ms => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  function flash(text) {
    artist.textContent = text;
    bar.title = text;
    win.clearTimeout(flashTimer);
    flashTimer = win.setTimeout(() => paintTrack(), 1600);
  }
  function paintTrack() {
    const open = music.hasAttribute("data-open");
    // The bar collapses when nothing has played for a few minutes; playing
    // anything (or the sound button) brings it back.
    const active = track?.state === "Playing" || playingTabs().length > 0;
    if (active) lastActive = Date.now();
    const idle = !active && Date.now() - lastActive > IDLE_MS && !music.hasAttribute("data-open");
    music.hidden = (!musicVisible && source !== "browser") || idle;
    win.clearTimeout(idleTimer);
    if (!active && !idle) idleTimer = win.setTimeout(() => paintTrack(), IDLE_MS - (Date.now() - lastActive) + 200);
    music.dataset.source = source;
    spotify.dataset.source = source;
    dj.hidden = source !== "Spotify";
    showTab.hidden = source !== "browser";
    expanded.inert = !open;
    spotify.setAttribute("aria-expanded", String(open || !volumePop.hidden));
    const muted = source === "browser" && browserTab?.hasAttribute("muted");
    mute.firstChild.style.maskImage = `url("${ICON(muted ? "mute" : "volume")}")`;
    const muteLabel = source === "browser" ? (muted ? "Unmute tab" : "Mute tab") : "Volume";
    mute.title = muteLabel;
    mute.setAttribute("aria-label", muteLabel);
    // With no panel, the bar's tooltip names what's playing.
    bar.title = track?.title ? [track.title, track.artist].filter(Boolean).join(" · ") : NAMES[source];
    paintSources();
    title.textContent = track?.title || NAMES[source];
    artist.textContent = track?.title ? track.artist : `${NAMES[source]} is idle`;
    const icon = track?.state === "Playing" ? "pause" : "play";
    for (const node of music.querySelectorAll('.lima-glyph[data-role="pp"], .lima-music-btn[title="Play / pause"] .lima-glyph')) node.style.maskImage = `url("${ICON(icon)}")`;
    // The source's own icon lets out little notes while it plays.
    if (!volumePop.hidden) paintSpeaker();
    music.toggleAttribute("data-playing", track?.state === "Playing");
    if (track?.positionMs != null && music.dataset.personality === "full") {
      const elapsed = track.state === "Playing" ? Math.max(0, Date.now() - track.updatedAt) : 0;
      const position = track.positionMs + elapsed;
      for (const animation of playerHeader.getAnimations({ subtree: true })) {
        if (!["dj-groove", "dj-spin", "lima-note-lift"].includes(animation.animationName)) continue;
        if (animation.currentTime == null || Math.abs(animation.currentTime - position) > 160) animation.currentTime = position;
      }
    }
    updateNotes();
    tick();
  }
  function tick() {
    progress.disabled = !track?.durationMs || track.positionMs == null;
    timeline.hidden = progress.disabled;
    if (progress.disabled || scrubbing) return;
    const elapsed = track.state === "Playing" ? Date.now() - track.updatedAt : 0;
    const position = Math.min(track.durationMs, track.positionMs + elapsed);
    progress.max = track.durationMs / 1000;
    progress.value = position / 1000;
    elapsedTime.textContent = fmt(position);
    durationTime.textContent = fmt(track.durationMs);
  }
  let inactivity, ticker;
  function closeOutputs() {
    outputs.hidden = true;
    output.setAttribute("aria-expanded", "false");
  }
  function keepMusicOpen() {
    win.clearTimeout(inactivity);
    if (!music.hasAttribute("data-open")) return;
    inactivity = win.setTimeout(() => {
      if (scrubbing || !outputs.hidden || controlBusy) { keepMusicOpen(); return; }
      toggleSpotify();
    }, 8500);
  }
  for (const event of ["pointerdown", "keydown", "focusin"]) music.addEventListener(event, keepMusicOpen);
  async function toggleOutputs() {
    if (!outputs.hidden) { closeOutputs(); keepMusicOpen(); return; }
    outputs.hidden = false;
    output.setAttribute("aria-expanded", "true");
    await fillOutputs(outputs, () => { closeOutputs(); output.focus(); keepMusicOpen(); });
  }
  music.addEventListener("keydown", event => {
    if (event.key === "Escape" && !outputs.hidden) { closeOutputs(); output.focus(); }
  });
  win.addEventListener("unload", () => { win.clearInterval(ticker); win.clearTimeout(inactivity); }, { once: true });
  const refresh = (update = false) => {
    const request = ++revision;
    if (source === "browser") { readBrowser(); return Promise.resolve(); }
    const player = source;
    return lazy.LimaBridge.request("media.nowPlaying", { player, refresh: update }).then(item => {
      if (request !== revision) return;
      if (item) tracks[player] = item; else delete tracks[player];
      choose();
      paintTrack();
    }).catch(error => { if (update) flash(error.message); });
  };

  // MARK: Media in tabs
  function readBrowser() {
    const controller = browserController;
    if (!controller || !browserTab?.isConnected) { delete tracks.browser; return; }
    let metadata = {};
    try { metadata = controller.getMetadata() ?? {}; } catch {}
    let host = "";
    try { host = browserTab.linkedBrowser.currentURI.host.replace(/^www\./, ""); } catch {}
    const previous = tracks.browser;
    const now = Date.now();
    // The position moves on while it plays; a new reading starts from where it got to.
    const positionMs = previous?.positionMs == null ? null
      : previous.positionMs + (previous.state === "Playing" ? (now - previous.updatedAt) * (previous.rate ?? 1) : 0);
    tracks.browser = {
      player: "browser",
      title: metadata.title || browserTab.label || host,
      artist: metadata.artist || host,
      // A player Gecko's media controls don't follow (an element outside the
      // page or behind DRM can leave the controller inactive) still plays
      // while the tab makes sound.
      state: (controller.isActive ? controller.isPlaying : browserTab.hasAttribute("soundplaying")) ? "Playing" : "Paused",
      durationMs: previous?.durationMs, positionMs: positionMs == null ? previous?.positionMs : Math.min(positionMs, previous?.durationMs ?? Infinity),
      rate: previous?.rate ?? 1,
      updatedAt: now,
    };
  }
  function browserControl(action, parameters) {
    const controller = browserController;
    if (!controller) throw new Error("Nothing is playing in a tab.");
    if (action === "playpause") controller.isPlaying ? controller.pause("user") : controller.play();
    else if (action === "next") controller.nextTrack();
    else if (action === "previous") controller.prevTrack();
    else if (action === "seek") controller.seekTo(parameters.seconds);
  }
  const onBrowserChange = () => { readBrowser(); choose(); paintTrack(); };
  function onPosition(event) {
    if (!tracks.browser || !Number.isFinite(event.duration) || event.duration <= 0) return;
    tracks.browser.durationMs = event.duration * 1000;
    tracks.browser.positionMs = (event.position ?? 0) * 1000;
    tracks.browser.rate = event.playbackRate > 0 ? event.playbackRate : 1;
    tracks.browser.updatedAt = Date.now();
    if (source === "browser") paintTrack();
  }
  function watchTab(tab) {
    if (browserController) {
      for (const name of ["metadatachange", "playbackstatechange", "deactivated"]) browserController.removeEventListener(name, onBrowserChange);
      browserController.removeEventListener("positionstatechange", onPosition);
    }
    browserTab = tab;
    browserController = tab?.linkedBrowser?.browsingContext?.mediaController ?? null;
    if (browserController) {
      for (const name of ["metadatachange", "playbackstatechange", "deactivated"]) browserController.addEventListener(name, onBrowserChange);
      browserController.addEventListener("positionstatechange", onPosition);
    }
    onBrowserChange();
  }
  // The tab that most recently started playing sound; private windows don't share theirs.
  if (!privateWindow) {
    win.gBrowser.tabContainer.addEventListener("TabAttrModified", event => {
      const changed = event.detail?.changed ?? [];
      if (changed.includes("muted") && event.target === browserTab) { paintTrack(); return; }
      if (!changed.includes("soundplaying")) return;
      const tab = event.target;
      // A user-picked tab keeps the controls while it plays; otherwise the
      // controls follow the tab that started last.
      const keep = pinned === "browser" && browserTab?.hasAttribute("soundplaying") && tab !== browserTab;
      // A page that navigated can come with a new browsing context (and a new
      // media controller): follow it, or the player stays on the old one's "Paused".
      const moved = tab === browserTab && tab.linkedBrowser?.browsingContext?.mediaController !== browserController;
      if (tab.hasAttribute("soundplaying")) { if (keep) paintTrack(); else if (tab !== browserTab || moved) watchTab(tab); else onBrowserChange(); }
      else if (tab === browserTab) {
        const other = playingTabs().find(candidate => candidate !== tab);
        if (other) watchTab(other); else onBrowserChange();
      } else paintTrack();
    });
    win.gBrowser.tabContainer.addEventListener("TabClose", event => {
      if (event.target === browserTab) watchTab(playingTabs().find(tab => tab !== event.target) ?? null);
      else if (event.target.hasAttribute("soundplaying")) win.setTimeout(paintTrack, 0);
    });
  }
  function toggleSpotify() {
    music.toggleAttribute("data-open");
    paintTrack();
    win.clearInterval(ticker);
    if (music.hasAttribute("data-open")) {
      refresh(true);
      ticker = win.setInterval(() => { if (!music.hidden && !doc.hidden) tick(); }, 1000);
      lazy.LimaBridge.request("audio.volume").then(value => { volume.value = Math.round((value ?? 0) * 100); }).catch(() => {});
    } else closeOutputs();
    keepMusicOpen();
  }
  progress.addEventListener("input", () => { scrubbing = true; elapsedTime.textContent = fmt(Number(progress.value) * 1000); });
  progress.addEventListener("change", event => {
    const seconds = Number(progress.value);
    control("seek", () => ({ seconds }))(event).finally(() => { scrubbing = false; tick(); });
  });
  progress.addEventListener("blur", () => { scrubbing = false; });
  volume.addEventListener("input", () => { volumeLabel.textContent = `${volume.value}%`; paintSpeaker(); keepVolumeOpen(); });
  volume.addEventListener("change", () => lazy.LimaBridge.request("audio.volume", { value: Number(volume.value) / 100 }).catch(error => flash(error.message)));
  // One volume control: scroll on the pill.
  let volumeBusy = false;
  music.addEventListener("wheel", async event => {
    event.preventDefault();
    if (volumeBusy) return;
    volumeBusy = true;
    try {
      const current = await lazy.LimaBridge.request("audio.volume");
      const next = Math.max(0, Math.min(1, (current ?? 0.5) + (event.deltaY < 0 ? 0.04 : -0.04)));
      await lazy.LimaBridge.request("audio.volume", { value: next });
      flash(`Volume ${Math.round(next * 100)}%`);
    } catch (error) {
      flash(error.message);
    } finally {
      volumeBusy = false;
    }
  }, { passive: false });

  // Spotify says nothing until the song changes or pauses, so a window that
  // opens (or a runtime that restarts) while it plays asks where it is, and
  // the player and its notes start at once. Quietly: only when macOS already
  // lets Lima ask the player, so it never brings up a prompt by itself.
  const learnPlayers = () => {
    for (const player of ["Spotify", "Music"]) {
      lazy.LimaBridge.request("media.nowPlaying", { player, refresh: true, quietly: true }).then(item => {
        if (item && (!tracks[player] || tracks[player].updatedAt < item.updatedAt)) { tracks[player] = item; choose(); paintTrack(); }
      }).catch(() => {});
    }
  };
  lazy.LimaBridge.onEvent(message => {
    if (message.event === "media.nowPlaying" && ["Spotify", "Music"].includes(message.data?.player)) {
      revision++;
      tracks[message.data.player] = message.data;
      choose();
      paintTrack();
    } else if (message.event === "host.connected") learnPlayers();
  });
  learnPlayers();
  attachServices(win, dock, rail, spotify, visible => {
    musicVisible = visible;
    if (!visible) music.removeAttribute("data-open");
    choose();
    paintTrack();
  });
}

function attachServices(win, dock, rail, spotify, hideSpotify) {
  const doc = win.document;
  const main = dock.querySelector("#lima-dock-float") ?? dock.querySelector("#lima-dock-main");
  const privateMode = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  const pref = "lima.sidebar.shortcuts";
  const settingsURL = section => `about:lima?view=integrations&section=${section}`;
  const gmailURL = "https://mail.google.com/mail/u/0/#inbox";
  const calendarURL = "https://calendar.google.com/calendar/u/0/r";
  const launch = url => lazy.LimaTabs.openOrFocus(win, url);
  const notice = el(doc, "div", { class: "lima-services-notice", hidden: true });
  main.prepend(notice);
  let snapshot = null;
  let tabStatus = {};
  const keptLoaded = new Set();
  const meetingNotices = new Map();
  let noticeKind;
  let dismissTimer;
  function jump(name) {
    const service = name === "inbox" ? "mail" : "calendar";
    const essential = googleEnabled() ? googleEssentialTabs(win)[service] : null;
    if (essential) {
      win.gBrowser.selectedTab = essential.tab;
      closeNotice();
    } else if (snapshot?.[service] === "connected") {
      launch(name === "inbox" ? gmailURL : calendarURL);
      closeNotice();
    } else launch(settingsURL("google"));
  }
  const control = (label, icon, run) => el(doc, "button", { title: label, "aria-label": label, onclick: run }, glyph(doc, icon));
  const inbox = control("Gmail", "inbox", () => jump("inbox"));
  const calendar = control("Google Calendar", "calendar", () => jump("calendar"));
  const grammar = control("Grammar settings", "grammar", () => launch(settingsURL("grammar")));
  const downloads = lazy.LimaDownloads.attach(win, dock);
  const tools = control("Tools: everything Lima can do", "app", () => launch("about:lima?view=tools"));
  const notes = control("Notes", "notebook", () => launch("about:lima?view=notes"));
  notes.id = "lima-notes-shortcut";
  const history = control("History", "history", () => openUtilities(history, [
    ...(!privateMode ? [["Browsing Rewind", "history", () => launch("about:lima?view=rewind")]] : []),
    ["Show All History", "history", () => win.PlacesCommandHook.showPlacesOrganizer("History")],
  ]));
  // More: the tools that live only here, then any other tool you took out
  // of the bar. Each can be dragged out of the menu to wherever it should
  // sit (LimaCustomizeDrag); one of the others can also be chosen to go back.
  const more = control("More", "more", () => {
    const { hidden } = layout();
    const showing = id => (!hidden.has(id) || !!lazy.LimaCustomizeDrag.placedShortcut(doc, id));
    const allowed = id => !privateMode || ["downloads", "history", "more", "bookmarks"].includes(id);
    const away = Object.keys(CORE_ICONS).filter(id => allowed(id) && !showing(id));
    openUtilities(more, [...Object.keys(extra).filter(id => !privateMode || id === "bookmarks")
      .map(id => [UTILITY_SHORTCUTS[id], extra[id][0], extra[id][1], id]),
    // Automations, a tool of its own (round 7).
    ...(!privateMode ? [["Automations", "bolt", () => launch("about:lima?view=automations")]] : []),
    // Lock Lima (LimaCensor); also ⌘K and ⌃⌘H.
    lazy.LimaCensor.on ? ["Unlock Lima…", "lock", () => lazy.LimaCensor.set(false, { win })]
      : ["Lock Lima", "lock", () => lazy.LimaCensor.set(true, { win })]],
    away.map(id => [UTILITY_SHORTCUTS[id], CORE_ICONS[id], () => lazy.LimaCustomizeDrag.restoreShortcut(win, id), id]));
  });
  history.setAttribute("aria-haspopup", "menu");
  more.setAttribute("aria-haspopup", "menu");
  const extra = {
    integrations: ["integrations", () => launch("about:lima?view=integrations&section=connections")],
    bookmarks: ["bookmark", () => win.PlacesCommandHook.showPlacesOrganizer("AllBookmarks")],
    screenshot: ["studio", () => launch("about:lima?tool=screenshot.region")],
    scan: ["screen", () => { lazy.scanScreenText(win).catch(error => failed(win, "Scan Text", error)); }],
    clipboard: ["copy", () => lazy.LimaSearchPanel.open(win, "", { target: "clipboard" })],
    settings: ["settings", () => launch("about:lima?view=integrations")],
  };
  const popup = doc.createElementNS(XUL, "menupopup");
  popup.id = "lima-utility-menu";
  (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(popup);
  /** A tool's menu, opened from where the tool sits now (above it in the
   * bar, below it at the top of the sidebar or in the toolbar). Items with
   * a tool id can be dragged out to place that tool; `away` are tools you
   * took out, listed under "Add to the bar". */
  function openUtilities(anchor, actions, away = []) {
    const item = ([label, icon, run, id]) => {
      const node = doc.createElementNS(XUL, "menuitem");
      node.className = "menuitem-iconic lima-menuitem";
      node.setAttribute("label", label);
      node.setAttribute("image", MENU_ICON(icon));
      if (id) {
        node.setAttribute("data-lima-shortcut", id);
        node.setAttribute("tooltiptext", "Drag to place it in the bar, the top of the sidebar or the toolbar");
      }
      node.addEventListener("command", run);
      return node;
    };
    const nodes = actions.map(item);
    if (away.length) {
      const heading = doc.createElementNS(XUL, "menuitem");
      heading.className = "lima-menu-caption";
      heading.setAttribute("label", "Add to the bar");
      heading.disabled = true;
      nodes.push(doc.createElementNS(XUL, "menuseparator"), heading, ...away.map(item));
    }
    popup.replaceChildren(...nodes);
    popup.openPopup(anchor, lazy.LimaCustomizeDrag.popupPosition(anchor), 0, 0, false, false);
  }
  // The tools More can bring back once you've taken them out.
  const CORE_ICONS = { notes: "notebook", downloads: "download", history: "history", tools: "app", inbox: "inbox", calendar: "calendar",
    spotify: "audio", grammar: "grammar" };
  const buttons = { notes, downloads, history, more, tools, inbox, calendar, spotify, grammar,
    ...Object.fromEntries(Object.entries(extra).map(([id, [icon, run]]) => [id, control(UTILITY_SHORTCUTS[id], icon, run)])) };

  function layout() {
    let stored;
    try { stored = JSON.parse(Services.prefs.getStringPref(pref, "{}")); } catch {}
    return utilityLayout(stored);
  }

  function paintRail() {
    const { order, hidden } = layout();
    const allowed = id => !privateMode || ["downloads", "history", "more", "bookmarks"].includes(id);
    // A shortcut dragged to the top of the sidebar or the toolbar lives in a
    // CustomizableUI item there (LimaCustomizeDrag); the bar keeps the rest.
    const placed = id => lazy.LimaCustomizeDrag.placedShortcut(doc, id);
    const visible = order.filter(id => !hidden.has(id) && allowed(id) && !placed(id));
    const current = doc.activeElement;
    for (const [id, button] of Object.entries(buttons)) {
      button.dataset.limaShortcut = id;
      const holder = allowed(id) ? placed(id) : null;
      if (holder) { if (holder.firstElementChild !== button) holder.replaceChildren(button); }
    }
    hideSpotify(visible.includes("spotify") || !!placed("spotify"));
    rail.replaceChildren(...visible.map(id => buttons[id]));
    if (current?.isConnected && (rail.contains(current) || current.closest?.(".lima-shortcut-item"))) current.focus();
  }
  win.limaPaintRail = paintRail;

  // Sinks away, then the next queued email (if any) rises in its place.
  function closeNotice() {
    win.clearTimeout(dismissTimer);
    sinkAway(notice, { flow: true, done: () => win.setTimeout(paint, 120) });
  }

  /* A meeting reminder: Calendar and when on top, the meeting in full (two
   * lines), how soon, and real buttons. It stays while the pointer is on it.
   * New mail never pops up here: the Gmail button's unread mark and Today
   * show it, so mail doesn't pull you away from what you're doing. */
  function remind(kind, title, detail, action, duration, extra) {
    noticeKind = kind;
    const meeting = kind.startsWith("meeting");
    notice.setAttribute("role", "status");
    notice.dataset.kind = kind;
    action.classList.add("lima-reminder-primary");
    notice.replaceChildren(
      el(doc, "div", { class: "lima-reminder-head" },
        el(doc, "span", { class: "lima-reminder-icon", "aria-hidden": "true" }, glyph(doc, meeting ? "calendar" : "inbox")),
        el(doc, "span", { class: "lima-reminder-source", text: meeting ? "Calendar" : "Gmail" }),
        el(doc, "span", { class: "lima-reminder-when", text: kind === "meeting-start" ? "Now" : meeting ? "Up next" : "New" }),
        control("Dismiss reminder", "close", closeNotice)),
      el(doc, "div", { class: "lima-reminder-copy" }, el(doc, "strong", { text: title }),
        el(doc, "span", { class: "lima-reminder-detail", text: detail })),
      el(doc, "div", { class: "lima-reminder-actions" }, action, extra));
    popIn(notice, { flow: true });
    win.clearTimeout(dismissTimer);
    const later = ms => { win.clearTimeout(dismissTimer); dismissTimer = win.setTimeout(closeNotice, ms); };
    notice.onmouseenter = () => win.clearTimeout(dismissTimer);
    notice.onmouseleave = () => later(3500);
    later(duration);
  }

  function meetingReminder(meeting, started) {
    // A video call joins in one click; anything else opens in Calendar.
    const open = meeting.joinURL
      ? el(doc, "button", { onclick: () => { launch(meeting.joinURL); closeNotice(); } }, "Join")
      : el(doc, "button", { onclick: () => { launch(meeting.link || calendarURL); closeNotice(); } }, "Open Calendar");
    const minutes = Math.max(1, Math.ceil((meeting.startsAt - Date.now()) / 60000));
    const time = at => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const span = meeting.endsAt ? `${time(meeting.startsAt)} – ${time(meeting.endsAt)}` : time(meeting.startsAt);
    const details = meeting.joinURL && meeting.link
      ? el(doc, "button", { class: "ghost", onclick: () => { launch(meeting.link); closeNotice(); } }, "Details") : null;
    remind(started ? "meeting-start" : "meeting-soon", meeting.title, started ? span : `In ${minutes} min · ${span}`,
      open, started ? 45000 : 12000, details);
  }

  function paint() {
    // Read from the Gmail and Calendar tabs in this window, nothing else.
    const result = {};
    if (tabStatus.mail) Object.assign(result, { mail: "connected", unread: tabStatus.mail.unread, mailReconnect: false });
    if (tabStatus.calendar && result.calendar !== "connected") Object.assign(result, {
      calendar: "connected", meetings: tabStatus.calendar.meetings, calendarReconnect: false,
    });
    if (tabStatus.mail || tabStatus.calendar) result.enabled = true;
    snapshot = result;
    const count = result.unread ?? 0;
    inbox.toggleAttribute("lima-reconnect", result.enabled && result.mailReconnect);
    calendar.toggleAttribute("lima-reconnect", result.enabled && result.calendarReconnect);
    inbox.toggleAttribute("lima-unread", result.mail === "connected" && count > 0);
    const now = Date.now();
    const meetings = result.meetings ?? (result.meeting ? [result.meeting] : []);
    calendar.toggleAttribute("lima-upcoming", meetings.some(meeting => meeting.startsAt > now && meeting.startsAt <= now + 600000));
    inbox.title = result.mailReconnect ? "Reconnect Gmail" : count > 0 ? `Gmail · ${count} unread` : "Gmail";
    calendar.title = result.calendarReconnect ? "Reconnect Google Calendar" : "Google Calendar";
    inbox.setAttribute("aria-label", inbox.title);
    calendar.setAttribute("aria-label", calendar.title);
    if (!result.enabled) { closeNotice(); return; }
    for (const [key, time] of meetingNotices) if (now - time > 86400000) meetingNotices.delete(key);
    if (!(doc.hasFocus() || Services.focus.activeWindow === win)) return;
    if (result.calendar === "connected" && calendar.isConnected) {
      for (const started of [true, false]) {
        if (!notice.hidden && noticeKind === "meeting-start") break;
        const meeting = meetings.find(item => {
          if (item.allDay) return false;
          const offset = item.startsAt - now;
          const key = `${item.startsAt}:${item.title}:${started}`;
          return !meetingNotices.has(key) && (started
            ? offset <= 0 && offset >= -120000 && (item.endsAt == null || item.endsAt > now)
            : offset > 0 && offset <= 600000);
        });
        if (meeting) {
          meetingNotices.set(`${meeting.startsAt}:${meeting.title}:${started}`, now);
          meetingReminder(meeting, started);
          return;
        }
      }
    }
  }

  let readingTabs = false;
  async function refreshTabs() {
    if (privateMode || doc.hidden || readingTabs) return;
    readingTabs = true;
    try {
      tabStatus = await refreshGoogleEssentials(win, keptLoaded);
      win.limaGoogleEssentialStatus = { mail: Boolean(tabStatus.mail), calendar: Boolean(tabStatus.calendar) };
      paint();
    } finally { readingTabs = false; }
  }
  // Gmail and Calendar tabs you aren't on never pull you to them.
  quietGoogleTabs(win);
  const tabEvents = ["TabSelect", "TabOpen", "TabClose", "TabAttrModified", "SSTabRestored"];
  let refreshTimer;
  const scheduleTabs = () => {
    win.clearTimeout(refreshTimer);
    refreshTimer = win.setTimeout(refreshTabs, 450);
  };
  for (const event of tabEvents) win.gBrowser.tabContainer.addEventListener(event, scheduleTabs);
  doc.addEventListener("visibilitychange", scheduleTabs);
  // Polls only while Gmail and Calendar are connected: with them off, an
  // idle window has no timers here.
  let tabTimer = null;
  let clock = null;
  const syncTimers = () => {
    const on = googleEnabled() && !privateMode;
    if (on && !tabTimer) {
      tabTimer = win.setInterval(refreshTabs, 5000);
      clock = win.setInterval(() => { if (!privateMode && !doc.hidden && snapshot?.enabled) paint(); }, 3000);
    } else if (!on && tabTimer) {
      win.clearInterval(tabTimer);
      win.clearInterval(clock);
      tabTimer = clock = null;
    }
  };
  const googleChanged = () => { syncTimers(); scheduleTabs(); };
  syncTimers();
  Services.prefs.addObserver(pref, paintRail);
  Services.prefs.addObserver(GOOGLE_PREF, googleChanged);
  win.addEventListener("focus", () => { paint(); scheduleTabs(); });
  win.addEventListener("unload", () => {
    Services.prefs.removeObserver(pref, paintRail);
    Services.prefs.removeObserver(GOOGLE_PREF, googleChanged);
    win.clearInterval(tabTimer);
    win.clearInterval(clock);
    win.clearTimeout(refreshTimer);
    for (const event of tabEvents) win.gBrowser.tabContainer.removeEventListener(event, scheduleTabs);
    win.clearTimeout(dismissTimer);
  }, { once: true });
  paintRail();
  refreshTabs();
}

// MARK: Folder behaviour

function attachFolderBehaviour(win) {
  const doc = win.document;
  // Folder icons: Zen's Change Icon picker, with emoji too, drawn in Lima's
  // style. Zen stores the choice with the folder; it's painted on restore.
  const privateWindow = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  // A subfolder without a colour takes its parent's, so a folder's
  // colours are painted with everything inside it.
  const paint = folder => {
    paintFolderIcon(folder);
    if (!privateWindow) paintFolderTree(folder);
  };
  const paintAll = () => { for (const folder of doc.querySelectorAll("zen-folder")) paint(folder); };
  win.addEventListener("TabGroupUpdate", event => paint(event.target));
  win.addEventListener("TabGroupCreate", event => paint(event.target));
  // A folder moved in or out of another may now inherit a different colour.
  let colorFrame = 0;
  const repaintColors = () => {
    if (privateWindow || colorFrame) return;
    colorFrame = win.requestAnimationFrame(() => {
      colorFrame = 0;
      for (const folder of doc.querySelectorAll("zen-folder")) paintFolderColor(folder);
    });
  };
  for (const type of ["TabGroupMoved", "TabGrouped", "TabUngrouped", "TabGroupRemoved"]) win.addEventListener(type, repaintColors);
  win.gZenStartup?.promiseInitialized?.then(() => { paintAll(); win.setTimeout(paintAll, 1500); win.setTimeout(paintAll, 5000); }, () => {});
  const folderMenu = doc.getElementById("zenFolderActions");
  folderMenu?.addEventListener("command", event => {
    if (event.target.id !== "context_zenFolderChangeIcon") return;
    const folder = contextFolder(win, folderMenu);
    if (!folder || !win.gZenEmojiPicker) return;
    event.stopImmediatePropagation();
    let current = "";
    try { current = folder.iconURL; } catch {}
    const choose = icon => {
      // An emoji arrives as the character itself; draw it as an image.
      const url = !icon ? null : /^(chrome|resource|data|moz-extension):/.test(icon) ? icon : folderIconURL(icon);
      setFolderIcon(win, folder, url);
    };
    // Lima's own line icons come first in Zen's icon page.
    const withdraw = offerLimaIcons(doc.getElementById("PanelUI-zen-emojis-picker"), choose);
    const picked = win.gZenEmojiPicker.open(folder.icon, {
      onlySvgIcons: false,
      allowNone: Boolean(current),
      closeOnSelect: true,
      onSelect: choose,
    });
    if (picked) picked.catch(() => {});
    else withdraw?.();
  }, true);
  // The tab list only scrolls up and down. Revealing a deeply nested tab
  // could scroll it sideways too, cutting off the start of every row.
  const pinned = new WeakSet();
  const pinHorizontalScroll = () => {
    for (const host of doc.querySelectorAll("#tabbrowser-arrowscrollbox, .workspace-arrowscrollbox")) {
      const box = host.scrollbox;
      if (!box || pinned.has(box)) continue;
      pinned.add(box);
      box.addEventListener("scroll", () => { if (box.scrollLeft) box.scrollLeft = 0; }, { passive: true });
      if (box.scrollLeft) box.scrollLeft = 0;
    }
  };
  win.gZenStartup?.promiseInitialized?.then(pinHorizontalScroll, () => {});
  win.addEventListener("ZenWorkspacesUIUpdate", pinHorizontalScroll);
}

// MARK: Selecting several folders and tabs

/* ⌘-click folders (as with tabs) to select several, then right-click → Delete
 * Selected or press Delete. Workspaces and Lima's own folders aren't
 * selectable: a workspace is archived, not deleted. */
function attachMultiSelect(win) {
  const doc = win.document;
  const selectable = folder => folder?.isZenFolder && !["lima-workspace", "lima-tabs", "lima-images", "lima-agents", "lima-agent", "lima-notebook", "lima-section"]
    .some(name => folder.hasAttribute(name)) && !folder.querySelector("zen-folder[lima-workspace]");
  const folders = () => [...doc.querySelectorAll("zen-folder[lima-selected]")].filter(folder => folder.isConnected);
  const tabs = () => win.gBrowser.multiSelectedTabsCount > 1 || folders().length ? win.gBrowser.selectedTabs.filter(tab => !tab.hasAttribute("zen-empty-tab")) : [];
  const clear = () => { for (const folder of folders()) folder.removeAttribute("lima-selected"); };

  doc.addEventListener("click", event => {
    if (event.button !== 0) return;
    const label = event.target.closest?.("#navigator-toolbox zen-folder > .tab-group-label-container");
    const folder = label?.parentElement;
    const toggle = (event.metaKey || event.ctrlKey) && !event.altKey && label && !event.target.closest("input");
    if (toggle && selectable(folder)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      folder.toggleAttribute("lima-selected");
      // The page you're on joins the selection, as when ⌘-clicking tabs.
      if (folders().length && !win.gBrowser.selectedTab.multiselected) win.gBrowser.addToMultiSelectedTabs(win.gBrowser.selectedTab);
      return;
    }
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && event.target.closest?.("#navigator-toolbox")) clear();
  }, true);

  /** Delete N Selected: the folders, their tabs and nesting, and the tabs
   * chosen with them go in one run, with Undo in the toast (no question),
   * as Close Folder and Tabs does. */
  async function deleteSelected() {
    const chosenFolders = folders().filter(selectable);
    // Tabs inside a chosen folder go with it.
    const chosenTabs = tabs().filter(tab => !chosenFolders.some(folder => folder.contains(tab)));
    if (!chosenFolders.length && !chosenTabs.length) return;
    clear();
    const outer = chosenFolders.filter(folder => !chosenFolders.some(other => other !== folder && other.contains(folder)));
    const name = String(outer[0]?.label || "Folder");
    await lazy.act(win, "Delete Selected", () => cleanupModule().closeFolders(win, outer, { tabs: chosenTabs }), done => {
      const title = outer.length === 1 && done.folders === 1 ? `${name} deleted`
        : done.folders ? `${plural(done.folders, "folder")} deleted` : `${plural(done.closed)} closed`;
      const detail = [done.folders && done.closed && `${plural(done.closed)} closed`, done.kept && `${done.kept} in use, kept`].filter(Boolean).join(" · ");
      return { title, detail };
    });
  }

  const count = () => folders().length + tabs().length;
  const addItem = (popup, id) => {
    if (!popup || doc.getElementById(id)) return;
    const menuitem = doc.createXULElement("menuitem");
    menuitem.id = id;
    menuitem.className = "lima-menuitem menuitem-iconic";
    menuitem.setAttribute("image", MENU_ICON("trash"));
    menuitem.addEventListener("command", () => deleteSelected());
    popup.prepend(menuitem);
    popup.addEventListener("popupshowing", event => {
      if (event.target !== popup) return;
      const n = count();
      // In the tab menu, Firefox's Close Tabs covers tabs alone.
      menuitem.hidden = n < 2 || (id === "lima-delete-selected-tab" && !folders().length);
      menuitem.setAttribute("label", `Delete ${n} Selected`);
    });
  };
  addItem(doc.getElementById("zenFolderActions"), "lima-delete-selected-folder");
  addItem(doc.getElementById("tabContextMenu"), "lima-delete-selected-tab");

  win.addEventListener("keydown", event => {
    if (!["Delete", "Backspace"].includes(event.key) || event.metaKey || event.altKey || event.ctrlKey || !folders().length) return;
    const focused = doc.activeElement;
    if (focused?.closest?.("input, textarea, [contenteditable], browser") || focused?.localName === "browser") return;
    event.preventDefault();
    deleteSelected();
  }, true);
}

// MARK: Keys
//
// Quick Note (⌥⌘N), Save to Notebook (⌥⌘S) and commands (⌘K) are <key>
// elements in LimaShortcuts.

// MARK: Tabs header
//
// On Zen's separator between pinned and temporary tabs: the "Tabs" label,
// the broom (Cleanup; its arrow opens Review and the rest) and Clear All.
// It shows only while there are temporary tabs (sidebar-cleanup.css). New
// Tab is Zen's own row after the temporary tabs. A container's temporary
// tabs have the same header, whose buttons reach that container's only
// (limaContainerTabsBar, which LimaContainers places in its folder).

const cleanupModule = () => ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs").LimaTabCleanup;
const plural = (number, noun = "tab") => `${number} ${noun}${number === 1 ? "" : "s"}`;

/** Undoes a cleanup, and says if something you've changed since was left. */
export async function undoCleanup(win, id) {
  const { restored = 0, kept } = await cleanupModule().undo(win, id);
  showSidebarNotice(win, { title: restored ? `${plural(restored)} back` : "Undone", detail: kept ? `${kept} changed since, left as ${kept === 1 ? "it is" : "they are"}` : "" });
}

/** Clear All kept these calls: each shows a small lock for a moment. */
function showKept(win, tabs) {
  for (const tab of tabs) {
    if (!tab?.isConnected || tab.closing) continue;
    tab.removeAttribute("lima-kept");
    void tab.getBoundingClientRect();
    tab.setAttribute("lima-kept", "");
    win.setTimeout(() => tab.removeAttribute("lima-kept"), 1900);
  }
}

/** "18 tabs cleared · Undo", and what stayed when something did: "1 call
 * kept", "3 kept: 1 call, 2 playing" (keptWords). */
function clearedToast(win, { closed, keptKinds = {}, keptTabs = [] }, undo) {
  if (keptTabs.length) showKept(win, keptTabs);
  const detail = keptWords(keptKinds);
  if (!closed) {
    showSidebarNotice(win, { title: "Nothing to clear", detail });
    return;
  }
  showSidebarNotice(win, { title: `${plural(closed)} cleared`, detail, actions: [["Undo", undo]] });
}

/** What a Cleanup did, as a title with a count and a short detail:
 * "20 tabs in 6 groups" · "2 duplicates and 3 empty tabs closed". */
export function cleanupWords(done) {
  // One kind of tab closed is named; a mix is just a count.
  const total = done.closed || 0;
  const closed = !total ? "" : done.duplicates === total ? `${plural(total, "duplicate")} closed`
    : done.blank === total ? `${plural(total, "empty tab")} closed` : `${plural(total)} closed`;
  const parts = [
    done.sorted && (done.categories ? `${plural(done.sorted)} in ${plural(done.categories, "group")}` : `${plural(done.sorted)} grouped`),
    closed,
    done.filed && `${done.filed} filed by rules`,
    done.learned && `${done.learned} filed the way you do`,
    done.emptyGroups && `${plural(done.emptyGroups, "empty group")} removed`,
  ].filter(Boolean);
  return parts.length ? { title: parts[0][0].toUpperCase() + parts[0].slice(1), detail: parts.slice(1).join(" · ") } : null;
}

/** ⌘K: "Close Temporary Tabs in All Windows". Clears every window's
 * temporary tabs at once (work in progress stays, as with Clear All), with
 * one Undo for all of them: no question first. */
export async function closeTemporaryTabsInAllWindows(win) {
  const LimaTabCleanup = cleanupModule();
  // Regular windows (and this one, if it's private); not Mini Lima.
  const windows = [...Services.wm.getEnumerator("navigator:browser")].filter(other => !other.closed && other.gBrowser &&
    !other.document.documentElement.hasAttribute("lima-mini") && (other === win || !lazy.PrivateBrowsingUtils.isWindowPrivate(other)));
  const runs = [];
  const keptKinds = {};
  let closed = 0, kept = 0;
  for (const other of windows) {
    try {
      const done = await LimaTabCleanup.clear(other);
      if (done.closed) runs.push([other, done.id]);
      closed += done.closed;
      kept += done.kept ?? 0;
      for (const [kind, count] of Object.entries(done.keptKinds ?? {})) keptKinds[kind] = (keptKinds[kind] ?? 0) + count;
      showKept(other, done.keptTabs ?? []);
    } catch (error) { log(`clear window: ${error}`); }
  }
  const undo = async () => {
    for (const [other, id] of runs) if (!other.closed) await LimaTabCleanup.undo(other, id);
    showSidebarNotice(win, { title: "Tabs back" });
  };
  const detail = [keptWords(keptKinds), windows.length > 1 && `${windows.length} windows`].filter(Boolean).join(" · ");
  if (closed) showSidebarNotice(win, { title: `${plural(closed)} cleared`, detail, actions: [["Undo", undo]] });
  else showSidebarNotice(win, { title: "Nothing to clear", detail: keptWords(keptKinds) });
  return { closed, kept, runs: runs.map(([, id]) => id) };
}

/** How many temporary tabs a Space has below its Tabs header (groups and
 * split views included; empty new tabs, Glance previews and closing tabs
 * not): what Clear All closes. A container's have a header of their own. */
export function temporaryCount(space) {
  if (!space) return 0;
  return [...space.querySelectorAll(".zen-workspace-normal-tabs-section .tabbrowser-tab")].filter(tab => !tab.closing && !tab.pinned &&
    !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab") && !tab.hasAttribute("zen-essential")).length;
}

function attachTabsBar(win) {
  const doc = win.document;
  const privateMode = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  const button = (className, label, icon, run) => {
    const node = el(doc, "button", { class: `lima-tabs-bar-button ${className}`, title: label, "aria-label": label }, glyph(doc, icon));
    node.addEventListener("click", event => {
      event.stopPropagation();
      try { run(node, event); } catch (error) { failed(win, label, error); }
    });
    return node;
  };
  let busy = false;
  // The broom tints with the accent while it works, and shows a check only
  // when something changed.
  // `within` is a container's folder, or null for the window's own header.
  const barsOf = within => within ? [...within.querySelectorAll(".lima-container-tabs")] : [...doc.querySelectorAll("[lima-tabs-bar]")];
  const sweep = async (run, within = null) => {
    if (busy) return;
    busy = true;
    const brooms = barsOf(within).flatMap(bar => [...bar.querySelectorAll(".lima-tabs-bar-clean")]);
    const show = (state, icon) => {
      for (const node of brooms) {
        if (state) node.dataset.state = state; else delete node.dataset.state;
        node.querySelector(".lima-glyph").style.maskImage = `url("${ICON(icon)}")`;
      }
    };
    show("sweeping", "broom");
    const swept = new Promise(resolve => win.setTimeout(resolve, 420));
    let changed = false;
    try { changed = await run(); } finally {
      busy = false;
      await swept;
      if (!busy) {
        show(changed ? "done" : "", changed ? "check" : "broom");
        if (changed) win.setTimeout(() => { if (!busy) show("", "broom"); }, 1200);
      }
    }
  };
  const cleanUp = (within = null) => sweep(async () => {
    const done = await cleanupModule().tidy(win, { within });
    const words = cleanupWords(done);
    if (words) showSidebarNotice(win, { ...words, actions: [["Undo", () => undoCleanup(win, done.id)]] });
    else showSidebarNotice(win, { title: "Already tidy" });
    return !!words;
  }, within).catch(error => failed(win, "Clean Up", error, () => cleanUp(within)));
  // One Clear All at a time: a double click clears once, and its toast
  // (with Undo) isn't replaced by "Nothing to clear".
  let clearing = null;
  const clear = (within = null) => clearing ??= (async () => {
    const buttons = barsOf(within).flatMap(bar => [...bar.querySelectorAll(".lima-tabs-bar-clear")]);
    for (const node of buttons) node.dataset.state = "clearing";
    try {
      const done = await cleanupModule().clear(win, { within });
      clearedToast(win, done, () => undoCleanup(win, done.id));
      return done.closed > 0;
    } finally {
      for (const node of buttons) delete node.dataset.state;
      clearing = null;
    }
  })().catch(error => failed(win, "Clear All", error, () => clear(within)));
  win.limaClearTemporaryTabs = () => clear();
  win.limaCleanUpTabs = () => cleanUp();
  win.limaCloseTemporaryTabsInAllWindows = () => closeTemporaryTabsInAllWindows(win).catch(error => failed(win, "Close Temporary Tabs", error, win.limaCloseTemporaryTabsInAllWindows));
  // After a restart this window has no runs to undo; the last Clear All
  // (in the past day, not yet restored) still comes back from Browsing Rewind,
  // in its order and groups, with each page's history and what you typed.
  const lastCleared = async () => {
    if (privateMode) return null;
    const records = await lazy.LimaBridge.request("browsing.list", { limit: 400 }).catch(() => []);
    const last = records.find(entry => entry.reason === "clear" && !entry.restoredAt && entry.groupId && Date.now() - entry.at < 86_400_000);
    return last?.groupId ?? null;
  };
  const undoLast = async () => {
    const [last] = cleanupModule().recent(win);
    if (last) return undoCleanup(win, last.id).catch(error => failed(win, "Undo Cleanup", error, undoLast));
    const batch = await lastCleared();
    if (!batch) { showSidebarNotice(win, { title: "Nothing to undo" }); return; }
    try {
      const { restored } = await cleanupModule().restoreCleared(win, batch);
      showSidebarNotice(win, { title: restored ? `${plural(restored)} back` : "Already open" });
    } catch (error) { failed(win, "Restore Last Clear All", error, undoLast); }
  };
  win.limaUndoLastCleanup = undoLast;
  const menu = doc.createElementNS(XUL, "menupopup");
  menu.id = "lima-cleanup-menu";
  menu.addEventListener("popupshowing", event => {
    if (event.target !== menu) return;
    const undoItem = doc.getElementById("lima-cleanup-undo");
    const recent = cleanupModule().recent(win).length > 0;
    const line = doc.getElementById("lima-cleanup-undo-separator");
    undoItem.setAttribute("label", "Undo Last Cleanup");
    undoItem.hidden = line.hidden = !recent;
    if (!recent) lastCleared().then(batch => {
      if (!batch || !menu.state?.startsWith?.("show") && menu.state !== "open") return;
      undoItem.setAttribute("label", "Restore Last Clear All");
      undoItem.hidden = line.hidden = false;
    });
  });
  // The arrow's menu: Review Cleanup, Group Tabs, Archive Inactive Tabs and
  // Cleanup Settings, and Undo while there's something to undo.
  const groupOnly = (within = null) => sweep(async () => {
    const done = await cleanupModule().tidy(win, { groupOnly: true, within });
    const words = cleanupWords(done);
    if (words) showSidebarNotice(win, { ...words, actions: [["Undo", () => undoCleanup(win, done.id)]] });
    else showSidebarNotice(win, { title: "Nothing to group" });
    return !!words;
  }, within).catch(error => failed(win, "Group Tabs", error, () => groupOnly(within)));
  const archive = (within = null) => sweep(async () => {
    const done = await cleanupModule().archiveInactive(win, { within });
    const archived = done?.archived ?? 0;
    if (archived) showSidebarNotice(win, { title: `${plural(archived)} archived`, detail: "In Browsing Rewind", actions: [["Undo", () => undoCleanup(win, done.id)]] });
    else showSidebarNotice(win, { title: "No inactive tabs" });
    return archived > 0;
  }, within).catch(error => failed(win, "Archive Inactive Tabs", error, () => archive(within)));
  win.limaGroupTemporaryTabs = () => groupOnly();
  win.limaArchiveInactiveTabs = () => archive();
  // The container whose arrow opened the menu (null: the window's).
  let menuFor = null;
  const reached = () => menuFor?.isConnected ? menuFor : null;
  for (const entry of [
    // Suggestions for the window beside the sidebar, at once; Review… in it
    // opens the full page with Before and After.
    ["review", "Review Cleanup…", "list", () => { try { lazy.LimaCleanupPanel.open(win, reached()); } catch (error) { failed(win, "Review Cleanup", error); } }],
    ["group", "Group Tabs", "gather", () => groupOnly(reached())],
    ["archive", "Archive Inactive Tabs", "archive", () => archive(reached())],
    ["settings", "Cleanup Settings…", "settings", () => lazy.LimaTabs.openOrFocus(win, "about:lima?view=integrations&section=organization")],
    ["separator"],
    ["undo", "Undo Last Cleanup", "undo", undoLast],
  ]) {
    const [id, label, icon, run] = entry;
    if (id === "separator") {
      const line = doc.createElementNS(XUL, "menuseparator");
      line.id = "lima-cleanup-undo-separator";
      menu.append(line);
      continue;
    }
    const node = doc.createElementNS(XUL, "menuitem");
    node.id = `lima-cleanup-${id}`;
    node.className = "menuitem-iconic lima-menuitem";
    node.setAttribute("label", label);
    node.setAttribute("image", MENU_ICON(icon));
    node.addEventListener("command", run);
    menu.append(node);
  }
  if (!privateMode) (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(menu);
  /** The header's parts: "Tabs" and, after it, how many temporary tabs
   * Clear All would reach, then Cleanup and Clear All. */
  const headerParts = (within = null) => {
    const parts = [el(doc, "span", { class: "lima-tabs-head-title" },
      el(doc, "span", { class: "lima-tabs-head-label", text: "Tabs" }),
      el(doc, "span", { class: "lima-tabs-head-count", "aria-hidden": "true" }))];
    if (!privateMode) {
      // One Cleanup control: the broom and its arrow share one 24 px button.
      const broom = button("lima-tabs-bar-clean", "Clean Up", "broom", (_node, event) => { if (event.detail <= 1) cleanUp(within); });
      // The Mac's language model gets ready while your pointer is on the broom.
      broom.addEventListener("pointerenter", () => lazy.prepareTabSimilarity(), { once: true });
      const more = button("lima-tabs-bar-more", "More Cleanup", "chevron", (anchor, event) => {
        menuFor = within;
        menu.openPopup(anchor.parentElement, "after_end", 0, 2, false, false, event);
      });
      more.setAttribute("aria-haspopup", "menu");
      parts.push(el(doc, "div", { class: "lima-tabs-bar-split", role: "group", "aria-label": "Cleanup" }, broom,
        el(doc, "span", { class: "lima-tabs-bar-hairline", "aria-hidden": "true" }), more));
    }
    const clearAll = button("lima-tabs-bar-clear", "Clear All", "trash", () => clear(within));
    clearAll.title = `Close every temporary tab in this ${within ? "container" : "window"} except the one you're on`;
    clearAll.append(el(doc, "span", { class: "lima-tabs-bar-label", text: "Clear All" }));
    parts.push(clearAll);
    return parts;
  };
  const showCount = (bar, count) => {
    const pill = bar.querySelector(".lima-tabs-head-count");
    if (!pill) return;
    pill.textContent = count ? String(count) : "";
    bar.querySelector(".lima-tabs-head-title")?.setAttribute("aria-label", `Tabs, ${plural(count, "temporary tab")}`);
    bar.querySelector(".lima-tabs-bar-clear")?.setAttribute("aria-label", `Clear All, ${plural(count)}`);
  };
  /** The same header for a container's temporary tabs (LimaContainers
   * places it): made once per folder, its count brought up to date here.
   * Zen leaves `zen-tab-group-start` elements out of a folder's rows. */
  win.limaContainerTabsBar = (folder, count) => {
    let bar = folder.groupContainer.querySelector(":scope > .lima-container-tabs");
    if (!bar) bar = el(doc, "div", { class: "lima-container-tabs zen-tab-group-start" }, ...headerParts(folder));
    showCount(bar, count);
    return bar;
  };
  const decorate = () => {
    for (const bar of doc.querySelectorAll(".pinned-tabs-container-separator:not([lima-tabs-bar])")) {
      bar.setAttribute("lima-tabs-bar", "");
      bar.prepend(...headerParts());
    }
    countTemporary();
  };
  // The count pill: the temporary tabs below this header, groups included,
  // so Clear All's reach is visible before you click.
  let counting = 0;
  const countTemporary = () => {
    if (counting) return;
    counting = win.requestAnimationFrame(() => {
      counting = 0;
      for (const bar of doc.querySelectorAll(".pinned-tabs-container-separator[lima-tabs-bar]")) {
        showCount(bar, temporaryCount(bar.closest("zen-workspace")));
      }
    });
  };
  for (const type of ["TabOpen", "TabClose", "TabPinned", "TabUnpinned", "TabGrouped", "TabUngrouped", "TabMove", "TabGroupRemoved"]) {
    win.gBrowser.tabContainer.addEventListener(type, countTemporary);
  }
  win.addEventListener("ZenWorkspacesUIUpdate", countTemporary);
  win.limaCountTemporaryTabs = countTemporary;
  // Route Zen's alternate entry points through the same protected clear.
  doc.addEventListener("command", event => {
    if ((event.target.getAttribute?.("command") || event.target.id) !== "cmd_zenCloseUnpinnedTabs") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    clear();
  }, true);
  decorate();
  lazy.LimaZen.ready(win).then(decorate).catch(() => {});
  win.addEventListener("ZenWorkspacesUIUpdate", () => decorate());
  win.addEventListener("AfterWorkspacesSessionRestore", () => decorate());
}

/** A new profile's sidebar starts 248 px wide; after that, Zen keeps the
 * width you drag it to (200–360 px). */
function defaultWidth(win) {
  const pref = "lima.sidebar.defaultWidthApplied";
  if (Services.prefs.getBoolPref(pref, false) || win.document.documentElement.hasAttribute("lima-mini")) return;
  const toolbox = win.gNavToolbox;
  if (toolbox && !toolbox.getAttribute("width") && !toolbox.style.width) sidebarWidth(win, 248);
  Services.prefs.setBoolPref(pref, true);
}

export const LimaSidebar = {
  attach(win) {
    hideSpaceControls(win);
    try { defaultWidth(win); } catch (error) { log(`width: ${error}`); }
    try { installMenus(win); } catch (error) { log(`menus: ${error}\n${error.stack}`); }
    // Dragging shortcuts and buttons between the sidebar and the toolbar
    // (before the dock, so shortcuts placed elsewhere find their items).
    try { lazy.LimaCustomizeDrag.install(win); } catch (error) { log(`customize: ${error}\n${error.stack}`); }
    try { attachDock(win); } catch (error) { log(`dock: ${error}\n${error.stack}`); }
    try { attachFolderBehaviour(win); } catch (error) { log(`folders: ${error}\n${error.stack}`); }
    try { attachTabsBar(win); } catch (error) { log(`tabs bar: ${error}\n${error.stack}`); }
    // Sidebar features, one module each (docs/archive/sidebar-workspaces.md).
    const privateWindow = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
    try { lazy.LimaSidebarOrganize.install(win, { privateWindow }); } catch (error) { log(`Organize: ${error}\n${error.stack}`); }
    if (!privateWindow) {
      for (const name of ["Appearance", "Motion"]) {
        try {
          ChromeUtils.importESModule(`resource://lima/LimaSidebar${name}.sys.mjs`)[`LimaSidebar${name}`].install(win);
        } catch (error) { log(`${name}: ${error}\n${error.stack}`); }
      }
    }
    // The call shelf, and a look at what you just closed.
    for (const name of ["Calls", "Peek"]) {
      try {
        ChromeUtils.importESModule(`resource://lima/LimaSidebar${name}.sys.mjs`)[`LimaSidebar${name}`].install(win);
      } catch (error) { log(`${name}: ${error}\n${error.stack}`); }
    }
    try { attachMultiSelect(win); } catch (error) { log(`multiselect: ${error}`); }
    try { lazy.LimaSearchPanel.install(win); } catch (error) { log(`search: ${error}`); }
    try { lazy.LimaUndoHistory.install(win); } catch (error) { log(`undo history: ${error}`); }
  },
};
