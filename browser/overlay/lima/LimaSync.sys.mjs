/* Sync between your Macs, for everything but the Notebook (which has its
 * own path, LimaNotebookSync): the sidebar's pinned tabs and folders, the
 * Shelf, folder rules, Lima settings, learned habits, the container setup,
 * the Cookbook (whose recipes, like learned habits, the runtime gathers and
 * applies itself), and the containers you link in the Sync window.
 *
 * Same pairing, transport and sealing as Notebook sync (one code, Lima's
 * sealed relay, a key only your Macs know; never the Keychain). The runtime keeps
 * the records and settles conflicts per record (RecordSync.swift); this
 * module reads what this Mac has (through LimaZenAdapter and Zen's own
 * folder and Essentials calls) and applies what the other Macs changed.
 *
 * Structure is kept. The sidebar (the one Lima shows) and each linked
 * container travel as a tree: every folder and tab, depth first, in order,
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
 * What never syncs: Zen's other Spaces (Lima shows one sidebar and hides
 * them), the folders Lima 5's AI workspaces became (lima.migration.
 * workspaceFolderMap), the Notebook's own sidebar folder, live folders
 * (they fill themselves), containers you haven't linked, the vault, private
 * windows.
 *
 * Containers link only container to container, on two Macs (the Sync
 * window, ui/sync-map.sys.mjs). A linked container may also share its
 * sign-ins (cookies, its own opt-in, off by default, never the vault or
 * private windows): a change goes half a second later, and Lima's relay
 * tells your other Macs at once (sync.remote).
 *
 * When: each time the push connection to the relay opens (startup, and
 * after any break), when a Lima window comes to the front (at most every two
 * minutes), a quarter of a second after you change the sidebar, a rule, a
 * container or a synced setting, and when the relay says another Mac changed
 * something. No polling timers; nothing runs while Lima is closed. Turn Off
 * Sync (turnOff) ends it on this Mac. */
import { CONTAINER_SYNC_PREF, containerChannel, containerRecords, containersForChannel, containerTabRecords, cookieRecords, folderID,
  isFolderItem, isSyncablePref, syncableURL, normalizeContainerChoice, parseCookieID, parseFolderID, pathKey, planList, planTree, prefRecord, RECORD_KINDS,
  RUNTIME_KINDS, segment, segmentLabel, SIDEBAR_ID, SYNC_PREFS, tabItems, tabKey, treeItems } from "resource://lima/ui/sync-kinds.sys.mjs";
import { buildMap, containerPlan, linkRecord, linksText, macRecord, planConnect, planDisconnect } from "resource://lima/ui/sync-map.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ContextualIdentityService: "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaBackground: "resource://lima/LimaBackground.sys.mjs",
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
const RULES_PREF = "lima.folders.rules";
const CONTAINERS_PREF = "lima.containers";
/** Which folders Lima 5's AI workspaces became ({ workspace: { folder } }). */
const WORKSPACE_FOLDERS_PREF = "lima.migration.workspaceFolderMap";
/** Prefs Lima 6.5 kept for Space links and links to a main Space; gone. */
const RETIRED_PREFS = ["lima.sync.spaceKeys", "lima.sync.spaceAliases", "lima.sync.mainLinked"];
const PULL_EVERY_MS = 2 * 60_000;
/** A change goes this long after the last one (a drag fires several events)… */
const PUBLISH_AFTER_MS = 250;
/** …and never later than this after the first, however busy you are. */
const PUBLISH_WITHIN_MS = 1000;
const COOKIES_AFTER_MS = 500;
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

/** Folders that stay out of the sidebar's tree: containers (they sync only
 * when linked), what Lima 5's AI workspaces became, the Notebook's folder,
 * live folders. */
function sidebarSkip() {
  const containers = jsonPref(CONTAINERS_PREF, {});
  const workspaces = new Set(Object.values(jsonPref(WORKSPACE_FOLDERS_PREF, {})).map(entry => entry?.folder).filter(Boolean));
  return folder => Object.hasOwn(containers, folder.id) || folder.hasAttribute("lima-container") || workspaces.has(folder.id)
    || folder.hasAttribute("lima-notebook") || !!folder.isLiveFolder || folder.hasAttribute("lima-workspace");
}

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
      rows.push({ url: syncedURL(node), title: syncedTitle(node), path, container: containerName(node), node });
    }
  }
  return rows;
}

