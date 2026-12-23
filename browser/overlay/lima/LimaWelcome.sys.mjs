import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";
import { tabURL } from "resource://lima/LimaTabs.sys.mjs";
import { isBlockedURL } from "resource://lima/LimaBlockedSites.sys.mjs";

const INTRO = "about:lima?view=welcome";
const CREATED = "lima.welcome.created";
const FINISHED = "lima.welcome.finished";
// Set while the walkthrough keeps the sidebar tucked away to the left.
const TUCKED = "lima.welcome.sidebarTucked";
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaTour: "resource://lima/LimaTour.sys.mjs",
  LimaSearchPanel: "resource://lima/LimaSearchPanel.sys.mjs",
  ShellService: "moz-src:///browser/components/shell/ShellService.sys.mjs",
});
// Long enough for the sidebar to slide back in before the tour points at it.
const TOUR_AFTER_MS = 600;

// Any zen-browser.app page (LimaBlockedSites cancels their loads; restored
// or leftover tabs are cleared here).
const isZenOnboarding = isBlockedURL;

function introTab(win) {
  return win.gBrowser.addTab(INTRO, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true });
}

function basicsFolders(win) {
  const tabs = [...(LimaZen.allTabs(win))];
  return [...new Set([...win.document.querySelectorAll("zen-folder"), ...tabs.map(tab => tab.group)])].filter(folder =>
    folder?.isZenFolder && !folder.hasAttribute("lima-workspace") &&
    (folder.label?.toLowerCase() === "zen basics" ||
      (["lima basics", "welcome to lima"].includes(folder.label?.toLowerCase()) && folder.tabs.some(tab => tabURL(tab) === INTRO))));
}

async function retireBasics(win, keep = null) {
  for (const folder of basicsFolders(win)) {
    for (const tab of [...folder.tabs].filter(tab => tab.group === folder && tab !== keep &&
      (tabURL(tab) === INTRO || isZenOnboarding(tabURL(tab))))) {
      if (tab.selected && keep) win.gBrowser.selectedTab = keep;
      win.gBrowser.removeTab(tab, { animate: false });
    }
    if (!folder.isConnected) continue;
    await folder.unpackTabs();
    if (folder.isConnected && folder.allItems.every(item => item.hasAttribute("zen-empty-tab"))) await folder.delete();
    if (folder.isConnected && !folder.allItems.length) {
      folder.remove();
      win.gBrowser.tabContainer._invalidateCachedTabs();
    }
  }
}

/** First launch: Welcome is the tab in front. Zen opens Lima Search on the
 * empty startup tab (zen.urlbar.open-on-startup); an untouched one closes
 * so Welcome isn't hidden behind it. Zen's own startup focus runs once, so
 * a second look a moment later covers it opening after this. */
function showWelcome(win, tab) {
  const settle = () => {
    if (win.closed || !tab.isConnected || tab.closing) return;
    if (win.gBrowser.selectedTab !== tab) win.gBrowser.selectedTab = tab;
    const panel = lazy.LimaSearchPanel.panelFor(win);
    if (panel?.isOpen && !panel.input.value) panel.close({ restoreFocus: false });
    tab.linkedBrowser.focus();
  };
  settle();
  win.setTimeout(() => { if (win.gBrowser.selectedTab === tab) settle(); }, 1200);
}

/** After the walkthrough, the sidebar slides back in from the left. */
function revealSidebar(win) {
  if (!Services.prefs.getBoolPref(TUCKED, false)) return;
  Services.prefs.clearUserPref(TUCKED);
  const manager = win.gZenCompactModeManager;
  try { if (manager?.preference) manager.preference = false; } catch (error) { console.error(error); }
}

export const LimaWelcome = {
  isDefaultBrowser() {
    return lazy.ShellService.isDefaultBrowser(false, false);
  },

  async makeDefaultBrowser() {
    await lazy.ShellService.setDefaultBrowser(false);
    return this.isDefaultBrowser();
  },

  /** Ends the walkthrough and starts the Welcome Tour on the real window.
   * `makeDefault` and `showToday` are the quiet checkboxes on its last
   * screen, both unticked: Today is opt-in (PRODUCT.md). */
  async finish(win, browser, { makeDefault = false, showToday = false } = {}) {
    if (makeDefault) await this.makeDefaultBrowser().catch(error => console.error(error));
    revealSidebar(win);
    Services.prefs.setBoolPref(FINISHED, true);
    // Ticked: Today from tomorrow morning (it never takes focus).
    if (showToday && !Services.prefs.prefHasUserValue("lima.today.enabled")) {
      Services.prefs.setBoolPref("lima.today.enabled", true);
      const { dayKey } = ChromeUtils.importESModule("resource://lima/ui/today.sys.mjs");
      Services.prefs.setStringPref("lima.today.lastShown", dayKey());
    }
    const target = win.gBrowser.addTab("about:newtab", {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    win.gBrowser.selectedTab = target;
    const source = win.gBrowser.getTabForBrowser(browser);
    await retireBasics(win, source);
    if (source && !source.closing) win.gBrowser.removeTab(source, { animate: false });
    win.setTimeout(() => { if (!win.closed) lazy.LimaTour.start(win); }, TOUR_AFTER_MS);
  },

  async install(win) {
    await win.gZenStartup?.promiseInitialized;
    const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");
    await SessionStore.promiseInitialized;
    if (win.closed || !win.gZenFolders) return;
    const finished = Services.prefs.getBoolPref(FINISHED, false);
    const existing = [...win.gBrowser.tabs].find(tab => tabURL(tab) === INTRO && !tab.closing);
    const firstLaunch = !finished && !Services.prefs.getBoolPref(CREATED, false) && !existing &&
      ![...win.gBrowser.tabs].some(tab => !tab.hasAttribute("zen-empty-tab") &&
        !["", "about:blank", "about:newtab", "about:home", "about:lima"].includes(tabURL(tab)) &&
        !isZenOnboarding(tabURL(tab)));
    Services.prefs.setBoolPref(CREATED, true);
    const walkthrough = finished ? null : existing ?? (firstLaunch ? introTab(win) : null);
    revealSidebar(win);
    await retireBasics(win, walkthrough);
    if (firstLaunch && walkthrough) showWelcome(win, walkthrough);
  },
};
