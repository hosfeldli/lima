/* Sync between your Macs, for everything but the Notebook (which has its
 * own path, LimaNotebookSync): folders, Essentials, pinned tabs, folder
 * rules, Lima settings, learned habits, the container setup and the
 * Cookbook (whose recipes, like learned habits, the runtime gathers and
 * applies itself).
 *
 * Same pairing, transport and sealing as Notebook sync (one code, Lima's
 * sealed relay, a key only your Macs know; never the Keychain). The runtime keeps
 * the records and settles conflicts per record (RecordSync.swift); this
 * module reads what this Mac has (through LimaZenAdapter and Zen's own
 * folder and Essentials calls) and applies what the other Macs changed.
 *
 * When: once after startup (when the main thread is idle), when a Lima
 * window comes to the front (at most every two minutes), and a few seconds
 * after you pin, unpin, add an Essential, make or rename a folder, change a
 * rule, a container or a synced setting. No polling timers; nothing runs
 * while Lima is closed. Private windows are never read or changed.
 *
 * Applying is gentle: a tab another Mac pinned or made an Essential opens
 * unloaded here; one it unpinned or removed is unpinned here but stays
 * open; a folder it deleted goes only when it's empty here; a container it
 * deleted stays (its sign-ins and data are this Mac's).
 *
 * Containers stay out of sync until you choose, per container, in Settings →
 * Sync: with the same container on your other Macs, with another one, or
 * with the main Space (containerTabs). A container you share may also share
 * its sign-ins (cookies, its own opt-in, off by default, never the vault or
 * private windows): a change goes a second and a half later, and Lima's
 * relay tells your other Macs at once (sync.remote), so a sign-in follows
 * you within seconds. Everything is sealed on the Mac; the relay can't read
 * it (SyncRelay.swift). */
import { CONTAINER_SYNC_PREF, containerChannel, containerRecords, containersForChannel, containerTabRecords, cookieRecords, folderID,
  folderRecords, isSyncablePref, normalizeContainerChoice, parseCookieID, parseFolderID, planFolders, planList, prefRecord, RECORD_KINDS,
  RUNTIME_KINDS, SYNC_PREFS, tabItems, tabKey } from "resource://lima/ui/sync-kinds.sys.mjs";
import { aliasChange, buildMap, containerPlan, linkRecord, linksText, macRecord, planConnect, planDisconnect, spaceAliases,
  spaceKeys } from "resource://lima/ui/sync-map.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ContextualIdentityService: "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaBackground: "resource://lima/LimaBackground.sys.mjs",
  LimaZen: "resource://lima/LimaZenAdapter.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const log = message => Services.console.logStringMessage(`[lima] sync: ${message}`);
const call = (method, params) => lazy.LimaBridge.request(method, params);
const RULES_PREF = "lima.folders.rules";
const CONTAINERS_PREF = "lima.containers";
const PULL_EVERY_MS = 2 * 60_000;
const PUBLISH_AFTER_MS = 3000;
const COOKIES_AFTER_MS = 1500;
const REMOTE_AFTER_MS = 600;
/** Set once a Mac links a container with the main Space: this Mac's main
 * Space then shares its pinned tabs on the "main" channel too. */
const MAIN_LINKED_PREF = "lima.sync.mainLinked";
/** This Mac's Spaces' keys from the Sync Map ({ name: key | null }); a
 * Space not in it travels under its own name. Never synced. */
const SPACE_KEYS_PREF = "lima.sync.spaceKeys";
/** Linked Spaces on other Macs that still send under their own name ({ "mac␁name": key }). */
const SPACE_ALIASES_PREF = "lima.sync.spaceAliases";
const SPACE_KINDS = ["folders", "pinned", "folderRules"];

function aliasTable() {
  try { return JSON.parse(Services.prefs.getStringPref(SPACE_ALIASES_PREF, "{}")) ?? {}; } catch { return {}; }
}

/** Pulled records with each linked Space's name turned into this Mac's key. */
function withAliases(kind, changes) {
  if (!SPACE_KINDS.includes(kind)) return changes;
  const aliases = aliasTable();
  if (!Object.keys(aliases).length) return changes;
  return changes.map(change => aliasChange(kind, change, aliases));
}

function spaceKeyTable() {
  try { return JSON.parse(Services.prefs.getStringPref(SPACE_KEYS_PREF, "{}")) ?? {}; } catch { return {}; }
}