/** The sidebar Lima shows: the active Space's pinned area. */
function sidebarRoot(win) {
  const space = lazy.LimaZen.activeSpace(win);
  const spaceId = lazy.LimaZen.activeSpaceId(win);
  if (!space?.pinnedTabsContainer || !spaceId) return null;
  return { win, spaceId, home: space.pinnedTabsContainer, parentId: null, folder: null, userContextId: null, container: false,
    rows: () => walk(space.pinnedTabsContainer, [], sidebarSkip(), [], spaceId) };
}

function containerRoot(win, container) {
  const folder = container.folder;
  const spaceId = folder.closest?.("zen-workspace")?.id ?? lazy.LimaZen.activeSpaceId(win);
  // Inside a container every tab is the container's: its name stays out of the
  // keys, so Bank here and Money there name a tab alike.
  return { win, spaceId, home: folder.groupContainer ?? folder, parentId: folder.id, folder, userContextId: container.id, container: true,
    rows: () => walk(folder.groupContainer ?? folder, []).map(row => row.folder ? row : { ...row, container: "" }) };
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
const plainTree = rows => treeItems(rows);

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
    // the container's tree and stays open. In the sidebar it's unpinned and
    // stays open. Either way it's no longer in the tree, so it isn't sent back.
    if (root.container && neverOpened(win, tab)) win.gBrowser.removeTab(tab, { animate: false });
    else win.gBrowser.unpinTab(tab);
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
    return { name: container.name, color };
  });
  return { name: status?.macName || "This Mac", containers };
}

// MARK: What this Mac has

const collect = {
  sidebar(win) {
    const root = sidebarRoot(win);
    return root ? [{ i: SIDEBAR_ID, v: { items: plainTree(root.rows()) }, l: true }] : [];
  },
  essentials(win) {
    const vault = vaultId();
    const tabs = [...lazy.LimaZen.allTabs(win)].filter(tab => !tab.closing && tab.hasAttribute("zen-essential") && !(vault && tab.userContextId === vault));
    return [{ i: "essentials", v: { items: tabItems(tabs.map(tab => ({ url: syncedURL(tab), title: syncedTitle(tab), container: containerName(tab) }))) }, l: true }];
  },
  folderRules(win) {
    const rules = new Map(jsonPref(RULES_PREF, []));
    const root = sidebarRoot(win);
    if (!root || !rules.size) return [];
    const out = [];
    for (const row of root.rows()) {
      if (row.folder && rules.has(row.node.id)) out.push({ i: folderID(SIDEBAR_ID, row.path), v: rules.get(row.node.id) });
    }
    return out;
  },
  settings() {
    const out = [];
    for (const name of SYNC_PREFS) {
      if (!isSyncablePref(name) || !Services.prefs.prefHasUserValue(name)) continue;
      const type = { [Services.prefs.PREF_BOOL]: "bool", [Services.prefs.PREF_INT]: "int", [Services.prefs.PREF_STRING]: "string" }[Services.prefs.getPrefType(name)];
      const value = type === "bool" ? Services.prefs.getBoolPref(name) : type === "int" ? Services.prefs.getIntPref(name) : Services.prefs.getStringPref(name);
      const record = prefRecord(type, value);
      if (record) out.push({ i: name, v: record });
    }
    return out;
  },
  containers(win) {
    return containerRecords(LimaSync.containerSetup.export(win));
  },
  containerTabs(win) {
    return containerTabRecords(linkedContainers(win));
  },
  /** This Mac on the Sync Map: its name and containers. Never tabs. */
  macs(win, status) {
    return status?.mac ? [macRecord(status.mac, layout(win, status))] : [];
  },
  cookies(win) {
    const { exportCookies } = ChromeUtils.importESModule("resource://lima/LimaVault.sys.mjs");
    const seen = new Set(), out = [];
    for (const container of containersHere(win)) {
      const channel = containerChannel(container.name, container.choice);
      if (!container.choice.cookies || !channel) continue;
      for (const record of cookieRecords(channel, exportCookies(container.id))) {
        if (seen.has(record.i)) continue;
        seen.add(record.i);
        out.push(record);
      }
    }
    return out;
  },
};

