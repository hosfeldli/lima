/* Lima's bookmark import: where other browsers keep their bookmarks, and
 * how to read each format into one plain tree. Pure functions, so the
 * parent (LimaBookmarkImport) and the node tests share them.
 *
 * A tree is an array of nodes: { title, url } for a bookmark, and
 * { title, children } for a folder. Nothing here writes anywhere. */

const SUPPORT = "Library/Application Support";

/** Every browser Lima looks for, relative to the home folder. */
export const BROWSERS = [
  { id: "safari", name: "Safari", kind: "safari", file: "Library/Safari/Bookmarks.plist" },
  { id: "chrome", name: "Chrome", kind: "chromium", root: `${SUPPORT}/Google/Chrome` },
  { id: "arc", name: "Arc", kind: "chromium", root: `${SUPPORT}/Arc/User Data`, sidebar: `${SUPPORT}/Arc/StorableSidebar.json` },
  { id: "brave", name: "Brave", kind: "chromium", root: `${SUPPORT}/BraveSoftware/Brave-Browser` },
  { id: "edge", name: "Edge", kind: "chromium", root: `${SUPPORT}/Microsoft Edge` },
  { id: "vivaldi", name: "Vivaldi", kind: "chromium", root: `${SUPPORT}/Vivaldi` },
  { id: "opera", name: "Opera", kind: "chromium", root: `${SUPPORT}/com.operasoftware.Opera` },
  { id: "firefox", name: "Firefox", kind: "places", root: `${SUPPORT}/Firefox` },
  { id: "zen", name: "Zen", kind: "places", root: `${SUPPORT}/zen` },
];

export const folderTitle = name => `Imported from ${name}`;

const IMPORTABLE = /^(https?|file|ftp|javascript):/i;

/** A bookmark Lima can keep: a real address, not a browser's own page. */
export function importableURL(url) {
  if (typeof url !== "string" || url.length > 65536 || !IMPORTABLE.test(url)) return false;
  try { new URL(url); return true; } catch { return false; }
}

const clean = title => String(title ?? "").replace(/\s+/g, " ").trim().slice(0, 4096);

function bookmark(title, url) {
  if (!importableURL(url)) return null;
  return { title: clean(title) || url, url };
}

const folder = (title, children) => ({ title: clean(title) || "Folder", children: children.filter(Boolean) });

export function countBookmarks(nodes) {
  let count = 0;
  for (const node of nodes ?? []) count += node.children ? countBookmarks(node.children) : 1;
  return count;
}

/** Drops folders with nothing to import inside them. */
export function prune(nodes) {
  return nodes.flatMap(node => {
    if (!node.children) return [node];
    const children = prune(node.children);
    return children.length ? [{ ...node, children }] : [];
  });
}

// MARK: Chromium (Chrome, Arc, Brave, Edge, Vivaldi, Opera)

function chromiumNode(node) {
  if (node?.type === "url") return bookmark(node.name, node.url);
  if (node?.type === "folder") return folder(node.name, (node.children ?? []).map(chromiumNode));
  return null;
}

/** A profile's `Bookmarks` JSON. The bookmarks bar becomes the top level;
 * other and mobile bookmarks keep their own folders. */
export function parseChromium(text) {
  const roots = JSON.parse(text)?.roots ?? {};
  const bar = (roots.bookmark_bar?.children ?? []).map(chromiumNode);
  const other = (roots.other?.children ?? []).map(chromiumNode);
  const synced = (roots.synced?.children ?? []).map(chromiumNode);
  return prune([
    ...bar,
    other.length ? folder(roots.other?.name || "Other Bookmarks", other) : null,
    synced.length ? folder(roots.synced?.name || "Mobile Bookmarks", synced) : null,
  ].filter(Boolean));
}

/** Profile folders and their names from `Local State`. Without one, the
 * usual folder names; Opera keeps a single profile in its root. */
export function chromiumProfiles(localState, entries = []) {
  let cache = {};
  try { cache = JSON.parse(localState ?? "{}")?.profile?.info_cache ?? {}; } catch {}
  const named = Object.entries(cache).map(([dir, info]) => ({ dir, name: clean(info?.name) || dir }));
  const known = new Set(named.map(profile => profile.dir));
  const guessed = entries.filter(dir => !known.has(dir) && (dir === "Default" || /^Profile \d+$/.test(dir) || dir === ""))
    .map(dir => ({ dir, name: dir === "" || dir === "Default" ? "Default" : dir }));
  const order = dir => (dir === "Default" ? -1 : dir === "" ? -2 : Number(dir.match(/\d+/)?.[0] ?? 999));
  return [...named, ...guessed].sort((a, b) => order(a.dir) - order(b.dir));
}

// MARK: Arc's sidebar

/** Arc keeps maps as flat arrays: id, value, id, value. */
function pairs(list) {
  const map = new Map();
  if (!Array.isArray(list)) return map;
  for (let index = 0; index < list.length; index++) {
    const value = list[index];
    if (value && typeof value === "object" && typeof value.id === "string") map.set(value.id, value);
  }
  return map;
}

