/* Learned folder suggestions on new tabs. With on-device learning on
 * (Settings → Privacy), a new tab that looks like ones you usually file
 * gets a small chip once its page has loaded: "Move to Development?", with
 * one click to accept. Lima never moves anything by itself: ignoring the
 * chip leaves the tab where it is, and accepting is one Undo away.
 *
 * Asked once per new tab, never for the same site twice in a day, never in
 * private windows, and only when learning is confident (and no Folder Rule
 * already files the tab: rules act on their own). */
import { learnedFilings } from "resource://lima/ui/learning.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  fileableFolders: "resource://lima/LimaBrowsingRewind.sys.mjs",
  LimaLearning: "resource://lima/LimaLearning.sys.mjs",
  LimaSignal: "resource://lima/LimaSignal.sys.mjs",
  placeOf: "resource://lima/LimaSidebarPlaces.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  putAt: "resource://lima/LimaSidebarPlaces.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

/** How sure learning must be before Lima asks. */
export const SUGGEST_CONFIDENCE = 0.75;
/** Only tabs opened this recently are new. */
export const NEW_TAB_MS = 10 * 60_000;
const asked = new Set();

const siteOf = url => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
const dayOf = now => new Date(now).toISOString().slice(0, 10);

/** Whether to ask about this tab: a loose web tab, new, from a site not
 * asked about today. Records the site when it says yes. */
export function shouldAsk({ url, loose, openedAt, now = Date.now(), seen = asked }) {
  if (!loose || !/^https?:/.test(url ?? "") || !openedAt || now - openedAt > NEW_TAB_MS) return false;
  const key = `${dayOf(now)} ${siteOf(url)}`;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

/** The suggestion for one tab from learning's placements, or null. */
export function suggestionFor(tab, placements, folders, { confidence = SUGGEST_CONFIDENCE } = {}) {
  const [filing] = learnedFilings([{ ...tab, temporary: true }], { placements, folders });
  return filing && filing.confidence >= confidence ? filing : null;
}

const loose = tab => !tab.pinned && !tab.hasAttribute("zen-essential") && !tab.hasAttribute("zen-glance-tab") && !tab.group?.isZenFolder
  && !tab.group?.hasAttribute?.("split-view-group");

export const LimaFolderSuggest = {
  install(win) {
    const container = win.gBrowser?.tabContainer;
    if (!container || win.limaFolderSuggest || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    win.limaFolderSuggest = true;
    container.addEventListener("TabOpen", event => { event.target.limaOpenedAt = Date.now(); });
    container.addEventListener("TabAttrModified", event => {
      const tab = event.target;
      if (!event.detail?.changed?.includes?.("busy") || tab.hasAttribute("busy") || !tab.limaOpenedAt || tab.limaSuggestAsked) return;
      if (!lazy.LimaLearning.enabled()) return;
      const url = lazy.tabURL(tab) ?? "";
      if (!shouldAsk({ url, loose: loose(tab), openedAt: tab.limaOpenedAt })) return;
      tab.limaSuggestAsked = true;
      this.offer(win, tab).catch(error => Services.console.logStringMessage(`[lima] folder suggestion: ${error}`));
    });
  },

  /** Asks learning where `tab` would go and, if it's sure, offers the move. */
  async offer(win, tab) {
    const url = lazy.tabURL(tab) ?? "";
    // A tab a Folder Rule filed is no longer loose, so it's never asked about.
    const folders = lazy.fileableFolders(win);
    const plain = { id: tab.id || tab.linkedPanel || url, url, title: tab.label ?? "" };
    const placements = await lazy.LimaLearning.placements(win, [plain], folders);
    if (!tab.isConnected || tab.closing || !loose(tab)) return null;
    const filing = suggestionFor(plain, placements, folders);
    if (!filing) return null;
    const folder = win.document.getElementById(filing.folder);
    if (!folder?.isZenFolder) return null;
    lazy.showToast(win, { title: `Move to ${folder.label}?`, detail: tab.label ?? "", actions: [["Move", () => this.accept(win, tab, folder)]] });
    return filing;
  },

  /** You said yes: the tab moves into the folder, which flashes, with Undo. */
  accept(win, tab, folder) {
    if (!tab.isConnected || tab.closing || !folder.isConnected) return false;
    const before = lazy.placeOf(tab);
    lazy.putAt(win, tab, { ...before, parent: folder.id, pinned: true, before: [], after: [] });
    lazy.LimaLearning.filed(win, [tab], folder);
    lazy.LimaSignal.flash(folder);
    lazy.showToast(win, { title: `Moved to ${folder.label}`, undo: () => { if (tab.isConnected && !tab.closing) lazy.putAt(win, tab, before); } });
    return true;
  },
};
