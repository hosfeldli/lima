/* The folder menu, built on Zen's own (#zenFolderActions) so its rename,
 * icon picker, unload and live-folder items keep working. It shows, in
 * short groups:
 *
 *   New Tab in Folder · New Folder Inside
 *   Rename · Change Icon… · Folder Color ▸
 *   Move to Folder ▸ · Make Temporary
 *   Save to Notebook · Clean Up This Folder… · Folder Rules…
 *   Close Folder · More ▸ (Merge Into ▸, Flatten, Unload Tabs, Archive)
 *
 * Move to Folder and Merge Into show your folders as they're nested in the
 * sidebar (folderTree). Every change it makes has one Undo in its toast.
 * Zen's Space items stay hidden; Lima shows one sidebar. */
import { installFolderColors } from "resource://lima/LimaFolderIcons.sys.mjs";
import { allowsFolderRules, openFolderRules } from "resource://lima/LimaFolderRules.sys.mjs";
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaTabCleanup: "resource://lima/LimaBrowsingRewind.sys.mjs",
  LimaSearchPanel: "resource://lima/LimaSearchPanel.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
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
    const close = item("lima-folder-close", "Close Folder", "close", folder =>
      act(win, "Close Folder", () => lazy.LimaTabCleanup.closeFolder(win, folder),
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
    const cleanup = item("lima-folder-cleanup", "Clean Up This Folder…", "broom", folder =>
      lazy.LimaTabs.openOrFocus(win, `about:lima?view=cleanup&scope=${encodeURIComponent(folder.id)}`));
    installFolderColors(popup, () => menuFolder(win, popup));
    const color = take("lima-folder-color");
    color?.classList.add("lima-menuitem");

    // Zen's live-folder options stay where Zen puts them, at the top.
    const live = [take("context_zenLiveFolderOptions"), take("live-folder-separator")].filter(Boolean);
    const shown = [newTab, take("context_zenFolderNewSubfolder"), separator("lima-folder-sep-name"),
      take("context_zenFolderRename"), take("context_zenFolderChangeIcon"), color, separator("lima-folder-sep-place"),
      move, temporary, separator("lima-folder-sep-lima"),
      save, cleanup, rules, separator("lima-folder-sep-end"),
      close, more].filter(Boolean);
    morePopup.append(merge, flatten, take("context_zenFolderUnloadAll") ?? "", separator("lima-folder-more-sep"), archive);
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
      for (const node of [newTab, temporary, move, close, more, save, cleanup, rules]) node.hidden = !ours;
      if (!ours) { Promise.resolve().then(() => tidySeparators(popup)); return; }
      const folder = target;
      const parent = folder.parentElement?.closest("zen-folder") ?? null;
      const inside = other => other === folder || folder.contains(other);
      move.disabled = !folderTree(win, moveList, {
        skip: inside,
        current: other => other === parent,
        top: parent ? "Top Level" : null,
        choose: into => act(win, "Move to Folder", () =>
          lazy.LimaTabCleanup.moveRows(win, [folder], { parent: into?.id ?? null, space: LimaZen.activeSpaceId(win), pinned: true }),
        () => ({ title: `${folder.label} moved`, detail: into ? `into ${into.label}` : "to the top level" })),
      }) && !parent;
      merge.disabled = !folderTree(win, mergeList, {
        skip: inside,
        choose: into => act(win, "Merge Into", () => lazy.LimaTabCleanup.mergeFolder(win, folder, into),
          () => ({ title: `${folder.label} merged`, detail: `into ${into.label}` })),
      });
      const web = [...folder.tabs].some(tab => /^https?:/.test(lazy.tabURL(tab)));
      save.hidden = privateWindow || !web;
      archive.hidden = privateWindow;
      cleanup.hidden = privateWindow;
      rules.hidden = privateWindow;
      Promise.resolve().then(() => { tidySeparators(popup); tidySeparators(morePopup); });
    });
  },
};
