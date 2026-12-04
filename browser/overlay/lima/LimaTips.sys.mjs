/* Tips taught once, in place, when they're useful (the Lima 6 brief):
 *
 *   broom         after 15 temporary tabs in a window: the broom tidies them
 *   saveNotebook  after the first copy from a web page: ⌥⌘S keeps it
 *   downloadRules after the fifth download in one session, with no rule yet:
 *                 download rules can file them
 *
 * Each shows one toast, once, and never returns once shown or dismissed.
 * Private windows never show tips. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
});

export const BROOM_AFTER = 15;
export const TIP_PREFS = { broom: "lima.tips.broom", saveNotebook: "lima.tips.saveNotebook", downloadRules: "lima.tips.downloadRules" };
export const DOWNLOADS_BEFORE_TIP = 5;
let downloadsThisSession = 0;
// Pages report a copy only while this is set (LimaPageChild).
const COPY_PENDING = "lima.tips.copyPending";
const TIP_MS = 10000;

const shown = id => Services.prefs.getBoolPref(TIP_PREFS[id], false);

function syncCopyPending() {
  Services.ppmm.sharedData.set(COPY_PENDING, !shown("saveNotebook"));
  Services.ppmm.sharedData.flush();
}

function markShown(id) {
  Services.prefs.setBoolPref(TIP_PREFS[id], true);
  if (id === "saveNotebook") syncCopyPending();
}

const eligible = win => win && !win.closed && !lazy.PrivateBrowsingUtils.isWindowPrivate(win) &&
  !win.document.documentElement.hasAttribute("lima-mini") && Services.prefs.getBoolPref("lima.welcome.finished", false);

/** Tabs the sidebar treats as temporary: not Essentials, pinned or in a folder. */
export function temporaryTabCount(win) {
  return [...win.gBrowser.tabs].filter(tab => !tab.closing && !tab.pinned && !tab.hasAttribute("zen-essential") &&
    !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab") && !tab.group?.isZenFolder).length;
}

export const LimaTips = {
  install(win) {
    syncCopyPending();
    if (shown("broom") || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    let timer = 0;
    const check = () => {
      timer = 0;
      if (shown("broom") || !eligible(win) || temporaryTabCount(win) < BROOM_AFTER) return;
      markShown("broom");
      win.gBrowser.tabContainer.removeEventListener("TabOpen", onOpen);
      lazy.showToast(win, { title: "Lots of tabs?", detail: "The broom closes duplicates and groups the rest. Undo puts them back.",
        duration: TIP_MS, actions: [["Clean Up", () => win.limaCleanUpTabs?.()]] });
    };
    const onOpen = () => { if (!timer) timer = win.setTimeout(check, 600); };
    win.gBrowser.tabContainer.addEventListener("TabOpen", onOpen);
    win.addEventListener("unload", () => win.gBrowser?.tabContainer?.removeEventListener("TabOpen", onOpen), { once: true });
  },

  /** From LimaDownloadRules: a download finished and no rule moved it. */
  downloaded() {
    if (shown("downloadRules") || ++downloadsThisSession < DOWNLOADS_BEFORE_TIP) return;
    const win = Services.wm.getMostRecentWindow("navigator:browser");
    if (!eligible(win)) return;
    markShown("downloadRules");
    lazy.showToast(win, { title: "Downloads piling up?", detail: "Download rules can move PDFs, images or files from a site into folders you pick.",
      duration: TIP_MS, actions: [["Set Up", () => ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs").LimaTabs
        .openOrFocus(win, "about:lima?view=integrations&section=integrations")]] });
  },

  /** From LimaPageParent: you copied something on a web page. */
  copied(browser) {
    const win = browser?.ownerDocument?.defaultView;
    if (shown("saveNotebook") || !eligible(win)) return;
    markShown("saveNotebook");
    lazy.showToast(win, { title: "Keep what you find", detail: "⌥⌘S saves this page, or what you selected, to your Notebook.",
      duration: TIP_MS, actions: [["Save to Notebook", () => win.document.getElementById("cmd_limaSaveToNotebook")?.doCommand()]] });
  },
};
