/* The toolbar takes on the colour at the top of the page, like Safari's
 * tinted toolbar, and keeps matching as you scroll.
 *
 * Each page reports its colour (LimaWebSurfaceChild: its theme-color, or
 * what is painted under its top edge, sticky headers included) whenever it
 * changes. While the page scrolls, the toolbar takes each colour with the
 * same frame, so it moves with the page; other changes (a header that turns
 * solid, a new page) fade over 180 ms (at once under Reduce Motion). The
 * colour is solid, never a blur of the page, with text and icons picked to
 * read on it (WCAG AA).
 * Each tab keeps its last colour, so switching tabs never flashes the
 * neutral toolbar. Photos, gradients, near-white and neon pages, Lima's own
 * pages and private windows keep the neutral toolbar.
 *
 * Settings → Appearance → Advanced → "Tint the toolbar to match the page"
 * (`lima.toolbar.tint`, on by default). */

import { toolbarColors, tintable } from "resource://lima-ui/web-surface.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

export const PREF = "lima.toolbar.tint";
const PROPERTIES = ["background", "ink", "icon", "secondary", "field", "fieldHover"];
const property = name => `--lima-tint-${name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`;

/** Each page's last colour, kept with its browser. */
const colors = new WeakMap();
const windows = new Set();
// The last few toolbar updates' costs (ms), for `stats`.
const applyCosts = [];
let registered = false;

const enabled = () => Services.prefs.getBoolPref(PREF, true);
const isWeb = browser => /^https?$/.test(browser?.currentURI?.scheme ?? "");

function register() {
  if (registered) return;
  registered = true;
  ChromeUtils.registerWindowActor("LimaWebSurface", {
    parent: { esModuleURI: "resource://lima/actors/LimaWebSurfaceParent.sys.mjs" },
    child: {
      esModuleURI: "resource://lima/actors/LimaWebSurfaceChild.sys.mjs",
      events: { DOMContentLoaded: {}, pageshow: {}, load: {}, pagehide: {}, visibilitychange: {} },
    },
    matches: ["http://*/*", "https://*/*"],
    messageManagerGroups: ["browsers"],
    safeForUntrustedWebProcess: true,
  });
  Services.prefs.addObserver(PREF, () => {
    for (const win of windows) {
      if (!enabled()) apply(win, null, true);
      else refresh(win.gBrowser.selectedBrowser);
    }
  });
}

/** Asks the page to look at its colour again. */
function refresh(browser) {
  if (!enabled() || !isWeb(browser)) return;
  try { browser.browsingContext?.currentWindowGlobal?.getActor("LimaWebSurface").sendAsyncMessage("refresh"); } catch {}
}

function apply(win, entry, instant = false) {
  const root = win.document.documentElement;
  if (instant) {
    // A tab switch shows the tab's colour at once, without a fade.
    root.setAttribute("lima-tint-instant", "");
    win.requestAnimationFrame(() => win.requestAnimationFrame(() => root.removeAttribute("lima-tint-instant")));
  }
  const tint = enabled() && entry?.colors;
  if (!tint) {
    root.removeAttribute("lima-tint");
    for (const name of PROPERTIES) root.style.removeProperty(property(name));
    return;
  }
  for (const name of PROPERTIES) root.style.setProperty(property(name), tint[name]);
  root.setAttribute("lima-tint", tint.tone);
}

export const LimaWebSurface = {
  install(win) {
    if (win.limaTint || win.document.documentElement.hasAttribute("lima-mini")) return;
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    register();
    windows.add(win);
    win.limaTint = true;
    const { gBrowser } = win;
    const onSelect = () => {
      const browser = gBrowser.selectedBrowser;
      apply(win, isWeb(browser) ? colors.get(browser) : null, true);
      refresh(browser);
    };
    const progress = {
      onLocationChange(browser, webProgress, request, location, flags) {
        if (!webProgress?.isTopLevel) return;
        if (!/^https?$/.test(location?.scheme ?? "")) {
          colors.delete(browser);
          if (browser === gBrowser.selectedBrowser) apply(win, null);
        } else if (flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT && browser === gBrowser.selectedBrowser) {
          // A page that navigates itself (a web app) may have a new header.
          refresh(browser);
        }
      },
    };
    gBrowser.tabContainer.addEventListener("TabSelect", onSelect);
    gBrowser.addTabsProgressListener(progress);
    win.addEventListener("unload", () => {
      windows.delete(win);
      gBrowser.tabContainer.removeEventListener("TabSelect", onSelect);
      gBrowser.removeTabsProgressListener(progress);
    }, { once: true });
    onSelect();
  },

  /** From LimaWebSurfaceParent: a page's colour, or null for no tint.
   * `live`: found while the page scrolls, so it shows with this frame. */
  report(browser, color, source, live = false) {
    const entry = { color, source, colors: color && tintable(color) ? toolbarColors(color) : null };
    colors.set(browser, entry);
    const win = browser.ownerDocument?.defaultView;
    if (win?.limaTint && win.gBrowser.selectedBrowser === browser && isWeb(browser)) {
      const started = ChromeUtils.now();
      apply(win, entry, live);
      applyCosts.push(ChromeUtils.now() - started);
      if (applyCosts.length > 240) applyCosts.shift();
    }
  },

  /** How long the page's looks and the toolbar's updates take, for the
   * performance budget: { looks, reports, medianMs, p95Ms, maxMs, applyP95Ms }. */
  async stats(browser) {
    const page = await browser.browsingContext?.currentWindowGlobal?.getActor("LimaWebSurface").sendQuery("stats");
    const sorted = [...applyCosts].sort((a, b) => a - b);
    return { ...page, applyP95Ms: sorted.length ? +sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))].toFixed(3) : null };
  },

  /** What the selected tab's toolbar shows, for tests. */
  current(win) {
    return colors.get(win.gBrowser.selectedBrowser) ?? null;
  },
};
