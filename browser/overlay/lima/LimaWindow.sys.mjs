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
  LimaNoBookmarks: "resource://lima/LimaNoBookmarks.sys.mjs",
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
  LimaOneSearch: "resource://lima/LimaOneSearch.sys.mjs",
  LimaShortcuts: "resource://lima/LimaShortcuts.sys.mjs",
  LimaSettingsRoute: "resource://lima/LimaSettingsRoute.sys.mjs",
  LimaFirefoxPages: "resource://lima/LimaFirefoxPages.sys.mjs",
  LimaSnooze: "resource://lima/LimaSnooze.sys.mjs",
  LimaShelf: "resource://lima/LimaShelf.sys.mjs",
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
  LimaBoundary: "resource://lima/LimaBoundary.sys.mjs",
  LimaTraces: "resource://lima/LimaTraces.sys.mjs",
  LimaPolish: "resource://lima/LimaPolish.sys.mjs",
  LimaIconMotion: "resource://lima/LimaIconMotion.sys.mjs",
  LimaAppMenu: "resource://lima/LimaAppMenu.sys.mjs",
  LimaFind: "resource://lima/LimaFind.sys.mjs",
  LimaPageParts: "resource://lima/LimaPageParts.sys.mjs",
  LimaTabHandoff: "resource://lima/LimaTabHandoff.sys.mjs",
  LimaRecall: "resource://lima/LimaRecall.sys.mjs",
  LimaSpeed: "resource://lima/LimaSpeed.sys.mjs",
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
    // Each feature installs inside its error boundary (LimaBoundary): its
    // errors stop there, and one that keeps failing is switched off.
    const guard = (name, install) => lazy.LimaBoundary.install(win, name, install);
    // First, and by itself: no other feature failing brings Zen's search bar back.
    guard("lima search", () => { lazy.LimaOneSearch.install(win); });
    guard("shortcuts", () => { lazy.LimaShortcuts.install(win); });
    guard("settings route", () => { lazy.LimaSettingsRoute.install(win); });
    guard("firefox pages", () => { lazy.LimaFirefoxPages.install(win); });
    guard("tab icons", () => { lazy.LimaTabIcons.install(); });
    guard("reload spin", () => { lazy.LimaReloadSpin.install(win); });
    lazy.LimaMini.installInMainWindow(win);
    win.document.documentElement.setAttribute("lima-window", "true");
    win.document.documentElement.style.setProperty("--lima-motion-settle", SETTLE);
    guard("sidebar", () => lazy.LimaSidebar.attach(win));
    guard("censor", () => { lazy.LimaCensor.install(win); });
    guard("copy link", () => { lazy.installCopyLink(win); });
    guard("emoji", () => { lazy.LimaEmoji.install(win); });
    guard("find", () => { lazy.LimaFind.install(win); });
    guard("memory", () => { lazy.LimaMemory.install(win); });
    guard("learning", () => { lazy.LimaLearning.install(win); });
    guard("rewind", () => { lazy.LimaBrowsingRewind.install(win); });
    guard("snooze", () => { lazy.LimaSnooze.install(win); });
    // The Shelf (Zen's Essentials): sections, folders and sorting (LimaShelf).
    guard("shelf", () => { lazy.LimaShelf.install(win); });
    guard("forget on close", () => { lazy.LimaForgetOnClose.install(win); });
    guard("containers", () => { lazy.LimaContainers.install(win); });
    guard("web surface", () => { lazy.LimaWebSurface.install(win); });
    guard("automations", () => { lazy.LimaAutomations.install(win); });
    guard("web notes", () => { lazy.LimaWebNotes.install(win); });
    guard("recipe chip", () => { lazy.LimaRecipes.install(win); });
    guard("today", () => { lazy.LimaToday.install(win); });
    // Lima has no bookmarks: Firefox's menu items, toolbar and star for them stay away.
    guard("no bookmarks", () => { lazy.LimaNoBookmarks.install(win); });
    guard("tips", () => { lazy.LimaTips.install(win); });
    guard("site info", () => { lazy.LimaSiteInfo.install(win); lazy.LimaGlanceLinks.install(win); });
    guard("site security", () => { ChromeUtils.importESModule("resource://lima/LimaSiteSecurity.sys.mjs").LimaSiteSecurity.install(win); });
    // The lime site button and Lima's site panel, in place of Zen's (LimaSitePanel).
    guard("site panel", () => { ChromeUtils.importESModule("resource://lima/LimaSitePanel.sys.mjs").LimaSitePanel.install(win); });
    // ⌘I: Inspect Page instead of Firefox's Page Info window (LimaPageInspector).
    guard("page inspector", () => { ChromeUtils.importESModule("resource://lima/LimaPageInspector.sys.mjs").LimaPageInspector.install(win); });
    guard("paste to tab", () => { lazy.LimaPasteTab.install(win); });
    guard("previews and split scroll", () => { lazy.installTabPreview(win); lazy.LimaSplitScroll.install(win); });
    guard("sidebar rows", () => lazy.installSidebarRows(win, { privateWindow: lazy.PrivateBrowsingUtils.isWindowPrivate(win) }));
    guard("slow traces", () => lazy.LimaTraces.install(win));
    // Sidebar, tabs and motion (round 6): row states, find, the recent-tabs
    // switcher, pre-connecting, energy and power, trackpad taps, and
    // learned folder suggestions.
    for (const [name, install] of [["row states", () => lazy.LimaTabStates.install(win)], ["sidebar find", () => lazy.LimaSidebarFind.install(win)],
      ["tab switcher", () => lazy.LimaTabSwitcher.install(win)], ["speculative", () => lazy.LimaSpeculative.install(win)],
      ["power", () => lazy.LimaPower.install(win)], ["haptics", () => lazy.LimaHaptics.install(win)],
      ["folder suggestions", () => lazy.LimaFolderSuggest.install(win)], ["live tabs", () => lazy.LimaLiveTabs.install(win)],
      // Round 8: the finishing details, and icons in motion and in place.
      ["polish", () => lazy.LimaPolish.install(win)], ["icon motion", () => lazy.LimaIconMotion.install(win)],
      // Round 8: pop out or watch part of a page, and send tabs to your Macs.
      ["page parts", () => lazy.LimaPageParts.install(win)], ["tab handoff", () => lazy.LimaTabHandoff.start()],
      // Remember what you read (off until you turn it on).
      ["remember what you read", () => lazy.LimaRecall.install(win)],
      // Round 8: the Lima Menu in place of the top-right ⋯ (LimaAppMenu).
      ["lima menu", () => lazy.LimaAppMenu.install(win)],
      // Round 8: speed and network (LimaSpeed).
      ["speed", () => lazy.LimaSpeed.install(win)]]) {
      guard(name, install);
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