/** Which ids a kind's tombstones may touch: only this Mac's own map record,
 * and only the channels this Mac links now, so unlinking here deletes
 * nothing elsewhere. */
function scopeOf(kind, win, status) {
  if (kind === "macs") return status?.mac ? [status.mac] : [];
  if (kind === "sidebar") return [SIDEBAR_ID];
  if (kind === "folderRules") return [`${SIDEBAR_ID}\u0001`];
  if (kind !== "containerTabs" && kind !== "cookies") return undefined;
  const channels = new Set();
  for (const container of containersHere(win)) {
    const channel = containerChannel(container.name, container.choice);
    if (channel && (kind === "containerTabs" || container.choice.cookies)) channels.add(channel);
  }
  // Container tabs: the channel id exactly; cookies: the channel and its separator.
  return [...channels].map(channel => kind === "cookies" ? `${channel}\u0001` : channel);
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
  async sidebar(win, changes) {
    const synced = changes.find(change => change.i === SIDEBAR_ID)?.v;
    const root = sidebarRoot(win);
    if (synced && root) await applyTree(root, synced);
  },
  essentials(win, changes) {
    const synced = changes.find(change => change.i === "essentials")?.v;
    if (!synced) return;
    const local = collect.essentials(win)[0].v.items;
    const { add, remove } = planList(local, synced);
    const tabs = [...lazy.LimaZen.allTabs(win)].filter(tab => !tab.closing && tab.hasAttribute("zen-essential"));
    for (const item of add) {
      const tab = openUnloaded(win, item);
      win.gZenPinnedTabManager.addToEssentials(tab);
      pinTo(win, tab, item);
    }
    for (const key of remove) {
      const tab = tabs.find(candidate => tabKey(syncedURL(candidate), containerName(candidate)) === key);
      // It stops being an Essential; the tab itself stays open.
      if (tab) win.gZenPinnedTabManager.removeEssentials(tab);
    }
  },
  folderRules(win, changes) {
    const rules = new Map(jsonPref(RULES_PREF, []));
    const root = sidebarRoot(win);
    if (!root) return;
    const byPath = new Map(root.rows().filter(row => row.folder).map(row => [pathKey(row.path), row.node]));
    for (const change of changes) {
      const { space, path } = parseFolderID(change.i);
      if (space !== SIDEBAR_ID) continue;
      const folder = byPath.get(pathKey(path));
      if (!folder) continue;
      if (change.v) rules.set(folder.id, change.v); else rules.delete(folder.id);
    }
    Services.prefs.setStringPref(RULES_PREF, JSON.stringify([...rules]));
  },
  settings(_win, changes) {
    for (const change of changes) {
      if (!isSyncablePref(change.i)) continue;
      if (!change.v) { Services.prefs.clearUserPref(change.i); continue; }
      const record = prefRecord(change.v.type, change.v.value);
      if (!record) continue;
      const current = Services.prefs.getPrefType(change.i);
      // A setting this Lima has with another type isn't the same setting.
      const expected = { bool: Services.prefs.PREF_BOOL, int: Services.prefs.PREF_INT, string: Services.prefs.PREF_STRING }[record.type];
      if (current !== Services.prefs.PREF_INVALID && current !== expected) continue;
      if (record.type === "bool") Services.prefs.setBoolPref(change.i, record.value);
      else if (record.type === "int") Services.prefs.setIntPref(change.i, record.value);
      else Services.prefs.setStringPref(change.i, record.value);
    }
  },
  containers(win, changes) {
    LimaSync.containerSetup.import(win, changes.filter(change => change.v).map(change => change.v));
  },
  /** A linked container's tree from another Mac: this Mac's container on
   * that channel takes it in, folders and order included. */
  async containerTabs(win, changes) {
    const here = containersHere(win);
    for (const change of changes) {
      if (!change.v) continue;
      for (const target of containersForChannel(here, change.i)) await applyTree(containerRoot(win, target), change.v);
    }
  },
  /** Sign-ins from another Mac, into the container here that shares them
   * on that channel. Never the vault (it never links), never private windows. */
  cookies(win, changes) {
    const { importCookies } = ChromeUtils.importESModule("resource://lima/LimaVault.sys.mjs");
    const shared = containersHere(win).filter(container => container.choice.cookies);
    for (const change of changes) {
      const { channel, host, path, name, partition } = parseCookieID(change.i);
      for (const target of containersForChannel(shared, channel)) {
        if (change.v) {
          importCookies(target.id, [{ ...change.v, expiry: change.v.session ? 0 : change.v.expiry,
            originAttributes: partition ? { partitionKey: partition } : {} }]);
        } else {
          try { Services.cookies.remove(host, name, path, { userContextId: target.id, ...(partition ? { partitionKey: partition } : {}) }); } catch {}
        }
      }
    }
  },
};

