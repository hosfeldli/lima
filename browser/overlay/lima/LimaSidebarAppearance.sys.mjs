/* Preferences and browser events for rendering the native sidebar rows. */
import { SIDEBAR_PREFS, sidebarWidth } from "resource://lima/LimaSidebarActions.sys.mjs";
import { tabURL } from "resource://lima/LimaWorkspaces.sys.mjs";
import { LAZY_ROW_THRESHOLD, closeButtonMode, domainExtraHeight, domainsFit, shouldLazyRender, tabDomain } from "resource://lima-ui/sidebar-appearance.sys.mjs";

const TAB_HEIGHT = "lima.tabs.height";
const appearancePrefs = ["showDomains", "showGuides", "closeButtons", "lazyRows", "shadeWorkspaces"].map(name => SIDEBAR_PREFS[name][0]);

export const LimaSidebarAppearance = {
  install(win) {
    // The design's 260 pt width, applied once to existing profiles too. Later
    // resizes (splitter or Settings → Sidebar) are kept.
    const WIDTH_RESET = "lima.sidebar.widthReset";
    if (!Services.prefs.getBoolPref(WIDTH_RESET, false) && win.gNavToolbox) {
      Services.prefs.setBoolPref(WIDTH_RESET, true);
      try { sidebarWidth(win, 260); } catch (error) { console.error("Lima sidebar width", error); }
    }
    const doc = win.document.documentElement;
    const gBrowser = win.gBrowser;
    const root = gBrowser.tabContainer;
    let showDomains = false;
    let lazyRows = true;
    let frame = 0;

    const updateTab = (tab, spec) => {
      if (!showDomains || !tab || tab.closing || tab.hasAttribute("zen-essential")) return;
      const label = tab.querySelector(".tab-label-container");
      if (!label) return;
      let url = spec ?? tab.linkedBrowser?.currentURI?.spec;
      if ((!url || url === "about:blank") && tab.hasAttribute("pending")) url = tabURL(tab);
      const domain = tabDomain(url);
      const previous = label.getAttribute("lima-domain");
      if (domain === (previous ?? "")) return;
      if (domain) label.setAttribute("lima-domain", domain);
      else label.removeAttribute("lima-domain");
      if (!previous || !domain) win.limaRelayoutFolders?.();
    };

    const progress = {
      onLocationChange(browser, webProgress, _request, uri) {
        if (webProgress.isTopLevel && showDomains) updateTab(gBrowser.getTabForBrowser(browser), uri?.spec);
      },
    };
    const tabChanged = event => {
      if (event.type !== "TabAttrModified" || event.detail?.changed?.some(name => name === "pending" || name === "label")) updateTab(event.target);
    };
    const updateLazyRows = () => {
      frame = 0;
      const tabs = win.gZenWorkspaces?.allStoredTabs ?? gBrowser.tabs;
      // TabClose fires before Zen removes the row. Ignore closing tabs for
      // the threshold, and exclude Zen's hidden placeholder tabs.
      let count = 0;
      if (lazyRows) {
        for (const tab of tabs) {
          if (tab.closing || tab.hidden || tab.hasAttribute("zen-empty-tab")) continue;
          if (++count === LAZY_ROW_THRESHOLD) break;
        }
      }
      doc.toggleAttribute("lima-sidebar-lazy", shouldLazyRender(count, lazyRows));
    };
    const scheduleCount = () => { if (!frame) frame = win.requestAnimationFrame(updateLazyRows); };

    const apply = () => {
      const prefs = Services.prefs;
      const domains = prefs.getBoolPref(SIDEBAR_PREFS.showDomains[0], SIDEBAR_PREFS.showDomains[2]);
      const height = Math.max(22, Math.min(40, prefs.getIntPref(TAB_HEIGHT, 28)));
      const compactHeight = Math.max(20, height - 4);
      const wasShowingDomains = showDomains;
      showDomains = domains && domainsFit(height);
      doc.toggleAttribute("lima-sidebar-domains", showDomains);
      doc.toggleAttribute("lima-compact-domains", domains && domainsFit(compactHeight));
      doc.style.setProperty("--lima-domain-extra-height", `${domainExtraHeight(height)}px`);
      doc.style.setProperty("--lima-compact-domain-extra-height", `${domainExtraHeight(compactHeight)}px`);
      doc.toggleAttribute("lima-sidebar-hide-guides", !prefs.getBoolPref(SIDEBAR_PREFS.showGuides[0], SIDEBAR_PREFS.showGuides[2]));
      doc.setAttribute("lima-close-buttons", closeButtonMode(prefs.getStringPref(SIDEBAR_PREFS.closeButtons[0], SIDEBAR_PREFS.closeButtons[2])));
      doc.toggleAttribute("lima-shade-workspaces", prefs.getBoolPref(SIDEBAR_PREFS.shadeWorkspaces[0], SIDEBAR_PREFS.shadeWorkspaces[2]));
      lazyRows = prefs.getBoolPref(SIDEBAR_PREFS.lazyRows[0], SIDEBAR_PREFS.lazyRows[2]);
      scheduleCount();
      if (showDomains && !wasShowingDomains) {
        for (const tab of win.gZenWorkspaces?.allStoredTabs ?? gBrowser.tabs) updateTab(tab);
      }
      if (wasShowingDomains !== showDomains || showDomains) win.limaRelayoutFolders?.();
    };

    const tabEvents = ["TabOpen", "TabAttrModified", "SSTabRestoring", "SSTabRestored"];
    const countEvents = ["TabOpen", "TabClose", "TabShow", "TabHide"];
    const restoreEvents = ["AfterWorkspacesSessionRestore", "ZenWorkspacesUIUpdate"];
    for (const type of tabEvents) root.addEventListener(type, tabChanged);
    for (const type of countEvents) root.addEventListener(type, scheduleCount);
    for (const type of restoreEvents) win.addEventListener(type, scheduleCount);
    gBrowser.addTabsProgressListener(progress);
    for (const pref of [...appearancePrefs, TAB_HEIGHT]) Services.prefs.addObserver(pref, apply);
    win.addEventListener("unload", () => {
      for (const pref of [...appearancePrefs, TAB_HEIGHT]) Services.prefs.removeObserver(pref, apply);
      for (const type of tabEvents) root.removeEventListener(type, tabChanged);
      for (const type of countEvents) root.removeEventListener(type, scheduleCount);
      for (const type of restoreEvents) win.removeEventListener(type, scheduleCount);
      gBrowser.removeTabsProgressListener(progress);
      if (frame) win.cancelAnimationFrame(frame);
    }, { once: true });
    apply();
    rememberScroll(win);
  },
};

