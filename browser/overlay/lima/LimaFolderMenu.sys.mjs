/* The folder menu, built on Zen's own (#zenFolderActions) so its rename,
 * icon picker, unload and live-folder items keep working. It shows, in
 * short groups:
 *
 *   New Tab in Folder · New Folder Inside
 *   Rename · Change Icon… · Folder Color ▸
 *   Move to Folder ▸ · Show as Shelf Section · Make Temporary
 *   Save to Notebook · Copy Links · Clean Up This Folder… · Folder Rules…
 *   Close Folder and Tabs · More ▸ (Duplicate, Merge Into ▸, Flatten, Unload Tabs, Archive)
 *
 * Move to Folder and Merge Into show your folders as they're nested in the
 * sidebar (folderTree). Every change it makes has one Undo in its toast.
 * Zen's Space items stay hidden; Lima shows one sidebar.
 *
 * A container (LimaContainers) has New Tab in Container, Container Color,
 * Clear Container Data…, Close Tabs and Delete Container…, and none of the
 * items that would move tabs in or out behind your back (Make Temporary,
 * Folder Rules, Clean Up This Folder, Merge, Flatten, Show as Shelf Section). */
import { installFolderColors } from "resource://lima/LimaFolderIcons.sys.mjs";
import { allowsFolderRules, matchingRules, openFolderRules } from "resource://lima/LimaFolderRules.sys.mjs";
import { folderSuggestions } from "resource://lima-ui/tab-cleanup.sys.mjs";
import { matchesFolderRule } from "resource://lima-ui/folder-rules.sys.mjs";
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";
import { folderLinks } from "resource://lima-ui/folder-links.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaTabCleanup: "resource://lima/LimaBrowsingRewind.sys.mjs",
  LimaCleanupPanel: "resource://lima/LimaCleanupPanel.sys.mjs",
  LimaContainers: "resource://lima/LimaContainers.sys.mjs",
  LimaSearchPanel: "resource://lima/LimaSearchPanel.sys.mjs",
  LimaShelf: "resource://lima/LimaShelf.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
  tabTitle: "resource://lima/LimaTabs.sys.mjs",
});

// LimaSidebar imports this module, so it's loaded when first used.
Object.defineProperty(lazy, "sidebar", { get: () => ChromeUtils.importESModule("resource://lima/LimaSidebar.sys.mjs") });

const MENU_ICON = name => `resource://lima-ui/icons/menu/${name}.svg`;
const plural = (number, noun = "tab") => `${number} ${noun}${number === 1 ? "" : "s"}`;
/** Zen's items Lima shows, and the label each gets. */
const ZEN_LABELS = [["context_zenFolderRename", "Rename"], ["context_zenFolderChangeIcon", "Change Icon…"],
  ["context_zenFolderUnloadAll", "Unload Tabs"], ["context_zenFolderNewSubfolder", "New Folder Inside"]];
/** Zen's items Lima replaces with ones that can be undone, or doesn't use. */
const ZEN_HIDDEN = ["context_zenFolderDelete", "context_zenFolderUnpack", "context_zenChangeFolderSpace", "context_zenFolderToSpace", "context_zenShareFolder"];

/** The folder a context menu was opened on. */
export function menuFolder(win, popup) {
  const node = popup.triggerNode ?? popup.anchorNode;
  const folder = node?.closest?.("zen-folder");
  if (folder) return folder;
  const tab = win.TabContextMenu?.contextTab;
  return tab?.group?.isZenFolder ? tab.group : null;
}

/** Folders you can file into: Zen folders you made, not live ones or Lima's own. */
const fileable = folder => allowsFolderRules(folder) && !folder.hasAttribute("lima-notebook") && !folder.hasAttribute("lima-section");

/** The folders directly inside `parent` (a folder, or the space for the top level), in sidebar order. */
export function childFolders(win, parent) {
  const scope = parent ?? LimaZen.activeSpace(win);
  return [...scope?.querySelectorAll("zen-folder") ?? []]
    .filter(folder => (folder.parentElement?.closest("zen-folder") ?? null) === (parent ?? null) && fileable(folder));
}

