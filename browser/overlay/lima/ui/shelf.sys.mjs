/* The Shelf: Lima's name for Zen's Essentials, the tiles at the top of the
 * sidebar. Zen's behaviour is unchanged (add, remove, drag to reorder); Lima
 * adds sections and sorting (LimaShelf). The plain rules, so node can test
 * them.
 *
 * A Shelf is a list of sections, in order:
 *
 *   { key, name, closed, headed, tiles: [id, …] }
 *
 * Only the first can be without a header (`headed: false`): the tiles above
 * every section, which is all a Shelf without sections has. A section is
 * saved on its first tile (`startValue`), so it lasts as long as any of its
 * tiles do. Each function returns a new Shelf and leaves the one it's given. */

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

/* MARK: Sections */

export const NAME_LIMIT = 40;
export const cleanName = name => String(name ?? "").replace(/\s+/g, " ").trim().slice(0, NAME_LIMIT);
const newKey = () => Math.random().toString(36).slice(2, 10);
const copy = section => ({ ...section, tiles: [...section.tiles] });
export const copyShelf = shelf => shelf.map(copy);
export const makeSection = ({ key = newKey(), name = "", closed = false, headed = true, tiles = [] } = {}) => ({ key, name: cleanName(name), closed: headed && !!closed, headed, tiles: [...tiles] });

/** What a section's first tile keeps for it (a session value). */
export const startValue = ({ key, name, closed }) => JSON.stringify({ key, ...(name ? { name } : {}), ...(closed ? { closed: true } : {}) });

/** A saved start, or null. Lima 6.x's rows saved a plain "1": a section
 * with no name, open. */
export function parseStart(value) {
  if (!value) return null;
  if (value === "1") return { key: "", name: "", closed: false, row: true };
  try {
    const { key, name, closed } = JSON.parse(value);
    return { key: typeof key === "string" ? key : "", name: cleanName(name), closed: closed === true, row: false };
  } catch { return null; }
}

/** Sections with nothing in them go, and only the first can have no header. */
export function tidyShelf(shelf) {
  const kept = shelf.filter(section => section.tiles.length).map(copy);
  kept.forEach((section, index) => { if (index) section.headed = true; });
  return kept;
}

export const orderOf = shelf => shelf.flatMap(section => section.tiles);
export const hasSections = shelf => shelf.some(section => section.headed);
export const sectionOf = (shelf, id) => shelf.findIndex(section => section.tiles.includes(id));

/** A section's name, or its place when it has none ("Section 2"). */
export function sectionLabel(shelf, index) {
  const section = shelf[index];
  if (!section?.headed) return "Top of the Shelf";
  return section.name || `Section ${shelf.slice(0, index + 1).filter(item => item.headed).length}`;
}

/** The tiles that keep their place when others were moved: the largest run
 * whose sections still come in order. One known to have moved counts last. */
function settled(ids, place, moved) {
  const best = [];
  ids.forEach((id, at) => {
    const weight = moved.has(id) ? 0.001 : 1;
    let from = -1;
    for (let before = 0; before < at; before++) {
      if (place.get(ids[before]) <= place.get(id) && (from < 0 || best[before].total > best[from].total)) from = before;
    }
    best.push({ total: weight + (from < 0 ? 0 : best[from].total), from });
  });
  let at = best.reduce((top, item, index) => (top < 0 || item.total > best[top].total ? index : top), -1);
  const out = new Set();
  for (; at >= 0; at = best[at].from) out.add(ids[at]);
  return out;
}

/**
 * The Shelf after its tiles changed some other way than through Lima: Zen's
 * drag, a tile closed, added, taken off or brought back. `order` is the
 * tiles now; `moved` the ones known to have moved; `starts` what new tiles
 * had saved (id → parseStart). A tile joins the section it was put in, a
 * section passes to its next tile when its first one goes, and one with no
 * tiles left is gone.
 */
export function reconcileShelf(shelf, order, { moved = new Set(), starts = new Map() } = {}) {
  const place = new Map(shelf.flatMap((section, index) => section.tiles.map(id => [id, index])));
  const known = order.filter(id => place.has(id));
  const stay = settled(known, place, moved);
  const out = [];
  const made = new Map();
  let current = null;
  const enter = section => { current = section; out.push(section); return section; };
  order.forEach((id, at) => {
    if (stay.has(id)) {
      const index = place.get(id);
      if (!made.has(index)) made.set(index, enter({ ...copy(shelf[index]), tiles: [] }));
    } else {
      const next = order.slice(at).find(other => stay.has(other));
      const ahead = next === undefined ? null : place.get(next);
      const start = place.has(id) ? null : starts.get(id);
      if (start && !(start.row && !out.length)) {
        // A tile brought back takes its section over again, if it's still there.
        if (ahead !== null && start.key && shelf[ahead].key === start.key && !made.has(ahead)) made.set(ahead, enter({ ...copy(shelf[ahead]), tiles: [] }));
        else if (!start.key || current?.key !== start.key) {
          const taken = shelf.some(section => section.key === start.key) || out.some(section => section.key === start.key);
          enter(makeSection({ ...start, key: start.key && !taken ? start.key : newKey() }));
        }
      } else if (!current) {
        if (ahead !== null) made.set(ahead, enter({ ...copy(shelf[ahead]), tiles: [] }));
        else enter(makeSection({ headed: false }));
      }
    }
    current.tiles.push(id);
  });
  return tidyShelf(out);
}

