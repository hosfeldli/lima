/* Sync between your Macs: what each kind holds and how a Mac applies what
 * another sent (LimaSync.sys.mjs and RecordSync.swift; the record format is
 * in docs/architecture/sync.md). Pure, for the node tests.
 *
 * Every kind is a set of records, each { kind, id, value } and sealed like
 * the Notebook's. A record is replaced by a newer one (last writer wins); a
 * deletion is a tombstone (a record with no value), so it reaches every Mac
 * and isn't undone by an older copy. Lists (a linked container's tree,
 * learned habits) merge instead: items from both Macs stay, in the newer
 * Mac's order, unless one Mac removed them.
 *
 * Trees keep the structure: a linked container's folders and tabs travel
 * as one list, depth-first in sidebar order, every item naming the folders
 * it's in. A Mac applying
 * one makes its own match it exactly (folders inside folders, which tab is
 * in which, the order, open or closed), so the two Macs agree and neither
 * sends it back (planTree).
 *
 * Never synced: site data, passwords, history, the main Space (its pinned
 * tabs, folders, Shelf and folder rules: tabs go only container to
 * container), tabs not in a linked container, Zen's hidden Spaces and the
 * folders Lima 5's AI workspaces became, private windows, the vault, cookies unless you let a
 * linked container share sign-ins, and any setting about security or
 * privacy (locks, Censor Mode, blocked sites, ad blocking's allow list,
 * Google sign-in, connected apps). */

/** The Sync Map's kinds (sync-map.sys.mjs): always on while paired, no switch. */
export const MAP_KINDS = Object.freeze(["macs", "links"]);

export const SYNC_KINDS = Object.freeze([
  { id: "notebook", title: "Notebook", detail: "Notes and their history. Locked notes stay on each Mac." },
  { id: "settings", title: "Lima settings", detail: "Appearance, tabs, search and sidebar choices. Never security or privacy settings." },
  { id: "learning", title: "Learned habits", detail: "What on-device learning learned, when it's on on both Macs." },
  { id: "containers", title: "Container setup", detail: "Containers' names and colours. Never their cookies, site data or sign-ins." },
  { id: "cookbook", title: "Cookbook", detail: "Your saved recipes, their chapters, drawings, notes and photos." },
  { id: "containerTabs", title: "Linked containers", detail: "The folders and tabs in containers you link in Sync, nested and in order. A container stays on its Mac until you link it to a container on another Mac." },
  { id: "cookies", title: "Sign-ins in linked containers", detail: "Cookies of the linked containers you let share sign-ins, sealed, within seconds. Off until you turn it on. Never the vault or private windows." },
]);

/** Kinds off until you turn them on (the runtime agrees: RecordSync.offByDefault). */
export const OFF_BY_DEFAULT = Object.freeze(["cookies"]);

/** Kinds the runtime gathers and applies itself, from its own store. */
export const RUNTIME_KINDS = Object.freeze(["learning", "cookbook"]);

/** The record kinds (the Notebook syncs on its own path). */
export const RECORD_KINDS = Object.freeze([...SYNC_KINDS.filter(kind => kind.id !== "notebook").map(kind => kind.id), ...MAP_KINDS]);

/** Lima settings that sync: an explicit list, nothing else. */
export const SYNC_PREFS = Object.freeze([
  "lima.theme", "lima.mascotTheme", "lima.personality", "lima.celebrations",
  "lima.tabs.height", "lima.tabs.unloadAfterMinutes", "lima.tabs.recentSwitcher",
  "lima.toolbar.tint", "lima.sidebar.shortcuts", "lima.sidebar.folderStrips", "lima.sidebar.showDomains", "lima.sidebar.showGuides",
  "lima.sidebar.closeButtons", "lima.sidebar.barPosition", "lima.notebook.sidebar",
  "lima.search.hideAI", "lima.search.hideAds", "lima.search.cleanEngines", "lima.search.tools", "lima.search.switchToTab",
  "lima.search.zenAddressBar", "lima.search.sources.tabs", "lima.search.sources.notes", "lima.search.sources.history",
  "lima.youtube.hideShorts", "lima.sites.shortcuts",
  "lima.glance.shiftClick", "lima.glance.popups", "lima.glance.linkLists",
  "lima.cleanup.similar", "lima.cleanup.automatic",
  "lima.liveTabs.intervalMinutes", "lima.liveTabs.maxItems", "lima.liveTabs.markNew", "lima.liveTabs.dimRead",
  "lima.liveTabs.unloadAfterMinutes", "lima.liveTabs.pauseOnBattery", "lima.power.saveOnBattery",
  "lima.recipes.timerSound", "lima.splitScroll.together",
  "lima.mini.externalLinks", "lima.mini.reuseWindow", "lima.mini.pinnedByDefault", "lima.mini.rememberSize", "lima.mini.outsideClick",
]);

