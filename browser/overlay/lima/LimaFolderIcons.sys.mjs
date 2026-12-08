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

/** A Lima icon name or an emoji, as an image URL. */
export function folderIconURL(icon) {
  if (!icon) return null;
  if (/^[a-z][a-z-]*$/.test(icon)) return `resource://lima-ui/icons/${icon}.svg`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><text x="16" y="17" font-size="26" text-anchor="middle" dominant-baseline="central">${icon.replace(/[<&>"]/g, "")}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const COLORS = new Map([
  ["default", "Default"],
  ["red", "Red"],
  ["orange", "Orange"],
  ["green", "Green"],
  ["blue", "Blue"],
  ["purple", "Purple"],
]);

const colorPreference = folder => `lima.folders.color.${encodeURIComponent(folder.id)}`;

export function setFolderColor(folder, color) {
  if (!folder?.isZenFolder || !COLORS.has(color)) return;
  const pref = colorPreference(folder);
  if (color === "default") Services.prefs.clearUserPref(pref);
  else Services.prefs.setStringPref(pref, color);
  paintFolderColor(folder);
}

export function paintFolderColor(folder) {
  if (!folder?.isZenFolder) return;
  const color = Services.prefs.getStringPref(colorPreference(folder), "");
  if (color && color !== "default" && COLORS.has(color)) folder.setAttribute("lima-color", color);
  else folder.removeAttribute("lima-color");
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
    for (const item of options.children) {
      item.hidden = container && item.getAttribute("value") === "default";
      if (item.getAttribute("value") === (target.getAttribute("lima-color") || "default")) item.setAttribute("checked", "true");
      else item.removeAttribute("checked");
    }
  });
}