/** The container id after a marker ("pinned", or { pinned: {} }). */
function containerAfter(ids, marker) {
  if (!Array.isArray(ids)) return null;
  for (let index = 0; index < ids.length - 1; index++) {
    const key = ids[index];
    if (key === marker || (key && typeof key === "object" && marker in key)) return typeof ids[index + 1] === "string" ? ids[index + 1] : null;
  }
  return null;
}

/** `StorableSidebar.json`: each space becomes a folder of its pinned tabs
 * (and their folders), with Favorites first. Open tabs are left out. */
export function parseArcSidebar(text) {
  const data = JSON.parse(text);
  const containers = data?.sidebar?.containers ?? data?.sidebarSyncState?.containers ?? [];
  const container = containers.find(entry => Array.isArray(entry?.spaces) && Array.isArray(entry?.items));
  if (!container) return [];
  const items = pairs(container.items);
  const seen = new Set();
  const build = id => {
    const item = items.get(id);
    if (!item || seen.has(id)) return null;
    seen.add(id);
    const tab = item.data?.tab;
    if (tab) return bookmark(item.title || tab.savedTitle, tab.savedURL);
    const children = (item.childrenIds ?? []).map(build).filter(Boolean);
    return children.length ? folder(item.title || "Folder", children) : null;
  };
  const contents = id => (items.get(id)?.childrenIds ?? []).map(build).filter(Boolean);
  const tree = [];
  const favorites = containerAfter(container.topAppsContainerIDs, "default");
  if (favorites) {
    const children = contents(favorites);
    if (children.length) tree.push(folder("Favorites", children));
  }
  for (const space of pairs(container.spaces).values()) {
    const pinned = containerAfter(space.newContainerIDs, "pinned") ?? containerAfter(space.containerIDs, "pinned");
    const children = pinned ? contents(pinned) : [];
    if (children.length) tree.push(folder(space.title || "Space", children));
  }
  return prune(tree);
}

// MARK: Firefox and Zen (places.sqlite)

/** Run on a copy of places.sqlite; the parent and the tests use the same query. */
export const PLACES_SQL = `SELECT b.id AS id, b.type AS type, b.parent AS parent, b.position AS position,
  b.title AS title, b.guid AS guid, p.url AS url
  FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id = b.fk ORDER BY b.parent, b.position`;

const PLACES_ROOTS = [["toolbar_____", null], ["menu________", "Bookmarks Menu"], ["unfiled_____", "Other Bookmarks"], ["mobile______", "Mobile Bookmarks"]];

/** Rows from PLACES_SQL into a tree: the toolbar at the top level, the menu,
 * other and mobile bookmarks in their own folders. Tags and separators,
 * and saved searches (place: URLs), are left out. */
export function placesTree(rows) {
  const children = new Map();
  for (const row of rows) {
    if (!children.has(row.parent)) children.set(row.parent, []);
    children.get(row.parent).push(row);
  }
  const build = (row, depth = 0) => {
    if (depth > 64) return null;
    if (row.type === 1) return bookmark(row.title, row.url);
    if (row.type === 2) return folder(row.title, (children.get(row.id) ?? []).map(child => build(child, depth + 1)));
    return null;
  };
  const tree = [];
  for (const [guid, title] of PLACES_ROOTS) {
    const root = rows.find(row => row.guid === guid);
    if (!root) continue;
    const nodes = (children.get(root.id) ?? []).map(row => build(row)).filter(Boolean);
    if (title === null) tree.push(...nodes);
    else if (nodes.length) tree.push(folder(title, nodes));
  }
  return prune(tree);
}

/** profiles.ini into [{ name, path, relative, isDefault }]. */
export function parseProfilesIni(text) {
  const profiles = [];
  let current = null;
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    const section = line.match(/^\[(.+)\]$/);
    if (section) {
      current = /^Profile\d+$/.test(section[1]) ? { name: "", path: "", relative: true, isDefault: false } : null;
      if (current) profiles.push(current);
      continue;
    }
    const pair = line.match(/^([^=]+)=(.*)$/);
    if (!current || !pair) continue;
    const [, key, value] = pair;
    if (key === "Name") current.name = value;
    else if (key === "Path") current.path = value;
    else if (key === "IsRelative") current.relative = value !== "0";
    else if (key === "Default") current.isDefault = value === "1";
  }
  return profiles.filter(profile => profile.path).map(profile => ({ ...profile, name: profile.name || profile.path.split("/").pop() }));
}

// MARK: Safari (binary property list)