/** The key a Space's pinned tabs, folders and rules travel under, or null
 * when you cut its links and it stays on this Mac. */
function keyOfSpace(name, table = spaceKeyTable()) {
  if (name == null) return null;
  return Object.hasOwn(table, name) ? table[name] : name;
}

const spaceKeyOf = (win, id) => keyOfSpace(lazy.LimaZen.spaceName(win, id));

function mainWindow() {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (!win.closed && win.gBrowser && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return win;
  }
  return null;
}

const isFolder = node => !!node?.isZenFolder;
const spaceOf = node => node?.getAttribute?.("zen-workspace-id") || node?.closest?.("zen-workspace")?.id || null;

function containerName(tab) {
  const id = tab.userContextId || 0;
  if (!id) return "";
  try { return lazy.ContextualIdentityService.getPublicIdentityFromId(id)?.name ?? ""; } catch { return ""; }
}

function containerId(name) {
  if (!name) return 0;
  try { return lazy.ContextualIdentityService.getPublicIdentities().find(identity => identity.name === name)?.userContextId ?? 0; } catch { return 0; }
}

/** A folder's names from the top: ["Work", "Clients"]. */
function folderPath(folder) {
  const path = [];
  for (let node = folder; isFolder(node) && path.length < 8; node = node.group) path.unshift(String(node.label ?? "").trim());
  return path;
}

function folders(win) {
  return [...(win.gBrowser.tabGroups ?? [])].filter(group => isFolder(group) && group.isConnected);
}

function folderByID(win, id) {
  const { space, path } = parseFolderID(id);
  return folders(win).find(folder => (spaceKeyOf(win, spaceOf(folder)) ?? "") === space
    && folderPath(folder).join("\u0001") === path.join("\u0001")) ?? null;
}

/** The Space here that a key names (its own name, or the map's key). */
function spaceIdByKey(win, key) {
  const table = spaceKeyTable();
  return lazy.LimaZen.spaces(win).find(space => keyOfSpace(space.name, table) === key)?.uuid ?? null;
}

const plainTab = (win, tab) => ({ url: lazy.tabURL(tab) ?? "", title: tab.label ?? "", container: containerName(tab),
  folder: isFolder(tab.group) ? folderID(spaceKeyOf(win, spaceOf(tab.group)) ?? "", folderPath(tab.group)) : null });

// MARK: Containers you share

function containerChoices() {
  try { return JSON.parse(Services.prefs.getStringPref(CONTAINER_SYNC_PREF, "{}")) ?? {}; } catch { return {}; }
}

function vaultId() {
  try { return ChromeUtils.importESModule("resource://lima/LimaVault.sys.mjs").LimaVault.id || 0; } catch { return 0; }
}

/** This Mac's containers, with each one's choice and tabs: [{ id, name, choice, folder, tabs }]. Never the vault. */
function sharedContainers(win) {
  const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
  const choices = containerChoices(), vault = vaultId(), out = [];
  for (const folder of folders(win)) {
    if (!LimaContainers.isContainer(folder)) continue;
    const id = LimaContainers.containerOfFolder(folder);
    if (!id || id === vault) continue;
    const tabs = (folder.tabs ?? []).filter(tab => !tab.closing && !tab.hasAttribute("zen-empty-tab") && syncableTab(tab));
    out.push({ id, name: String(folder.label ?? ""), choice: normalizeContainerChoice(choices[id]), folder,
      tabs: tabs.map(tab => ({ url: lazy.tabURL(tab) ?? "", title: tab.label ?? "" })), tabObjects: tabs });
  }
  return out;
}

const syncableTab = tab => /^https?:/.test(lazy.tabURL(tab) ?? "");

/** The main Space: the first one. */
const mainSpace = win => lazy.LimaZen.spaces(win)[0] ?? null;

function mainSpaceTabs(win) {
  const space = mainSpace(win);
  if (!space) return [];
  return [...lazy.LimaZen.allTabs(win)].filter(tab => !tab.closing && tab.pinned && !tab.hasAttribute("zen-essential")
    && !tab.hasAttribute("zen-empty-tab") && !tab.userContextId && !inContainer(tab)
    && (spaceOf(tab) ?? spaceOf(tab.group) ?? lazy.LimaZen.activeSpaceId(win)) === space.uuid);
}

