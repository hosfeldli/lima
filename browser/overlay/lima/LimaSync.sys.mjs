/* Sync between your Macs, for the Cookbook (whose recipes the runtime
 * gathers and applies itself) and the containers you link in the Sync
 * window, with their sign-ins and saved passwords once you share them
 * (LimaSignInSync, off until then); the Notebook has its own path
 * (LimaNotebookSync). That's all that syncs: settings, learned habits and
 * the container setup stay on each Mac, and what an older Lima sends of them
 * is dropped, never applied (RecordSync.retiredKinds).
 *
 * Tabs go only container to container. The main Space (its pinned tabs,
 * folders, Shelf and folder rules) stays on each Mac: it never syncs, and
 * what Lima 6.5.4 and earlier sent of it is dropped too.
 *
 * Same pairing, transport and sealing as Notebook sync (one code, Lima's
 * sealed relay, a key only your Macs know; never the Keychain). The runtime keeps
 * the records and settles conflicts per record (RecordSync.swift); this
 * module reads what this Mac has (through LimaZenAdapter and Zen's own
 * folder calls) and applies what the other Macs changed.
 *
 * Structure is kept. Each linked container travels as a tree: every folder and tab, depth first, in order,
 * each naming the folders it's in (sync-kinds.sys.mjs treeItems). Applying
 * one makes this Mac's match it exactly: folders made inside the right
 * folder, tabs in the right folder, the same order, folders open or closed
 * alike. Then both Macs hold the same tree and neither sends it back.
 *
 * Never sent back what this Mac just took in: a kind goes only when it
 * changed here since this Mac last sent it or applied the other Macs'
 * (`lastSeen`), so two Macs can't keep answering each other. And a run of
 * changes pushed from another Mac is slowed down, not followed for ever.
 *
 * What never syncs: the main Space and Zen's other Spaces, the folders
 * Lima 5's AI workspaces became, the Notebook's own sidebar folder, live
 * folders (they fill themselves), containers you haven't linked, sign-ins
 * and passwords outside a linked container, the vault, private windows.
 *
 * Containers link only container to container, on two Macs (the Sync
 * window, ui/sync-map.sys.mjs).
 *
 * When: each time the push connection to the relay opens (startup, and
 * after any break), when a Lima window comes to the front (at most every two
 * minutes), a quarter of a second after you change a linked container, and
 * when the relay says another Mac changed something. No polling timers;
 * nothing runs while Lima is closed. Turn Off Sync (turnOff) ends it on this
 * Mac. */
import { CONTAINER_SYNC_PREF, containerChannel, containersForChannel, containerTabRecords, isFolderItem, syncableURL,
  normalizeContainerChoice, pathKey, phoneOfChannel, planTree, PRIVATE_KINDS, RECORD_KINDS, kindsOn, RUNTIME_KINDS, segment, segmentLabel, treeItems } from "resource://lima/ui/sync-kinds.sys.mjs";
import { retargets } from "resource://lima/ui/phone-tabs.sys.mjs";
import { buildMap, containerPlan, linkRecord, linksText, macRecord, planConnect, planDisconnect } from "resource://lima/ui/sync-map.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  callProtection: "resource://lima/LimaCallProtection.sys.mjs",
  ContextualIdentityService: "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaBackground: "resource://lima/LimaBackground.sys.mjs",
  LimaPhoneTabs: "resource://lima/LimaPhoneTabs.sys.mjs",
  LimaSignInSync: "resource://lima/LimaSignInSync.sys.mjs",
  LimaZen: "resource://lima/LimaZenAdapter.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  putAt: "resource://lima/LimaSidebarPlaces.sys.mjs",
  removeEmptyFolder: "resource://lima/LimaSidebarPlaces.sys.mjs",
  rowKey: "resource://lima/LimaSidebarPlaces.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const log = message => Services.console.logStringMessage(`[lima] sync: ${message}`);
const call = (method, params) => lazy.LimaBridge.request(method, params);
/** Prefs Lima 6.5 kept for Space links and links to a main Space; gone. */
const RETIRED_PREFS = ["lima.sync.spaceKeys", "lima.sync.spaceAliases", "lima.sync.mainLinked"];
const PULL_EVERY_MS = 2 * 60_000;
/** A change goes this long after the last one (a drag fires several events)… */
const PUBLISH_AFTER_MS = 250;
/** …and never later than this after the first, however busy you are. */
const PUBLISH_WITHIN_MS = 1000;
/** A push from the relay: changes a Mac sends together arrive together. */
const REMOTE_AFTER_MS = 30;
/** Pushed changes that each sent something back, within a minute, before
 * the next ones wait: two Macs answering each other slow down, they don't spin. */
const REMOTE_BURST = 20;
const REMOTE_SLOW_MS = 10_000;

function mainWindow() {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (!win.closed && win.gBrowser && !win.limaMini && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return win;
  }
  return null;
}

const isFolder = node => !!node?.isZenFolder;
const isTab = node => node?.localName === "tab";

/** The address a tab syncs by. A pinned tab (in the sidebar, a folder or a
 * container, or an Essential) syncs by the page it's pinned to, so browsing
 * inside it never looks to your other Macs like a tab closing and another
 * opening. Other tabs sync by the page they show. */