/** Reads a binary plist (bplist00) into plain values. */
export function parseBinaryPlist(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const header = String.fromCharCode(...data.subarray(0, 8));
  if (header !== "bplist00") throw new Error("Not a binary property list");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const trailer = data.length - 32;
  const offsetSize = data[trailer + 6];
  const refSize = data[trailer + 7];
  const uint = (at, size) => {
    let value = 0;
    for (let index = 0; index < size; index++) value = value * 256 + data[at + index];
    return value;
  };
  const objectCount = uint(trailer + 8, 8);
  const top = uint(trailer + 16, 8);
  const table = uint(trailer + 24, 8);
  const offset = ref => uint(table + ref * offsetSize, offsetSize);
  const depthLimit = 256;
  const read = (ref, depth = 0) => {
    if (ref >= objectCount || depth > depthLimit) throw new Error("Damaged property list");
    let at = offset(ref);
    const marker = data[at];
    const type = marker >> 4;
    let length = marker & 0xf;
    const longLength = () => {
      if (length !== 0xf) return;
      const size = 1 << (data[at + 1] & 0xf);
      length = uint(at + 2, size);
      at += 1 + size;
    };
    switch (type) {
      case 0x0: return marker === 0x08 ? false : marker === 0x09 ? true : null;
      case 0x1: {
        const size = 1 << length;
        return size === 8 ? Number(view.getBigInt64(at + 1)) : uint(at + 1, size);
      }
      case 0x2: return length === 2 ? view.getFloat32(at + 1) : view.getFloat64(at + 1);
      case 0x3: return new Date(Date.UTC(2001, 0, 1) + view.getFloat64(at + 1) * 1000);
      case 0x4: longLength(); return data.slice(at + 1, at + 1 + length);
      case 0x5: longLength(); return new TextDecoder("windows-1252").decode(data.subarray(at + 1, at + 1 + length));
      case 0x6: longLength(); return new TextDecoder("utf-16be").decode(data.subarray(at + 1, at + 1 + length * 2));
      case 0x8: return uint(at + 1, length + 1);
      case 0xa: {
        longLength();
        return Array.from({ length }, (_, index) => read(uint(at + 1 + index * refSize, refSize), depth + 1));
      }
      case 0xd: {
        longLength();
        const result = {};
        for (let index = 0; index < length; index++) {
          const key = read(uint(at + 1 + index * refSize, refSize), depth + 1);
          result[key] = read(uint(at + 1 + (length + index) * refSize, refSize), depth + 1);
        }
        return result;
      }
      default: throw new Error(`Unsupported property list object ${type}`);
    }
  };
  return read(top);
}

function safariNode(node) {
  if (node?.WebBookmarkType === "WebBookmarkTypeLeaf") return bookmark(node.URIDictionary?.title ?? node.Title, node.URLString);
  if (node?.WebBookmarkType === "WebBookmarkTypeList") return folder(node.Title, (node.Children ?? []).map(safariNode));
  return null;
}

/** Safari's Bookmarks.plist: Favorites (the bar) at the top level, the
 * Bookmarks Menu and Reading List in their own folders. */
export function parseSafari(bytes) {
  const root = parseBinaryPlist(bytes);
  const tree = [];
  for (const child of root?.Children ?? []) {
    if (child?.WebBookmarkType !== "WebBookmarkTypeList") continue;
    const nodes = (child.Children ?? []).map(safariNode).filter(Boolean);
    if (child.Title === "BookmarksBar") tree.unshift(...nodes);
    else if (child.Title === "BookmarksMenu") { if (nodes.length) tree.push(folder("Bookmarks Menu", nodes)); }
    else if (child.Title === "com.apple.ReadingList") { if (nodes.length) tree.push(folder("Reading List", nodes)); }
    else if (nodes.length) tree.push(folder(child.Title, nodes));
  }
  return prune(tree);
}

// MARK: Merging without duplicates

/** What to add under an existing folder so nothing is bookmarked twice in
 * the same folder. `existing` is that folder's children in Places' shape
 * ({ guid, title, uri, children }). Returns `{ batches, skipped }`, where
 * each batch is { parentGuid, children } ready for insertTree. */
export function planMerge(parentGuid, existing, incoming) {
  const batches = [];
  let skipped = 0;
  const walk = (guid, current, nodes) => {
    const urls = new Set(current.filter(node => node.uri).map(node => node.uri));
    const folders = new Map(current.filter(node => Array.isArray(node.children) || node.type === "text/x-moz-place-container")
      .map(node => [node.title, node]));
    const fresh = [];
    for (const node of nodes) {
      if (node.children) {
        const match = folders.get(node.title);
        if (match?.guid) walk(match.guid, match.children ?? [], node.children);
        else fresh.push(dedupeTree(node, count => { skipped += count; }));
      } else if (urls.has(node.url)) skipped++;
      else { urls.add(node.url); fresh.push(node); }
    }
    if (fresh.length) batches.push({ parentGuid: guid, children: fresh });
  };
  walk(parentGuid, existing ?? [], incoming);
  return { batches, skipped };
}

/** A new folder keeps one bookmark per address. */
function dedupeTree(node, onSkip) {
  const urls = new Set();
  const children = [];
  for (const child of node.children) {
    if (child.children) children.push(dedupeTree(child, onSkip));
    else if (urls.has(child.url)) onSkip(1);
    else { urls.add(child.url); children.push(child); }
  }
  return { ...node, children };
}