/** A tab in a container's folder (or any folder inside one). */
function inContainer(tab) {
  if (!isFolder(tab.group)) return false;
  try {
    const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
    return !!LimaContainers.containerOfFolder(tab.group);
  } catch { return false; }
}

// MARK: The Sync Map

/** This Mac's part of the map: its Spaces (in order) and containers. */
function layout(win, status) {
  const containers = sharedContainers(win).map(container => {
    let color = "";
    try { color = lazy.ContextualIdentityService.getPublicIdentityFromId(container.id)?.color ?? ""; } catch {}
    return { name: container.name, color };
  });
  const spaces = lazy.LimaZen.spaces(win).map(space => ({ name: space.name ?? "",
    icon: /^[^:/]{1,8}$/.test(space.icon ?? "") ? space.icon : "" }));
  return { name: status?.macName || "This Mac", spaces, containers };
}

// MARK: What this Mac has

const collect = {
  essentials(win) {
    const tabs = [...lazy.LimaZen.allTabs(win)].filter(tab => !tab.closing && tab.hasAttribute("zen-essential"));
    return [{ i: "essentials", v: { items: tabItems(tabs.map(tab => plainTab(win, tab))) }, l: true }];
  },
  pinned(win) {
    const bySpace = new Map(), table = spaceKeyTable();
    for (const space of lazy.LimaZen.spaces(win)) { const key = keyOfSpace(space.name, table); if (key) bySpace.set(key, []); }
    for (const tab of lazy.LimaZen.allTabs(win)) {
      if (tab.closing || !tab.pinned || tab.hasAttribute("zen-essential") || tab.hasAttribute("zen-empty-tab") || tab.hasAttribute("zen-glance-tab")) continue;
      // A container's tabs stay out of Space-to-Space sync; a container you share travels as containerTabs.
      if (inContainer(tab)) continue;
      // A tab Zen hasn't tagged yet belongs to the Space it sits in.
      const name = keyOfSpace(lazy.LimaZen.spaceName(win, spaceOf(tab) ?? spaceOf(tab.group) ?? lazy.LimaZen.activeSpaceId(win)), table);
      if (!name) continue;
      if (!bySpace.has(name)) bySpace.set(name, []);
      bySpace.get(name).push(plainTab(win, tab));
    }
    return [...bySpace].filter(([name]) => name).map(([name, tabs]) => ({ i: name, v: { items: tabItems(tabs) }, l: true }));
  },
  folders(win) {
    // Container folders travel as the container setup instead.
    let containers = {};
    try { containers = JSON.parse(Services.prefs.getStringPref(CONTAINERS_PREF, "{}")) ?? {}; } catch {}
    return folderRecords(folders(win).filter(folder => !Object.hasOwn(containers, folder.id) && !folder.hasAttribute("lima-container"))
      .map(folder => ({ space: spaceKeyOf(win, spaceOf(folder)), path: folderPath(folder), collapsed: !!folder.collapsed }))
      .filter(folder => folder.space));
  },
  folderRules(win) {
    let rules;
    try { rules = new Map(JSON.parse(Services.prefs.getStringPref(RULES_PREF, "[]"))); } catch { return []; }
    const out = [];
    for (const [id, rule] of rules) {
      const folder = win.document.getElementById(id);
      const key = isFolder(folder) ? spaceKeyOf(win, spaceOf(folder)) : null;
      if (!key) continue;
      out.push({ i: folderID(key, folderPath(folder)), v: rule });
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
    const shared = sharedContainers(win);
    const main = Services.prefs.getBoolPref(MAIN_LINKED_PREF, false) || shared.some(item => item.choice.mode === "main")
      ? mainSpaceTabs(win).map(tab => ({ url: lazy.tabURL(tab) ?? "", title: tab.label ?? "" })) : null;
    return containerTabRecords(shared, main);
  },
  /** This Mac on the Sync Map: its name, Spaces and containers. Never tabs. */
  macs(win, status) {
    return status?.mac ? [macRecord(status.mac, layout(win, status))] : [];
  },
  cookies(win) {
    const { exportCookies } = ChromeUtils.importESModule("resource://lima/LimaVault.sys.mjs");
    const seen = new Set(), out = [];
    for (const container of sharedContainers(win)) {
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

/** Which ids a kind's tombstones may touch: only the channels this Mac
 * shares now, so turning sharing off here deletes nothing elsewhere. */
function scopeOf(kind, win, status) {
  // Only this Mac's own record: the others' are theirs.
  if (kind === "macs") return status?.mac ? [status.mac] : [];
  // Only Spaces that sync now: cutting a Space's links deletes nothing elsewhere.
  if (kind === "pinned" || kind === "folders" || kind === "folderRules") {
    const table = spaceKeyTable();
    const keys = lazy.LimaZen.spaces(win).map(space => keyOfSpace(space.name, table)).filter(Boolean);
    return kind === "pinned" ? keys : keys.map(key => `${key}\u0001`);
  }
  if (kind !== "containerTabs" && kind !== "cookies") return undefined;
  const channels = new Set();
  for (const container of sharedContainers(win)) {
    const channel = containerChannel(container.name, container.choice);
    if (channel && (kind === "containerTabs" || container.choice.cookies)) channels.add(channel);
  }
  if (kind === "containerTabs" && Services.prefs.getBoolPref(MAIN_LINKED_PREF, false)) channels.add("main");
  // Container tabs: the channel id exactly; cookies: the channel and its separator.
  return [...channels].map(channel => kind === "cookies" ? `${channel}\u0001` : channel);
}

// MARK: Applying what other Macs changed

function openUnloaded(win, item, spaceId = null, userContextId = null) {
  const tab = win.gBrowser.addTrustedTab(item.url, { createLazyBrowser: true, lazyTabTitle: item.title || item.url, inBackground: true,
    skipAnimation: true, userContextId: userContextId ?? containerId(item.container) });
  if (spaceId) lazy.LimaZen.moveTabToSpace(win, tab, spaceId);
  return tab;
}

const apply = {
  essentials(win, changes) {
    const synced = changes.find(change => change.i === "essentials")?.v;
    if (!synced) return;
    const local = collect.essentials(win)[0].v.items;
    const { add, remove } = planList(local, synced);
    const tabs = [...lazy.LimaZen.allTabs(win)].filter(tab => !tab.closing && tab.hasAttribute("zen-essential"));
    for (const item of add) {
      const tab = openUnloaded(win, item);
      win.gZenPinnedTabManager.addToEssentials(tab);
    }
    for (const key of remove) {
      const tab = tabs.find(candidate => tabKey(lazy.tabURL(candidate), containerName(candidate)) === key);
      // It stops being an Essential; the tab itself stays open.
      if (tab) win.gZenPinnedTabManager.removeEssentials(tab);
    }
  },
  pinned(win, changes) {
    const local = new Map(collect.pinned(win).map(record => [record.i, record.v.items]));
    for (const change of changes) {
      const spaceId = spaceIdByKey(win, change.i);
      if (!spaceId || !change.v) continue;
      const { add, remove, move } = planList(local.get(change.i) ?? [], change.v);
      const tabs = [...lazy.LimaZen.allTabs(win)].filter(tab => !tab.closing && tab.pinned && !tab.hasAttribute("zen-essential")
        && (spaceOf(tab) ?? spaceOf(tab.group) ?? lazy.LimaZen.activeSpaceId(win)) === spaceId);
      const byKey = new Map(tabs.map(tab => [tabKey(lazy.tabURL(tab), containerName(tab)), tab]));
      for (const item of add) {
        const tab = openUnloaded(win, item, spaceId);
        win.gBrowser.pinTab(tab);
        const folder = item.folder && folderByID(win, item.folder);
        if (folder) folder.addTabs([tab]);
      }
      for (const item of move) {
        const tab = byKey.get(item.key), folder = item.folder && folderByID(win, item.folder);
        if (tab && folder && tab.group !== folder) folder.addTabs([tab]);
      }
      // Unpinned here too; it stays open.
      for (const key of remove) { const tab = byKey.get(key); if (tab) win.gBrowser.unpinTab(tab); }
    }
  },
  async folders(win, changes) {
    const localIDs = collect.folders(win).map(record => record.i);
    const empty = new Set(localIDs.filter(id => {
      const folder = folderByID(win, id);
      return folder && ![...(folder.groupContainer ?? folder).children].some(node => node.localName === "tab" || isFolder(node));
    }));
    const { create, remove } = planFolders(localIDs, changes, empty);
    const { putAt, removeEmptyFolder } = ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs");
    for (const change of create) {
      const spaceId = spaceIdByKey(win, change.v.space);
      if (!spaceId) continue;
      const path = change.v.path;
      const parent = path.length > 1 ? folderByID(win, folderID(change.v.space, path.slice(0, -1))) : null;
      const folder = win.gZenFolders.createFolder([], { label: path.at(-1), workspaceId: spaceId, collapsed: !!change.v.collapsed });
      if (parent) putAt(win, folder, { parent: parent.id, space: spaceId, pinned: true, before: [], after: [] });
    }
    for (const id of remove) await removeEmptyFolder(win, folderByID(win, id));
  },
  folderRules(win, changes) {
    let rules;
    try { rules = new Map(JSON.parse(Services.prefs.getStringPref(RULES_PREF, "[]"))); } catch { rules = new Map(); }
    for (const change of changes) {
      const folder = folderByID(win, change.i);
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
  /** Tabs another Mac's shared container (or main Space) has: opened
   * unloaded in the container (or Space) here that shares that channel. A
   * tab removed there closes here only if you never opened it here. */
  containerTabs(win, changes) {
    const shared = sharedContainers(win);
    for (const change of changes) {
      if (!change.v) continue;
      const targets = containersForChannel(shared, change.i);
      for (const target of targets) {
        const local = tabItems(target.tabs);
        const { add, remove } = planList(local, change.v);
        for (const item of add) {
          const tab = openUnloaded(win, { ...item, container: "" }, lazy.LimaZen.activeSpaceId(win), target.id);
          target.folder.addTabs([tab]);
        }
        for (const key of remove) {
          const tab = target.tabObjects.find(candidate => tabKey(lazy.tabURL(candidate), "") === key);
          if (tab && neverOpened(win, tab)) win.gBrowser.removeTab(tab, { animate: false });
        }
      }
      if (change.i === "main" && !targets.length && Services.prefs.getBoolPref(MAIN_LINKED_PREF, false)) {
        // You linked a container on another Mac with this Mac's main Space (the Sync Map).
        const space = mainSpace(win);
        if (!space) continue;
        const tabs = mainSpaceTabs(win);
        const { add, remove } = planList(tabItems(tabs.map(tab => ({ url: lazy.tabURL(tab) ?? "", title: tab.label ?? "" }))), change.v);
        for (const item of add) win.gBrowser.pinTab(openUnloaded(win, { ...item, container: "" }, space.uuid));
        for (const key of remove) {
          const tab = tabs.find(candidate => tabKey(lazy.tabURL(candidate), "") === key);
          if (tab) win.gBrowser.unpinTab(tab);
        }
      }
    }
  },
  /** Sign-ins from another Mac, into each container here that shares them
   * on that channel. Never the vault (it never shares), never private windows. */
  cookies(win, changes) {
    const { importCookies } = ChromeUtils.importESModule("resource://lima/LimaVault.sys.mjs");
    const shared = sharedContainers(win).filter(container => container.choice.cookies);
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
  return tab !== win.gBrowser.selectedTab && (tab.hasAttribute("pending") || !tab.linkedPanel);
}

// MARK: Container setup: S10's export and import when they're there, else this

/** The interface sync needs from containers: LimaContainerRules'
 * exportSetup()/importSetup() (names, colours, settings, site rules and app
 * routes, per container), or, without it, names and colours only. Never
 * cookies, site data or sign-ins: only names, colours and icons. */
/** S10's container rules module, when it's there. */
function containerRules() {
  try {
    const { LimaContainerRules } = ChromeUtils.importESModule("resource://lima/LimaContainerRules.sys.mjs");
    return typeof LimaContainerRules?.exportSetup === "function" ? LimaContainerRules : null;
  } catch { return null; }
}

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
    const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
    let map = {};
    try { map = JSON.parse(Services.prefs.getStringPref(CONTAINERS_PREF, "{}")); } catch {}
    const ids = new Set(Object.values(map).map(value => Number(value?.id ?? value)).filter(Boolean));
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
    const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
    const have = new Set(this.export(win).map(container => container.name));
    for (const container of list) {
      if (!container?.name || have.has(container.name)) continue;
      try {
        const made = LimaContainers.create(win, { label: container.name, rename: false });
        if (made && container.color) LimaContainers.recolor(made, container.color);
      } catch (error) { log(`container ${container.name}: ${error}`); }
    }
    return true;
  },
};

// MARK: When

let started = false;
let publishTimer = null;
let cookieTimer = null;
let remoteTimer = null;
let lastPull = 0;
let running = null;
let applying = false;
let appliedAt = 0;
let containersQueue = Promise.resolve();
let spaceKeysMoved = false;

export const LimaSync = {
  containerSetup: defaultContainerSetup,
  collect,

  start(win) {
    if (started) return;
    started = true;
    // Pulls nobody asked for (startup, a window coming forward) wait for an
    // idle Mac on power (LimaBackground); Sync Now, publishing a change you
    // just made, and a change the relay says another Mac made go at once.
    lazy.LimaBackground.register("record-sync", async signal => { if (!signal.aborted) await this.syncNow(); });
    lazy.LimaBackground.request("record-sync");
    const later = () => this.publishSoon();
    for (const name of [...SYNC_PREFS, RULES_PREF, CONTAINERS_PREF]) Services.prefs.addObserver(name, later);
    // A container you start sharing takes in what your other Macs have first.
    Services.prefs.addObserver(CONTAINER_SYNC_PREF, () => this.containersChanged().catch(error => log(`containers: ${error}`)));
    Services.obs.addObserver(subject => this.watch(subject), "browser-delayed-startup-finished");
    Services.obs.addObserver(subject => this.cookieChanged(subject), "cookie-changed");
    lazy.LimaBridge.onEvent(({ event, data }) => {
      if (event !== "sync.remote" || data?.what !== "records") return;
      lazy.clearTimeout(remoteTimer);
      remoteTimer = lazy.setTimeout(() => { this.syncNow().catch(error => log(`remote: ${error}`)); }, REMOTE_AFTER_MS);
    });
    this.watch(win);
  },

  watch(win) {
    if (!win?.gBrowser || lazy.PrivateBrowsingUtils.isWindowPrivate(win) || win.limaSyncWatched) return;
    win.limaSyncWatched = true;
    const later = () => this.publishSoon();
    for (const type of ["TabPinned", "TabUnpinned", "TabGroupCreate", "TabGroupRemoved", "TabGrouped", "TabUngrouped", "TabGroupMoved", "TabClose"]) {
      win.gBrowser.tabContainer.addEventListener(type, later);
    }
    win.addEventListener("ZenEssentialsChanged", later);
    // A Space made, renamed or removed: the Sync Map and its keys follow.
    win.addEventListener("ZenWorkspacesUIUpdate", () => {
      if (applying) return;
      const names = lazy.LimaZen.spaces(win).map(space => space.name).join("\u0001");
      if (names === win.limaSyncSpaceNames) return;
      win.limaSyncSpaceNames = names;
      this.refreshMap(win).catch(error => log(`map: ${error}`));
      later();
    });
    win.addEventListener("activate", () => {
      if (Date.now() - lastPull > PULL_EVERY_MS) lazy.LimaBackground.request("record-sync");
    });
  },

  publishSoon() {
    if (applying) return;
    lazy.clearTimeout(publishTimer);
    publishTimer = lazy.setTimeout(() => { this.publish().catch(error => log(`publish: ${error}`)); }, PUBLISH_AFTER_MS);
  },

  /** A cookie changed: if its container shares sign-ins, send soon. Never
   * private windows (their cookies carry privateBrowsingId). */
  cookieChanged(subject) {
    if (applying || Date.now() - appliedAt < 1000) return;
    let attrs = null;
    try { attrs = subject?.QueryInterface?.(Ci.nsICookieNotification)?.cookie?.originAttributes ?? null; } catch {}
    if (!attrs?.userContextId || attrs.privateBrowsingId) return;
    const choice = normalizeContainerChoice(containerChoices()[attrs.userContextId]);
    if (!choice.cookies || attrs.userContextId === vaultId()) return;
    lazy.clearTimeout(cookieTimer);
    cookieTimer = lazy.setTimeout(() => { this.publish(mainWindow(), ["cookies"]).catch(error => log(`cookies: ${error}`)); }, COOKIES_AFTER_MS);
  },

  /** You changed a container's choice: take in what your other Macs
   * already share on its channel, then send. */
  containersChanged(win = mainWindow()) {
    // One at a time, so two quick changes don't open a tab twice.
    containersQueue = containersQueue.then(() => this.takeInShared(win), () => this.takeInShared(win));
    return containersQueue;
  },

  async takeInShared(win) {
    const status = await call("sync.status", { quick: true });
    if (!status.paired || !win) return;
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
    await this.publish(win, ["containerTabs", "cookies"]);
  },

  async status() {
    return call("sync.status");
  },

  /** Settings → Sync: list each container and its choice, set one, or
   * turn "tabs in use on your other Macs" on or off. Never the vault. */
  async containerSettings(win, { action = "list", id = 0, choice = null, on = true } = {}) {
    if (action === "set") {
      const containers = sharedContainers(win);
      if (!containers.some(container => container.id === Number(id))) throw new Error("That container isn't here.");
      const choices = containerChoices();
      const next = normalizeContainerChoice(choice);
      if (next.mode === "off") delete choices[Number(id)]; else choices[Number(id)] = next;
      Services.prefs.setStringPref(CONTAINER_SYNC_PREF, JSON.stringify(choices));
    } else if (action === "liveTabs") {
      Services.prefs.setBoolPref("lima.sync.liveTabs", !!on);
    }
    return {
      containers: sharedContainers(win).map(container => ({ id: container.id, name: container.name, choice: container.choice, tabs: container.tabs.length })),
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

  /** Works out this Mac's Space keys and container channels from the map
   * (plus `incoming` records not stored yet), and takes in what a key that
   * changed now brings. */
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
    const table = spaceKeys(map);
    const keys = JSON.stringify(table), aliases = JSON.stringify(spaceAliases(map, table));
    const keysChanged = keys !== JSON.stringify(spaceKeyTable()) || aliases !== JSON.stringify(aliasTable());
    if (keysChanged) {
      Services.prefs.setStringPref(SPACE_KEYS_PREF, keys);
      Services.prefs.setStringPref(SPACE_ALIASES_PREF, aliases);
    }
    const { choices, mainLinked } = containerPlan(map);
    const current = containerChoices(), next = {};
    for (const container of sharedContainers(win)) {
      const own = current[container.id];
      // A link on the map decides; a choice made without the map stays until you draw one.
      if (choices[container.name]) next[container.id] = choices[container.name];
      else if (own && own.mode !== "map") next[container.id] = own;
    }
    if (JSON.stringify(next) !== JSON.stringify(current)) Services.prefs.setStringPref(CONTAINER_SYNC_PREF, JSON.stringify(next));
    if (mainLinked !== Services.prefs.getBoolPref(MAIN_LINKED_PREF, false)) Services.prefs.setBoolPref(MAIN_LINKED_PREF, mainLinked);
    if (keysChanged && !applying) await this.takeInSpaces(win);
    else if (keysChanged) spaceKeysMoved = true;
    return map;
  },

  /** A Space's key changed: what your other Macs keep under it comes in. */
  async takeInSpaces(win) {
    const status = await call("sync.status", { quick: true });
    applying = true;
    try {
      for (const kind of SPACE_KINDS) {
        if (!status.kinds?.[kind]) continue;
        const { records } = await call("sync.records", { kind });
        if (records?.length) await apply[kind](win, withAliases(kind, records));
      }
    } finally {
      applying = false;
      appliedAt = Date.now();
    }
    this.publishSoon();
  },

  async editLinks(win, plan) {
    if (!plan.put.length && !plan.remove.length) return this.refreshMap(win);
    const { records } = await call("sync.records", { kind: "links" });
    const byId = new Map((records ?? []).map(record => [record.i, record.v]));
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

  /** Settings → Sync: what each of this Mac's Spaces and containers syncs with, in words. */
  async mapSummary(win = mainWindow()) {
    const { status, macs, links, mine } = await this.mapState(win);
    if (!status.paired || !mine) return { paired: !!status.paired, macs: 0, items: [] };
    const map = buildMap(macs, links, status.mac, mine);
    const me = map.macs.find(mac => mac.me);
    return { paired: true, macs: map.macs.length - 1, items: [...me.spaces, ...me.containers].map(node => ({
      name: node.name, type: node.type, main: !!node.main, text: linksText(map, node.id) })) };
  },

  /** Links two Spaces or containers on different Macs. */
  async connect(win = mainWindow(), a, b, { cookies = false } = {}) {
    return this.editLinks(win, planConnect(await this.currentMap(win), a, b, { cookies }));
  },

  /** Unlinks them: a link you drew goes; a same-name link is cut. */
  async disconnect(win = mainWindow(), edgeId) {
    return this.editLinks(win, planDisconnect(await this.currentMap(win), edgeId));
  },

  /** Whether two linked containers share sign-ins (the Sign-ins kind must be on). */
  async setSignIns(win = mainWindow(), edgeId, on) {
    const map = await this.currentMap(win);
    const edge = map.edges.find(item => item.id === edgeId);
    if (!edge || edge.by !== "drawn" || map.nodes.get(edge.a)?.type !== "container" || map.nodes.get(edge.b)?.type !== "container") {
      throw new Error("Only two linked containers share sign-ins.");
    }
    return this.editLinks(win, { put: [linkRecord(edge.a, edge.b, { cookies: !!on })], remove: [] });
  },

  /** Takes a Mac you no longer use off the map, with its links. Not this one. */
  async forgetMac(win = mainWindow(), id) {
    const map = await this.currentMap(win);
    if (!id || id === map.me) throw new Error("This Mac stays on its own map.");
    await call("sync.publish", { kind: "macs", items: [], scope: [id] });
    const remove = map.edges.filter(edge => edge.by === "drawn" && (map.nodes.get(edge.a)?.mac === id || map.nodes.get(edge.b)?.mac === id)).map(edge => edge.id);
    const cuts = [...map.cut].filter(link => link.split("\u0003").some(node => node.startsWith(`${id}\u0001`)));
    return this.editLinks(win, { put: [], remove: [...remove, ...cuts] });
  },

  /** Sends what changed here, for each kind that's on (or only `kinds`). */
  async publish(win = mainWindow(), kinds = RECORD_KINDS) {
    const status = await call("sync.status", { quick: true });
    if (!status.paired || !win) return 0;
    let sent = 0;
    for (const kind of kinds) {
      if (!status.kinds?.[kind]) continue;
      // Links change only when you draw them (LimaSync.connect and the rest).
      if (kind === "links") continue;
      try {
        const items = RUNTIME_KINDS.includes(kind) ? [] : await collect[kind](win, status);
        const scope = scopeOf(kind, win, status);
        sent += (await call("sync.publish", { kind, items, ...(scope ? { scope } : {}) })).sent ?? 0;
      } catch (error) {
        log(`${kind}: ${error.message ?? error}`);
      }
    }
    return sent;
  },

  /** Takes in what the other Macs changed, then sends what changed here. */
  syncNow(win = mainWindow()) {
    running ??= (async () => {
      try {
        const status = await call("sync.status", { quick: true });
        if (!status.paired || !win) return { paired: !!status.paired, applied: 0, sent: 0 };
        lastPull = Date.now();
        const { changes, token } = await call("sync.pull");
        const byKind = new Map();
        for (const change of changes) {
          if (!status.kinds?.[change.k] || RUNTIME_KINDS.includes(change.k)) continue;
          if (!byKind.has(change.k)) byKind.set(change.k, []);
          byKind.get(change.k).push(change);
        }
        applying = true;
        let applied = 0;
        try {
          // The map first, with what just came, so Spaces and containers know their keys.
          try { await this.refreshMap(win, changes.filter(change => change.k === "macs" || change.k === "links")); } catch (error) { log(`map: ${error.message ?? error}`); }
          // Folders first, so pinned tabs and rules find theirs.
          for (const kind of ["folders", "containers", "essentials", "pinned", "folderRules", "settings", "containerTabs", "cookies"]) {
            const list = withAliases(kind, byKind.get(kind) ?? []);
            if (!list.length) continue;
            try { await apply[kind](win, list); applied += list.length; } catch (error) { log(`apply ${kind}: ${error.message ?? error}`); }
          }
        } finally {
          applying = false;
          appliedAt = Date.now();
        }
        const { learned } = await call("sync.ack", { token });
        // A link that came in gave a Space a new key: take in what's under it.
        if (spaceKeysMoved) { spaceKeysMoved = false; await this.takeInSpaces(win); }
        const sent = await this.publish(win);
        return { paired: true, applied, learned, sent };
      } finally {
        running = null;
      }
    })();
    return running;
  },
};
