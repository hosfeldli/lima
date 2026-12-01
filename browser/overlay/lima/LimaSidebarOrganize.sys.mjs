/* Sidebar menus and drag-to-organize gestures around Zen's native tab rows. */
import { showSidebarNotice, failed } from "resource://lima/LimaSidebar.sys.mjs";
import { tabURL } from "resource://lima/LimaTabs.sys.mjs";
import { preserveFolderDisclosure } from "resource://lima/LimaFolderDisclosure.sys.mjs";

const TAB_TYPE = "application/x-moz-tabbrowser-tab";
const TAB_ROW = ".tabbrowser-tab";
const FOLDER_ROW = ".tab-group-label-container";
const EXPAND_DELAY = 650;
const WORKSPACE_MENU_ITEMS = new Set([
  "lima-folder-chat", "lima-folder-new-chat", "lima-folder-tab", "lima-folder-note", "lima-folder-clear", "lima-folder-cleanup", "lima-folder-rename", "lima-folder-history", "lima-folder-duplicate", "lima-folder-group", "lima-folder-settings",
  "context_zenFolderUnloadAll", "lima-folder-dismiss", "lima-folder-remove", "lima-workspace-menu-more",
]);
function installMenus(win, undo) {
  const doc = win.document;
  const folderMenu = doc.getElementById("zenFolderActions");
  if (folderMenu) {
    const workspaceMore = doc.createXULElement("menu");
    workspaceMore.id = "lima-workspace-menu-more";
    workspaceMore.setAttribute("label", "More");
    const popup = doc.createXULElement("menupopup");
    workspaceMore.append(popup);
    for (const id of ["lima-folder-image", "lima-folder-reveal"]) {
      const item = doc.getElementById(id);
      if (item) popup.append(item);
    }
    folderMenu.insertBefore(workspaceMore, doc.getElementById("lima-folder-dismiss"));
  }
  folderMenu?.addEventListener("popupshowing", event => {
    if (event.target !== folderMenu) return;
    const folder = (folderMenu.triggerNode ?? folderMenu.anchorNode)?.closest?.("zen-folder");
    const workspace = folder?.hasAttribute("lima-workspace");
    const workspaceMore = doc.getElementById("lima-workspace-menu-more");
    workspaceMore.hidden = !workspace || ![...workspaceMore.firstElementChild.children].some(item => !item.hidden);
    for (const item of folderMenu.children) {
      item.toggleAttribute("lima-workspace-menu-extra", !!workspace &&
        !WORKSPACE_MENU_ITEMS.has(item.id) && !item.hasAttribute("lima-sidebar-action"));
    }
  });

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
  return [...new Set(tabs)];
}

function canGroup(tab) {
  return !tab.closing && !tab.splitview && !tab.hasAttribute("zen-essential") &&
    !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab") &&
    !tab.hasAttribute("zen-live-folder-item-id") &&
    (!tab.group || tab.group.isZenFolder && !tab.group.isLiveFolder) &&
    !tab.closest("zen-folder:is([lima-notebook], [lima-section])");
}

function dropTarget(win, event, sources) {
  if (!sources.length) return null;
  const pip = event.target.closest?.("#lima-assistant-toggle");
  if (pip && sources.every(tab => /^(?:https?:|about:lima\?note=)/.test(tabURL(tab)))) return { kind: "pip", row: pip };
  const target = event.target.closest?.(TAB_ROW);
  if (!target || sources.includes(target) || ![target, ...sources].every(canGroup)) return null;
  const workspace = target.closest("zen-folder[lima-workspace]");
  if (sources.some(tab => workspace !== tab.closest("zen-folder[lima-workspace]")) ||
      (workspace && ![...sources, target].every(tab => /^https?:/.test(tabURL(tab))))) return null;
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

export const LimaSidebarOrganize = {
  install(win) {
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
    installMenus(win, undo);

    let preview;
    let hoverFolder;
    let timer;
    const showPreview = row => {
      if (preview === row) return;
      preview?.removeAttribute("lima-organize-drop");
      preview = row;
      preview?.setAttribute("lima-organize-drop", "");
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
      const sources = draggedTabs(win, event);
      const folder = sources.length && event.target.closest?.(FOLDER_ROW)?.parentElement;
      holdToExpand(folder?.isZenFolder ? folder : null);
      const target = dropTarget(win, event, sources);
      showPreview(target?.row);
      if (target) claim(event);
    }, true);
    win.addEventListener("drop", event => {
      const sources = draggedTabs(win, event);
      const target = dropTarget(win, event, sources);
      clear();
      if (!target) return;
      claim(event);
      if (target.kind === "pip") {
        const links = sources.map(tab => `${tab.label}\n${tabURL(tab)}`);
        const draft = `Use these resources:\n\n${links.join("\n\n")}\n\n`;
        win.dispatchEvent(new win.CustomEvent("LimaAssistantOpen", { detail: { draft } }));
        return;
      }
      try {
        pendingUndo = groupTabs(win, sources, target);
        showSidebarNotice(win, { title: "Created tab folder", actions: [["Undo", undo.run]] });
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