/** Never synced, even if someone adds it to the list above by mistake. */
export const NEVER_SYNC = /lock|censor|vault|password|passkey|google|client|secret|token|key|cookie|signin|sign-in|blocked|adblock|tracker|privacy|forget|learning\.enabled|handoff|teach|focus|downloads|rewind|containers|folders\.rules|mcp|grant|permission|accessibility|location|update|files/i;

export function isSyncablePref(name) {
  return SYNC_PREFS.includes(name) && !NEVER_SYNC.test(name);
}

/** A pref's value as a record ({ type, value }), or null. */
export function prefRecord(type, value) {
  if (!["bool", "int", "string"].includes(type)) return null;
  if (type === "bool" && typeof value !== "boolean") return null;
  if (type === "int" && !Number.isInteger(value)) return null;
  if (type === "string" && (typeof value !== "string" || value.length > 4000)) return null;
  return { type, value };
}

/** An address that may be pinned or made an Essential on another Mac: web
 * pages only, never a local file, a script or an address with a sign-in in it. */
export function syncableURL(url) {
  try {
    const parsed = new URL(String(url ?? ""));
    return ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password && String(url).length <= 2048;
  } catch {
    return false;
  }
}

/** A list item's key: the address and the container's name, so the same
 * site pinned in two containers is two items. */
export function tabKey(url, container = "") {
  return `${String(url)}${container ? `\u0001${container}` : ""}`;
}

/** Tabs (plain: { url, title, container, folder }) as a list record's items. */
export function tabItems(tabs) {
  const seen = new Set();
  const items = [];
  for (const tab of tabs ?? []) {
    if (!syncableURL(tab.url)) continue;
    const key = tabKey(tab.url, tab.container ?? "");
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ key, url: String(tab.url), title: String(tab.title ?? "").slice(0, 300),
      ...(tab.container ? { container: String(tab.container) } : {}), ...(tab.folder ? { folder: String(tab.folder) } : {}) });
  }
  return items;
}

/** What makes a Mac's list match a synced one: tabs to add (in order) and
 * keys to remove. `local` and `synced` are item lists; `removed` the keys the
 * synced list says were removed. Nothing is removed that the synced list
 * doesn't name as removed, so a tab pinned here meanwhile stays. */
export function planList(local, synced) {
  const have = new Map((local ?? []).map(item => [item.key, item]));
  const want = new Set((synced?.items ?? []).map(item => item.key));
  const add = (synced?.items ?? []).filter(item => !have.has(item.key) && syncableURL(item.url));
  const remove = [...new Set(synced?.removed ?? [])].filter(key => have.has(key) && !want.has(key));
  const move = (synced?.items ?? []).filter(item => have.has(item.key) && (have.get(item.key).folder ?? null) !== (item.folder ?? null));
  return { add, remove, move };
}

/** A folder's path ("Space ▸ Parent ▸ Name") as its sync id (folder rules). */
export function folderID(space, path) {
  return [String(space ?? ""), ...(path ?? []).map(String)].join("\u0001");
}

export function parseFolderID(id) {
  const [space, ...path] = String(id).split("\u0001");
  return { space, path };
}

// MARK: Trees: the sidebar's pinned tabs and folders, and a linked container's

/** The sidebar's record id (kind "sidebar"), and the root folder rules name. */
export const SIDEBAR_ID = "\u0002sidebar";
const FOLDER_MARK = "\u0004";
/** A second folder with the same name beside another: "Name␅2", so both survive. */
const TWIN = "\u0005";
const MAX_DEPTH = 8;

/** A folder name as a path segment (twins numbered), and the label it shows. */
export function segment(name, twin = 0) {
  const label = String(name ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 120);
  return twin ? `${label}${TWIN}${twin + 1}` : label;
}
export const segmentLabel = part => String(part ?? "").split(TWIN)[0];

const pathKey = path => (path ?? []).map(String).join("\u0001");
const folderKey = path => FOLDER_MARK + pathKey(path);
export const isFolderItem = item => !!item?.folder;

