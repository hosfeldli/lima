import { SETTLE } from "resource://lima/LimaMotion.sys.mjs";
import { installCallProtection } from "resource://lima/LimaCallProtection.sys.mjs";
/* Per-window integration: Lima's sidebar pieces (LimaSidebar). Lima records
 * nothing about where you browse beyond Firefox's own history. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBrowsingRewind: "resource://lima/LimaBrowsingRewind.sys.mjs",
  LimaAutomations: "resource://lima/LimaAutomations.sys.mjs",
  LimaWebNotes: "resource://lima/LimaWebNotes.sys.mjs",
  LimaRecipes: "resource://lima/LimaRecipes.sys.mjs",
  LimaToday: "resource://lima/LimaToday.sys.mjs",
  LimaBookmarkImport: "resource://lima/LimaBookmarkImport.sys.mjs",
  LimaTips: "resource://lima/LimaTips.sys.mjs",
  LimaWebSurface: "resource://lima/LimaWebSurface.sys.mjs",
  LimaSiteInfo: "resource://lima/LimaSiteInfo.sys.mjs",
  LimaGlanceLinks: "resource://lima/LimaGlanceLinks.sys.mjs",
  LimaPasteTab: "resource://lima/LimaPasteTab.sys.mjs",
  LimaReloadSpin: "resource://lima/LimaReloadSpin.sys.mjs",
  LimaTabIcons: "resource://lima/LimaTabIcons.sys.mjs",
  LimaAppearance: "resource://lima/LimaAppearance.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaSidebar: "resource://lima/LimaSidebar.sys.mjs",
  LimaMini: "resource://lima/LimaMini.sys.mjs",
  installCopyLink: "resource://lima/LimaCopyLink.sys.mjs",
  LimaEmoji: "resource://lima/LimaEmoji.sys.mjs",
  LimaMemory: "resource://lima/LimaMemory.sys.mjs",
  LimaLearning: "resource://lima/LimaLearning.sys.mjs",
  LimaShortcuts: "resource://lima/LimaShortcuts.sys.mjs",
  LimaSettingsRoute: "resource://lima/LimaSettingsRoute.sys.mjs",
  LimaSnooze: "resource://lima/LimaSnooze.sys.mjs",
  LimaCensor: "resource://lima/LimaCensor.sys.mjs",
  LimaForgetOnClose: "resource://lima/LimaForgetOnClose.sys.mjs",
  LimaContainers: "resource://lima/LimaContainers.sys.mjs",
  installSidebarRows: "resource://lima/LimaSidebarRows.sys.mjs",
  installTabPreview: "resource://lima/LimaTabPreview.sys.mjs",
  LimaSplitScroll: "resource://lima/LimaSplitScroll.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  LimaTabStates: "resource://lima/LimaTabStates.sys.mjs",
  LimaSidebarFind: "resource://lima/LimaSidebarFind.sys.mjs",
  LimaTabSwitcher: "resource://lima/LimaTabSwitcher.sys.mjs",
  LimaSpeculative: "resource://lima/LimaSpeculative.sys.mjs",
  LimaPower: "resource://lima/LimaPower.sys.mjs",
  LimaHaptics: "resource://lima/LimaHaptics.sys.mjs",
  LimaFolderSuggest: "resource://lima/LimaFolderSuggest.sys.mjs",
  LimaLiveTabs: "resource://lima/LimaLiveTabs.sys.mjs",
  LimaPolish: "resource://lima/LimaPolish.sys.mjs",
  LimaIconMotion: "resource://lima/LimaIconMotion.sys.mjs",
  LimaFind: "resource://lima/LimaFind.sys.mjs",
});

export const LimaWindow = {
  /** A Mini Lima window: Lima's look and the slim bar, no sidebar. */
  attachMini(win) {
    if (win.limaAttached) return;
    win.limaAttached = true;
    installCallProtection(win);
    try { lazy.LimaShortcuts.restore(win); } catch (error) { Services.console.logStringMessage(`[lima] shortcuts: ${error}`); }
    // Pages dismissed with Mini Lima can be found again in Browsing Rewind.
    try { lazy.LimaBrowsingRewind.install(win); } catch (error) { Services.console.logStringMessage(`[lima] rewind: ${error}`); }
    const root = win.document.documentElement;
    root.setAttribute("lima-window", "true");
    root.setAttribute("lima-theme", lazy.LimaAppearance.theme());
    const unwatch = lazy.LimaAppearance.subscribe(theme => root.setAttribute("lima-theme", theme));
    win.addEventListener("unload", unwatch, { once: true });
    lazy.LimaMini.setup(win);
    try { lazy.LimaCensor.install(win); } catch (error) { Services.console.logStringMessage(`[lima] censor: ${error}`); }
    try { lazy.installCopyLink(win); lazy.LimaEmoji.install(win); } catch (error) { Services.console.logStringMessage(`[lima] mini extras: ${error}`); }
    try { lazy.LimaFind.install(win); } catch (error) { Services.console.logStringMessage(`[lima] find: ${error}`); }
  },

  attach(win) {
    if (win.limaMini) return this.attachMini(win);
    if (win.limaAttached) return;
    win.limaAttached = true;
    installCallProtection(win);
    try { lazy.LimaShortcuts.install(win); } catch (error) { Services.console.logStringMessage(`[lima] shortcuts: ${error}`); }
    try { lazy.LimaSettingsRoute.install(win); } catch (error) { Services.console.logStringMessage(`[lima] settings route: ${error}`); }
    try { lazy.LimaTabIcons.install(); } catch (error) { Services.console.logStringMessage(`[lima] tab icons: ${error}`); }
    try { lazy.LimaReloadSpin.install(win); } catch (error) { Services.console.logStringMessage(`[lima] reload spin: ${error}`); }
    lazy.LimaMini.installInMainWindow(win);
    win.document.documentElement.setAttribute("lima-window", "true");
    win.document.documentElement.style.setProperty("--lima-motion-settle", SETTLE);
    lazy.LimaSidebar.attach(win);
    try { lazy.LimaCensor.install(win); } catch (error) { Services.console.logStringMessage(`[lima] censor: ${error}`); }
    try { lazy.installCopyLink(win); } catch (error) { Services.console.logStringMessage(`[lima] copy link: ${error}`); }
    try { lazy.LimaEmoji.install(win); } catch (error) { Services.console.logStringMessage(`[lima] emoji: ${error}`); }
    try { lazy.LimaFind.install(win); } catch (error) { Services.console.logStringMessage(`[lima] find: ${error}`); }
    try { lazy.LimaMemory.install(win); } catch (error) { Services.console.logStringMessage(`[lima] memory: ${error}`); }
    try { lazy.LimaLearning.install(win); } catch (error) { Services.console.logStringMessage(`[lima] learning: ${error}`); }
    try { lazy.LimaBrowsingRewind.install(win); } catch (error) { Services.console.logStringMessage(`[lima] rewind: ${error}`); }
    try { lazy.LimaSnooze.install(win); } catch (error) { Services.console.logStringMessage(`[lima] snooze: ${error}`); }
    try { lazy.LimaForgetOnClose.install(win); } catch (error) { Services.console.logStringMessage(`[lima] forget on close: ${error}`); }
    try { lazy.LimaContainers.install(win); } catch (error) { Services.console.logStringMessage(`[lima] containers: ${error}`); }
    try { lazy.LimaWebSurface.install(win); } catch (error) { Services.console.logStringMessage(`[lima] web surface: ${error}`); }
    try { lazy.LimaAutomations.install(win); } catch (error) { Services.console.logStringMessage(`[lima] automations: ${error}`); }
    try { lazy.LimaWebNotes.install(win); } catch (error) { Services.console.logStringMessage(`[lima] web notes: ${error}`); }
    try { lazy.LimaRecipes.install(win); } catch (error) { Services.console.logStringMessage(`[lima] recipe chip: ${error}`); }
    try { lazy.LimaToday.install(win); } catch (error) { Services.console.logStringMessage(`[lima] today: ${error}`); }
    try { lazy.LimaBookmarkImport.installMenu(win); } catch (error) { Services.console.logStringMessage(`[lima] import menu: ${error}`); }
    try { lazy.LimaTips.install(win); } catch (error) { Services.console.logStringMessage(`[lima] tips: ${error}`); }
    try { lazy.LimaSiteInfo.install(win); lazy.LimaGlanceLinks.install(win); } catch (error) { Services.console.logStringMessage(`[lima] site info: ${error}`); }
    try { ChromeUtils.importESModule("resource://lima/LimaSiteSecurity.sys.mjs").LimaSiteSecurity.install(win); } catch (error) { Services.console.logStringMessage(`[lima] site security: ${error}`); }
    // ⌘I: Inspect Page instead of Firefox's Page Info window (LimaPageInspector).
    try { ChromeUtils.importESModule("resource://lima/LimaPageInspector.sys.mjs").LimaPageInspector.install(win); } catch (error) { Services.console.logStringMessage(`[lima] page inspector: ${error}`); }
    try { lazy.LimaPasteTab.install(win); } catch (error) { Services.console.logStringMessage(`[lima] paste to tab: ${error}`); }
    try { lazy.installTabPreview(win); lazy.LimaSplitScroll.install(win); } catch (error) { Services.console.logStringMessage(`[lima] previews and split scroll: ${error}`); }
    lazy.installSidebarRows(win, { privateWindow: lazy.PrivateBrowsingUtils.isWindowPrivate(win) });
    // Sidebar, tabs and motion (round 6): row states, find, the recent-tabs
    // switcher, pre-connecting, energy and power, trackpad taps, and
    // learned folder suggestions.
    for (const [name, install] of [["row states", () => lazy.LimaTabStates.install(win)], ["sidebar find", () => lazy.LimaSidebarFind.install(win)],
      ["tab switcher", () => lazy.LimaTabSwitcher.install(win)], ["speculative", () => lazy.LimaSpeculative.install(win)],
      ["power", () => lazy.LimaPower.install(win)], ["haptics", () => lazy.LimaHaptics.install(win)],
      ["folder suggestions", () => lazy.LimaFolderSuggest.install(win)], ["live tabs", () => lazy.LimaLiveTabs.install(win)],
      // Round 8: the finishing details, and icons in motion and in place.
      ["polish", () => lazy.LimaPolish.install(win)], ["icon motion", () => lazy.LimaIconMotion.install(win)]]) {
      try { install(); } catch (error) { Services.console.logStringMessage(`[lima] ${name}: ${error}`); }
    }
    // Tab size (Settings → General → Tabs): row height, with the label scaled to match.
    const applyTabSize = () => {
      const height = Math.max(22, Math.min(40, Services.prefs.getIntPref("lima.tabs.height", 28)));
      win.document.documentElement.style.setProperty("--lima-tab-height", `${height}px`);
      win.document.documentElement.style.setProperty("--lima-tab-font", `${(13 + (height - 28) * 0.2).toFixed(2)}px`);
    };
    // A collapsed Zen folder hides its rows behind a margin measured when it
    // collapsed. Lima adds, hides and resizes rows inside collapsed folders
    // afterwards, which left that margin short (a blank gap under the folder)
    // or long. Re-measure them, once things settle, whenever rows change.
    let relayoutTimer = 0;
    let repairTimer = 0;
    // The reverse: a folder opened while its parent was hidden can keep the
    // margin it was closed with, so it says it's open but its rows stay out
    // of view, and Zen only re-measures closed folders. One still shifted by
    // the same amount well after Zen's 180 ms animation is put right.
    const shifted = () => new Map([...win.gBrowser.tabContainer.querySelectorAll("zen-folder")]
      .filter(folder => !folder.collapsed && parseFloat(folder.groupStartElement?.style.marginTop) < 0)
      .map(folder => [folder, folder.groupStartElement.style.marginTop]));
    const repairOpenFolders = () => {
      const before = shifted();
      if (!before.size) return;
      win.clearTimeout(repairTimer);
      repairTimer = win.setTimeout(() => {
        for (const [folder, margin] of shifted()) {
          if (before.get(folder) !== margin || folder.groupStartElement.getAnimations().length) continue;
          folder.groupStartElement.style.marginTop = "0px";
          folder.groupContainer.style.overflowY = "";
          folder.groupContainer.removeAttribute("hidden");
        }
      }, 500);
    };
    const relayoutFolders = () => {
      win.clearTimeout(relayoutTimer);
      relayoutTimer = win.setTimeout(() => {
        try { win.gZenFolders?.relayoutCollapsedFolders?.(); } catch (error) { console.error("Lima folder relayout", error); }
        try { repairOpenFolders(); } catch (error) { console.error("Lima folder repair", error); }
      }, 160);
    };
    win.limaRelayoutFolders = relayoutFolders;
    for (const type of ["TabOpen", "TabClose", "TabGrouped", "TabUngrouped", "TabSelect", "TabShow", "TabHide",
      "TabGroupExpand", "TabGroupCollapse", "TabGroupCreate", "TabGroupRemoved"]) {
      win.gBrowser.tabContainer.addEventListener(type, relayoutFolders);
    }
    const resizeRows = () => { applyTabSize(); relayoutFolders(); };
    applyTabSize();
    Services.prefs.addObserver("lima.tabs.height", resizeRows);
    win.addEventListener("unload", () => Services.prefs.removeObserver("lima.tabs.height", resizeRows), { once: true });
    const applyPersonality = () => win.document.documentElement.dataset.limaPersonality =
      Services.prefs.getStringPref("lima.personality", "full");
    applyPersonality();
    Services.prefs.addObserver("lima.personality", applyPersonality);
    // Light or dark, following macOS unless Settings pins one. Private
    // windows keep Zen's own look (see lima.css).
    const root = win.document.documentElement;
    const applyTheme = theme => {
      root.setAttribute("lima-theme", theme);
      Services.obs.notifyObservers(null, "lima-theme-changed");
    };
    applyTheme(lazy.LimaAppearance.theme());
    const unwatchTheme = lazy.LimaAppearance.subscribe(applyTheme);
    win.addEventListener("unload", () => {
      Services.prefs.removeObserver("lima.personality", applyPersonality);
      unwatchTheme();
    }, { once: true });
    // Development/testing aid: open a Lima URL once the window has settled
    // (Zen's first-run flow replaces command-line tabs on new profiles).
    const devURL = Services.env.get("LIMA_DEV_OPEN_URL");
    if (devURL.startsWith("about:lima")) win.setTimeout(() => lazy.LimaTabs.openOrFocus(win, devURL), 4000);
    dump("[lima] window integrated\n");
  },
};