/**
 * Fills `list` with the space's folders laid out as they're nested in the
 * sidebar: a folder with folders inside is a submenu that starts with the
 * folder itself. `skip(folder)` leaves a folder and everything inside it out;
 * `current(folder)` shows it ticked and unavailable; `choose(folder | null)`
 * acts. `top` adds a Top Level item first; `extra` nodes go last.
 */
export function folderTree(win, list, { skip = () => false, current = () => false, choose, top = null, extra = [] }) {
  const doc = list.ownerDocument;
  const entry = (folder, label = folder.label || "Untitled folder") => {
    const node = doc.createXULElement("menuitem");
    node.setAttribute("label", label);
    node.classList.add("menuitem-iconic", "lima-menuitem", "lima-folder-tree-item");
    node.setAttribute("image", MENU_ICON(folder ? "folder" : "list"));
    if (folder && current(folder)) {
      node.disabled = true;
      node.setAttribute("lima-current", "");
      node.setAttribute("label", `${label} (current)`);
    }
    node.addEventListener("command", () => choose(folder));
    return node;
  };
  const level = (parent, popup) => {
    for (const folder of childFolders(win, parent)) {
      if (skip(folder)) continue;
      const inside = childFolders(win, folder).filter(child => !skip(child));
      if (!inside.length) { popup.append(entry(folder)); continue; }
      const menu = doc.createXULElement("menu");
      menu.setAttribute("label", folder.label || "Untitled folder");
      menu.setAttribute("image", MENU_ICON("folder"));
      menu.classList.add("menu-iconic", "lima-menuitem", "lima-folder-tree-item");
      const sub = doc.createXULElement("menupopup");
      sub.append(entry(folder), doc.createXULElement("menuseparator"));
      level(folder, sub);
      menu.append(sub);
      popup.append(menu);
    }
  };
  for (const node of [...list.children]) if (!extra.includes(node)) node.remove();
  const first = list.firstChild;
  const before = node => (first ? list.insertBefore(node, first) : list.append(node));
  if (top) { before(entry(null, top)); before(doc.createXULElement("menuseparator")); }
  const holder = doc.createXULElement("menupopup");
  level(null, holder);
  const folders = [...holder.children];
  for (const node of folders) before(node);
  if (extra.length && list.firstChild !== extra[0]) {
    const divider = doc.createXULElement("menuseparator");
    divider.hidden = !folders.length && !top;
    extra[0].before(divider);
  }
  return folders.length;
}

/** Runs an undoable folder change and says what happened, with Undo. */
export async function act(win, label, run, words) {
  const { showSidebarNotice, failed } = lazy.sidebar;
  try {
    const done = await run();
    const { title, detail = "" } = words(done);
    showSidebarNotice(win, { title, detail, actions: done?.id ? [["Undo", async () => {
      await lazy.LimaTabCleanup.undo(win, done.id);
      showSidebarNotice(win, { title: "Undone" });
    }]] : [] });
  } catch (error) { failed(win, label, error, () => act(win, label, run, words)); }
}

/** Folders to offer first when you move `tabs` by hand: the one whose rule
 * takes them, then ones already holding their site (at most two). */
export function suggestedFolders(win, tabs) {
  const space = LimaZen.activeSpace(win);
  const rules = new Map(matchingRules(win).map(({ folder, rule }) => [folder, rule]));
  const folders = [...space?.querySelectorAll("zen-folder") ?? []].filter(folder => fileable(folder) && !tabs.every(tab => tab.group === folder));
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const plain = folders.map(folder => ({ id: folder.id, label: String(folder.label ?? ""), rule: rules.get(folder) ?? null,
    urls: contentsOf(folder).map(tab => lazy.tabURL(tab)) }));
  return folderSuggestions(tabs.map(tab => ({ url: lazy.tabURL(tab), title: tab.label })), plain, { matches: matchesFolderRule })
    .map(item => ({ ...item, folder: byId.get(item.id) })).filter(item => item.folder);
}
const contentsOf = folder => [...(folder.groupContainer ?? folder).children].filter(node => node.localName === "tab" && !node.closing && !node.hasAttribute("zen-empty-tab"));