/** Rows in sidebar order, depth first ({ folder: true, path, collapsed } or
 * { url, title, path, container }; a folder's path ends with its own name,
 * a tab's names the folders it's in) as a tree's items. A tab's key is its
 * address and container, numbered when the same page is in the tree twice,
 * so a tab can move between folders and still be the same tab. */
export function treeItems(rows) {
  const items = [], seen = new Set(), folders = new Set([""]), count = new Map();
  for (const row of rows ?? []) {
    const path = (row?.path ?? []).map(String);
    if (path.length > MAX_DEPTH || path.some(part => !segmentLabel(part).trim())) continue;
    if (row.folder) {
      if (!path.length || !folders.has(pathKey(path.slice(0, -1)))) continue;
      const key = folderKey(path);
      if (seen.has(key)) continue;
      seen.add(key);
      folders.add(pathKey(path));
      items.push({ key, folder: true, path, ...(row.collapsed ? { collapsed: true } : {}) });
      continue;
    }
    if (!syncableURL(row.url) || !folders.has(pathKey(path))) continue;
    const base = tabKey(row.url, row.container ?? "");
    const n = count.get(base) ?? 0;
    count.set(base, n + 1);
    const key = n ? `${base}\u0001#${n + 1}` : base;
    items.push({ key, url: String(row.url), title: String(row.title ?? "").slice(0, 300), path,
      ...(row.container ? { container: String(row.container) } : {}) });
  }
  return items;
}

/** Most items a tree takes from another Mac; a sidebar past it is cut short. */
export const MAX_TREE = 2000;

/** A tree another Mac sent, held to what this Mac's own trees can be: at
 * most MAX_TREE items and MAX_DEPTH folders deep, names and titles of a
 * sensible length, folders named by their path, web pages only. */
function fromAnotherMac(items) {
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (out.length >= MAX_TREE) break;
    if (!item || typeof item.key !== "string" || item.key.length > 4096) continue;
    const path = Array.isArray(item.path) ? item.path : [];
    if (path.length > MAX_DEPTH || path.some(part => typeof part !== "string" || !part.length || part.length > 160 || /[\u0000-\u0004\u0006-\u001f]/.test(part) || !segmentLabel(part).trim())) continue;
    if (isFolderItem(item)) {
      if (!path.length || item.key !== folderKey(path)) continue;
      out.push({ key: item.key, folder: true, path, ...(item.collapsed ? { collapsed: true } : {}) });
    } else if (syncableURL(item.url) && String(item.url).length <= 8192) {
      out.push({ key: item.key, url: String(item.url), title: String(item.title ?? "").slice(0, 300), path,
        ...(typeof item.container === "string" && item.container && item.container.length <= 200 ? { container: item.container } : {}) });
    }
  }
  return out;
}

/** What makes a Mac's tree (`local` items) match a synced one (`synced`:
 * { items, removed }), in the order to do it:
 *   folders: synced folders missing here, parents first (each with its path);
 *   collapse: folders here whose open or closed state differs;
 *   add: synced tabs missing here; move: tabs here in another folder there;
 *   remove: tabs the synced tree removed; removeFolders: folders it removed,
 *     deepest first (a Mac removes one only once it's empty);
 *   order: each folder's (and the root's) items in the synced order, by
 *     path key ("" is the root).
 * Nothing goes that the synced tree doesn't name as removed, so something
 * added here meanwhile stays. Items from an older Mac without paths sit at
 * the root. */
export function planTree(local, synced) {
  const have = new Map((local ?? []).map(item => [item.key, item]));
  const items = fromAnotherMac(synced?.items);
  const want = new Set(items.map(item => item.key));
  const gone = [...new Set(synced?.removed ?? [])].filter(key => have.has(key) && !want.has(key));
  const pathOf = item => (item.path ?? []).map(String);
  const folders = items.filter(item => isFolderItem(item) && !have.has(item.key)).sort((a, b) => a.path.length - b.path.length);
  const collapse = items.filter(item => isFolderItem(item) && have.has(item.key) && !!have.get(item.key).collapsed !== !!item.collapsed);
  const add = items.filter(item => !isFolderItem(item) && !have.has(item.key));
  const move = items.filter(item => !isFolderItem(item) && have.has(item.key) && pathKey(have.get(item.key).path) !== pathKey(pathOf(item)));
  const remove = gone.filter(key => !isFolderItem(have.get(key)));
  const removeFolders = gone.filter(key => isFolderItem(have.get(key))).sort((a, b) => have.get(b).path.length - have.get(a).path.length);
  const order = new Map();
  for (const item of items) {
    const parent = pathKey(isFolderItem(item) ? item.path.slice(0, -1) : pathOf(item));
    if (!order.has(parent)) order.set(parent, []);
    order.get(parent).push(item.key);
  }
  return { folders, collapse, add, move, remove, removeFolders, order };
}