/** A tab you never looked at on this Mac (still unloaded). */
function neverOpened(win, tab) {
  // A tab restored unloaded after a restart may be one you opened before, so
  // it isn't counted: it leaves the container and stays open instead.
  return openedBySync.has(tab) && tab !== win.gBrowser.selectedTab && (tab.hasAttribute("pending") || !tab.linkedPanel);
}

// MARK: Container setup: S10's export and import when they're there, else this

/** S10's container rules module, when it's there. */
function containerRules() {
  try {
    const { LimaContainerRules } = ChromeUtils.importESModule("resource://lima/LimaContainerRules.sys.mjs");
    return typeof LimaContainerRules?.exportSetup === "function" ? LimaContainerRules : null;
  } catch { return null; }
}

/** The interface sync needs from containers: LimaContainerRules'
 * exportSetup()/importSetup() (names, colours, settings, site rules and app
 * routes, per container), or, without it, names and colours only. Never
 * cookies, site data or sign-ins. */
const defaultContainerSetup = {
  export(win) {
    const rules = containerRules();
    if (rules) {
      // One record per container, carrying its key, settings, site rules and
      // app routes. The vault is never synced.
      const setup = rules.exportSetup();
      return (setup?.containers ?? []).filter(container => !container.vault).map(container => ({
        name: container.name, color: container.color, icon: "",
        setup: { key: container.key, settings: container.settings ?? {},
                 rules: (setup.rules ?? []).filter(rule => rule.container === container.key),
                 apps: (setup.apps ?? []).filter(app => app.container === container.key) },
      }));
    }
    const ids = new Set(Object.values(jsonPref(CONTAINERS_PREF, {})).map(value => Number(value?.id ?? value)).filter(Boolean));
    return lazy.ContextualIdentityService.getPublicIdentities().filter(identity => ids.has(identity.userContextId))
      .map(identity => ({ name: identity.name, color: identity.color, icon: identity.icon }));
  },
  import(win, list) {
    const rules = containerRules();
    if (rules) {
      const containers = list.filter(item => item?.name && !item.setup?.vault)
        .map(item => ({ key: item.setup?.key ?? item.name, name: item.name, color: item.color, vault: false, settings: item.setup?.settings ?? {} }));
      if (!containers.length) return true;
      rules.importSetup(win, { format: "lima-container-setup", version: 1, containers,
        rules: list.flatMap(item => item.setup?.rules ?? []), apps: list.flatMap(item => item.setup?.apps ?? []) });
      return true;
    }
    const LimaContainers = containersModule();
    const have = new Map(this.export(win).map(container => [container.name, container]));
    for (const container of list) {
      if (!container?.name) continue;
      try {
        const found = have.get(container.name);
        if (!found) {
          const made = LimaContainers.create(win, { label: container.name, rename: false });
          if (made && container.color) LimaContainers.recolor(made, container.color);
        }
      } catch (error) { log(`container ${container.name}: ${error}`); }
    }
    return true;
  },
};

