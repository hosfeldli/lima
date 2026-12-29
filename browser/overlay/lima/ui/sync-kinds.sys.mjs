/* Sync between your Macs: what each kind holds and how a Mac applies what
 * another sent (LimaSync.sys.mjs and RecordSync.swift; the record format is
 * in docs/architecture/sync.md). Pure, for the node tests.
 *
 * Five things can sync, each with its own switch, and nothing else: the
 * Notebook, the Cookbook, the live pages in containers you link in the Sync
 * window, and those containers' sign-ins and saved passwords, both off until
 * you turn them on with Touch ID (sign-in-sync.sys.mjs). There is no
 * "everything".
 *
 * Every kind is a set of records, each { kind, id, value } and sealed like
 * the Notebook's. A record is replaced by a newer one (last writer wins); a
 * deletion is a tombstone (a record with no value), so it reaches every Mac
 * and isn't undone by an older copy. A linked container's tree merges
 * instead: items from both Macs stay, in the newer Mac's order, unless one
 * Mac removed them.
 *
 * Trees keep the structure: a linked container's folders and tabs travel
 * as one list, depth-first in sidebar order, every item naming the folders
 * it's in. A Mac applying one makes its own match it exactly (folders
 * inside folders, which tab is in which, the order, open or closed), so the
 * two Macs agree and neither sends it back (planTree).
 *
 * Never synced: settings, learned habits, the container setup, site data,
 * sign-ins or passwords outside a linked container, history, the main Space (its pinned
 * tabs, folders, Shelf and folder rules: tabs go only container to
 * container), tabs not in a linked container, Zen's hidden Spaces and the
 * folders Lima 5's AI workspaces became, private windows and the vault. */

/** The Sync Map's kinds (sync-map.sys.mjs): always on while paired, no switch. */
export const MAP_KINDS = Object.freeze(["macs", "links"]);

/** Exactly what syncs, and nothing else: there is no catch-all. Records of
 * any other kind an older Lima sends are dropped (RecordSync.retiredKinds). */
export const SYNC_KINDS = Object.freeze([
  { id: "notebook", title: "Notebook", detail: "Notes and their history. Locked notes stay on each Mac." },
  { id: "cookbook", title: "Cookbook", detail: "Your saved recipes, their chapters, drawings, notes and photos." },
  { id: "containerTabs", title: "Live pages in linked containers", detail: "The folders and tabs in containers you link in Sync, nested and in order. A container stays on its Mac until you link it to a container on another Mac." },
  { id: "signIns", title: "Share sign-ins", detail: "Cookies in containers you link, so signing in or out on one Mac does the same on the others. A site may still ask you to sign in on each Mac. Never the main sidebar, the vault, private windows or sites Lima forgets.",
    ask: "Any Mac paired with your sync code gets the sign-ins in the containers you link, and is signed in as you there. They're sealed on this Mac first, so Lima's server can't read them.", confirm: "Share Sign-Ins" },
  { id: "passwords", title: "Share saved passwords", detail: "Logins you save or use in containers you link. Never passkeys, cards or one-time codes, or logins outside those containers.",
    ask: "Any Mac paired with your sync code gets the passwords you save or use in the containers you link. They're sealed on this Mac first, so Lima's server can't read them.", confirm: "Share Passwords" },
]);

/** Off until you turn each on, on each Mac, with the unlock card
 * (LimaSignInSync, PrivateRecords.swift). */
export const PRIVATE_KINDS = Object.freeze(["signIns", "passwords"]);

/** Whether a kind is on, from the runtime's switches. */
export const kindIsOn = (kinds, id) => kinds?.[id] ?? !PRIVATE_KINDS.includes(id);

/** What two linked containers share besides their tabs, from this Mac's switches. */
export function sharedWords(kinds) {
  const signIns = kindIsOn(kinds, "signIns"), passwords = kindIsOn(kinds, "passwords");
  if (signIns && passwords) return "Their sign-ins and saved passwords are shared too, with each Mac that shares them.";
  if (signIns) return "Their sign-ins are shared too, with each Mac that shares them. Saved passwords stay on each Mac.";
  if (passwords) return "Their saved passwords are shared too, with each Mac that shares them. Sign-ins stay on each Mac.";
  return "Sign-ins and saved passwords stay on each Mac.";
}

/** Kinds the runtime gathers and applies itself, from its own store. */
export const RUNTIME_KINDS = Object.freeze(["cookbook"]);

/** The record kinds (the Notebook syncs on its own path). */
export const RECORD_KINDS = Object.freeze([...SYNC_KINDS.filter(kind => kind.id !== "notebook").map(kind => kind.id), ...MAP_KINDS]);