function syncedURL(tab) {
  const pinned = tab?._zenPinnedInitialState?.entry?.url;
  // A tab pinned on a blank page keeps that as its pin (Zen sets it once):
  // it syncs by the page it shows instead.
  return (tab?.pinned || tab?.hasAttribute?.("zen-essential")) && pinned && syncableURL(pinned) ? String(pinned) : lazy.tabURL(tab) ?? "";
}

/** Its title: a renamed tab's name, else the pinned page's, else the page's. */
function syncedTitle(tab) {
  if (tab?.zenStaticLabel) return String(tab.zenStaticLabel);
  const pinned = tab?._zenPinnedInitialState?.entry;
  return (tab?.pinned || tab?.hasAttribute?.("zen-essential")) && pinned?.url && syncableURL(pinned.url) ? String(pinned.title || tab.label || "") : String(tab?.label ?? "");
}

/** In an iPhone's container, the page each tab came to rest on after sync
 * (or you) opened it: a site that sends it on to its desktop address
 * hasn't been browsed, so nothing goes back to the phone for that. A page
 * whose script sends it on does so within SETTLE_MS of loading: that's
 * still where it came to rest, or the phone and this Mac could send each
 * other back and forth between a site's two addresses. */
const landed = new WeakMap();
const SETTLE_MS = 1500;
/** When you last clicked or typed in each window: then it was you, not a script. */
const lastInput = new WeakMap();
const samePage = (a, b) => String(a ?? "").split("#")[0] === String(b ?? "").split("#")[0];
const pinnedURL = tab => { const url = tab?._zenPinnedInitialState?.entry?.url; return url && syncableURL(url) ? String(url) : ""; };

/** The address a tab in an iPhone's container syncs by: its page as the
 * phone knows it, until you go to another one in it (`browsed`). */
function phoneURL(tab) {
  return pinnedURL(tab) || (lazy.tabURL(tab) ?? "");
}

/** A page finished loading, or changed its address, in a tab of an
 * iPhone's container. Going to another page there moves the phone's page
 * too, so the tab is pinned to it; true when it did. */
function browsed(win, tab) {
  const shown = lazy.tabURL(tab) ?? "";
  if (!syncableURL(shown) || tab.hasAttribute("pending")) return false;
  const pin = pinnedURL(tab), rest = landed.get(tab);
  // Its first load: where the page sync opened came to rest.
  const settling = !!pin && (!rest || (rest.given && Date.now() - rest.at < SETTLE_MS && !((lastInput.get(win) ?? 0) > rest.at)));
  landed.set(tab, { url: shown, at: settling && rest ? rest.at : Date.now(), given: settling });
  if (settling) return false;
  if (pin && (samePage(shown, rest.url) || samePage(shown, pin))) return false;
  // View only here (the phone holds it): what it shows isn't yours yet.
  if (tab.hasAttribute("lima-elsewhere")) return false;
  win.gZenWindowSync?.setPinnedInitialState?.(tab, { url: shown, title: String(tab.label ?? "") || shown }, tab.getAttribute("image") || undefined);
  return true;
}

function containerName(tab) {
  const id = tab.userContextId || 0;
  if (!id) return "";
  try { return lazy.ContextualIdentityService.getPublicIdentityFromId(id)?.name ?? ""; } catch { return ""; }
}

function containerId(name) {
  if (!name) return 0;
  let id = 0;
  try { id = lazy.ContextualIdentityService.getPublicIdentities().find(identity => identity.name === name)?.userContextId ?? 0; } catch { return 0; }
  // Nothing another Mac sends opens in the vault.
  return id && id === vaultId() ? 0 : id;
}

function jsonPref(name, fallback) {
  try { return JSON.parse(Services.prefs.getStringPref(name, "")) ?? fallback; } catch { return fallback; }
}

function containersModule() {
  return ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs").LimaContainers;
}

function vaultId() {
  try { return ChromeUtils.importESModule("resource://lima/LimaVault.sys.mjs").LimaVault.id || 0; } catch { return 0; }
}

// MARK: Trees: the sidebar's and each linked container's

/** What's inside `home` (a Space's pinned area, or a folder's), depth first:
 * [{ folder: true, path, collapsed, node } | { url, title, path, container, node }].
 * A split view's tabs are read in place; folders `skip` names are left out
 * with all they hold, and so is anything Zen tagged with another Space than
 * `space` (Lima shows one sidebar; the other Spaces never sync). */
function walk(home, path = [], skip = () => false, rows = [], space = null, vault = vaultId()) {
  const elsewhere = node => !!space && node.hasAttribute?.("zen-workspace-id") && node.getAttribute("zen-workspace-id") !== space;
  const twins = new Map();
  for (const node of home?.children ?? []) {
    if (isFolder(node)) {
      if (skip(node) || elsewhere(node)) continue;
      const label = String(node.label ?? "").trim();
      if (!label) continue;
      const n = twins.get(label) ?? 0;
      twins.set(label, n + 1);
      const own = [...path, segment(label, n)];
      rows.push({ folder: true, path: own, collapsed: !!node.collapsed, node });
      walk(node.groupContainer ?? node, own, skip, rows, space, vault);
    } else if (node.localName === "tab-group") {
      walk(node, path, skip, rows, space, vault);
    } else if (isTab(node)) {
      if (elsewhere(node) || (vault && node.userContextId === vault) || node.closing || node.hasAttribute("zen-empty-tab") || node.hasAttribute("zen-glance-tab") || node.hasAttribute("zen-essential")) continue;
      // A container's temporary tabs (pages opened from it) stay on this Mac:
      // not sent, and not removed for being missing from another Mac's tree.
      if (node.hasAttribute("lima-container-temp")) continue;
      rows.push({ url: syncedURL(node), title: syncedTitle(node), path, container: containerName(node), node });
    }
  }
  return rows;
}

