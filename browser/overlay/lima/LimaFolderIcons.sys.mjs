import { defaultLabel, effectiveColor, FOLDER_COLORS, FOLDER_ICONS, isFolderColor } from "resource://lima-ui/folder-colors.sys.mjs";
import { CONTAINER_COLORS } from "resource://lima-ui/containers.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, { LimaContainers: "resource://lima/LimaContainers.sys.mjs" });

/** Shows `url` (a Lima or Zen icon, or an emoji drawn as an image) as the
 * folder's icon, or its plain folder for null. Zen keeps it with the
 * folder, so it's still there after a restart. */
export function setFolderIcon(win, folder, url) {
  try { win.gZenFolders?.setFolderUserIcon(folder, url ?? ""); } catch {}
  paintFolderIcon(folder);
  folder.dispatchEvent(new win.CustomEvent("TabGroupUpdate", { bubbles: true }));
}

/** Draws the icon Zen stores for a folder in Lima's style. */
export function paintFolderIcon(folder) {
  if (!folder?.isZenFolder) return;
  let url = "";
  try { url = folder.iconURL; } catch {}
  if (url) {
    // Icon sets are drawn in the text colour; an emoji keeps its own.
    folder.setAttribute("lima-folder-icon", url.startsWith("data:") ? "image" : "mask");
    folder.style.setProperty("--lima-folder-icon", `url("${url.replace(/"/g, "%22")}")`);
  } else {
    folder.removeAttribute("lima-folder-icon");
    folder.style.removeProperty("--lima-folder-icon");
  }
}

/**
 * Puts Lima's folder icons (ui/folder-colors.sys.mjs, icons.json) first on
 * the icon page of Zen's picker the next time it opens. Choosing one calls
 * `choose(url)` and closes the picker; Zen's own icons and emoji work as
 * before (Zen empties the list when it closes). Returns a function that
 * withdraws the offer if the picker didn't open.
 */
export function offerLimaIcons(panel, choose) {
  const list = panel?.ownerDocument.getElementById("PanelUI-zen-emojis-picker-svgs");
  if (!list) return;
  const doc = panel.ownerDocument;
  // After Zen's own popupshowing has filled the list.
  const fill = event => {
    if (event.target !== panel) return;
    panel.removeEventListener("popupshowing", fill);
    const icons = FOLDER_ICONS.map(name => {
      const item = doc.createXULElement("toolbarbutton");
      item.className = "toolbarbutton-1 zen-emojis-picker-svg lima-picker-icon";
      item.setAttribute("label", name);
      item.setAttribute("tooltiptext", name.replace(/-/g, " "));
      item.style.listStyleImage = `url(${folderIconURL(name)})`;
      item.addEventListener("command", command => {
        // Zen would read this as one of its own files.
        command.stopPropagation();
        choose(folderIconURL(name));
        panel.hidePopup();
      });
      return item;
    });
    list.prepend(...icons);
  };
  panel.addEventListener("popupshowing", fill);
  return () => panel.removeEventListener("popupshowing", fill);
}

/** A Lima icon name or an emoji, as an image URL. */
export function folderIconURL(icon) {
  if (!icon) return null;
  if (/^[a-z][a-z-]*$/.test(icon)) return `resource://lima-ui/icons/${icon}.svg`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><text x="16" y="17" font-size="26" text-anchor="middle" dominant-baseline="central">${icon.replace(/[<&>"]/g, "")}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const COLORS = new Map([["default", "Default"], ...FOLDER_COLORS]);

const colorPreference = folder => `lima.folders.color.${encodeURIComponent(folder.id)}`;
const parentFolder = folder => folder?.parentElement?.closest?.("zen-folder") ?? null;

/** The colour saved for this folder itself ("" for none). */
export function ownFolderColor(folder) {
  if (!folder?.id) return "";
  const color = Services.prefs.getStringPref(colorPreference(folder), "");
  return isFolderColor(color) ? color : "";
}

export function setFolderColor(folder, color) {
  if (!folder?.isZenFolder || !COLORS.has(color)) return;
  const pref = colorPreference(folder);
  if (color === "default") Services.prefs.clearUserPref(pref);
  else Services.prefs.setStringPref(pref, color);
  paintFolderTree(folder);
}

/** Paints one folder: its own colour, or the nearest coloured folder's
 * above it (ui/folder-colors.sys.mjs). */
export function paintFolderColor(folder) {
  if (!folder?.isZenFolder) return;
  const chain = [];
  for (let node = folder; node; node = parentFolder(node)) chain.push(ownFolderColor(node));
  const { color, inherited } = effectiveColor(chain);
  if (color) folder.setAttribute("lima-color", color);
  else folder.removeAttribute("lima-color");
  folder.toggleAttribute("lima-color-inherited", !!color && inherited);
}

/** Paints a folder and every folder inside it, which may inherit from it. */
export function paintFolderTree(folder) {
  if (!folder?.isZenFolder) return;
  paintFolderColor(folder);
  for (const inner of folder.querySelectorAll("zen-folder")) paintFolderColor(inner);
}

export function installFolderColors(popup, contextFolder) {
  if (!popup) return;
  const doc = popup.ownerDocument;
  const menu = doc.createXULElement("menu");
  const options = doc.createXULElement("menupopup");
  menu.id = "lima-folder-color";
  menu.setAttribute("label", "Folder Color");
  menu.append(options);
  let target;
  for (const [color, title] of COLORS) {
    const item = doc.createXULElement("menuitem");
    item.setAttribute("type", "radio");
    item.setAttribute("name", menu.id);
    item.setAttribute("value", color);
    item.setAttribute("label", title);
    item.classList.add("lima-color-option");
    item.addEventListener("command", () => {
      if (!target?.isConnected) return;
      // A container's colour is its identity's too (LimaContainers).
      if (target.hasAttribute("lima-container")) lazy.LimaContainers.recolor(target, color);
      else setFolderColor(target, color);
    });
    options.append(item);
  }
  popup.insertBefore(menu, doc.getElementById("lima-folder-sep"));
  popup.addEventListener("popupshowing", event => {
    if (event.target !== popup) return;
    target = contextFolder();
    menu.hidden = !target?.isZenFolder;
    if (menu.hidden) return;
    const container = target.hasAttribute("lima-container");
    menu.setAttribute("label", container ? "Container Color" : "Folder Color");
    const own = ownFolderColor(target) || "default";
    const parent = parentFolder(target);
    for (const item of options.children) {
      const value = item.getAttribute("value");
      // Containers take Firefox's colours, which have no grey and no default.
      item.hidden = container && !CONTAINER_COLORS.includes(value);
      if (value === "default") item.setAttribute("label", defaultLabel(parent?.getAttribute("lima-color"), parent?.label));
      if (value === own) item.setAttribute("checked", "true");
      else item.removeAttribute("checked");
    }
  });
}