/** An address that may be put in a linked container on another Mac: web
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

// MARK: Trees: a linked container's folders and tabs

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

// MARK: Linked containers (the Sync window)

/** The pref holding each container's link, by userContextId: { mode: "map",
 * channel }, set from the Sync window's links (sync-map.sys.mjs
 * containerPlan). This Mac's own; it never syncs. */
export const CONTAINER_SYNC_PREF = "lima.sync.containers";

/** The channel of a paired iPhone's container: its relay handle after
 * "c:␂phone␁", so it never meets a channel the Sync Map makes (those are
 * "c:<name>" or "c:␂<mac id>␁container␁<name>"). Every Mac's iPhone
 * container for one phone shares it, and so does the phone. */
export const PHONE_CHANNEL_PREFIX = "c:\u0002phone\u0001";
const PHONE_HANDLE = /^[0-9a-f]{20}$/;

export function phoneChannel(handle) {
  return PHONE_HANDLE.test(String(handle ?? "")) ? `${PHONE_CHANNEL_PREFIX}${handle}` : null;
}

/** The phone's handle a channel belongs to, or null for any other channel. */
export function phoneOfChannel(channel) {
  const text = String(channel ?? "");
  if (!text.startsWith(PHONE_CHANNEL_PREFIX)) return null;
  const handle = text.slice(PHONE_CHANNEL_PREFIX.length);
  return PHONE_HANDLE.test(handle) ? handle : null;
}

/** A container's link, or off. Only container to container: a channel is
 * always "c:…". Choices older Lima made without the map (the same
 * container, another one, the main Space) are off until you link it. An
 * iPhone's container (`mode: "phone"`) follows that phone and is never
 * drawn on the map. */
export function normalizeContainerChoice(choice) {
  if (choice?.mode === "map") {
    const channel = String(choice.channel ?? "").slice(0, 400);
    if (!channel.startsWith("c:") || channel.length < 3 || phoneOfChannel(channel)) return { mode: "off", channel: "" };
    return { mode: "map", channel };
  }
  if (choice?.mode === "phone") {
    const channel = phoneChannel(choice.phone);
    return channel ? { mode: "phone", channel, phone: String(choice.phone) } : { mode: "off", channel: "" };
  }
  return { mode: "off", channel: "" };
}

/** The channel a linked container's tree travels on, or null. */
export function containerChannel(_name, choice) {
  const { mode, channel } = normalizeContainerChoice(choice);
  return mode === "map" || mode === "phone" ? channel : null;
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

/** Plain words for Settings → Sync. */
export function syncStatusText({ paired = false, available = true, otherMacs = 0, phones = 0, lastPull = null, reachable = true, migrating = false, problem = null } = {}, now = Date.now()) {
  if (migrating) return problem ? `Moving sync to Lima's server: ${problem}` : "Moving sync from iCloud Drive to Lima's server…";
  if (!available) return "Sync isn't available on this Mac right now.";
  if (!paired) return "Sync is off. Turn it on here, then enter the code on your other Mac.";
  if (!reachable) return "Lima can't reach its sync server right now. Changes wait on this Mac and go when it's back.";
  const names = [phones === 1 ? "your iPhone" : phones > 1 ? `${phones} iPhones` : "",
    otherMacs ? `${otherMacs} other ${otherMacs === 1 ? "Mac" : "Macs"}` : ""].filter(Boolean);
  const macs = names.length ? `Syncing with ${names.join(" and ")}.` : "On. Enter the code below on your other Mac.";
  if (!lastPull) return macs;
  const minutes = Math.round((now - lastPull) / 60_000);
  return `${macs} Last checked ${minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`}.`;
}

/** The kinds this Mac syncs now, for its record on the Sync Map: the
 * switches that are on, and the Notebook when its sync is on. */
export function kindsOn(kinds = {}, notebookOn = false) {
  const on = SYNC_KINDS.filter(kind => kind.id !== "notebook" && kindIsOn(kinds, kind.id)).map(kind => kind.id);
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

/** One Mac (or iPhone) in Settings → Sync, in words: { name, state, detail }.
 * `mac` is from buildMap (name, me, kinds, version, containers, phone);
 * `detail` from the runtime ({ connected, last }). */
export function macSummary(mac, detail = {}, now = Date.now()) {
  const name = mac.me ? `${mac.name} (this Mac)` : mac.name;
  const state = mac.me ? "Here" : detail.connected ? "Lima open now"
    : detail.last ? `Last change ${ago(detail.last, now)}` : "No changes yet";
  const parts = [];
  if (mac.version) parts.push(mac.phone ? `Lima for iPhone ${mac.version}` : `Lima ${mac.version}`);
  else if (mac.phone) parts.push("Lima for iPhone");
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