/** Whether `local` already is what `synced` describes: the same items, in
 * the same folders, the same order, folders open or closed alike. */
export function sameTree(local, synced) {
  const a = (local ?? []).map(item => [item.key, pathKey(item.path), !!item.collapsed]);
  const b = (synced?.items ?? []).map(item => [item.key, pathKey(item.path), !!item.collapsed]);
  return JSON.stringify(a) === JSON.stringify(b);
}

export { pathKey };

/** Containers ({ name, color, icon }) as records, by name. */
export function containerRecords(containers) {
  return (containers ?? []).filter(container => String(container.name ?? "").trim())
    .map(container => ({ i: String(container.name).trim(), v: { name: String(container.name).trim(), color: String(container.color ?? ""),
      icon: String(container.icon ?? ""),
      // S10's setup for this container (key, settings, its rules and app routes), when there is one.
      ...(container.setup ? { setup: container.setup } : {}) } }));
}

// MARK: Linked containers (the Sync window)

/** The pref holding each container's link, by userContextId: { mode: "map",
 * channel, cookies }, set from the Sync window's links (sync-map.sys.mjs
 * containerPlan). This Mac's own; it never syncs (NEVER_SYNC has "containers"). */
export const CONTAINER_SYNC_PREF = "lima.sync.containers";

/** A container's link, or off. Only container to container: a channel is
 * always "c:…". Choices older Lima made without the map (the same
 * container, another one, the main Space) are off until you link it. */
export function normalizeContainerChoice(choice) {
  if (choice?.mode === "map") {
    const channel = String(choice.channel ?? "").slice(0, 400);
    if (!channel.startsWith("c:") || channel.length < 3) return { mode: "off", channel: "", cookies: false };
    return { mode: "map", channel, cookies: choice.cookies === true };
  }
  return { mode: "off", channel: "", cookies: false };
}

/** The channel a linked container's tree travels on, or null. */
export function containerChannel(_name, choice) {
  const { mode, channel } = normalizeContainerChoice(choice);
  return mode === "map" ? channel : null;
}

/** Records for the linked containers: one tree per channel. `containers`
 * is [{ name, choice, rows }] with each container's rows (treeItems' input,
 * paths inside the container). Two containers here on one channel would
 * fight over it, so only the first sends. */
export function containerTabRecords(containers) {
  const byChannel = new Map();
  for (const container of containers ?? []) {
    const channel = containerChannel(container.name, container.choice);
    if (channel && !byChannel.has(channel)) byChannel.set(channel, treeItems(container.rows ?? []));
  }
  return [...byChannel].map(([channel, items]) => ({ i: channel, v: { items }, l: true }));
}

/** Which of this Mac's containers take in a channel's tree (the first one). */
export function containersForChannel(containers, channel) {
  return (containers ?? []).filter(container => containerChannel(container.name, container.choice) === channel).slice(0, 1);
}

/** A container's cookies as records, on its channel, when it shares sign-ins.
 * Never the vault, never a private window's cookies, never expired ones. */
export function cookieRecords(channel, cookies, { now = Date.now(), limit = 3000 } = {}) {
  if (!channel?.startsWith("c:")) return [];
  const out = [];
  for (const cookie of cookies ?? []) {
    if (!cookie?.host || typeof cookie.name !== "string" || cookie.originAttributes?.privateBrowsingId) continue;
    const expiry = Number(cookie.expiry) || 0;
    const ms = expiry && expiry < 1e11 ? expiry * 1000 : expiry;
    if (!cookie.session && ms && ms <= now) continue;
    if (String(cookie.value ?? "").length > 8192) continue;
    const partition = cookie.originAttributes?.partitionKey ?? "";
    out.push({ i: cookieID(channel, cookie.host, cookie.path || "/", cookie.name, partition), v: {
      host: String(cookie.host), path: String(cookie.path || "/"), name: cookie.name, value: String(cookie.value ?? ""),
      secure: !!cookie.secure, httpOnly: !!cookie.httpOnly, session: !!cookie.session, expiry: cookie.session ? 0 : ms,
      sameSite: cookie.sameSite ?? 0, schemeMap: cookie.schemeMap ?? 0, partitioned: !!cookie.partitioned, ...(partition ? { partitionKey: partition } : {}) } });
    if (out.length >= limit) break;
  }
  return out;
}