function containerRoot(win, container) {
  const folder = container.folder;
  const spaceId = folder.closest?.("zen-workspace")?.id ?? lazy.LimaZen.activeSpaceId(win);
  // Inside a container every tab is the container's: its name stays out of the
  // keys, so Bank here and Money there name a tab alike.
  return { win, spaceId, home: folder.groupContainer ?? folder, parentId: folder.id, folder, userContextId: container.id, container: true,
    phone: container.choice?.mode === "phone",
    rows: () => walk(folder.groupContainer ?? folder, []).map(row => row.folder ? row
      : { ...row, container: "", ...(container.choice?.mode === "phone" ? { url: phoneURL(row.node) } : {}) }) };
}

/** Rows as a tree's items, each still holding its node. */
function indexed(rows) {
  const items = treeItems(rows);
  // treeItems keeps rows in order and drops some; match them up again by position.
  const out = [];
  let at = 0;
  for (const item of items) {
    while (at < rows.length && !matches(rows[at], item)) at++;
    out.push({ ...item, node: rows[at]?.node ?? null });
    at++;
  }
  return out;
}
const matches = (row, item) => !!row && (item.folder ? !!row.folder && pathKey(row.path) === pathKey(item.path)
  : !row.folder && String(row.url) === item.url && pathKey(row.path) === pathKey(item.path));

/** Makes the tree under `root` match `synced` ({ items, removed }). */
async function applyTree(root, synced) {
  const { win } = root;
  const local = indexed(root.rows());
  const plan = planTree(local, synced);
  const folders = new Map(local.filter(isFolderItem).map(item => [pathKey(item.path), item.node]));
  const tabs = new Map(local.filter(item => !isFolderItem(item)).map(item => [item.key, item.node]));
  const homeOf = path => path.length ? folders.get(pathKey(path)) ?? null : root.folder;
  const place = (node, parent, before = [], after = []) =>
    lazy.putAt(win, node, { parent: parent?.id ?? null, space: root.spaceId, pinned: true, before, after });

  for (const item of plan.folders) {
    const parentPath = item.path.slice(0, -1);
    const parent = homeOf(parentPath);
    if (parentPath.length && !parent) continue;
    const folder = win.gZenFolders.createFolder([], { label: segmentLabel(item.path.at(-1)), workspaceId: root.spaceId, collapsed: !!item.collapsed });
    if (!folder) continue;
    place(folder, parent);
    folders.set(pathKey(item.path), folder);
  }
  // An iPhone's container: a page the phone moved on from in the same tab,
  // open here, goes to the phone's new page in place instead of closing.
  if (root.phone) retarget(root, local, plan, tabs);
  for (const item of plan.add) {
    const path = item.path ?? [];
    const parent = homeOf(path);
    if (path.length && !parent) continue;
    const tab = openUnloaded(win, item, root.spaceId, root.userContextId ?? containerId(item.container));
    if (parent) parent.addTabs([tab]);
    else { win.gBrowser.pinTab(tab); place(tab, null); }
    pinTo(win, tab, item);
    tabs.set(item.key, tab);
  }
  for (const item of plan.move) {
    const tab = tabs.get(item.key), path = item.path ?? [];
    const parent = homeOf(path);
    if (!tab || (path.length && !parent)) continue;
    if (parent) parent.addTabs([tab]); else place(tab, null);
  }
  for (const key of plan.remove) {
    const tab = tabs.get(key);
    if (!tab?.isConnected) continue;
    // In a container, a tab you never opened here closes; one you did leaves
    // the container's tree and stays open there, as a temporary tab. In the
    // sidebar it's unpinned. Either way it isn't sent back.
    if (root.container && (neverOpened(win, tab) || (root.phone && closesWithPhone(win, tab)))) win.gBrowser.removeTab(tab, { animate: false });
    else if (!root.container || !containersModule().leaveOpen(win, tab)) win.gBrowser.unpinTab(tab);
    tabs.delete(key);
  }
  for (const key of plan.removeFolders) {
    const item = local.find(entry => entry.key === key);
    if (item?.node) await lazy.removeEmptyFolder(win, item.node);
  }
  order(root, plan.order);
  // Open or closed last: Zen makes every folder open (createFolder ignores
  // `collapsed`), and adding tabs can open one.
  for (const item of [...plan.folders, ...plan.collapse]) {
    const folder = folders.get(pathKey(item.path));
    if (folder?.isConnected && !!folder.collapsed !== !!item.collapsed) folder.collapsed = !!item.collapsed;
  }
}

/** Tabs open here (loaded) in an iPhone's container whose page the phone
 * replaced in the same place load the phone's page instead (retargets). */
