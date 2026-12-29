import { allowsFolderRules, declineRuleOffer, installFolderRules, openFolderRules, recordManualFiling } from "resource://lima/LimaFolderRules.sys.mjs";
/* Sidebar menus and drag-to-organize gestures around Zen's native tab rows. */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  markArranged: "resource://lima/LimaBrowsingRewind.sys.mjs",
  LimaLearning: "resource://lima/LimaLearning.sys.mjs",
  LimaShelf: "resource://lima/LimaShelf.sys.mjs",
});
import { showSidebarNotice, failed } from "resource://lima/LimaSidebar.sys.mjs";
import { placeOf, putAt } from "resource://lima/LimaSidebarPlaces.sys.mjs";
import { LimaSignal } from "resource://lima/LimaSignal.sys.mjs";
import { haptic } from "resource://lima/LimaHaptics.sys.mjs";
import { preserveFolderDisclosure } from "resource://lima/LimaFolderDisclosure.sys.mjs";

const TAB_TYPE = "application/x-moz-tabbrowser-tab";
const TAB_ROW = ".tabbrowser-tab";
const FOLDER_ROW = ".tab-group-label-container";
const EXPAND_DELAY = 650;
function installMenus(win, undo) {
  const doc = win.document;
  // The folder menu itself is LimaFolderMenu's.
  installFolderRules(win);
  const sidebarMenu = doc.getElementById("lima-sidebar-menu");
  if (!sidebarMenu) return;
  const undoItem = doc.createXULElement("menuitem");
  undoItem.id = "lima-sidebar-undo-organize";
  undoItem.setAttribute("label", "Undo Tab Grouping");
  undoItem.hidden = true;
  undoItem.addEventListener("command", undo.run);
  sidebarMenu.insertBefore(undoItem, doc.getElementById("lima-sidebar-reopen"));
  sidebarMenu.addEventListener("popupshowing", event => {
    if (event.target === sidebarMenu) undoItem.hidden = !undo.available();
  });
}