export function cookieID(channel, host, path, name, partition = "") {
  return [channel, host, path, name, partition].join("\u0001");
}

/** A cookie's fields can't hold U+0001 but a channel can (`c:␂mac␁container␁name`),
 * so they're read from the end and the channel keeps the rest. */
export function parseCookieID(id) {
  const parts = String(id).split("\u0001");
  if (parts.length < 5) return { channel: parts[0] ?? "", host: parts[1] ?? "", path: parts[2] ?? "", name: parts[3] ?? "", partition: "" };
  const [host, path, name, partition] = parts.slice(-4);
  return { channel: parts.slice(0, -4).join("\u0001"), host, path, name, partition };
}

/** Plain words for Settings → Sync. */
export function syncStatusText({ paired = false, available = true, otherMacs = 0, lastPull = null, reachable = true, migrating = false, problem = null } = {}, now = Date.now()) {
  if (migrating) return problem ? `Moving sync to Lima's server: ${problem}` : "Moving sync from iCloud Drive to Lima's server…";
  if (!available) return "Sync isn't available on this Mac right now.";
  if (!paired) return "Sync is off. Turn it on here, then enter the code on your other Mac.";
  if (!reachable) return "Lima can't reach its sync server right now. Changes wait on this Mac and go when it's back.";
  const macs = otherMacs ? `Syncing with ${otherMacs} other ${otherMacs === 1 ? "Mac" : "Macs"}.` : "On. Enter the code below on your other Mac.";
  if (!lastPull) return macs;
  const minutes = Math.round((now - lastPull) / 60_000);
  return `${macs} Last checked ${minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`}.`;
}

/** The kinds this Mac syncs now, for its record on the Sync Map: the
 * switches that are on, and the Notebook when its sync is on. */
export function kindsOn(kinds = {}, notebookOn = false) {
  const on = SYNC_KINDS.filter(kind => kind.id !== "notebook" && (kinds?.[kind.id] ?? !OFF_BY_DEFAULT.includes(kind.id))).map(kind => kind.id);
  return notebookOn ? ["notebook", ...on] : on;
}

const ago = (time, now) => {
  const minutes = Math.max(0, Math.round((now - time) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
};

/** One Mac in Settings → Sync, in words: { name, state, detail }.
 * `mac` is from buildMap (name, me, kinds, version, containers);
 * `detail` from the runtime ({ connected, last }). */
export function macSummary(mac, detail = {}, now = Date.now()) {
  const name = mac.me ? `${mac.name} (this Mac)` : mac.name;
  const state = mac.me ? "Here" : detail.connected ? "Lima open now"
    : detail.last ? `Last change ${ago(detail.last, now)}` : "No changes yet";
  const parts = [];
  if (mac.version) parts.push(`Lima ${mac.version}`);
  if (Array.isArray(mac.kinds)) {
    const titles = SYNC_KINDS.filter(kind => mac.kinds.includes(kind.id)).map(kind => kind.title);
    parts.push(titles.length ? `Syncs ${listWords(titles)}` : "Nothing switched on");
  } else {
    parts.push("Update Lima there to see what it syncs");
  }
  const count = mac.containers?.length ?? 0;
  if (count) parts.push(`${count} ${count === 1 ? "container" : "containers"}`);
  return { name, state, detail: parts.join(" · ") };
}

/** Which Macs a kind syncs with, from this Mac's side, for its switch in
 * Settings → Sync and the Cookbook: "" with no other Mac. Each Mac chooses
 * for itself. Macs that didn't say (older Lima) are left out. */
export function kindCoverage(kindId, macs = []) {
  const others = macs.filter(mac => !mac.me && Array.isArray(mac.kinds));
  if (!others.length) return "";
  const here = !!macs.find(mac => mac.me)?.kinds?.includes(kindId);
  const on = others.filter(mac => mac.kinds.includes(kindId)).map(mac => mac.name);
  const off = others.filter(mac => !mac.kinds.includes(kindId)).map(mac => mac.name);
  if (here && !on.length) return `On here, but off on ${listWords(off)}: turn it on there to sync.`;
  if (here) return `Syncs with ${listWords(on)}.${off.length ? ` Off on ${listWords(off)}.` : ""}`;
  if (!on.length) return "Kept on this Mac. Off on your other Macs too.";
  return `Kept on this Mac. On ${listWords(on)}.`;
}

function listWords(items) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