function retarget(root, local, plan, tabs) {
  const { win } = root;
  const loaded = new Set(local.filter(item => !isFolderItem(item) && item.node?.linkedPanel && !item.node.hasAttribute("pending")).map(item => item.key));
  for (const { from, to } of retargets(local, plan, loaded)) {
    const tab = tabs.get(from.key);
    if (!tab?.isConnected) continue;
    try {
      landed.delete(tab);
      tab.linkedBrowser.loadURI(Services.io.newURI(to.url), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      // It syncs by its new page from now on (see syncedURL).
      win.gZenWindowSync?.setPinnedInitialState?.(tab, { url: to.url, title: to.title || to.url }, tab.getAttribute("image") || undefined);
    } catch (error) { log(`retarget: ${error}`); continue; }
    plan.remove = plan.remove.filter(key => key !== from.key);
    plan.add = plan.add.filter(item => item.key !== to.key);
    tabs.delete(from.key);
    tabs.set(to.key, tab);
  }
}

/** Puts each folder's (and the root's) rows in the synced order. Rows this
 * Mac has that the other Macs don't yet stay after them. */
function order(root, wanted) {
  const { win } = root;
  const now = indexed(root.rows());
  const byKey = new Map(now.map(item => [item.key, item.node]));
  const folders = new Map(now.filter(isFolderItem).map(item => [pathKey(item.path), item.node]));
  for (const [parent, keys] of wanted) {
    const folder = parent ? folders.get(parent) : root.folder;
    if (parent && !folder) continue;
    const home = folder ? folder.groupContainer ?? folder : root.home;
    const nodes = keys.map(key => byKey.get(key)).filter(node => node?.parentElement === home);
    if (nodes.length < 2) continue;
    // Zen's own placeholder at the top of each folder stays first.
    const level = () => [...home.children].filter(node => (isTab(node) && !node.hasAttribute("zen-empty-tab") && !node.hasAttribute("zen-glance-tab"))
      || isFolder(node) || node.localName === "tab-group");
    const want = new Set(nodes);
    const current = level().filter(node => want.has(node));
    if (current.every((node, i) => node === nodes[i])) continue;
    const place = (node, before, after) => lazy.putAt(win, node, { parent: folder?.id ?? null, space: root.spaceId, pinned: true, before, after });
    const first = level()[0];
    if (nodes[0] !== first && first) place(nodes[0], [lazy.rowKey(first)], []);
    for (let i = 1; i < nodes.length; i++) {
      const rows = level();
      if (rows[rows.indexOf(nodes[i - 1]) + 1] !== nodes[i]) place(nodes[i], [], [lazy.rowKey(nodes[i - 1])]);
    }
  }
}

// MARK: Linked containers

function containerChoices() {
  return jsonPref(CONTAINER_SYNC_PREF, {});
}

/** This Mac's containers, with each one's link and folder: [{ id, name, choice, folder }]. Never the vault. */
function containersHere(win) {
  const LimaContainers = containersModule();
  const choices = containerChoices(), vault = vaultId(), out = [], seen = new Set();
  for (const folder of [...(win.gBrowser.tabGroups ?? [])].filter(group => isFolder(group) && group.isConnected)) {
    if (!LimaContainers.isContainer(folder)) continue;
    const id = LimaContainers.containerOfFolder(folder);
    if (!id || id === vault || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: String(folder.label ?? ""), choice: normalizeContainerChoice(choices[id]), folder });
  }
  return out;
}

/** The linked ones, with their trees. */
function linkedContainers(win) {
  return containersHere(win).filter(container => containerChannel(container.name, container.choice))
    .map(container => ({ ...container, rows: containerRoot(win, container).rows() }));
}

// MARK: The Sync Map

/** This Mac's part of the map: its name and containers. */
function layout(win, status) {
  const containers = containersHere(win).map(container => {
    let color = "";
    try { color = lazy.ContextualIdentityService.getPublicIdentityFromId(container.id)?.color ?? ""; } catch {}
    return { name: container.name, color, ...(container.choice.mode === "phone" ? { phone: true } : {}) };
  });
  return { name: status?.macName || "This Mac", containers };
}

/** This Mac on the Sync Map with what it syncs and its Lima version, so
 * your other Macs' Settings → Sync can say which Mac syncs what. */
async function describe(win, status) {
  let notebook = false;
  try { notebook = !!(await call("notes.sync.status")).enabled; } catch {}
  return { ...layout(win, status), kinds: kindsOn(status?.kinds, notebook), version: status?.version ?? "" };
}

// MARK: What this Mac has

const collect = {
  containerTabs(win) {
    return containerTabRecords(linkedContainers(win));
  },
  /** This Mac on the Sync Map: its name and containers. Never tabs. */
  async macs(win, status) {
    return status?.mac ? [macRecord(status.mac, await describe(win, status))] : [];
  },
};

/** Which ids a kind's tombstones may touch: only this Mac's own map record,
 * and only the channels this Mac links now, so unlinking here deletes
 * nothing elsewhere. */
function scopeOf(kind, win, status) {
  if (kind === "macs") return status?.mac ? [status.mac] : [];
  if (kind !== "containerTabs") return undefined;
  const channels = new Set();
  for (const container of containersHere(win)) {
    const channel = containerChannel(container.name, container.choice);
    if (channel) channels.add(channel);
  }
  return [...channels];
}

// MARK: Applying what other Macs changed

/** Tabs sync opened here (unloaded) this run: only these can close again on
 * their own, and only while you haven't opened them. */
const openedBySync = new WeakSet();

/** A tab sync pinned here is pinned to the page it came with: Zen reads a
 * pin's page from the tab's loaded history, and an unloaded tab has none
 * yet, so browsing in it later would read as a new tab. */