// MARK: When

let started = false;
let publishTimer = null;
/** When the first change waiting to go was made (0: none waits). */
let publishFirst = 0;
/** A push came while a sync ran: one more runs right after it. */
let syncAgain = false;
let cookieTimer = null;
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
  containerSetup: defaultContainerSetup,
  collect,

  start(win) {
    if (started) return;
    started = true;
    for (const name of RETIRED_PREFS) if (Services.prefs.prefHasUserValue(name)) Services.prefs.clearUserPref(name);
    // Choices made before links (the same container, another one, the main Space) are off until you link the container.
    const choices = containerChoices(), kept = {};
    for (const [id, choice] of Object.entries(choices)) if (normalizeContainerChoice(choice).mode === "map") kept[id] = choice;
    if (Object.keys(kept).length !== Object.keys(choices).length) Services.prefs.setStringPref(CONTAINER_SYNC_PREF, JSON.stringify(kept));
    // Pulls nobody asked for (startup, a window coming forward) wait for an
    // idle Mac on power (LimaBackground); Sync Now, publishing a change you
    // just made, and a change the relay says another Mac made go at once.
    lazy.LimaBackground.register("record-sync", async signal => { if (!signal.aborted) await this.syncNow(); });
    lazy.LimaBackground.request("record-sync");
    const later = () => this.publishSoon();
    for (const name of [...SYNC_PREFS, RULES_PREF, CONTAINERS_PREF]) Services.prefs.addObserver(name, later);
    // A container you link takes in what your other Macs have first.
    Services.prefs.addObserver(CONTAINER_SYNC_PREF, () => this.containersChanged().catch(error => log(`containers: ${error}`)));
    Services.obs.addObserver(subject => this.watch(subject), "browser-delayed-startup-finished");
    Services.obs.addObserver(subject => this.cookieChanged(subject), "cookie-changed");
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
  },

  watch(win) {
    if (!win?.gBrowser || lazy.PrivateBrowsingUtils.isWindowPrivate(win) || win.limaSyncWatched) return;
    win.limaSyncWatched = true;
    const later = () => this.publishSoon();
    for (const type of ["TabPinned", "TabUnpinned", "TabMove", "TabGroupCreate", "TabGroupRemoved", "TabGrouped", "TabUngrouped", "TabGroupMoved",
      "TabGroupCollapse", "TabGroupExpand", "TabGroupUpdate", "TabClose"]) {
      win.gBrowser.tabContainer.addEventListener(type, later);
    }
    win.addEventListener("ZenEssentialsChanged", later);
    // A pinned tab that was a blank page until now gets an address that syncs;
    // a renamed tab its name. (Browsing inside a pinned tab doesn't change
    // what it syncs by, so this sends nothing then.)
    win.gBrowser.addTabsProgressListener({
      onLocationChange(browser, progress) {
        if (!progress?.isTopLevel) return;
        const tab = win.gBrowser.getTabForBrowser(browser);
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

  /** A cookie changed: if its container shares sign-ins, send soon. Never
   * private windows (their cookies carry privateBrowsingId). */
  cookieChanged(subject) {
    if (applying || stopping || Date.now() - appliedAt < 1000) return;
    let attrs = null;
    try { attrs = subject?.QueryInterface?.(Ci.nsICookieNotification)?.cookie?.originAttributes ?? null; } catch {}
    if (!attrs?.userContextId || attrs.privateBrowsingId) return;
    const choice = normalizeContainerChoice(containerChoices()[attrs.userContextId]);
    if (!choice.cookies || attrs.userContextId === vaultId()) return;
    lazy.clearTimeout(cookieTimer);
    cookieTimer = lazy.setTimeout(() => { this.publish(mainWindow(), ["cookies"]).catch(error => log(`cookies: ${error}`)); }, COOKIES_AFTER_MS);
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
        for (const kind of ["containerTabs", "cookies"]) {
          if (!status.kinds?.[kind]) continue;
          const { records } = await call("sync.records", { kind });
          if (records?.length) await apply[kind](win, records);
        }
      } finally {
        applying = false;
        appliedAt = Date.now();
      }
    });
    // Send what this Mac adds to the channel (the runtime sends only what differs).
    lastSeen.delete("containerTabs");
    lastSeen.delete("cookies");
    await this.publish(win, ["containerTabs", "cookies"]);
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
    if (!status.paired || !win) return { status, macs: [], links: [], mine: null };
    const [{ records: macs }, { records: links }] = await Promise.all([call("sync.records", { kind: "macs" }), call("sync.records", { kind: "links" })]);
    return { status, macs, links, mine: macRecord(status.mac, layout(win, status)).v };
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
    for (const container of containersHere(win)) if (choices[container.name]) next[container.id] = choices[container.name];
    if (JSON.stringify(next) !== JSON.stringify(containerChoices())) Services.prefs.setStringPref(CONTAINER_SYNC_PREF, JSON.stringify(next));
    return map;
  },

  async editLinks(win, plan) {
    if (!plan.put.length && !plan.remove.length) return this.refreshMap(win);
    const { records } = await call("sync.records", { kind: "links" });
    // Only links between two containers; ones older Lima drew to Spaces go.
    const containerLink = value => [value?.a, value?.b].every(id => String(id ?? "").split("\u0001")[1] === "container") && value.on !== false;
    const byId = new Map((records ?? []).filter(record => containerLink(record.v)).map(record => [record.i, record.v]));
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
    const { status, macs, links, mine } = await this.mapState(win);
    if (!status.paired || !mine) return { paired: !!status.paired, macs: 0, items: [] };
    const map = buildMap(macs, links, status.mac, mine);
    const me = map.macs.find(mac => mac.me);
    return { paired: true, macs: map.macs.length - 1, items: me.containers.map(node => ({
      name: node.name, type: node.type, text: linksText(map, node.id) })) };
  },

  /** Links two containers on different Macs. */
  async connect(win = mainWindow(), a, b, { cookies = false } = {}) {
    return this.editLinks(win, planConnect(await this.currentMap(win), a, b, { cookies }));
  },

  /** Unlinks them. */
  async disconnect(win = mainWindow(), edgeId) {
    return this.editLinks(win, planDisconnect(await this.currentMap(win), edgeId));
  },

  /** Whether two linked containers share sign-ins (the Sign-ins kind must be on). */
  async setSignIns(win = mainWindow(), edgeId, on) {
    const map = await this.currentMap(win);
    const edge = map.edges.find(item => item.id === edgeId);
    if (!edge) throw new Error("Those containers aren't linked any more.");
    return this.editLinks(win, { put: [linkRecord(edge.a, edge.b, { cookies: !!on })], remove: [] });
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
      lazy.clearTimeout(cookieTimer);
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
      lastSeen.clear();
      answered = [];
      return status;
    } finally {
      lazy.clearTimeout(publishTimer);
      lazy.clearTimeout(cookieTimer);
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
    // whole sidebar, never one half changed.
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
    let applied = 0, learned = 0;
    // Pull, apply and acknowledge as one step: nothing this Mac sends lands
    // between reading the other Macs' records and keeping them.
    await serially(async () => {
      const { changes, token } = await call("sync.pull");
      const byKind = new Map();
      for (const change of changes) {
        if (!status.kinds?.[change.k] || RUNTIME_KINDS.includes(change.k)) continue;
        if (!byKind.has(change.k)) byKind.set(change.k, []);
        byKind.get(change.k).push(change);
      }
      applying = true;
      try {
        // The map first, with what just came, so containers know their channels.
        try { await this.refreshMap(win, changes.filter(change => change.k === "macs" || change.k === "links")); } catch (error) { log(`map: ${error.message ?? error}`); }
        // The container setup before the trees that use it; the sidebar before its folders' rules.
        for (const kind of ["containers", "sidebar", "essentials", "folderRules", "settings", "containerTabs", "cookies"]) {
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
      } finally {
        applying = false;
        appliedAt = Date.now();
      }
      ({ learned } = await call("sync.ack", { token }));
    });
    const sent = await this.publish(win);
    return { paired: true, applied, learned, sent };
  },
};
