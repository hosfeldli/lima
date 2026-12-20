/* The Shelf: Lima's name for Zen's Essentials, the tiles at the top of the
 * sidebar. Zen's behaviour is unchanged (add, remove, drag to reorder); Lima
 * adds rows and sorting (LimaShelf). The plain rules, so node can test them. */

/** What Lima calls Zen's Essentials, in every string Lima shows. */
export const SHELF = Object.freeze({
  name: "Shelf",
  add: "Add to Shelf",
  remove: "Remove from Shelf",
  tile: "Shelf tile",
});

export const SORTS = Object.freeze([
  ["name", "Sort by Name"],
  ["site", "Sort by Site"],
  ["recent", "Sort by Recent Use"],
]);

/** The site a tile belongs to, near enough: its host's last two labels
 * (mail.google.com and calendar.google.com are both google.com). */
const siteOf = url => {
  try { return new URL(url).hostname.split(".").slice(-2).join("."); } catch { return ""; }
};
const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/**
 * The order a sort puts the Shelf's tiles in, as their ids. Rows stay rows:
 * each run of tiles from one row start to the next is sorted within itself,
 * so a sort never undoes how you grouped them. `tiles` are
 * { id, title, url, lastAccessed, rowStart } in their current order.
 */
export function sortedShelf(tiles, by = "name") {
  const rows = [];
  for (const tile of tiles) {
    if (!rows.length || tile.rowStart) rows.push([]);
    rows.at(-1).push(tile);
  }
  const compare = {
    name: (a, b) => collator.compare(String(a.title ?? ""), String(b.title ?? "")),
    site: (a, b) => collator.compare(siteOf(a.url), siteOf(b.url)) || collator.compare(String(a.title ?? ""), String(b.title ?? "")),
    recent: (a, b) => (Number(b.lastAccessed) || 0) - (Number(a.lastAccessed) || 0),
  }[by];
  if (!compare) return tiles.map(tile => tile.id);
  return rows.flatMap(row => {
    return [...row].sort(compare).map(tile => tile.id);
  });
}

/** Whether two orders differ (a sort that changes nothing says so). */
export const sameOrder = (a, b) => a.length === b.length && a.every((id, index) => id === b[index]);