function pinTo(win, tab, item) {
  const set = () => {
    try {
      if (!tab.isConnected || !(tab.pinned || tab.hasAttribute("zen-essential")) || syncableURL(tab._zenPinnedInitialState?.entry?.url)) return;
      win.gZenWindowSync?.setPinnedInitialState?.(tab, { url: item.url, title: item.title || item.url }, tab.getAttribute("image") || undefined);
    } catch (error) { log(`pin: ${error}`); }
  };
  set();
  // Zen's own handler for the pin may still be reading the (empty) history.
  for (const ms of [200, 1000]) lazy.setTimeout(set, ms);
}

function openUnloaded(win, item, spaceId = null, userContextId = null) {
  const vault = vaultId();
  const context = userContextId ?? containerId(item.container);
  const tab = win.gBrowser.addTrustedTab(item.url, { createLazyBrowser: true, lazyTabTitle: item.title || item.url, inBackground: true,
    skipAnimation: true, userContextId: vault && context === vault ? 0 : context });
  openedBySync.add(tab);
  if (spaceId) lazy.LimaZen.moveTabToSpace(win, tab, spaceId);
  return tab;
}

const apply = {
  /** A linked container's tree from another Mac: this Mac's container on
   * that channel takes it in, folders and order included. */
  async containerTabs(win, changes) {
    let here = containersHere(win);
    for (const change of changes) {
      // An iPhone's channel: its container is made the first time it's
      // heard from, and goes when the phone stops showing its tabs.
      const phone = phoneOfChannel(change.i);
      if (phone && !change.v) { await lazy.LimaPhoneTabs.stopped(win, phone); here = containersHere(win); continue; }
      if (!change.v) continue;
      if (phone && !containersForChannel(here, change.i).length && await lazy.LimaPhoneTabs.ensure(win, phone)) here = containersHere(win);
      for (const target of containersForChannel(here, change.i)) await applyTree(containerRoot(win, target), change.v);
    }
  },
};

/** A tab you never looked at on this Mac (still unloaded). */
function neverOpened(win, tab) {
  // A tab restored unloaded after a restart may be one you opened before, so
  // it isn't counted: it stays open as a temporary tab instead.
  return openedBySync.has(tab) && tab !== win.gBrowser.selectedTab && (tab.hasAttribute("pending") || !tab.linkedPanel);
}

/** A page closed on the phone closes in its container here too, unless it's
 * in front, in a call or would ask before closing: that one stays open. */
function closesWithPhone(win, tab) {
  return tab !== win.gBrowser.selectedTab && !lazy.callProtection(tab) && !tab.linkedBrowser?.hasBeforeUnload;
}

/** Whether a tab is in an iPhone's container. */
function inPhoneContainer(tab) {
  return !!tab?.userContextId && !!tab.pinned && normalizeContainerChoice(containerChoices()[tab.userContextId]).mode === "phone"
    && !!tab.closest?.("zen-folder[lima-container]");
}

// MARK: When

let started = false;
let publishTimer = null;
/** When the first change waiting to go was made (0: none waits). */
let publishFirst = 0;
/** A push came while a sync ran: one more runs right after it. */
let syncAgain = false;
let remoteTimer = null;
let lastPull = 0;
let running = null;
let applying = false;
/** Set while Turn Off runs: nothing new starts. */
let stopping = false;
/** Publishes under way (Turn Off waits for them). */
const publishing = new Set();
let appliedAt = 0;
/** What each kind held when this Mac last sent it or applied the other
 * Macs' (kind → JSON): a kind goes only when it changed since. */
const lastSeen = new Map();
/** When pushed changes that this Mac answered came in (the last minute's). */
let answered = [];

function remember(kind, items) {
  lastSeen.set(kind, JSON.stringify(items));
}

/** Applying runs one at a time: a sync under way and a container you just
 * linked taking in its tabs never change one tree at once. */
let exclusive = Promise.resolve();
function serially(task) {
  const next = exclusive.then(task, task);
  exclusive = next.catch(() => {});
  return next;
}