/** A folder as a tree of { title, url } and { label, items }, for sharing. */
export function folderTreeOf(folder) {
  const rows = node => [...(node.groupContainer ?? node).children].filter(child => !child.closing &&
    (child.isZenFolder || child.localName === "tab-group" || child.localName === "tab" && !child.hasAttribute("zen-empty-tab") && !child.hasAttribute("zen-glance-tab")));
  const walk = node => rows(node).flatMap(child => child.isZenFolder ? [{ label: String(child.label ?? ""), items: walk(child) }]
    : child.localName === "tab-group" ? walk(child) : [{ title: lazy.tabTitle(child), url: lazy.tabURL(child) }]);
  return { label: String(folder.label ?? ""), items: walk(folder) };
}

/** Copy Links: the folder's links as a Markdown list (plain text) and as a
 * formatted list with links (for Mail, Notes and Docs). Returns the count. */
export function copyFolderLinks(folder) {
  const { markdown, html, count } = folderLinks(folderTreeOf(folder));
  if (!count) return 0;
  const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  transferable.init(null);
  for (const [flavor, text] of [["text/html", html], ["text/plain", markdown]]) {
    const value = Cc["@mozilla.org/supports-string;1"].createInstance(Ci.nsISupportsString);
    value.data = text;
    transferable.addDataFlavor(flavor);
    transferable.setTransferData(flavor, value);
  }
  Services.clipboard.setData(transferable, null, Ci.nsIClipboard.kGlobalClipboard);
  return count;
}

/** No leading, trailing or doubled separators once items are hidden. */
export function tidySeparators(popup) {
  const win = popup.ownerDocument.defaultView;
  const shown = node => !node.hidden && !node.collapsed && win.getComputedStyle(node).display !== "none";
  let previous = null;
  for (const node of popup.children) {
    if (node.localName !== "menuseparator") { if (shown(node)) previous = node; continue; }
    node.hidden = !previous || previous.localName === "menuseparator";
    if (!node.hidden) previous = node;
  }
  if (previous?.localName === "menuseparator") previous.hidden = true;
}