function draggedTabs(win, event) {
  const count = event.dataTransfer?.mozItemCount ?? 0;
  if (!count || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return [];
  const tabs = [];
  for (let index = 0; index < count; index++) {
    let tab;
    try { tab = event.dataTransfer.mozGetDataAt(TAB_TYPE, index); } catch { return []; }
    if (!tab?.matches?.(TAB_ROW) || tab.documentGlobal !== win || !tab.isConnected || tab.closing ||
        tab.hasAttribute("zen-empty-tab") || tab.hasAttribute("zen-glance-tab")) return [];
    tabs.push(tab);
  }
  return [...new Set(tabs.length === 1 && tabs[0].multiselected ? win.gBrowser.selectedTabs : tabs)];
}

function canGroup(tab) {
  return !tab.closing && !tab.splitView && !tab.splitview && !tab.hasAttribute("zen-essential") &&
    !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab") &&
    !tab.hasAttribute("zen-live-folder-item-id") &&
    (!tab.group || tab.group.isZenFolder && !tab.group.isLiveFolder) &&
    !tab.closest("zen-folder:is([lima-notebook], [lima-section])");
}

/** A tab can be dropped onto a folder row from a temporary group (a
 * Cleanup group) too, not only when loose or in another folder. */
function canFile(tab) {
  const group = tab.group;
  if (group && !group.isZenFolder && !group.hasAttribute?.("split-view-group")) {
    return !tab.closing && !tab.splitView && !tab.splitview && !tab.hasAttribute("zen-essential") &&
      !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab") && !tab.hasAttribute("zen-live-folder-item-id");
  }
  return canGroup(tab);
}

function dropTarget(win, event, sources) {
  if (!sources.length) return null;
  const label = event.target.closest?.(FOLDER_ROW);
  const folder = label?.parentElement;
  if (allowsFolderRules(folder) && sources.every(canFile) && sources.some(tab => tab.group !== folder)) {
    const space = folder.getAttribute("zen-workspace-id");
    const { top, height } = win.windowUtils.getBoundsWithoutFlushing(label);
    const position = (event.clientY - top) / height;
    if (position >= .25 && position <= .75 && sources.every(tab => tab.getAttribute("zen-workspace-id") === space)) {
      return { kind: "folder", row: label, folder, space };
    }
  }
  // Shelf tiles go into a folder too. They're in no Space, so any folder shown will do.
  if (label && lazy.LimaShelf.canHold(folder) && sources.every(tab => tab.hasAttribute("zen-essential"))) {
    const { top, height } = win.windowUtils.getBoundsWithoutFlushing(label);
    const position = (event.clientY - top) / height;
    if (position >= .25 && position <= .75) return { kind: "tiles", row: label, folder };
  }
  const target = event.target.closest?.(TAB_ROW);
  if (!target || sources.includes(target) || ![target, ...sources].every(canGroup)) return null;
  const space = target.getAttribute("zen-workspace-id");
  if (sources.some(tab => tab.getAttribute("zen-workspace-id") !== space)) return null;
  const parent = target.group;
  if (parent && !win.gZenFolders.canDropElement({ isZenFolder: true }, target)) return null;
  const { top, height } = win.windowUtils.getBoundsWithoutFlushing(target);
  const position = (event.clientY - top) / height;
  if (!(position >= .25 && position <= .75)) return null;
  return { kind: "group", row: target, space, parent };
}

/** Where a tab is, for `restorePlacement` to put it back. */
export function placement(tab) {
  const siblings = [...tab.parentElement.children];
  const index = siblings.indexOf(tab);
  return {
    tab, group: tab.group, pinned: tab.pinned,
    before: siblings.slice(index + 1).filter(node => !node.hasAttribute("zen-empty-tab")),
    after: siblings.slice(0, index).reverse().filter(node => !node.hasAttribute("zen-empty-tab")),
    parent: tab.parentElement,
  };
}

export function restorePlacement(browser, placement) {
  const { tab, parent, group, pinned, before, after } = placement;
  if (group?.isConnected) preserveFolderDisclosure(group, () => group.addTabs([tab]));
  else browser.ungroupTab(tab);
  if (tab.pinned !== pinned) {
    if (pinned) browser.pinTab(tab);
    else browser.unpinTab(tab);
  }
  const next = before.find(node => node.parentElement === parent && (node.matches(TAB_ROW) || node.isZenFolder));
  const previous = after.find(node => node.parentElement === parent && (node.matches(TAB_ROW) || node.isZenFolder));
  if (next) browser.moveTabBefore(tab, next);
  else if (previous) browser.moveTabAfter(tab, previous);
}

function groupTabs(win, sources, target) {
  const tabs = [target.row, ...sources];
  // From right to left, an adjacent tab we just restored can be the anchor.
  const original = tabs.slice().sort((a, b) => b.index - a.index).map(placement);
  const folder = win.gZenFolders.createFolder(tabs, {
    workspaceId: target.space,
    ...(target.row.pinned ? { insertAfter: target.row } : {}),
  });
  return {
    folder,
    async run() {
      const browser = win.gBrowser;
      for (const location of original) {
        if (location.tab.group === folder) restorePlacement(browser, location);
      }
      // Preserve anything the user added to the folder after creating it.
      if (folder.isConnected && folder.allItems.every(tab => tab.hasAttribute("zen-empty-tab"))) {
        await folder.delete();
        // A nested empty folder can outlast Zen's removal animation.
        if (folder.isConnected && !folder.allItems.length) folder.remove();
      }
    },
  };
}

function moveIntoFolder(win, sources, { folder, space }) {
  const tabs = sources.filter(tab => tab.group !== folder).sort((a, b) => a.index - b.index);
  const original = tabs.map(tab => [tab, placeOf(tab)]);
  try {
    for (const tab of tabs) putAt(win, tab, { parent: folder.id, space, pinned: true, before: [], after: [] });
  } catch (error) {
    for (const [tab, position] of original.toReversed()) if (tab.group === folder) putAt(win, tab, position);
    throw error;
  }
  return {
    folder, domain: recordManualFiling(folder, tabs),
    run() {
      for (const [tab, position] of original.toReversed()) {
        if (tab.isConnected && !tab.closing && tab.group === folder) putAt(win, tab, position);
      }
    },
  };
}

function manualTemporaryGroup(win, tabs) {
  const original = tabs.toSorted((a, b) => a.index - b.index).map(tab => [tab, placeOf(tab)]);
  const group = win.gBrowser.addTabGroup(original.map(([tab]) => tab), {
    label: "Tab group", color: "gray", insertBefore: original[0][0],
  });
  // A group appears among the temporary tabs: its row flashes lime.
  if (group) win.requestAnimationFrame(() => LimaSignal.flash(group));
  haptic(win, "group");
  return {
    folder: group,
    run() {
      for (const [tab, position] of original.toReversed()) {
        if (tab.isConnected && !tab.closing && tab.group === group) putAt(win, tab, position);
      }
    },
  };
}

export const LimaSidebarOrganize = {
  install(win, { privateWindow = false } = {}) {
    let pendingUndo;
    const undo = {
      available: () => !!pendingUndo?.folder.isConnected,
      run: async () => {
        if (!undo.available()) return;
        const action = pendingUndo;
        pendingUndo = null;
        try {
          await action.run();
        } catch (error) {
          pendingUndo ??= action;
          failed(win, "Undo tab grouping", error);
        }
      },
    };
    if (!privateWindow) installMenus(win, undo);
    const selection = () => win.gBrowser.selectedTabs.filter(tab => !tab.pinned && !tab.group && canGroup(tab));
    win.limaCanGroupSelection = () => selection().length >= 2;
    // ⌘K → Undo Tab Grouping.
    win.limaUndoGrouping = undo;
    win.limaGroupSelection = () => {
      const tabs = selection();
      if (tabs.length < 2) return false;
      pendingUndo = manualTemporaryGroup(win, tabs);
      showSidebarNotice(win, { title: "Grouped " + tabs.length + " tabs", actions: [["Undo", undo.run]] });
      return true;
    };
    if (privateWindow) return;

    let preview;
    let hoverFolder;
    let timer;
    // The row a drop lands on, and how many tabs are coming (a badge for two or more).
    const showPreview = (row, count = 0) => {
      if (preview === row && (!row || row.getAttribute("lima-drop-count") === (count > 1 ? String(count) : null))) return;
      preview?.removeAttribute("lima-organize-drop");
      preview?.removeAttribute("lima-drop-count");
      preview = row;
      preview?.setAttribute("lima-organize-drop", "");
      if (count > 1) preview?.setAttribute("lima-drop-count", String(count));
    };
    const holdToExpand = folder => {
      if (folder === hoverFolder) return;
      win.clearTimeout(timer);
      hoverFolder = folder;
      if (folder?.collapsed) {
        timer = win.setTimeout(() => {
          if (folder.isConnected) folder.collapsed = false;
        }, EXPAND_DELAY);
      }
    };
    const clear = () => { showPreview(null); holdToExpand(null); };
    const claim = event => {
      event.preventDefault();
      event.stopImmediatePropagation();
      event.dataTransfer.dropEffect = "move";
    };
    win.addEventListener("dragover", event => {
      // Icons react to what's held over them (LimaIconMotion), even when
      // this claims the drop and nothing after it sees the event.
      try { win.limaIconDragOver?.(event); } catch (error) { Cu.reportError(error); }
      const sources = draggedTabs(win, event);
      const folder = sources.length && event.target.closest?.(FOLDER_ROW)?.parentElement;
      holdToExpand(folder?.isZenFolder ? folder : null);
      const target = dropTarget(win, event, sources);
      showPreview(target?.row, sources.length);
      if (target) claim(event);
    }, true);
    win.addEventListener("drop", event => {
      const sources = draggedTabs(win, event);
      const target = dropTarget(win, event, sources);
      clear();
      if (!target) {
        // Zen reorders the tabs; Cleanup leaves tabs you placed by hand alone.
        if (sources.length && event.target.closest?.("#navigator-toolbox")) {
          lazy.markArranged(sources);
          // A tab Zen drops into a folder was filed by hand (on-device learning).
          const before = new Map(sources.map(tab => [tab, tab.group?.isZenFolder ? tab.group.id : null]));
          win.setTimeout(() => {
            // A tab that landed in another folder snaps in with a tap.
            if (sources.some(tab => tab.group?.isZenFolder && tab.group.id !== before.get(tab))) haptic(win, "snap");
            lazy.LimaLearning.moved(win, sources, before);
          }, 0);
        }
        return;
      }
      claim(event);
      if (target.kind === "tiles") {
        // The drag ends first: moving its tab now could cut it short.
        win.setTimeout(() => { if (lazy.LimaShelf.moveToFolder(win, sources, target.folder)) haptic(win, "snap"); }, 0);
        return;
      }
      try {
        pendingUndo = target.kind === "folder" ? moveIntoFolder(win, sources, target) : groupTabs(win, sources, target);
        haptic(win, target.kind === "folder" ? "snap" : "group");
        if (target.kind === "folder") lazy.LimaLearning.filed(win, sources, target.folder);
        const { domain, folder } = pendingUndo;
        const moved = sources.length;
        // The second drag from one site into a folder: offer, once, to make it a rule.
        const actions = [["Undo", undo.run]];
        if (domain) actions.push(["Remember Rule…", () => openFolderRules(win, folder, { domain })], ["Not for This Site", () => declineRuleOffer(domain)]);
        showSidebarNotice(win, {
          title: target.kind === "folder" ? `${moved} tab${moved === 1 ? "" : "s"} moved to ${folder.label}` : "Folder made",
          detail: domain ? `File ${domain} here automatically?` : "",
          duration: domain ? 10_000 : undefined,
          actions,
        });
      } catch (error) { failed(win, "Group tabs", error); }
    }, true);
    win.addEventListener("dragleave", event => {
      const next = event.relatedTarget;
      if (!next?.closest || !preview?.contains(next)) showPreview(null);
      if (!next?.closest || next.closest(FOLDER_ROW)?.parentElement !== hoverFolder) holdToExpand(null);
    }, true);
    win.addEventListener("dragend", clear, true);
    win.addEventListener("unload", clear, { once: true });
  },
};
