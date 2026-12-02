/* The folder menu, built on Zen's own (#zenFolderActions) so its rename,
 * icon picker, unload and live-folder items keep working. It shows exactly:
 *
 *   New Tab in Folder · Rename · Make Temporary · Move to Folder ▸ ·
 *   Close Folder · More ▸
 *
 * and More holds Colour, Change Icon, Merge Into, Flatten, Archive and Folder
 * Rules, then the rest (Save to Notebook, Clean Up This Folder, Unload Tabs,
 * New Folder Inside). Every change it makes has one Undo in its toast.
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
  sidebar: "resource://lima/LimaSidebar.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const MENU_ICON = name => `resource://lima-ui/icons/menu/${name}.svg`;
const plural = (number, noun = "tab") => `${number} ${noun}${number === 1 ? "" : "s"}`;
/** Zen's items that move under More, and the label each shows there. */
const ZEN_MORE = [["context_zenFolderChangeIcon", "Change Icon…"], ["context_zenFolderUnloadAll", "Unload Tabs"],
  ["context_zenFolderNewSubfolder", "New Folder Inside"]];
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

/** Folders a folder could go into: not itself, not inside itself, not live. */
function otherFolders(win, folder) {
  const space = LimaZen.activeSpace(win);
  return [...space?.querySelectorAll("zen-folder") ?? []].filter(other => other !== folder && !folder.contains(other) &&
    allowsFolderRules(other) && !other.hasAttribute("lima-notebook") && !other.hasAttribute("lima-section"));
}

/** Runs an undoable folder change and says what happened, with Undo. */
async function act(win, label, run, words) {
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
    const rename = take("context_zenFolderRename");
    rename?.setAttribute("label", "Rename");
    rename?.removeAttribute("data-l10n-id");
    const temporary = item("lima-folder-temporary", "Make Temporary", "tab", folder =>
      act(win, "Make Temporary", () => lazy.LimaTabCleanup.makeTemporary(win, folder),
        done => ({ title: `${folder.label} is temporary`, detail: plural(done.moved) })));
    const [move, moveList] = submenu("lima-folder-move", "Move to Folder", "folder");
    const close = item("lima-folder-close", "Close Folder", "close", folder =>
      act(win, "Close Folder", () => lazy.LimaTabCleanup.closeFolder(win, folder),
        done => ({ title: `${folder.label} closed`, detail: [done.closed && plural(done.closed), done.kept && `${done.kept} in use, kept`].filter(Boolean).join(" · ") })));
    const [more, morePopup] = submenu("lima-folder-more", "More", "more");

    // More: what you change about a folder first, then the rest.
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
    const fromZen = ZEN_MORE.map(([id, label]) => {
      const node = take(id);
      node?.setAttribute("label", label);
      node?.removeAttribute("data-l10n-id");
      return node;
    }).filter(Boolean);
    morePopup.append(take("context_zenFolderChangeIcon") ?? "", merge, flatten, archive, separator("lima-folder-more-sep"), rules,
      separator("lima-folder-more-sep2"), save, cleanup, ...fromZen.filter(node => node.id !== "context_zenFolderChangeIcon"));
    morePopup.prepend(separator("lima-folder-sep"));
    installFolderColors(morePopup, () => target);
    // Colour goes first in More.
    const color = doc.getElementById("lima-folder-color");
    if (color) morePopup.prepend(color);
    doc.getElementById("lima-folder-sep")?.remove();

    // Zen's live-folder options stay where Zen puts them, at the top.
    const live = [take("context_zenLiveFolderOptions"), take("live-folder-separator")].filter(Boolean);
    const hidden = ZEN_HIDDEN.map(take).filter(Boolean);
    const holder = doc.createXULElement("menupopup");
    holder.id = "lima-folder-hidden";
    holder.hidden = true;
    // Zen looks its items up by id, so ones Lima doesn't show are kept, unseen.
    for (const node of [...popup.children]) if (!live.includes(node) && node !== rename) holder.append(node);
    for (const node of hidden) holder.append(node);
    popup.replaceChildren(...live, newTab, rename ?? "", temporary, move, close, separator("lima-folder-sep-more"), more);
    (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(holder);

    const folderList = (list, folders, run, top = null) => {
      list.replaceChildren(...[top, ...folders.map(other => [other.label, other])].filter(Boolean).map(([label, other]) => {
        const node = doc.createXULElement("menuitem");
        node.setAttribute("label", label || "Untitled folder");
        node.addEventListener("command", () => { if (target?.isConnected) run(target, other); });
        return node;
      }));
    };
    popup.addEventListener("popupshowing", event => {
      if (event.target !== popup) return;
      target = menuFolder(win, popup);
      const ours = !!target && allowsFolderRules(target);
      for (const node of [newTab, temporary, move, close, more]) node.hidden = !ours;
      if (!ours) return;
      const others = otherFolders(win, target);
      folderList(moveList, others, (folder, into) => act(win, "Move to Folder", () =>
        lazy.LimaTabCleanup.moveRows(win, [folder], { parent: into?.id ?? null, space: LimaZen.activeSpaceId(win), pinned: true }),
      () => ({ title: `${folder.label} moved`, detail: into ? `into ${into.label}` : "to the top" })),
      target.group?.isZenFolder ? ["Top Level", null] : null);
      move.disabled = !moveList.childElementCount;
      folderList(mergeList, others, (folder, into) => act(win, "Merge Into", () => lazy.LimaTabCleanup.mergeFolder(win, folder, into),
        () => ({ title: `${folder.label} merged`, detail: `into ${into.label}` })));
      merge.disabled = !mergeList.childElementCount;
      const web = [...target.tabs].some(tab => /^https?:/.test(lazy.tabURL(tab)));
      save.hidden = privateWindow || !web;
      archive.hidden = privateWindow;
      cleanup.hidden = privateWindow;
      rules.hidden = privateWindow;
    });
  },
};