export const LimaFolderMenu = {
  install(win) {
    const doc = win.document;
    const popup = doc.getElementById("zenFolderActions");
    if (!popup || doc.getElementById("lima-folder-tab")) return;
    const privateWindow = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
    let target = null;
    const item = (id, label, icon, run) => {
      const node = doc.createXULElement("menuitem");
      node.id = id;
      node.setAttribute("label", label);
      if (icon) node.setAttribute("image", MENU_ICON(icon));
      node.classList.add("menuitem-iconic", "lima-menuitem");
      node.addEventListener("command", () => { if (target?.isConnected) run(target); });
      return node;
    };
    const submenu = (id, label, icon) => {
      const menu = doc.createXULElement("menu");
      menu.id = id;
      menu.setAttribute("label", label);
      if (icon) menu.setAttribute("image", MENU_ICON(icon));
      menu.classList.add("menu-iconic", "lima-menuitem");
      const list = doc.createXULElement("menupopup");
      menu.append(list);
      return [menu, list];
    };
    const separator = id => Object.assign(doc.createXULElement("menuseparator"), { id });
    const take = id => doc.getElementById(id);

    const newTab = item("lima-folder-tab", "New Tab in Folder", "plus", folder => {
      if (lazy.LimaContainers.containerOfFolder(folder)) return lazy.LimaContainers.newTab(win, folder);
      const tab = win.gBrowser.addTab("about:blank", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      folder.collapsed = false;
      folder.addTabs([tab]);
      win.gBrowser.selectedTab = tab;
      lazy.LimaSearchPanel.open(win);
    });
    for (const [id, label] of ZEN_LABELS) {
      take(id)?.setAttribute("label", label);
      take(id)?.removeAttribute("data-l10n-id");
    }
    const temporary = item("lima-folder-temporary", "Make Temporary", "tab", folder =>
      act(win, "Make Temporary", () => lazy.LimaTabCleanup.makeTemporary(win, folder),
        done => ({ title: `${folder.label} is temporary`, detail: plural(done.moved) })));
    const [move, moveList] = submenu("lima-folder-move", "Move to Folder", "folder");
    const shelf = item("lima-folder-shelf", "Show as Shelf Section", "list", folder => lazy.LimaShelf.showAsSection(win, folder)
      .catch(error => lazy.sidebar.failed(win, "Show as Shelf Section", error)));
    const close = item("lima-folder-close", "Close Folder and Tabs", "close", folder =>
      act(win, "Close Folder and Tabs", () => lazy.LimaTabCleanup.closeFolder(win, folder),
        done => ({ title: `${folder.label} closed`, detail: [done.closed && plural(done.closed), done.kept && `${done.kept} in use, kept`].filter(Boolean).join(" · ") })));
    const [more, morePopup] = submenu("lima-folder-more", "More", "more");
    const [merge, mergeList] = submenu("lima-folder-merge", "Merge Into", "gather");
    const flatten = item("lima-folder-flatten", "Flatten", "list", folder =>
      act(win, "Flatten", () => lazy.LimaTabCleanup.flattenFolder(win, folder), () => ({ title: `${folder.label} flattened` })));
    const archive = item("lima-folder-archive", "Archive", "archive", folder =>
      act(win, "Archive", () => lazy.LimaTabCleanup.closeFolder(win, folder, { archive: true }),
        done => ({ title: `${folder.label} archived`, detail: done.closed ? `${plural(done.closed)} in History` : "" })));
    const rules = item("lima-folder-rules", "Folder Rules…", "rule", folder => openFolderRules(win, folder));
    const save = item("lima-folder-save-tabs", "Save to Notebook", "note", folder => lazy.sidebar.saveFolderToNotebook(win, folder));
    const copyLinks = item("lima-folder-copy-links", "Copy Links", "copy", folder => {
      const count = copyFolderLinks(folder);
      lazy.sidebar.showSidebarNotice(win, count ? { title: `${plural(count, "link")} copied`, detail: "As a list, with Markdown for plain text" }
        : { title: "No links to copy" });
    });
    const duplicate = item("lima-folder-duplicate", "Duplicate", "copy", folder =>
      act(win, "Duplicate", () => lazy.LimaTabCleanup.duplicateFolder(win, folder),
        done => ({ title: `${folder.label} duplicated`, detail: [plural(done.tabs), done.folders > 1 && plural(done.folders - 1, "folder")].filter(Boolean).join(" · ") + " · not loaded" })));
    // Its suggestions slide out beside the sidebar, to approve one by one or all at once.
    const cleanup = item("lima-folder-cleanup", "Clean Up This Folder…", "broom", folder => lazy.LimaCleanupPanel.open(win, folder));
    installFolderColors(popup, () => menuFolder(win, popup));
    const color = take("lima-folder-color");
    color?.classList.add("lima-menuitem");
    // A container's own items (LimaContainers).
    const clearData = item("lima-folder-container-clear", "Clear Container Data…", "broom", folder =>
      lazy.LimaContainers.confirmClear(win, folder));
    const remove = item("lima-folder-container-delete", "Delete Container…", "trash", folder =>
      lazy.LimaContainers.confirmDelete(win, folder));

    // Zen's live-folder options stay where Zen puts them, at the top.
    const live = [take("context_zenLiveFolderOptions"), take("live-folder-separator")].filter(Boolean);
    const shown = [newTab, take("context_zenFolderNewSubfolder"), separator("lima-folder-sep-name"),
      take("context_zenFolderRename"), take("context_zenFolderChangeIcon"), color, separator("lima-folder-sep-place"),
      move, shelf, temporary, separator("lima-folder-sep-lima"),
      save, copyLinks, cleanup, rules, separator("lima-folder-sep-end"),
      clearData, close, remove, more].filter(Boolean);
    morePopup.append(duplicate, merge, flatten, take("context_zenFolderUnloadAll") ?? "", separator("lima-folder-more-sep"), archive);
    const holder = doc.createXULElement("menupopup");
    holder.id = "lima-folder-hidden";
    holder.hidden = true;
    // Zen looks its items up by id, so ones Lima doesn't show are kept, unseen.
    const keep = new Set([...live, ...shown, morePopup, take("lima-delete-selected-folder")]);
    for (const node of [...popup.children]) if (!keep.has(node)) holder.append(node);
    for (const node of ZEN_HIDDEN.map(take).filter(Boolean)) holder.append(node);
    popup.append(...live, ...shown);
    (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(holder);

    popup.addEventListener("popupshowing", event => {
      if (event.target !== popup) return;
      target = menuFolder(win, popup);
      const ours = !!target && allowsFolderRules(target);
      // A container's tabs stay in it, so its folder can't go on the Shelf.
      shelf.hidden = privateWindow || !ours || !lazy.LimaShelf.canShowAsSection(target);
      for (const node of [newTab, temporary, move, close, more, save, copyLinks, cleanup, rules]) node.hidden = !ours;
      clearData.hidden = remove.hidden = true;
      if (!ours) { Promise.resolve().then(() => tidySeparators(popup)); return; }
      const folder = target;
      const parent = folder.parentElement?.closest("zen-folder") ?? null;
      const inside = other => other === folder || folder.contains(other);
      // A container keeps its tabs to itself: no rules or Cleanup moving
      // tabs in or out, and no folders merged into one.
      const container = lazy.LimaContainers.isContainer(folder);
      const within = !!lazy.LimaContainers.containerOfFolder(folder);
      const inContainer = other => !!lazy.LimaContainers.containerOfFolder(other);
      newTab.setAttribute("label", within ? "New Tab in Container" : "New Tab in Folder");
      close.setAttribute("label", container ? "Close Tabs" : "Close Folder and Tabs");
      clearData.hidden = remove.hidden = !container;
      move.disabled = !folderTree(win, moveList, {
        skip: other => inside(other) || inContainer(other),
        current: other => other === parent,
        top: parent ? "Top Level" : null,
        choose: into => act(win, "Move to Folder", () =>
          lazy.LimaTabCleanup.moveRows(win, [folder], { parent: into?.id ?? null, space: LimaZen.activeSpaceId(win), pinned: true }),
        () => ({ title: `${folder.label} moved`, detail: into ? `into ${into.label}` : "to the top level" })),
      }) && !parent;
      merge.disabled = !folderTree(win, mergeList, {
        skip: other => inside(other) || inContainer(other),
        choose: into => act(win, "Merge Into", () => lazy.LimaTabCleanup.mergeFolder(win, folder, into),
          () => ({ title: `${folder.label} merged`, detail: `into ${into.label}` })),
      });
      const web = [...folder.tabs].some(tab => /^https?:/.test(lazy.tabURL(tab)));
      save.hidden = privateWindow || !web;
      copyLinks.hidden = !folder.allItemsRecursive?.some?.(node => node.localName === "tab" && /^https?:/.test(lazy.tabURL(node)));
      archive.hidden = privateWindow;
      cleanup.hidden = privateWindow || within;
      rules.hidden = privateWindow || within;
      temporary.hidden = container;
      more.hidden = container;
      Promise.resolve().then(() => { tidySeparators(popup); tidySeparators(morePopup); });
    });
  },
};
