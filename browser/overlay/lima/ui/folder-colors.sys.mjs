/* Folder colours: the palette and how a folder's colour is found. Kept
 * here, without Gecko, so node can test it (LimaFolderIcons paints it).
 *
 *  - A folder you colour tints its row and its icon in that colour.
 *  - A folder inside it with no colour of its own takes the nearest
 *    coloured folder's above it, so a branch reads as one; choosing a colour
 *    for the subfolder overrides that, and Default returns to inheriting.
 *  - Every container colour is also a folder colour (ui/containers.sys.mjs);
 *    the names are Firefox's contextual-identity colours where they overlap,
 *    so a container's colour needs no translating. Grey is folder-only. */

/** The palette, in menu order, with the label each shows. */
export const FOLDER_COLORS = Object.freeze([
  ["red", "Red"],
  ["orange", "Orange"],
  ["yellow", "Yellow"],
  ["green", "Green"],
  ["turquoise", "Teal"],
  ["blue", "Blue"],
  ["purple", "Purple"],
  ["pink", "Pink"],
  ["grey", "Grey"],
]);

const NAMES = new Set(FOLDER_COLORS.map(([name]) => name));

/** Whether `color` is a colour Lima draws (not "default"). */
export function isFolderColor(color) {
  return NAMES.has(color);
}

/**
 * The colour a folder shows. `chain` is the folder's own saved colour, then
 * its parent's, and on up to the top ("" or "default" for none). Returns
 * { color, inherited } with color null when nothing in the chain is coloured.
 */
export function effectiveColor(chain = []) {
  for (let index = 0; index < chain.length; index++) {
    if (isFolderColor(chain[index])) return { color: chain[index], inherited: index > 0 };
  }
  return { color: null, inherited: false };
}

/** The label of the menu's first item: "Default" at the top level, or
 * "Same as <parent>" when the folder would inherit a colour. */
export function defaultLabel(parentColor, parentLabel = "") {
  if (!isFolderColor(parentColor)) return "Default";
  const name = String(parentLabel ?? "").trim();
  return name ? `Same as ${name.length > 24 ? `${name.slice(0, 23)}…` : name}` : "Same as Parent Folder";
}

/** Icons offered for folders beside Zen's own, all from icons.json (16 px
 * line icons drawn in the folder's ink). */
export const FOLDER_ICONS = Object.freeze([
  "folder", "home", "briefcase", "book", "note", "star", "heart", "bookmark", "calendar", "inbox",
  "code", "terminal", "globe", "music", "camera", "image", "video", "cart", "wallet", "plane",
  "leaf", "coffee", "school", "game", "flag", "chat", "lock", "box", "recipe", "bolt",
]);