/** A first tile brought back somewhere else (Zen puts it at the Shelf's end)
 * goes back to the front of its section, if that's still there. */
export function rejoin(shelf, starts) {
  let next = shelf;
  for (const [id, start] of starts) {
    const index = start?.key ? next.findIndex(section => section.headed && section.key === start.key) : -1;
    if (index >= 0 && !next[index].tiles.includes(id)) next = moveTiles(next, [id], { index, before: next[index].tiles[0] });
  }
  return next;
}

/** The Shelf the saved starts describe: `tiles` are [id, saved value]. */
export const readShelf = tiles => reconcileShelf([], tiles.map(([id]) => id),
  { starts: new Map(tiles.map(([id, value]) => [id, parseStart(value)]).filter(([, start]) => start)) });

/** What each first tile saves: id → value. */
export const startsOf = shelf => new Map(shelf.filter(section => section.headed && section.tiles.length).map(section => [section.tiles[0], startValue(section)]));

/**
 * Puts `ids` in section `index`, before tile `before` (or at its end), or in
 * a new section at the Shelf's end (`index` null, with `name` and `key`).
 * Tiles that weren't on the Shelf yet join it.
 */
export function moveTiles(shelf, ids, { index = null, before = null, name = "", key = undefined } = {}) {
  const moving = new Set(ids);
  const next = copyShelf(shelf);
  if (index === null) next.push(makeSection({ name, key }));
  const target = next[index ?? next.length - 1];
  if (!target) return copyShelf(shelf);
  // The tile it goes before may be moving too: then the next one that isn't.
  let anchor = target.tiles.indexOf(before);
  while (anchor >= 0 && moving.has(target.tiles[anchor])) anchor++;
  const after = anchor < 0 ? undefined : target.tiles[anchor];
  for (const section of next) section.tiles = section.tiles.filter(id => !moving.has(id));
  target.tiles.splice(after === undefined ? target.tiles.length : target.tiles.indexOf(after), 0, ...moving);
  return tidyShelf(next);
}

/** Moves section `from` to sit before section `to` (their places now; the
 * length for the end). The tiles without a header stay on top. */
export function moveSection(shelf, from, to) {
  const next = copyShelf(shelf);
  const floor = next[0]?.headed === false ? 1 : 0;
  if (!next[from]?.headed) return next;
  const at = Math.max(floor, Math.min(next.length, to));
  const [section] = next.splice(from, 1);
  next.splice(at > from ? at - 1 : at, 0, section);
  return next;
}

export function changeSection(shelf, key, change) {
  return shelf.map(section => section.key === key ? makeSection({ ...section, ...change }) : copy(section));
}

/** Removes a section and keeps its tiles: they join the one above, which
 * opens, or stay at the top without a header. */
export function removeSection(shelf, key) {
  const next = copyShelf(shelf);
  const index = next.findIndex(section => section.key === key);
  if (index < 0) return next;
  if (index === 0) Object.assign(next[0], { headed: false, name: "", closed: false });
  else {
    next[index - 1].tiles.push(...next[index].tiles);
    next[index - 1].closed = false;
    next.splice(index, 1);
  }
  return next;
}

/** An earlier Shelf again (Undo), with only the tiles that are still there:
 * ones added since stay at the end of the section they're in now, or the last. */
export function restoreShelf(earlier, now) {
  const present = new Set(orderOf(now));
  const had = new Set(orderOf(earlier));
  const next = earlier.map(section => ({ ...section, tiles: section.tiles.filter(id => present.has(id)) }));
  for (const section of now) {
    const added = section.tiles.filter(id => !had.has(id));
    if (!added.length) continue;
    const home = next.find(item => item.key === section.key) ?? next.at(-1);
    if (home) home.tiles.push(...added); else next.push({ ...section, tiles: added });
  }
  return tidyShelf(next);
}

/**
 * Where the headers go, without adding anything to Zen's grid. `shown(id)`
 * says a closed section's tile still shows (the one you're on, a call).
 * Every shown tile that begins a section starts a line of the grid, with
 * room above it for `above` headers: its own and those of closed sections
 * before it. `tail` headers come after the last tile.
 */
export function layOut(shelf, shown = () => false) {
  const tiles = new Map();
  const heads = [];
  const hidden = [];
  let waiting = [];
  for (const section of shelf) {
    const visible = section.tiles.filter(id => !section.closed || shown(id));
    for (const id of section.tiles) if (!visible.includes(id)) hidden.push(id);
    if (section.headed) waiting.push(section.key);
    if (!visible.length || !waiting.length) continue;
    tiles.set(visible[0], waiting.length);
    waiting.forEach((key, line) => heads.push({ key, tile: visible[0], up: waiting.length - line }));
    waiting = [];
  }
  waiting.forEach((key, line) => heads.push({ key, tile: null, up: line }));
  return { tiles, heads, hidden, tail: waiting.length };
}

/** How many more tiles fit, given Zen's limit, in words for a folder of `count`. */
export function shelfRoom(count, have, limit) {
  const room = Math.max(0, limit - have);
  return count <= room ? { fits: true, room, words: "" }
    : { fits: false, room, words: `The Shelf holds ${limit} tiles and has room for ${room}` };
}
