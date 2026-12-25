/* Your iPhone's tabs, in an "iPhone" container on this Mac.
 *
 * Lima for iPhone is a linked container (ui/phone-tabs.sys.mjs has the
 * rules): its tree arrives as containerTabs records on the phone's channel
 * and LimaSync applies it like any linked container's, both ways; its tabs
 * state says which page is in front, so LimaTabHandoff marks that page,
 * follows it live and takes it over on the first click, as between Macs.
 *
 * This module only makes and removes the container: the first time this Mac
 * hears from a paired phone (with "Live pages in linked containers" on) it
 * makes one in the main window, named as the phone calls itself, with the
 * phone's icon, styled like your other containers, and nothing else in the
 * sidebar moves. Delete it and this Mac stops showing that phone's tabs.
 * When the phone stops showing its tabs (its switch, or Turn Off), the
 * container goes: its tabs close, except one in a call. Private windows and
 * the vault are never involved. */
import { afterContainersChanged, parsePhones, PHONE_ICON, PHONES_PREF, shouldMake, stoppedWords } from "resource://lima/ui/phone-tabs.sys.mjs";
import { CONTAINER_SYNC_PREF, normalizeContainerChoice, phoneChannel } from "resource://lima/ui/sync-kinds.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  callProtection: "resource://lima/LimaCallProtection.sys.mjs",
  CONTAINERS_PREF: "resource://lima/LimaContainers.sys.mjs",
  folderIconURL: "resource://lima/LimaFolderIcons.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaContainers: "resource://lima/LimaContainers.sys.mjs",
  LimaZen: "resource://lima/LimaZenAdapter.sys.mjs",
  parseContainers: "resource://lima-ui/containers.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  removeEmptyFolder: "resource://lima/LimaSidebarPlaces.sys.mjs",
  setFolderIcon: "resource://lima/LimaFolderIcons.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
});

const log = message => Services.console.logStringMessage(`[lima] phone tabs: ${message}`);
const names = new Map();
const making = new Map();
let started = false;
const history = [];

function mainWindow() {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (!win.closed && win.gBrowser && win.gZenFolders && !win.limaMini && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return win;
  }
  return null;
}

const phones = () => parsePhones(Services.prefs.getStringPref(PHONES_PREF, "{}"));
const savePhones = value => Services.prefs.setStringPref(PHONES_PREF, JSON.stringify(value));
function choices() {
  try { return JSON.parse(Services.prefs.getStringPref(CONTAINER_SYNC_PREF, "{}")) ?? {}; } catch { return {}; }
}
const containerIds = () => Object.values(lazy.parseContainers(Services.prefs.getStringPref(lazy.CONTAINERS_PREF, "{}")));

/** This Mac's containers with their links: [{ id, choice }]. */
function containers() {
  const all = choices();
  return containerIds().map(id => ({ id, choice: normalizeContainerChoice(all[id]) }));
}

export const LimaPhoneTabs = {
  start() {
    if (started) return;
    started = true;
    // A phone's container you delete stops its tabs showing here; Undo brings it back.
    Services.prefs.addObserver(lazy.CONTAINERS_PREF, () => {
      const before = phones();
      const next = afterContainersChanged(before, containerIds());
      if (JSON.stringify(next) !== JSON.stringify(before)) {
        savePhones(next);
        history.push({ containersChanged: next, at: Date.now() });
      }
    });
  },

  /** What sync.tabs.others said: the phones in it, each with a container here. */
  heard(list) {
    for (const phone of list) {
      names.set(phone.handle, phone.name);
      if (shouldMake(phone.handle, phones(), containers())) this.ensure(mainWindow(), phone.handle).catch(error => log(`make: ${error}`));
    }
  },

  /** Makes the phone's container unless it has one or you deleted it.
   * True when it has one now. One at a time per phone. */
  ensure(win, handle) {
    if (!win) return Promise.resolve(false);
    if (making.has(handle)) return making.get(handle);
    const task = this.make(win, handle).finally(() => making.delete(handle));
    making.set(handle, task);
    return task;
  },

  async make(win, handle) {
    const channel = phoneChannel(handle);
    if (!channel) return false;
    if (containers().some(container => container.choice.phone === handle)) return true;
    if (!shouldMake(handle, phones(), containers())) return false;
    const status = await lazy.LimaBridge.request("sync.status", { quick: true }).catch(() => null);
    if (!status?.paired || !status.kinds?.containerTabs) return false;
    const name = names.get(handle) ?? "iPhone";
    const folder = lazy.LimaContainers.create(win, { label: name, rename: false });
    const id = lazy.LimaContainers.containerOfFolder(folder);
    if (!id) return false;
    try { lazy.setFolderIcon(win, folder, lazy.folderIconURL(PHONE_ICON)); } catch (error) { log(`icon: ${error}`); }
    savePhones({ ...phones(), [handle]: { id } });
    // Linked: LimaSync takes in the phone's tree on this channel and sends this Mac's.
    Services.prefs.setStringPref(CONTAINER_SYNC_PREF, JSON.stringify({ ...choices(), [id]: { mode: "phone", channel, phone: handle } }));
    history.push({ made: handle, id, name, at: Date.now() });
    return true;
  },

  /** The phone stopped showing its tabs: its container here goes, with its
   * tabs (never one in a call), and comes back when the phone starts again. */
  async stopped(win, handle) {
    const entry = phones()[handle];
    if (!entry || entry.stopped) { if (!entry) savePhones({ ...phones(), [handle]: { stopped: true } }); return; }
    savePhones({ ...phones(), [handle]: entry.off ? entry : { stopped: true } });
    if (!entry.id || !win) return;
    const next = choices();
    delete next[entry.id];
    Services.prefs.setStringPref(CONTAINER_SYNC_PREF, JSON.stringify(next));
    const folder = lazy.LimaContainers.folderFor(win, entry.id);
    const tabs = lazy.LimaZen.allTabs(win).filter(tab => tab.userContextId === entry.id && !tab.closing);
    const closing = tabs.filter(tab => !lazy.callProtection(tab));
    if (closing.includes(win.gBrowser.selectedTab)) {
      const outside = win.gBrowser.visibleTabs.find(tab => !closing.includes(tab) && !tab.hasAttribute("zen-empty-tab") && !tab.closing);
      if (outside) win.gBrowser.selectedTab = outside;
    }
    if (closing.length) win.gBrowser.removeTabs(closing, { animate: false });
    if (folder) {
      await lazy.removeEmptyFolder(win, folder).catch(error => log(`folder: ${error}`));
      if (!folder.isConnected) {
        lazy.LimaContainers.forget(entry.id);
        await lazy.LimaContainers.finalize(entry.id).catch(error => log(`finalize: ${error}`));
      }
    }
    history.push({ stopped: handle, at: Date.now(), closed: closing.length, kept: tabs.length - closing.length });
    lazy.showSidebarNotice(win, stoppedWords(names.get(handle) ?? folder?.label));
  },

  /** For tests. */
  debug() { return { phones: phones(), history: history.slice(-20) }; },
};