export const LimaSync = {
  collect,

  start(win) {
    if (started) return;
    started = true;
    for (const name of RETIRED_PREFS) if (Services.prefs.prefHasUserValue(name)) Services.prefs.clearUserPref(name);
    // Choices made before links (the same container, another one, the main
    // Space) are off until you link the container; the sign-ins flag older
    // Lima put on a link goes (sharing is one switch per Mac now).
    const choices = containerChoices(), kept = {};
    for (const [id, choice] of Object.entries(choices)) if (["map", "phone"].includes(normalizeContainerChoice(choice).mode)) kept[id] = normalizeContainerChoice(choice);
    if (JSON.stringify(kept) !== JSON.stringify(choices)) Services.prefs.setStringPref(CONTAINER_SYNC_PREF, JSON.stringify(kept));
    // Pulls nobody asked for (startup, a window coming forward) wait for an
    // idle Mac on power (LimaBackground); Sync Now, publishing a change you
    // just made, and a change the relay says another Mac made go at once.
    lazy.LimaBackground.register("record-sync", async signal => { if (!signal.aborted) await this.syncNow(); });
    lazy.LimaBackground.request("record-sync");
    // A container you link takes in what your other Macs have first.
    Services.prefs.addObserver(CONTAINER_SYNC_PREF, () => this.containersChanged().catch(error => log(`containers: ${error}`)));
    Services.obs.addObserver(subject => this.watch(subject), "browser-delayed-startup-finished");
    lazy.LimaBridge.onEvent(({ event, data }) => {
      if (event !== "sync.remote" || data?.what !== "records" || stopping) return;
      lazy.clearTimeout(remoteTimer);
      const now = Date.now();
      answered = answered.filter(at => now - at < 60_000);
      const wait = answered.length >= REMOTE_BURST ? REMOTE_SLOW_MS : REMOTE_AFTER_MS;
      if (wait === REMOTE_SLOW_MS) log("many changes back and forth; the next sync waits a little");
      remoteTimer = lazy.setTimeout(() => {
        this.syncNow().then(result => { if (result?.sent) answered.push(Date.now()); }, error => log(`remote: ${error}`));
      }, wait);
    });
    this.watch(win);
    lazy.LimaSignInSync.start();
  },

  watch(win) {
    if (!win?.gBrowser || lazy.PrivateBrowsingUtils.isWindowPrivate(win) || win.limaSyncWatched) return;
    win.limaSyncWatched = true;
    lazy.LimaSignInSync.watch(win);
    const later = () => this.publishSoon();
    for (const type of ["TabPinned", "TabUnpinned", "TabMove", "TabGroupCreate", "TabGroupRemoved", "TabGrouped", "TabUngrouped", "TabGroupMoved",
      "TabGroupCollapse", "TabGroupExpand", "TabGroupUpdate", "TabClose"]) {
      win.gBrowser.tabContainer.addEventListener(type, later);
    }
    win.addEventListener("ZenEssentialsChanged", later);
    for (const type of ["mousedown", "keydown"]) win.addEventListener(type, () => lastInput.set(win, Date.now()), { capture: true, passive: true });
    // A pinned tab that was a blank page until now gets an address that syncs;
    // a renamed tab its name. (Browsing inside a pinned tab doesn't change
    // what it syncs by, so this sends nothing then.)
    win.gBrowser.addTabsProgressListener({
      // In an iPhone's container, going to another page moves the phone's too.
      onStateChange(browser, progress, request, flags) {
        const { STATE_STOP, STATE_IS_NETWORK } = Ci.nsIWebProgressListener;
        if (!progress?.isTopLevel || !(flags & STATE_STOP) || !(flags & STATE_IS_NETWORK)) return;
        const tab = win.gBrowser.getTabForBrowser(browser);
        if (inPhoneContainer(tab) && browsed(win, tab)) later();
      },
      onLocationChange(browser, progress, request, uri, flags) {
        if (!progress?.isTopLevel) return;
        const tab = win.gBrowser.getTabForBrowser(browser);
        if ((flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) && landed.has(tab) && inPhoneContainer(tab) && browsed(win, tab)) later();
        if (tab?.pinned || tab?.hasAttribute("zen-essential")) later();
      },
    });
    win.gBrowser.tabContainer.addEventListener("TabAttrModified", event => {
      if (event.target?.pinned && event.detail?.changed?.includes?.("label") && event.target.zenStaticLabel) later();
    });
    win.addEventListener("activate", () => {
      if (Date.now() - lastPull > PULL_EVERY_MS) lazy.LimaBackground.request("record-sync");
    });
  },

  publishSoon() {
    if (applying || stopping) return;
    lazy.clearTimeout(publishTimer);
    const now = Date.now();
    publishFirst ||= now;
    const wait = Math.max(0, Math.min(PUBLISH_AFTER_MS, publishFirst + PUBLISH_WITHIN_MS - now));
    publishTimer = lazy.setTimeout(() => {
      publishFirst = 0;
      this.publish().catch(error => log(`publish: ${error}`));
    }, wait);
  },

  /** A container's link changed: take in what your other Macs already
   * have on its channel, then send. One at a time. */
  containersChanged(win = mainWindow()) {
    this.containersQueue = (this.containersQueue ?? Promise.resolve()).then(() => this.takeInShared(win), () => this.takeInShared(win));
    return this.containersQueue;
  },

  async takeInShared(win) {
    const status = await call("sync.status", { quick: true });
    if (!status.paired || !win) return;
    await serially(async () => {
      applying = true;
      try {
        if (status.kinds?.containerTabs) {
          const { records } = await call("sync.records", { kind: "containerTabs" });
          if (records?.length) await apply.containerTabs(win, records);
        }
      } finally {
        applying = false;
        appliedAt = Date.now();
      }
    });
    // Send what this Mac adds to the channel (the runtime sends only what differs).
    lastSeen.delete("containerTabs");
    await this.publish(win, ["containerTabs"]);
    // Its sign-ins and passwords come from the logs: a pull reads them from
    // the start for a container that wasn't linked before, and lets go of
    // the records of one that no longer is.
    if (PRIVATE_KINDS.some(kind => status.kinds?.[kind])) this.syncNow(win).catch(error => log(`shared sign-ins: ${error.message ?? error}`));
  },

  async status() {
    return call("sync.status");
  },

  /** Settings → Sync: each container and its link, or turn "tabs in use on
   * your other Macs" on or off. Links are made in the Sync window. */
  async containerSettings(win, { action = "list", on = true } = {}) {
    if (action === "liveTabs") Services.prefs.setBoolPref("lima.sync.liveTabs", !!on);
    return {
      containers: containersHere(win).map(container => ({ id: container.id, name: container.name, choice: container.choice })),
      liveTabs: Services.prefs.getBoolPref("lima.sync.liveTabs", true),
    };
  },

  // MARK: The Sync Map (LimaSyncMap.sys.mjs draws it; ui/sync-map.sys.mjs decides)

  /** Every Mac's record, the links, and this Mac as it is now. */
  async mapState(win = mainWindow()) {
    const status = await call("sync.status");
    if (!status.paired || !win) return { status, macs: [], links: [], mine: null, details: {} };
    const [{ records: macs, details = {} }, { records: links }] = await Promise.all([call("sync.records", { kind: "macs" }), call("sync.records", { kind: "links" })]);
    return { status, macs, links, mine: macRecord(status.mac, await describe(win, status)).v, details };
  },

  /** Works out this Mac's containers' channels from the map (plus
   * `incoming` records not stored yet). */
  async refreshMap(win = mainWindow(), incoming = []) {
    const status = await call("sync.status", { quick: true });
    if (!status.paired || !win || !status.mac) return null;
    const records = { macs: new Map(), links: new Map() };
    for (const kind of ["macs", "links"]) {
      for (const record of (await call("sync.records", { kind })).records ?? []) records[kind].set(record.i, record);
    }
    for (const change of incoming) {
      if (change.v) records[change.k]?.set(change.i, change); else records[change.k]?.delete(change.i);
    }
    const map = buildMap([...records.macs.values()], [...records.links.values()], status.mac, macRecord(status.mac, layout(win, status)).v);
    const { choices } = containerPlan(map);
    const next = {};
    for (const container of containersHere(win)) {
      // An iPhone's container follows its phone, never the map.
      if (container.choice.mode === "phone") next[container.id] = container.choice;
      else if (choices[container.name]) next[container.id] = choices[container.name];
    }
    if (JSON.stringify(next) !== JSON.stringify(containerChoices())) Services.prefs.setStringPref(CONTAINER_SYNC_PREF, JSON.stringify(next));
    return map;
  },

  async editLinks(win, plan) {
    if (!plan.put.length && !plan.remove.length) return this.refreshMap(win);
    const { records } = await call("sync.records", { kind: "links" });
    // Only links between two containers; ones older Lima drew to Spaces go,
    // and so does the sign-ins flag older Lima put on a link.
    const containerLink = value => [value?.a, value?.b].every(id => String(id ?? "").split("\u0001")[1] === "container") && value.on !== false;
    const byId = new Map((records ?? []).filter(record => containerLink(record.v)).map(record => [record.i, { a: record.v.a, b: record.v.b, on: true }]));
    for (const id of plan.remove) byId.delete(id);
    for (const record of plan.put) byId.set(record.i, record.v);
    await call("sync.publish", { kind: "links", items: [...byId].map(([i, v]) => ({ i, v })) });
    const map = await this.refreshMap(win);
    this.syncNow(win).catch(error => log(`after a link: ${error}`));
    return map;
  },

  async currentMap(win) {
    const { status, macs, links, mine } = await this.mapState(win);
    if (!status.paired) throw new Error("Turn on sync first.");
    return buildMap(macs, links, status.mac, mine);
  },

  /** Settings → Sync: what each of this Mac's containers syncs with, in words. */
  async mapSummary(win = mainWindow()) {
    const { status, macs, links, mine, details } = await this.mapState(win);
    if (!status.paired || !mine) return { paired: !!status.paired, macs: 0, items: [], computers: [] };
    const map = buildMap(macs, links, status.mac, mine);
    const me = map.macs.find(mac => mac.me);
    // Every Mac, with what it syncs, its version and when it last changed something.
    const computers = map.macs.map(mac => ({ name: mac.name, me: mac.me, kinds: mac.kinds, version: mac.version, phone: mac.phone,
      containers: mac.containers.map(node => node.name), connected: details[mac.id]?.connected, last: details[mac.id]?.last ?? null }));
    return { paired: true, macs: map.macs.length - 1, computers, items: me.containers.map(node => ({
      name: node.name, type: node.type, text: linksText(map, node.id) })) };
  },

  /** Links two containers on different Macs. */
  async connect(win = mainWindow(), a, b) {
    return this.editLinks(win, planConnect(await this.currentMap(win), a, b));
  },

  /** Unlinks them. */
  async disconnect(win = mainWindow(), edgeId) {
    return this.editLinks(win, planDisconnect(await this.currentMap(win), edgeId));
  },

  /** Takes a Mac you no longer use off the map, with its links. Not this one. */
  async forgetMac(win = mainWindow(), id) {
    const map = await this.currentMap(win);
    if (!id || id === map.me) throw new Error("This Mac stays on its own map.");
    await call("sync.publish", { kind: "macs", items: [], scope: [id] });
    const remove = map.edges.filter(edge => map.nodes.get(edge.a)?.mac === id || map.nodes.get(edge.b)?.mac === id).map(edge => edge.id);
    return this.editLinks(win, { put: [], remove });
  },

  /** Turn Off Sync on this Mac: it stops sending and taking in, its logs
   * leave Lima's server, and the code leaves this Mac. Your tabs, folders,
   * notes and recipes here stay as they are; your other Macs keep theirs and
   * keep syncing with each other. Turning it on again (a new code, or the
   * code another Mac shows) starts afresh. */
  async turnOff() {
    stopping = true;
    publishFirst = 0;
    try {
      lazy.clearTimeout(publishTimer);
      lazy.clearTimeout(remoteTimer);
      try {
        const { LimaNotebookSync } = ChromeUtils.importESModule("resource://lima/LimaNotebookSync.sys.mjs");
        await LimaNotebookSync.disable({});
      } catch (error) { log(`notebook: ${error.message ?? error}`); }
      if (running) await running.catch(() => {});
      await Promise.allSettled([...publishing]);
      // The runtime also waits for a publish on its way, and drops what comes back late.
      const status = await call("sync.unpair");
      for (const name of [CONTAINER_SYNC_PREF, ...RETIRED_PREFS]) if (Services.prefs.prefHasUserValue(name)) Services.prefs.clearUserPref(name);
      lazy.LimaSignInSync.adopt(status);
      lastSeen.clear();
      answered = [];
      return status;
    } finally {
      lazy.clearTimeout(publishTimer);
      lazy.clearTimeout(remoteTimer);
      stopping = false;
    }
  },

  /** Sends what changed here, for each kind that's on (or only `kinds`).
   * A kind that hasn't changed here since this Mac last sent it or took in
   * the other Macs' isn't sent (`force` sends it anyway). */
  publish(win = mainWindow(), kinds = RECORD_KINDS, options = {}) {
    if (stopping) return Promise.resolve(0);
    // Never while another Mac's changes are being taken in: what goes is a
    // whole tree, never one half changed.
    const task = serially(() => this.publishNow(win, kinds, options));
    publishing.add(task);
    const done = () => publishing.delete(task);
    task.then(done, done);
    return task;
  },

  async publishNow(win, kinds, { force = false } = {}) {
    const status = await call("sync.status", { quick: true });
    if (!status.paired || !win) return 0;
    let sent = 0;
    for (const kind of kinds) {
      if (!status.kinds?.[kind]) continue;
      // Links change only when you draw them (LimaSync.connect and the rest).
      if (kind === "links") continue;
      if (PRIVATE_KINDS.includes(kind)) {
        try { sent += await lazy.LimaSignInSync.publish(kind); } catch (error) { log(`${kind} wait for the next sync: ${error.name}`); }
        continue;
      }
      try {
        const items = RUNTIME_KINDS.includes(kind) ? [] : await collect[kind](win, status);
        const seen = JSON.stringify(items);
        if (!force && !RUNTIME_KINDS.includes(kind) && lastSeen.get(kind) === seen) continue;
        const scope = scopeOf(kind, win, status);
        sent += (await call("sync.publish", { kind, items, ...(scope ? { scope } : {}) })).sent ?? 0;
        lastSeen.set(kind, seen);
      } catch (error) {
        log(`${kind}: ${error.message ?? error}`);
      }
    }
    return sent;
  },

  /** Takes in what the other Macs changed, then sends what changed here. */
  syncNow(win = mainWindow()) {
    // A push that comes while one runs isn't lost: one more runs after it.
    if (running) { syncAgain = true; return running; }
    running = (async () => {
      try {
        let result;
        do {
          syncAgain = false;
          result = await this.syncOnce(win);
        } while (syncAgain && !stopping && result.paired);
        return result;
      } finally {
        running = null;
      }
    })();
    return running;
  },

  async syncOnce(win) {
    const status = await call("sync.status", { quick: true });
    if (!status.paired || !win) return { paired: !!status.paired, applied: 0, sent: 0 };
    lastPull = Date.now();
    let applied = 0;
    // Pull, apply and acknowledge as one step: nothing this Mac sends lands
    // between reading the other Macs' records and keeping them.
    await serially(async () => {
      const pulled = await call("sync.pull", await lazy.LimaSignInSync.ask(status));
      const { changes, token } = pulled;
      const byKind = new Map();
      for (const change of changes) {
        if (!status.kinds?.[change.k] || RUNTIME_KINDS.includes(change.k) || PRIVATE_KINDS.includes(change.k)) continue;
        if (!byKind.has(change.k)) byKind.set(change.k, []);
        byKind.get(change.k).push(change);
      }
      applying = true;
      try {
        // The map first, with what just came, so containers know their channels.
        try { await this.refreshMap(win, changes.filter(change => change.k === "macs" || change.k === "links")); } catch (error) { log(`map: ${error.message ?? error}`); }
        // The main Space never syncs: tabs go only container to container.
        for (const kind of ["containerTabs"]) {
          const list = byKind.get(kind) ?? [];
          if (!list.length) continue;
          try {
            // Changes made here and not sent yet still go; otherwise what
            // this Mac holds after applying is what it took in, not news.
            const before = JSON.stringify(await collect[kind](win, status));
            const unsent = lastSeen.get(kind) !== before;
            await apply[kind](win, list);
            applied += list.length;
            if (!unsent) remember(kind, await collect[kind](win, status));
          } catch (error) { log(`apply ${kind}: ${error.message ?? error}`); }
        }
        // After the map, so a container unlinked just now takes nothing in.
        try { applied += await lazy.LimaSignInSync.apply(pulled); } catch (error) { log(`shared sign-ins: ${error.name}`); }
      } finally {
        applying = false;
        appliedAt = Date.now();
      }
      await call("sync.ack", { token });
    });
    const sent = await this.publish(win);
    return { paired: true, applied, sent };
  },
};
