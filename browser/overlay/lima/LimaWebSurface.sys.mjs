/* The toolbar takes on the colour at the top of the page, like Safari's
 * tinted toolbar, and keeps matching as you scroll.
 *
 * Each page tells the toolbar when its top may have changed
 * (LimaWebSurfaceChild: as it loads, scrolls, resizes or changes its header
 * or theme-color), with its own guess from the page's styles. The toolbar
 * then reads the top rows of pixels as they're painted (the compositor's
 * snapshot, so translucent and blurred headers, pictures and frames from
 * other sites count exactly as you see them) and takes the colour most of
 * the row shares. The page's styles and theme-color are only a fallback for
 * when there's no snapshot: round 8's survey of 42 sites found theme-color
 * (meant for phones' address bars) and style guesses wrong on 15, where the
 * pixels are right. A top that's busy (a photo, a sideways gradient, a
 * dialog over a dimmed page) keeps the neutral toolbar. While the page scrolls, the toolbar takes each colour with the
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

import { paintedTop, toolbarColors, tintable } from "resource://lima-ui/web-surface.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});
/** The strip read from the top of the page, in CSS pixels, and how many
 * pixels across it's read at (it's scaled down to this). */
const STRIP_HEIGHT = 12;
const STRIP_PIXELS = 160;
/** A colour gives way to the neutral toolbar only after this long, so a
 * picture scrolling past or a page still painting never flickers it. */
const NONE_MS = 300;

export const PREF = "lima.toolbar.tint";
const PROPERTIES = ["background", "ink", "icon", "secondary", "field", "fieldHover"];
const property = name => `--lima-tint-${name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`;

/** Each page's last colour, kept with its browser. */
const colors = new WeakMap();
/** Each page's sampling: its latest guess, a snapshot in flight, a wait for "none". */
const sampling = new WeakMap();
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
      else {
        // The colour known for the page shows again at once; the page looks again.
        const browser = win.gBrowser.selectedBrowser;
        apply(win, isWeb(browser) ? colors.get(browser) : null, true);
        refresh(browser);
      }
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

/** The top rows of the page as painted, scaled to STRIP_PIXELS across:
 * [the rows just under the edge, the edge itself], each a list of
 * { r, g, b }. null when there's no snapshot (a tab not on screen). */
async function paintedRows(browser, scroll = { x: 0, y: 0 }) {
  const global = browser.browsingContext?.currentWindowGlobal;
  const win = browser.ownerDocument?.defaultView;
  const width = browser.getBoundingClientRect().width;
  if (!global || !win || !width) return null;
  const scale = Math.min(1, STRIP_PIXELS / width);
  // The snapshot's rectangle is in the page's coordinates: the top of
  // what's showing is where the page is scrolled to.
  const bitmap = await global.drawSnapshot(new win.DOMRect(scroll.x, scroll.y, width, STRIP_HEIGHT), scale, "white");
  try {
    const canvas = browser.ownerDocument.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    const row = y => {
      const at = Math.min(canvas.height - 1, Math.max(0, Math.floor(y * scale)));
      const data = context.getImageData(0, at, canvas.width, 1).data;
      const pixels = [];
      for (let index = 0; index < data.length; index += 4) pixels.push({ r: data[index], g: data[index + 1], b: data[index + 2] });
      return pixels;
    };
    // Just under the edge (past a thin accent line), then the edge.
    return [row(8), row(1)];
  } finally {
    bitmap.close?.();
  }
}

/** Reads the page's top and shows its colour. One snapshot at a time per
 * page; a change while one is in flight reads again once it's done. */
async function sample(browser, state) {
  if (state.busy) { state.again = true; return; }
  state.busy = true;
  const live = state.live;
  state.live = false;
  let color = null, source = "none";
  try {
    const rows = await paintedRows(browser, state.scroll);
    if (rows) {
      color = paintedTop(rows);
      source = color ? "pixels" : "busy";
    } else {
      ({ color, source } = state.hint ?? { color: null, source: "none" });
    }
  } catch {
    // No snapshot (the page went away, or its window is closing): the page's guess.
    ({ color, source } = state.hint ?? { color: null, source: "none" });
  } finally {
    state.busy = false;
  }
  show(browser, state, color, source, live);
  if (state.again) {
    state.again = false;
    sample(browser, state);
  }
}

const sameRGB = (a, b) => (a?.r ?? -1) === (b?.r ?? -1) && a?.g === b?.g && a?.b === b?.b;

/** A colour shows at once; "none" after a moment, unless a colour comes back. */
function show(browser, state, color, source, live) {
  const shown = colors.get(browser);
  if (!color && shown?.color) {
    state.none ??= lazy.setTimeout(() => {
      state.none = null;
      LimaWebSurface.commit(browser, null, source, false);
    }, NONE_MS);
    return;
  }
  if (state.none) { lazy.clearTimeout(state.none); state.none = null; }
  if (shown && sameRGB(shown.color, color) && shown.source === source) return;
  LimaWebSurface.commit(browser, color, source, live);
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

  /** From LimaWebSurfaceParent: the page's top may have changed, with the
   * page's own guess (`color`, `source`). `live`: found while the page
   * scrolls, so it shows with this frame. The painted pixels decide. */
  report(browser, color, source, live = false, scroll = { x: 0, y: 0 }) {
    const state = sampling.get(browser) ?? {};
    sampling.set(browser, state);
    state.hint = { color, source };
    state.scroll = scroll;
    state.live ||= live;
    sample(browser, state);
  },

  /** Shows `color` (or the neutral toolbar) for `browser`. */
  commit(browser, color, source, live = false) {
    const win = browser.ownerDocument?.defaultView;
    const darkChrome = win?.document.documentElement.getAttribute("lima-theme") === "dark";
    const entry = { color, source, colors: color && tintable(color, { darkChrome }) ? toolbarColors(color) : null };
    colors.set(browser, entry);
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