/** The sidebar's scroll position per Space, kept across restarts (design §3.17). */
const SCROLL_PREF = "lima.sidebar.scroll";
function rememberScroll(win) {
  if (win.limaScrollMemory || (win.PrivateBrowsingUtils ?? ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs").PrivateBrowsingUtils).isWindowPrivate(win)) return;
  win.limaScrollMemory = true;
  const doc = win.document;
  const read = () => { try { return JSON.parse(Services.prefs.getStringPref(SCROLL_PREF, "{}")) ?? {}; } catch { return {}; } };
  const boxes = () => [...doc.querySelectorAll("zen-workspace[id]")].map(space => [space.id, space.scrollbox ?? space.querySelector("arrowscrollbox")]).filter(([, box]) => box);
  const scroller = box => box.scrollbox ?? box;
  let touched = false;
  let timer = 0;
  const save = () => {
    timer = 0;
    const saved = read();
    for (const [id, box] of boxes()) saved[id] = Math.round(scroller(box).scrollTop);
    // Spaces that no longer exist drop out.
    const live = new Set(boxes().map(([id]) => id));
    for (const id of Object.keys(saved)) if (!live.has(id)) delete saved[id];
    Services.prefs.setStringPref(SCROLL_PREF, JSON.stringify(saved));
  };
  const later = () => { touched = true; if (timer) win.clearTimeout(timer); timer = win.setTimeout(save, 800); };
  const restore = () => {
    if (touched) return;
    const saved = read();
    for (const [id, box] of boxes()) if (Number.isFinite(saved[id]) && saved[id] > 0) scroller(box).scrollTop = saved[id];
  };
  const sidebar = doc.getElementById("navigator-toolbox");
  sidebar?.addEventListener("wheel", later, { passive: true, capture: true });
  sidebar?.addEventListener("keyup", later, true);
  // Rows arrive with session restore; try again once they have.
  win.addEventListener("AfterWorkspacesSessionRestore", () => win.setTimeout(restore, 300), { once: true });
  win.setTimeout(restore, 1500);
  win.setTimeout(restore, 4000);
  win.addEventListener("unload", () => { if (timer) win.clearTimeout(timer); if (touched) save(); }, { once: true });
}
