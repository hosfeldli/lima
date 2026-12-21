/* Sync between your Macs: what each kind holds and how a Mac applies what
 * another sent (LimaSync.sys.mjs and RecordSync.swift; the record format is
 * in docs/architecture/sync.md). Pure, for the node tests.
 *
 * Every kind is a set of records, each { kind, id, value } and sealed like
 * the Notebook's. A record is replaced by a newer one (last writer wins); a
 * deletion is a tombstone (a record with no value), so it reaches every Mac
 * and isn't undone by an older copy. Lists (the Shelf, a Space's pinned
 * tabs, learned habits) merge instead: items from both Macs stay, in the
 * newer Mac's order, unless one Mac removed them.
 *
 * Never synced: site data, passwords, history, open tabs that aren't pinned
 * or in a container you share, private windows, the vault, cookies unless
 * you let a shared container share sign-ins, and any setting about security or
 * privacy (locks, Censor Mode, blocked sites, ad blocking's allow list,
 * Google sign-in, connected apps). */

/** The Sync Map's kinds (sync-map.sys.mjs): always on while paired, no switch. */
export const MAP_KINDS = Object.freeze(["macs", "links"]);

export const SYNC_KINDS = Object.freeze([
  { id: "notebook", title: "Notebook", detail: "Notes and their history. Locked notes stay on each Mac." },
  { id: "folders", title: "Folders", detail: "Each Space's folders, their names and order." },
  { id: "essentials", title: "Shelf", detail: "The sites at the top of the sidebar." },
  { id: "pinned", title: "Pinned tabs", detail: "Pinned tabs in each Space, and the folder each is in." },
  { id: "folderRules", title: "Folder rules", detail: "Which tabs Cleanup files into each folder." },
  { id: "settings", title: "Lima settings", detail: "Appearance, tabs, search and sidebar choices. Never security or privacy settings." },
  { id: "learning", title: "Learned habits", detail: "What on-device learning learned, when it's on on both Macs." },
  { id: "containers", title: "Container setup", detail: "Containers' names and colours. Never their cookies, site data or sign-ins." },
  { id: "cookbook", title: "Cookbook", detail: "Your saved recipes, their chapters, drawings, notes and photos." },
  { id: "containerTabs", title: "Containers you share", detail: "The tabs in containers you link in Sync. Containers stay on their Mac until you link them." },
  { id: "cookies", title: "Sign-ins in shared containers", detail: "Cookies of the containers you let share sign-ins, sealed, within seconds. Off until you turn it on. Never the vault or private windows." },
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
  "lima.clearAll.keepTyped", "lima.cleanup.similar", "lima.cleanup.automatic",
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

/** A folder's path ("Space ▸ Parent ▸ Name") as its sync id. */
export function folderID(space, path) {
  return [String(space ?? ""), ...(path ?? []).map(String)].join("\u0001");
}

export function parseFolderID(id) {
  const [space, ...path] = String(id).split("\u0001");
  return { space, path };
}

/** Folders (plain: { space, path, collapsed }) as records. */
export function folderRecords(folders) {
  return (folders ?? []).filter(folder => folder.path?.length && folder.path.every(part => String(part).trim()))
    .map(folder => ({ i: folderID(folder.space, folder.path), v: { space: String(folder.space ?? ""), path: folder.path.map(String),
      ...(folder.collapsed ? { collapsed: true } : {}) } }));
}

/** Which folder changes to make, parents first: create missing folders;
 * remove a deleted one only when it's empty here. */
export function planFolders(localIDs, changes, emptyIDs = new Set()) {
  const have = new Set(localIDs ?? []);
  const create = [], remove = [];
  for (const change of changes ?? []) {
    if (change.v && !have.has(change.i)) create.push(change);
    if (!change.v && have.has(change.i) && emptyIDs.has(change.i)) remove.push(change.i);
  }
  create.sort((a, b) => (a.v.path?.length ?? 0) - (b.v.path?.length ?? 0));
  return { create, remove };
}

/** Containers ({ name, color, icon }) as records, by name. */
export function containerRecords(containers) {
  return (containers ?? []).filter(container => String(container.name ?? "").trim())
    .map(container => ({ i: String(container.name).trim(), v: { name: String(container.name).trim(), color: String(container.color ?? ""),
      icon: String(container.icon ?? ""),
      // S10's setup for this container (key, settings, its rules and app routes), when there is one.
      ...(container.setup ? { setup: container.setup } : {}) } }));
}

// MARK: Containers you share (Settings → Sync → Containers)

/** How a container syncs. Off by default: a container stays on this Mac. */
export const CONTAINER_SYNC_MODES = Object.freeze([
  { id: "off", title: "Only on this Mac" },
  { id: "same", title: "With the same container on your other Macs" },
  { id: "other", title: "With another container on your other Macs" },
  { id: "main", title: "With the main Space on your other Macs" },
]);

/** The pref holding each container's choice, by userContextId (choices are
 * this Mac's own; the pref never syncs: NEVER_SYNC has "containers"). */
export const CONTAINER_SYNC_PREF = "lima.sync.containers";

export function normalizeContainerChoice(choice) {
  // From the Sync Map (sync-map.sys.mjs containerPlan): the channel its links make.
  if (choice?.mode === "map") {
    const channel = String(choice.channel ?? "").slice(0, 400);
    if (channel !== "main" && !channel.startsWith("c:")) return { mode: "off", target: "", cookies: false };
    return { mode: "map", target: "", channel, cookies: channel !== "main" && choice.cookies === true };
  }
  const mode = CONTAINER_SYNC_MODES.some(item => item.id === choice?.mode) ? choice.mode : "off";
  const target = mode === "other" ? String(choice?.target ?? "").trim().slice(0, 60) : "";
  return { mode: mode === "other" && !target ? "off" : mode, target, cookies: mode !== "off" && mode !== "main" && choice?.cookies === true };
}

/** The channel a container's tabs travel on, or null: the same container
 * by name, another container by its name, or the main Space. Two Macs whose
 * containers name one channel share its tabs. */
export function containerChannel(name, choice) {
  const { mode, target, channel } = normalizeContainerChoice(choice);
  if (mode === "map") return channel;
  const own = String(name ?? "").trim();
  if (mode === "same" && own) return `c:${own.toLowerCase()}`;
  if (mode === "other") return `c:${target.toLowerCase()}`;
  if (mode === "main") return "main";
  return null;
}

/** Records for the containers you share: one list per channel, merged when
 * two containers here name one. `containers` is [{ name, choice, tabs }]
 * with plain tabs ({ url, title }); `main` the main Space's pinned tabs when
 * this Mac takes part in a main-Space link. Tabs travel without their
 * container (the other Mac puts them in its own). */
export function containerTabRecords(containers, main = null) {
  const byChannel = new Map();
  const add = (channel, tabs) => {
    if (!byChannel.has(channel)) byChannel.set(channel, []);
    byChannel.get(channel).push(...(tabs ?? []).map(tab => ({ url: tab.url, title: tab.title })));
  };
  for (const container of containers ?? []) {
    const channel = containerChannel(container.name, container.choice);
    if (channel) add(channel, container.tabs);
  }
  if (main && !byChannel.has("main")) add("main", main);
  return [...byChannel].map(([channel, tabs]) => ({ i: channel, v: { items: tabItems(tabs) }, l: true }));
}

/** Which of this Mac's containers take in a channel's tabs. */
export function containersForChannel(containers, channel) {
  return (containers ?? []).filter(container => containerChannel(container.name, container.choice) === channel);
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

export function parseCookieID(id) {
  const [channel, host, path, name, partition = ""] = String(id).split("\u0001");
  return { channel, host, path, name, partition };
}

/** Plain words for Settings → Sync. */
export function syncStatusText({ paired = false, available = true, otherMacs = 0, lastPull = null, reachable = true, migrating = false, problem = null } = {}, now = Date.now()) {
  if (migrating) return problem ? `Moving sync to Lima's server: ${problem}` : "Moving sync from iCloud Drive to Lima's server…";
  if (!available) return "Sign in to iCloud on this Mac to sync between your Macs.";
  if (!paired) return "Sync is off. Turn it on here, then enter the code on your other Mac (signed in to the same iCloud account).";
  if (!reachable) return "Lima can't reach its sync server right now. Changes wait on this Mac and go when it's back.";
  const macs = otherMacs ? `Syncing with ${otherMacs} other ${otherMacs === 1 ? "Mac" : "Macs"}.` : "On. Enter the code below on your other Mac.";
  if (!lastPull) return macs;
  const minutes = Math.round((now - lastPull) / 60_000);
  return `${macs} Last checked ${minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`}.`;
}
