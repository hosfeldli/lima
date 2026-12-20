/* Mini Lima: a transient browsing surface. Links you open from other apps
 * (Mail, Slack, Messages…) open in a compact floating window instead of
 * piling up in your sidebar: read it and dismiss it, save it, or hand it to
 * your main window with everything intact.
 *
 * It opens beside the app the link came from (about 760 points wide, at the
 * size you last left it for that app), over that app even when it's in full
 * screen or on another Space (LimaMiniPanel), and never silently vanishes:
 * if macOS keeps it out of sight, the Dock bounces once and a notification
 * says "Opened in Mini Lima".
 *
 * Two states, always shown in the header:
 *   Quick  the default. Esc puts the page away (it waits a week in Browsing
 *          Rewind, under From other apps) and clicking elsewhere puts Mini
 *          Lima away, when that loses nothing.
 *   Kept   stays until you close it. Keep turns it on; typing into the page,
 *          playing media, a download or a sign-in window turn it on too, and
 *          the switch says so. With on-device learning on, Lima learns from
 *          your Quick and Keep choices, by the app a link came from and its
 *          site, and opens pages Kept where you usually keep them (never
 *          Quick against your setting: it only ever keeps more).
 *
 * The header (44 points): the app the link came from, the site's name (the
 * full address on click or ⌘L), back, forward and reload once you've
 * navigated (swipes and ⌘[ ⌘] always work), Reader, Quick/Keep, Save (⌘S:
 * Read Later, a folder, a note), Open in Lima (⌘O) and a menu for the rest.
 * Several pages show as a row of page pills under the header
 * (LimaMiniStack): click one, or ⌘1–9 and ⌃Tab. A line of key hints shows
 * the first few times. */

import { AppConstants } from "resource://gre/modules/AppConstants.sys.mjs";
import { placeBeside, placeMini } from "resource://lima/ui/window-geometry.sys.mjs";
import { arrivalCue, arrivalHint, arrivalNotice } from "resource://lima/ui/mini-attention.sys.mjs";
import { keyHints, modeLesson, modeView, navShown, openingMode, siteName, sourceName } from "resource://lima/ui/mini-view.sys.mjs";
import { LimaMiniPanel } from "resource://lima/LimaMiniPanel.sys.mjs";
import { cardsOf, flyIntoSidebar, installStack, pictureOf } from "resource://lima/LimaMiniStack.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaFocusGuard: "resource://lima/LimaFocusGuard.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaLearning: "resource://lima/LimaLearning.sys.mjs",
  LimaNotebook: "resource://lima/LimaNotebook.sys.mjs",
  LimaReading: "resource://lima/LimaReading.sys.mjs",
  LimaSignal: "resource://lima/LimaSignal.sys.mjs",
  LimaTabCleanup: "resource://lima/LimaBrowsingRewind.sys.mjs",
  LimaZen: "resource://lima/LimaZenAdapter.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  act: "resource://lima/LimaFolderMenu.sys.mjs",
  folderTree: "resource://lima/LimaFolderMenu.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

export const PREFS = {
  external: "lima.mini.externalLinks",
  reuse: "lima.mini.reuseWindow",
  rememberSize: "lima.mini.rememberSize",
  outside: "lima.mini.outsideClick", // "dismiss" (when safe) or "keep"
  pinned: "lima.mini.pinnedByDefault", // opens Kept
  restoreFocus: "lima.mini.restoreFocus",
  hints: "lima.mini.hints",
  hintUses: "lima.mini.hintUses", // how many times the key hints line has shown
  shortcut: "lima.mini.shortcut", // e.g. "alt+meta+KeyN"
  appRules: "lima.mini.appRules", // { bundleId: { name, open: "mini" | "main" } }
  siteRules: "lima.mini.siteRules", // ["example.com", …]: always the main window
  lastClosed: "lima.mini.lastClosed",
};
const STORE_ID = "lima-mini";
const START = "about:lima?view=mini";
const HTML = "http://www.w3.org/1999/xhtml";
const ICON = name => `resource://lima-ui/icons/${name}.svg`;
const system = () => Services.scriptSecurityManager.getSystemPrincipal();
const log = message => Services.console.logStringMessage(`[lima] mini: ${message}`);

const bool = (pref, fallback) => Services.prefs.getBoolPref(pref, fallback);
const json = (pref, fallback) => { try { return JSON.parse(Services.prefs.getStringPref(pref, "")); } catch { return fallback; } };

/** The main (non-mini, non-private) window to hand pages to. */
function mainWindow() {
  return lazy.BrowserWindowTracker.getOrderedWindows({ private: false })
    .find(win => !win.closed && !win.limaMini && !win.document.documentElement.hasAttribute("lima-mini")) ?? null;
}

function miniWindows() {
  return lazy.BrowserWindowTracker.getOrderedWindows({ private: false }).filter(win => !win.closed && win.limaMini);
}

/** The window's link handler with `openURI` replaced. The engine's own
 * handler is frozen, so this one delegates every other member to it. */
function wrapLinkHandler(win, openURI) {
  const original = win.browserDOMWindow;
  if (!original || original.limaWrapped) return;
  const wrapper = { limaWrapped: true, QueryInterface: ChromeUtils.generateQI(["nsIBrowserDOMWindow"]) };
  const seen = new Set(["QueryInterface", "openURI", "constructor"]);
  for (let proto = original; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (seen.has(name) || name.startsWith("_")) continue;
      seen.add(name);
      const descriptor = Object.getOwnPropertyDescriptor(proto, name);
      if (typeof descriptor.value === "function") wrapper[name] = (...args) => original[name](...args);
      else Object.defineProperty(wrapper, name, { get: () => original[name], enumerable: true });
    }
  }
  wrapper.openURI = (...args) => openURI(original, ...args);
  win.browserDOMWindow = wrapper;
}

/** Shortcuts Mini Lima may not take: Lima's own (LimaShortcuts). */
export const RESERVED_SHORTCUTS = new Set(["meta+KeyK", "alt+meta+KeyN", "alt+meta+KeyS"]);

/** The shortcut that opens Mini Lima; none unless you record one. */
function shortcutSpec() {
  const spec = Services.prefs.getStringPref(PREFS.shortcut, "");
  return RESERVED_SHORTCUTS.has(spec) ? "" : spec;
}

/** "alt+meta+KeyD" → matches a keydown. */
export function matchesShortcut(event, spec = shortcutSpec()) {
  if (!spec) return false;
  const parts = String(spec).split("+");
  const code = parts.pop();
  const want = new Set(parts);
  return event.code === code && event.altKey === want.has("alt") && event.metaKey === want.has("meta")
    && event.shiftKey === want.has("shift") && event.ctrlKey === want.has("ctrl");
}

/** "alt+meta+KeyD" → "⌥⌘D"; "" when there is none. */
export function shortcutLabel(spec = shortcutSpec()) {
  if (!spec) return "";
  const parts = String(spec).split("+");
  const code = parts.pop() ?? "";
  const key = code.replace(/^Key|^Digit/, "").replace("Space", "Space").replace("Period", ".").replace("Comma", ",");
  return `${parts.includes("ctrl") ? "⌃" : ""}${parts.includes("alt") ? "⌥" : ""}${parts.includes("shift") ? "⇧" : ""}${parts.includes("meta") ? "⌘" : ""}${key}`;
}

/** The app a link came from and its front window, asked once per link:
 * { name, bundleId, window?, screen? }, or null for links from Lima itself. */
async function sourceOf(external) {
  if (!external) return null;
  const found = await lazy.LimaBridge.request("system.appWindow").catch(() => null);
  if (found?.name || found?.bundleId) return found;
  const app = await lazy.LimaBridge.request("system.previousApp").catch(() => null);
  return app ? { name: app.name ?? "", bundleId: app.bundleId ?? "" } : null;
}

/** Size and place for a new window: beside the app a link came from, at
 * the size you left it for that app; otherwise on the display you're
 * working on, at the size you left it for that arrangement of displays. */
async function geometry(opener, source) {
  const remember = bool(PREFS.rememberSize, true);
  const stored = key => remember ? Services.xulStore.getValue(AppConstants.BROWSER_CHROME_URL, STORE_ID, key) : "";
  const appId = source?.bundleId || source?.name;
  if (source?.window && source.screen && appId) {
    const key = `size:app:${appId}`;
    return { ...placeBeside(source.window, source.screen, stored(key)), key };
  }
  let screen = null;
  try { screen = await lazy.LimaBridge.request("system.pointerScreen"); } catch {}
  const area = screen ?? { left: opener.screenX, top: opener.screenY, width: opener.outerWidth, height: opener.outerHeight, layout: "" };
  const key = appId ? `size:app:${appId}` : `size:${area.layout || "default"}`;
  return { ...placeMini(area, stored(key)), key };
}

function openWindow(opener, url, { width, height, left, top, principal, userContextId = 0 }) {
  // The same argument list Firefox's own "open in a new window" builds.
  const args = Cc["@mozilla.org/array;1"].createInstance(Ci.nsIMutableArray);
  const uri = Cc["@mozilla.org/supports-string;1"].createInstance(Ci.nsISupportsString);
  uri.data = url;
  const extraOptions = Cc["@mozilla.org/hash-property-bag;1"].createInstance(Ci.nsIWritablePropertyBag2);
  extraOptions.setPropertyAsBool("lima-mini", true);
  const fixup = Cc["@mozilla.org/supports-PRBool;1"].createInstance(Ci.nsISupportsPRBool);
  fixup.data = false;
  const container = Cc["@mozilla.org/supports-PRUint32;1"].createInstance(Ci.nsISupportsPRUint32);
  container.data = userContextId;
  for (const item of [uri, extraOptions, null, null, fixup, container, null, null, principal ?? system(), null, null]) args.appendElement(item);
  const features = `chrome,dialog=no,all,width=${width},height=${height},left=${left},top=${top}`;
  const win = Services.ww.openWindow(opener, AppConstants.BROWSER_CHROME_URL, null, features, args);
  // Zen keeps windows in sync with your sidebar; this one stays on its own.
  win._zenStartupSyncFlag = "unsynced";
  win.limaMini = true;
  // Before Gecko first shows it: a panel on the Space you're looking at,
  // over a full-screen app if that's where you are.
  win.limaMiniPanel = LimaMiniPanel.prepare(win);
  win.addEventListener("DOMContentLoaded", () => win.document.documentElement.setAttribute("lima-mini", "true"), { once: true });
  return win;
}

/** Mini Lima comes to the front with the keyboard on it: the window raised
 * and its page focused, so on the quick-search page you type straight into
 * the box (mini.js focuses it), and on a site the page takes keys. It only
 * ever opens because you asked (a link you clicked in another app, its
 * shortcut, ⌘K), so this never takes focus from someone who didn't. */
export function bringToFront(win, { activate = false } = {}) {
  if (!win || win.closed) return;
  if (activate) {
    // You sent this link to Lima: it may come forward (LimaFocusGuard holds
    // focus back from other moments, and the command line's permit may
    // have run out while Mini Lima opened).
    lazy.LimaFocusGuard.permit();
    // On the Space you're looking at, then Lima active with it as the key
    // window, so macOS doesn't switch to the desktop Lima's windows are on.
    if (!LimaMiniPanel.show(win, { activate: true })) activateLima();
  }
  try { win.focus(); } catch {}
  try { win.gBrowser?.selectedBrowser?.focus(); } catch {}
}

/** Makes Lima the active app, as clicking its Dock icon would. Only for
 * something you just asked for (a link you clicked, Mini Lima's shortcut). */
export function activateLima() {
  try { Cc["@mozilla.org/widget/macdocksupport;1"].getService(Ci.nsIMacDockSupport).activateApplication(true); } catch {}
}

/** "Opened in Mini Lima": a notification that brings it forward when clicked. */
function postNotice(win) {
  const state = win.limaMiniState;
  const notice = arrivalNotice({ title: win.gBrowser?.selectedTab?.label ?? "", app: state.app?.name ?? "" });
  state.notified = notice;
  try {
    const alert = Cc["@mozilla.org/alert-notification;1"].createInstance(Ci.nsIAlertNotification);
    alert.init(`lima-mini-${Date.now()}`, null, notice.title, notice.text, true);
    Cc["@mozilla.org/alerts-service;1"].getService(Ci.nsIAlertsService).showAlert(alert, {
      observe(_subject, topic) {
        if (topic === "alertclickcallback" && !win.closed) bringToFront(win, { activate: true });
      },
    });
  } catch (error) { log(`notice: ${error}`); }
}

/** A moment after a page arrives (once macOS has settled which app is in
 * front): raise Mini Lima if another Lima window covered it; if it's on
 * screen over another app, leave it; otherwise ask once more, then bounce
 * the Dock icon once and post "Opened in Mini Lima" (ui/mini-attention).
 * Then the in-window cue. */
function settleAttention(win, { joined = false, external = false, retried = false } = {}) {
  lazy.setTimeout(() => {
    if (!win || win.closed || win.limaMiniState?.closing) return;
    const state = win.limaMiniState;
    const active = Services.focus.activeWindow;
    const panel = LimaMini.testOnScreen ?? LimaMiniPanel.state(win);
    const onScreen = typeof panel === "boolean" ? panel : panel ? panel.visible && panel.onActiveSpace : null;
    const appActive = LimaMini.testAppActive ?? !!active;
    const cue = arrivalCue({ appActive, miniActive: appActive && active === win, onScreen });
    state.lastCue = cue;
    if (cue === "raise") bringToFront(win);
    // A link you clicked: macOS sometimes hands the click's app the focus
    // back as Lima opens. Ask once more before falling back.
    if (cue === "bounce" && external && !retried) {
      bringToFront(win, { activate: true });
      settleAttention(win, { joined, external, retried: true });
      return;
    }
    if (cue === "bounce") {
      // The note waits until you're looking.
      state.unseen = { joined, app: state.app?.name ?? "" };
      // The focus guard keeps the Dock still otherwise; this is one you asked for.
      state.bounced = lazy.LimaFocusGuard.bounce(win);
      postNotice(win);
      return;
    }
    win.limaMiniControls?.arrived?.({ joined, app: state.app?.name ?? "" });
  }, 400);
}

/** Lima came to the front with a Mini Lima you haven't seen yet: that's
 * what you came for, so it comes forward. */
function raiseUnseen() {
  const mini = miniWindows().find(win => win.limaMiniState?.unseen && !win.limaMiniState.closing);
  if (!mini) return;
  bringToFront(mini);
}

/** Links that arrive together open one at a time, in order, so they share
 * one Mini Lima instead of each opening its own. */
let externalLinks = Promise.resolve();

async function started(win) {
  for (let i = 0; i < 100 && win && !win.closed && !win.gBrowserInit?.delayedStartupFinished; i++) {
    await new Promise(resolve => lazy.setTimeout(resolve, 100));
  }
}

export const LimaMini = {
  /** Tests stand in for "is Mini Lima on screen where you are?". */
  testOnScreen: null,
  /** Tests stand in for "is Lima the active app?". */
  testAppActive: null,

  /** Off unless turned on in Settings → Browsing. Profiles that never
   * changed it have no user value, so they get this default too. */
  get handlesExternalLinks() { return bool(PREFS.external, false); },

  /** Where a link from another app goes: Mini Lima, unless a rule for its
   * site or the app it came from says the main window. */
  async routeExternal(url) {
    try {
      const host = new URL(url).hostname.replace(/^www\./, "");
      if (json(PREFS.siteRules, []).some(rule => host === rule || host.endsWith(`.${rule}`))) return "main";
    } catch {}
    const rules = json(PREFS.appRules, {});
    if (Object.keys(rules).length) {
      const app = await lazy.LimaBridge.request("system.previousApp").catch(() => null);
      if (app?.bundleId && rules[app.bundleId]?.open) return rules[app.bundleId].open;
    }
    return "mini";
  },

  /** Opens `url` (or the quick search) in Mini Lima: a page arriving while
   * one is open goes on top of its cards. `source` stands in for the app a
   * link came from (tests). A page that arrives while one is open joins its
   * pages, at the end of the row. */
  async open(url = START, { triggeringPrincipal = system(), external = false, pinned = bool(PREFS.pinned, false), source, userContextId = 0 } = {}) {
    const from = source !== undefined ? source : await sourceOf(external);
    // Kept where you usually keep pages from this app or site (LimaLearning).
    const learned = url !== START ? await lazy.LimaLearning.miniMode(url, { app: from }).catch(() => null) : null;
    let reusable = bool(PREFS.reuse, true) && miniWindows().find(win => win.limaMiniState && !win.limaMiniState.closing);
    // One on another Space can't come here: its cards move to a new one.
    if (reusable && url !== START && !LimaMiniPanel.onActiveSpace(reusable)) {
      const moving = reusable;
      reusable = null;
      const win = await this.open(url, { triggeringPrincipal, external, pinned: pinned || moving.limaMiniState.mode === "kept", source: from, userContextId });
      if (win) started(win).then(() => {
        const first = win.gBrowser.tabs[0];
        for (const tab of cardsOf(moving.gBrowser)) win.gBrowser.adoptTab(tab, { selectTab: false, tabIndex: first ? first._tPos : 0 });
        win.limaMiniStack?.paint();
      }).catch(error => log(error));
      return win;
    }
    if (reusable && url !== START) {
      const state = reusable.limaMiniState;
      const current = reusable.gBrowser.currentURI?.spec;
      // A page from a container tab stays in its container (LimaContainerRules).
      const otherContainer = (Number(reusable.gBrowser.selectedTab.getAttribute("usercontextid")) || 0) !== userContextId;
      if (otherContainer || state.dirty || state.hasPage || (current && current !== START && current !== "about:blank")) {
        // A new card on top; the others keep the order they came in.
        const last = cardsOf(reusable.gBrowser).at(-1);
        const tab = reusable.gBrowser.addTab(url, { triggeringPrincipal, userContextId });
        if (last) reusable.gBrowser.moveTabAfter(tab, last);
        reusable.gBrowser.selectedTab = tab;
      } else {
        reusable.gBrowser.selectedBrowser.fixupAndLoadURIString(url, { triggeringPrincipal });
      }
      const joined = cardsOf(reusable.gBrowser).length > 1;
      state.hasPage = true;
      if (external) { state.external = true; state.app = from ?? state.app; }
      if (state.mode === "quick" && learned?.mode === "kept") reusable.limaMiniControls?.setMode?.("kept", "learned");
      reusable.limaMiniControls?.paint?.();
      if (joined) reusable.limaMiniStack?.arrive();
      bringToFront(reusable, { activate: external });
      settleAttention(reusable, { joined, external });
      return reusable;
    }
    const opener = mainWindow() ?? lazy.BrowserWindowTracker.getTopWindow({ private: false });
    if (!opener) return null;
    const place = await geometry(opener, from);
    const opening = openingMode({ keptByDefault: !!pinned, learned });
    const kept = opening.mode === "kept";
    const win = openWindow(opener, url, { ...place, principal: triggeringPrincipal, userContextId });
    win.limaMiniState = { mode: opening.mode, keptBy: opening.keptBy, pinned: kept, dirty: false, hasPage: url !== START, external,
      app: from ? { name: from.name ?? "", bundleId: from.bundleId ?? "" } : null, sizeKey: place.key, side: place.side ?? "center", closing: false };
    // Raised and focused as soon as it can take focus, and once more when
    // its first page is in (Zen settles focus as the window starts).
    started(win).then(() => {
      bringToFront(win, { activate: external });
      settleAttention(win, { joined: false, external });
      // Only while it's still in front: never pulled back over another app.
      lazy.setTimeout(() => {
        if (!win.closed && Services.focus.activeWindow === win) {
          try { win.gBrowser.selectedBrowser.focus(); } catch {}
        }
      }, 350);
    }).catch(() => {});
    return win;
  },

  /** Reopens the last Mini Lima you dismissed. */
  reopen() {
    const last = Services.prefs.getStringPref(PREFS.lastClosed, "");
    return last ? this.open(last) : this.open();
  },

  /** In a main window: catch links from other apps, and the shortcut. */
  installInMainWindow(win) {
    if (win.limaMiniInstalled || win.limaMini || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    win.limaMiniInstalled = true;
    // Override: opt-in only (Settings → Browsing). When off, the link opens as a tab in the last-used window.
    wrapLinkHandler(win, (original, uri, openWindowInfo, where, flags, principal, csp) => {
      const external = !!(flags & Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL);
      const web = uri && /^(https?|file):$/.test(`${uri.scheme}:`);
      if (external && web && LimaMini.handlesExternalLinks) {
        // Decided after a quick look at the rules; the main window is the fallback.
        externalLinks = externalLinks.then(async () => {
          if (await LimaMini.routeExternal(uri.spec) === "main") {
            original.openURI(uri, openWindowInfo, Ci.nsIBrowserDOMWindow.OPEN_NEWTAB, flags, principal, csp);
            win.focus();
          } else await started(await LimaMini.open(uri.spec, { triggeringPrincipal: principal ?? undefined, external: true }));
        }).catch(error => { log(error); original.openURI(uri, openWindowInfo, where, flags, principal, csp); });
        return null;
      }
      return original.openURI(uri, openWindowInfo, where, flags, principal, csp);
    });
    // Only a shortcut you recorded in Settings; none by default.
    win.addEventListener("keydown", event => {
      if (!matchesShortcut(event)) return;
      event.preventDefault();
      event.stopPropagation();
      LimaMini.open();
    }, true);
    // Switching to Lima after its Dock icon bounced for a Mini Lima page.
    win.addEventListener("activate", () => raiseUnseen());
  },

  /** A mini window: hide the sidebar, add the header and cards, wire its behaviour. */
  setup(win) {
    const doc = win.document;
    const root = doc.documentElement;
    root.setAttribute("lima-mini", "true");
    const gBrowser = win.gBrowser;
    const state = win.limaMiniState ??= { mode: "quick", keptBy: "", dirty: false, external: false, app: null, sizeKey: "size:default", closing: false };
    if (state.pinned && state.mode !== "kept") { state.mode = "kept"; state.keptBy = state.keptBy || "you"; }
    const el = (tag, attrs = {}, ...children) => {
      const node = doc.createElementNS(HTML, tag);
      for (const [key, value] of Object.entries(attrs)) {
        if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
        else if (value !== false && value != null) node.setAttribute(key, value === true ? "" : value);
      }
      node.append(...children.filter(child => child != null));
      return node;
    };
    const glyph = name => el("span", { class: "lima-mini-glyph", style: `mask-image: url("${ICON(name)}")`, "aria-hidden": "true" });
    const button = (label, iconName, onclick, extra = {}) =>
      el("button", { type: "button", class: "lima-mini-icon", title: label, "aria-label": label.replace(/ \(.*\)$/, ""), onclick, ...extra }, glyph(iconName));

    // MARK: Header
    const back = button("Back (⌘[)", "arrow", () => gBrowser.goBack(), { "data-flip": "" });
    const forward = button("Forward (⌘])", "arrow", () => gBrowser.goForward());
    const reload = button("Reload (⌘R)", "redo", () => gBrowser.selectedBrowser.isNavigating ? gBrowser.stop() : gBrowser.reload());
    const nav = el("div", { class: "lima-mini-nav", hidden: true }, back, forward, reload);
    const source = el("span", { class: "lima-mini-source", hidden: true });
    const identity = el("button", { type: "button", class: "lima-mini-identity", "aria-label": "Site information" });
    const siteText = el("span", { class: "lima-mini-site" });
    const shown = el("span", { class: "lima-mini-shown", title: "Show the full address (⌘L)" }, siteText);
    const field = el("input", { class: "lima-mini-field", type: "text", spellcheck: "false", "aria-label": "Address", hidden: true });
    const address = el("div", { class: "lima-mini-address", role: "group", "aria-label": "Site" }, identity, shown, field);
    const reader = button("Reader", "reader", () => toggleReader(), { "aria-pressed": "false", "data-wide": "" });
    const quick = el("button", { type: "button", class: "lima-mini-mode-quick", onclick: () => setMode("quick") }, "Quick");
    const keepLabel = el("span", { class: "lima-mini-mode-label" }, "Keep");
    const keep = el("button", { type: "button", class: "lima-mini-mode-keep", onclick: () => setMode(state.mode === "kept" ? "quick" : "kept", "you") },
      glyph("pin"), keepLabel);
    const mode = el("div", { class: "lima-mini-mode", role: "group", "aria-label": "Quick or Kept" }, quick, keep);
    const save = el("button", { type: "button", class: "lima-mini-save", title: "Save (⌘S)", "aria-haspopup": "menu", onclick: event => openSaveMenu(event.currentTarget) },
      glyph("bookmark"), el("span", { class: "lima-mini-save-label" }, "Save"));
    // Outlined: the way out of Mini Lima, not a filled primary.
    const handoff = el("button", { type: "button", class: "lima-mini-handoff", title: "Open in Lima (⌘O)", "aria-label": "Open in Lima", onclick: () => moveToMain() },
      glyph("lima"), el("span", { class: "lima-mini-handoff-label" }, "Open in Lima"));
    const more = button("More", "more", event => openMoreMenu(event.currentTarget));
    const bar = el("div", { id: "lima-mini-bar", role: "toolbar", "aria-label": "Mini Lima" },
      nav, source, address,
      el("div", { class: "lima-mini-actions" }, reader, mode, save, handoff, more));
    const hint = el("div", { id: "lima-mini-hint", role: "status", hidden: true });
    const keys = el("div", { id: "lima-mini-keys", hidden: true, "aria-label": "Keys" });
    const dock = el("div", { id: "lima-dock-float", class: "lima-mini-dock" });
    const box = doc.getElementById("tabbrowser-tabbox");
    box?.parentNode.insertBefore(bar, box);
    (doc.getElementById("browser") ?? root).append(hint, keys);
    root.append(dock);
    const stack = win.limaMiniStack = installStack(win, { el, glyph });

    // MARK: The site: its name, the full address on click or ⌘L
    const secure = () => gBrowser.securityUI?.state & Ci.nsIWebProgressListener.STATE_IS_SECURE;
    function paint() {
      const spec = gBrowser.currentURI?.spec ?? "";
      const site = siteName(spec);
      siteText.textContent = site;
      address.title = spec.startsWith("about:lima") ? "" : spec;
      const kind = spec.startsWith("about:") && !spec.startsWith("about:reader") ? "page" : secure() ? "secure" : /^http:/.test(spec) ? "insecure" : "page";
      identity.dataset.kind = kind;
      identity.replaceChildren(glyph(kind === "insecure" ? "warning" : kind === "secure" ? "lock" : "globe"));
      identity.title = kind === "secure" ? `Connection to ${site} is secure` : kind === "insecure" ? `Connection to ${site} isn't secure` : "Site information";
      // Back, forward and reload once you've moved inside this card.
      nav.hidden = !navShown({ canGoBack: gBrowser.canGoBack, canGoForward: gBrowser.canGoForward });
      back.disabled = !gBrowser.canGoBack;
      forward.disabled = !gBrowser.canGoForward;
      const loading = gBrowser.selectedBrowser.isNavigating;
      reload.replaceChildren(glyph(loading ? "close" : "redo"));
      reload.title = loading ? "Stop" : "Reload (⌘R)";
      // Where it came from.
      source.hidden = !state.app?.name;
      source.textContent = state.app?.name ?? "";
      source.title = state.app?.name ? `Opened from ${state.app.name}` : "";
      const page = spec !== START && spec !== "about:blank";
      handoff.disabled = save.disabled = !page;
      // Reader: on articles, and pressed while reading.
      const reading = spec.startsWith("about:reader");
      reader.disabled = !reading && !gBrowser.selectedBrowser.isArticle;
      reader.setAttribute("aria-pressed", String(reading));
      reader.title = reading ? "Leave Reader" : reader.disabled ? "Reader (this page isn't an article)" : "Reader";
      // Quick or Kept.
      const view = modeView(state.mode, state.keptBy, { app: state.app?.name });
      root.setAttribute("lima-mini-mode", state.mode);
      quick.setAttribute("aria-pressed", String(!view.kept));
      quick.title = view.quickTitle;
      keep.setAttribute("aria-pressed", String(view.kept));
      keep.title = view.keepTitle;
      keepLabel.textContent = view.keepLabel;
      const tab = gBrowser.selectedTab;
      win.document.title = tab?.label && spec !== START ? `${tab.label} — Mini Lima` : "Mini Lima";
    }
    identity.addEventListener("click", () => {
      try { (win.BrowserCommands?.pageInfo?.bind(win.BrowserCommands) ?? win.BrowserPageInfo)(gBrowser.selectedBrowser.currentURI.spec, "securityTab", null, gBrowser.selectedBrowser.browsingContext); } catch (error) { log(error); }
    });
    function editAddress() {
      const spec = gBrowser.currentURI?.spec ?? "";
      field.value = spec === START ? "" : spec;
      shown.hidden = true;
      field.hidden = false;
      address.dataset.editing = "";
      field.focus();
      field.select();
    }
    function stopEditing() {
      field.hidden = true;
      shown.hidden = false;
      delete address.dataset.editing;
    }
    shown.addEventListener("click", editAddress);
    field.addEventListener("blur", stopEditing);
    field.addEventListener("keydown", async event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); stopEditing(); gBrowser.selectedBrowser.focus(); }
      if (event.key !== "Enter") return;
      event.preventDefault();
      const text = field.value.trim();
      if (!text) return;
      let target = LimaMini.destination(text);
      if (!target) {
        try {
          const { SearchService } = ChromeUtils.importESModule("moz-src:///toolkit/components/search/SearchService.sys.mjs");
          target = (await SearchService.getDefault()).getSubmission(text).uri.spec;
        } catch (error) { log(error); return; }
      }
      stopEditing();
      gBrowser.selectedBrowser.fixupAndLoadURIString(target, { triggeringPrincipal: system() });
      gBrowser.selectedBrowser.focus();
    });
    function toggleReader() {
      try { win.AboutReaderParent.toggleReaderMode({ target: gBrowser.selectedBrowser }); } catch (error) { log(error); }
    }

    // MARK: Quick or Kept. Kept stays until you close it; typing into the
    // page, media, a download or a sign-in window keep it by themselves,
    // and the switch shows it.
    function setMode(next, reason = "you") {
      if (next === state.mode && (next === "quick" || state.keptBy === reason)) return;
      // Your own Quick or Keep teaches on-device learning (when it's on).
      if (reason === "you") learnMode(modeLesson({ mode: state.mode, keptBy: state.keptBy }, next));
      state.mode = next;
      state.keptBy = next === "kept" ? reason : "";
      state.pinned = next === "kept";
      paint();
      if (next === "kept" && reason !== "you") log(`kept (${reason})`);
    }
    function keepFor(reason) {
      if (state.mode === "kept") return;
      setMode("kept", reason);
      showHint(modeView("kept", reason, { app: state.app?.name }).keepTitle);
    }
    const pageURL = () => gBrowser.currentURI?.spec ?? "";
    function learnMode(lesson) {
      if (!lesson) return;
      lazy.LimaLearning.choseMiniMode(win, { app: state.app, url: pageURL(), ...lesson }).catch(() => {});
      // Keeping a page here is reading its site in Mini Lima.
      if (lesson.mode === "kept" && lesson.amount >= 1) lazy.LimaLearning.routed(win, pageURL(), "mini").catch(() => {});
    }
    win.addEventListener("keydown", event => {
      const inPage = event.target?.localName === "browser" || event.target?.closest?.("browser");
      if (inPage && !event.metaKey && !event.ctrlKey && (event.key.length === 1 || event.key === "Backspace")) {
        state.dirty = true;
        keepFor("typing");
      }
    }, true);
    gBrowser.tabContainer.addEventListener("TabAttrModified", event => {
      if (event.detail?.changed?.includes("soundplaying") && event.target.hasAttribute("soundplaying")) keepFor("media");
      if (event.detail?.changed?.some(name => ["image", "label"].includes(name))) paint();
    });

    // MARK: Putting it away, safely
    const downloading = () => {
      try {
        const { DownloadsCommon } = ChromeUtils.importESModule("moz-src:///browser/components/downloads/DownloadsCommon.sys.mjs");
        return DownloadsCommon.getData(win).downloads?.some?.(download => !download.stopped) ?? false;
      } catch { return false; }
    };
    const popupsOpen = () => lazy.BrowserWindowTracker.getOrderedWindows({ private: false }).some(other => other !== win && other.opener?.top === win);
    function safeToDismiss() {
      if (downloading()) { keepFor("download"); return false; }
      if (popupsOpen()) { keepFor("popup"); return false; }
      return !state.dirty && state.mode === "quick";
    }
    function showHint(text) {
      hint.textContent = text;
      hint.hidden = !text;
      win.clearTimeout(win.limaMiniHintTimer);
      win.limaMiniHintTimer = win.setTimeout(() => { hint.hidden = true; }, 2600);
    }
    function close() {
      if (state.closing) return;
      state.closing = true;
      const spec = gBrowser.currentURI?.spec;
      if (spec && spec !== START && !spec.startsWith("about:")) Services.prefs.setStringPref(PREFS.lastClosed, spec);
      const giveBack = state.external && bool(PREFS.restoreFocus, true);
      win.close();
      if (giveBack) lazy.LimaBridge.request("system.activatePrevious").catch(() => {});
    }
    /** Esc: the page you're on goes (to Browsing Rewind), the one after it
     * (or before it) comes up, and Mini Lima goes with the last. */
    function dismissCard() {
      const cards = cardsOf(gBrowser);
      if (cards.length <= 1) { close(); return; }
      stack.closePage(gBrowser.selectedTab);
      stack.paint();
    }
    function dismiss(how) {
      if (safeToDismiss()) {
        if (how === "escape") { learnMode(modeLesson({ mode: state.mode }, "quick", "dismissed")); dismissCard(); }
        else close();
        return;
      }
      if (how === "escape") showHint(state.dirty ? "This page has your input, so it's kept. ⌘W closes it." : `${modeView("kept", state.keptBy).keepTitle}`);
    }
    // Escape, only when the page didn't use it (it arrives here last):
    // Firefox's Escape key element stops loading; Mini Lima takes it over.
    // Zen leaves that element without a key, so Mini Lima gives it Escape.
    const escapeKey = doc.getElementById("key_stop");
    if (escapeKey) {
      if (!escapeKey.hasAttribute("keycode")) escapeKey.setAttribute("keycode", "VK_ESCAPE");
      escapeKey.removeAttribute("command");
      escapeKey.addEventListener("command", () => {
        if (gBrowser.selectedBrowser.isNavigating) { gBrowser.stop(); return; }
        if (doc.fullscreenElement || win.fullScreen) return;
        dismiss("escape");
      });
    }
    // Clicking away from a Quick Mini Lima puts it away when that loses nothing.
    win.addEventListener("deactivate", () => {
      if (state.mode !== "quick" || Services.prefs.getStringPref(PREFS.outside, "dismiss") !== "dismiss") return;
      win.setTimeout(() => {
        if (state.closing || Services.focus.activeWindow === win || !safeToDismiss()) return;
        // Not while one of its own windows (a sign-in popup, a dialog) is in front.
        if (Services.focus.activeWindow?.opener?.top === win) return;
        close();
      }, 180);
    });

    // MARK: Open in Lima: the page moves, live (history, scroll, sign-in,
    // form contents and playback travel with it), into your main window;
    // its card flies into the sidebar and the row flashes lime.
    async function moveToMain({ select = true } = {}) {
      let main = mainWindow();
      const tab = gBrowser.selectedTab;
      if (!tab || handoff.disabled) return null;
      if (!main) { win.OpenBrowserWindow(); main = mainWindow(); }
      if (!main) return null;
      const from = { left: win.mozInnerScreenX, top: win.mozInnerScreenY + 44, width: win.innerWidth, height: win.innerHeight - 44 };
      // You wanted this site in a full tab, not Mini Lima.
      lazy.LimaLearning.routed(win, tab.linkedBrowser?.currentURI?.spec ?? "", "tab", "mini").catch(() => {});
      const picture = await pictureOf(win, tab).catch(() => null);
      // Every page in this Mini Lima goes together; the one you're on is selected.
      const others = cardsOf(gBrowser).filter(item => item !== tab && !["about:blank", START].includes(item.linkedBrowser?.currentURI?.spec));
      state.closing = true;
      const moved = main.gBrowser.adoptTab(tab, { selectTab: select });
      for (const item of others) main.gBrowser.adoptTab(item, { selectTab: false });
      if (!moved) { state.closing = false; return null; }
      if (select) {
        lazy.LimaFocusGuard.permit();
        main.focus();
      }
      LimaMini.lastHandoff = { animated: !!flyIntoSidebar(main, moved, { from, picture }), at: Date.now() };
      return moved;
    }

    // MARK: Save (⌘S): Read Later, into a folder, or to a note.
    function menu(anchor, fill) {
      const popup = doc.createXULElement("menupopup");
      fill(popup);
      (doc.getElementById("mainPopupSet") ?? root).append(popup);
      popup.addEventListener("popuphidden", event => { if (event.target === popup) popup.remove(); });
      popup.openPopup(anchor, "after_end");
      return popup;
    }
    const menuItem = (label, run, { key = "", image = "" } = {}) => {
      const node = doc.createXULElement("menuitem");
      node.setAttribute("label", label);
      if (key) node.setAttribute("acceltext", key);
      if (image) { node.classList.add("menuitem-iconic", "lima-menuitem"); node.setAttribute("image", ICON(image)); }
      node.addEventListener("command", () => { Promise.resolve().then(run).catch(error => saved(`Couldn't save it: ${error.message ?? error}`, "bad")); });
      return node;
    };
    function saved(text, tone = "ok") {
      LimaMini.lastSave = { text, tone, at: Date.now() };
      // Saving here is reading the site in Mini Lima.
      if (tone === "ok") lazy.LimaLearning.routed(win, pageURL(), "mini").catch(() => {});
      showHint(text);
    }
    function openSaveMenu(anchor = save) {
      if (save.disabled) return null;
      const main = mainWindow();
      return menu(anchor, popup => {
        popup.id = "lima-mini-save-menu";
        popup.append(menuItem("Read Later", () => readLater(), { key: "⌘S", image: "bookmark" }));
        // Your folders, nested as in the sidebar.
        const folders = doc.createXULElement("menu");
        folders.setAttribute("label", "Save to Folder");
        folders.classList.add("menu-iconic", "lima-menuitem");
        folders.setAttribute("image", ICON("folder"));
        const list = doc.createXULElement("menupopup");
        folders.append(list);
        folders.disabled = !main || !lazy.folderTree(main, list, { choose: folder => saveToFolder(folder) });
        popup.append(folders,
          menuItem("Append to Note…", () => toNote({ append: true }), { image: "note" }),
          menuItem("Save to Notebook", () => toNote({ append: false }), { image: "notebook" }));
      });
    }
    /** Read Later: in your Reading List (with a copy for offline), and out of Mini Lima. */
    async function readLater() {
      const tab = gBrowser.selectedTab;
      const several = cardsOf(gBrowser).length > 1;
      tab.setAttribute("lima-unrecorded", "");
      await lazy.LimaReading.readLater(win, tab);
      saved("Saved to Reading List");
      if (!several) win.setTimeout(close, 900);
    }
    /** Into one of your folders, as a page you keep there. */
    async function saveToFolder(folder) {
      const main = mainWindow();
      if (!main || !folder) return;
      const title = gBrowser.selectedTab.label;
      const several = cardsOf(gBrowser).length > 1;
      const tab = gBrowser.selectedTab;
      if (several) { const below = cardsOf(gBrowser).filter(item => item !== tab).at(-1); if (below) gBrowser.selectedTab = below; }
      else state.closing = true;
      const moved = main.gBrowser.adoptTab(tab, { selectTab: false });
      if (!moved) throw new Error("The page couldn't move.");
      await lazy.act(main, "Save to Folder", () => lazy.LimaTabCleanup.moveRows(main, [moved],
        { parent: folder.id, space: lazy.LimaZen.activeSpaceId(main), pinned: true }),
      () => ({ title: "Saved to folder", detail: `${title} in ${folder.label || "your folder"}` }));
      main.requestAnimationFrame(() => { try { lazy.LimaSignal.flash(folder); } catch {} });
      LimaMini.lastSave = { text: `Saved in ${folder.label}`, tone: "ok", at: Date.now(), folder: folder.id };
      if (!several) win.close(); else saved(`Saved in ${folder.label || "your folder"}`);
    }
    /** Save to Notebook (a new note) or Append to Note… (one you pick). */
    async function toNote({ append }) {
      const note = await lazy.LimaNotebook.captureFromMenu(win, { browser: gBrowser.selectedBrowser, article: !!gBrowser.selectedBrowser.isArticle, append });
      if (note) saved(append ? `Added to “${note.title}”` : `Saved to Notebook: “${note.title}”`);
    }

    function openMoreMenu(anchor) {
      menu(anchor, popup => popup.append(
        menuItem("Find in Page…", () => win.gLazyFindCommand("onFindCommand"), { key: "⌘F" }),
        doc.createXULElement("menuseparator"),
        menuItem("Zoom In", () => win.FullZoom.enlarge(), { key: "⌘+" }),
        menuItem("Zoom Out", () => win.FullZoom.reduce(), { key: "⌘−" }),
        menuItem("Actual Size", () => win.FullZoom.reset(), { key: "⌘0" }),
        doc.createXULElement("menuseparator"),
        menuItem("Copy Link", () => win.gZenCommonActions.copyCurrentURLToClipboard(), { key: "⇧⌘C" }),
        menuItem("Share…", () => sharePage(anchor)),
        menuItem("Print…", () => win.PrintUtils.startPrintWindow(gBrowser.selectedBrowser.browsingContext), { key: "⌘P" }),
        menuItem("Downloads", () => moveToMainURL("about:downloads")),
        doc.createXULElement("menuseparator"),
        menuItem("Close Mini Lima", () => close(), { key: "⌘W" })));
    }
    function sharePage(anchor) {
      const uri = gBrowser.currentURI;
      const rect = anchor.getBoundingClientRect();
      try { Services.zen.share(uri, "", "", rect.left, win.innerHeight - rect.bottom, rect.width, rect.height); } catch (error) { log(error); }
    }
    function moveToMainURL(url) {
      const main = mainWindow();
      if (!main) return;
      main.gBrowser.selectedTab = main.gBrowser.addTrustedTab(url);
      main.focus();
    }

    // MARK: Key hints, the first few times.
    const uses = Services.prefs.getIntPref(PREFS.hintUses, 0);
    const hints = keyHints(uses, { enabled: bool(PREFS.hints, true) });
    if (hints.length) {
      Services.prefs.setIntPref(PREFS.hintUses, uses + 1);
      keys.replaceChildren(...hints.map(([key, label]) => el("span", {}, el("kbd", {}, key), ` ${label}`)));
      keys.hidden = false;
      root.setAttribute("lima-mini-keys", "");
    }

    // MARK: Wiring
    gBrowser.addProgressListener({
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      onLocationChange: () => paint(),
      onStateChange: (progress, request, flags) => {
        paint();
        // Reader knows a page is an article a moment after it loads.
        if (flags & Ci.nsIWebProgressListener.STATE_STOP) win.setTimeout(paint, 700);
      },
      onSecurityChange: () => paint(),
    });
    gBrowser.tabContainer.addEventListener("TabSelect", () => paint());
    paint();
    // Seen: no need to come forward later.
    win.addEventListener("activate", () => {
      const waiting = state.unseen;
      state.unseen = null;
      if (waiting) arrived(waiting);
    });
    // A page arrived while you were away: where it came from.
    function arrived({ joined = false, app = "" } = {}) {
      const text = joined ? arrivalHint({ app, joined }) : arrivalHint({ app });
      if (text) showHint(text);
    }

    // New tabs (target=_blank, sign-in pop-ups' follow-ups) stay here as
    // cards; nothing is pushed into your main window on its own.
    wrapLinkHandler(win, (original, uri, openWindowInfo, where, flags, principal, csp) =>
      original.openURI(uri, openWindowInfo, where, flags & ~Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL, principal, csp));
    // Its own windows (a sign-in popup, Page Info) come up with it, over a
    // full-screen app too, and keep it open while they're there.
    const watcher = (subject, topic) => {
      if (topic !== "domwindowopened" || state.closing) return;
      // The opener is known as it's made; a panel before it's first shown.
      try {
        if (subject.opener?.top !== win) return;
        LimaMiniPanel.prepare(subject);
        keepFor("popup");
      } catch {}
    };
    Services.ww.registerNotification(watcher);
    win.addEventListener("unload", () => Services.ww.unregisterNotification(watcher), { once: true });

    // Override: Mini Lima (opt-in) has its own address field and Save, so ⌘L
    // edits it, ⌘S saves and ⌘T opens a card here; ⌘O hands the page to a
    // main window. ⌘[ ⌘] are Firefox's own Back and Forward keys.
    win.addEventListener("keydown", event => {
      const meta = event.metaKey && !event.ctrlKey && !event.altKey;
      if (meta && !event.shiftKey && event.code === "KeyO") { event.preventDefault(); moveToMain(); }
      else if (meta && !event.shiftKey && event.code === "KeyS") { event.preventDefault(); event.stopPropagation(); openSaveMenu(); }
      else if (meta && !event.shiftKey && event.code === "KeyL") { event.preventDefault(); editAddress(); }
      else if (meta && event.shiftKey && event.code === "Backslash") { event.preventDefault(); stack.focusRow(); }
      // Between pages: ⌘1–9, ⌃Tab and ⌃⇧Tab, ⌘⇧[ and ⌘⇧].
      else if (meta && !event.shiftKey && /^Digit[1-9]$/.test(event.code)) { if (stack.pick(Number(event.code.slice(5)))) { event.preventDefault(); event.stopPropagation(); } }
      else if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === "Tab") { if (stack.step(event.shiftKey ? -1 : 1)) { event.preventDefault(); event.stopPropagation(); } }
      else if (meta && event.shiftKey && (event.code === "BracketLeft" || event.code === "BracketRight")) { if (stack.step(event.code === "BracketRight" ? 1 : -1)) { event.preventDefault(); event.stopPropagation(); } }
      else if (meta && !event.shiftKey && event.code === "KeyT") {
        event.preventDefault();
        gBrowser.selectedTab = gBrowser.addTrustedTab(START);
      }
      else if (matchesShortcut(event)) { event.preventDefault(); LimaMini.open(); }
    }, true);
    // Remember the size you leave it at: per app for links from another
    // app, per display arrangement otherwise.
    win.addEventListener("resize", () => {
      if (!bool(PREFS.rememberSize, true)) return;
      win.clearTimeout(win.limaMiniResize);
      win.limaMiniResize = win.setTimeout(() => {
        Services.xulStore.setValue(AppConstants.BROWSER_CHROME_URL, STORE_ID, state.sizeKey, `${Math.round(win.outerWidth)}x${Math.round(win.outerHeight)}`);
      }, 400);
    });
    win.limaMiniControls = { close, dismiss, dismissCard, setMode, moveToMain, editAddress, openSaveMenu, readLater, saveToFolder, toNote, arrived, paint, state };
  },

  /** For the quick-search page: what to load for typed text. */
  destination(text) {
    const value = String(text ?? "").trim();
    if (!value) return null;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value;
    if (/^[^\s]+\.[a-z]{2,}(?:[/:?#][^\s]*)?$/i.test(value)) return `https://${value}`;
    return null; // a search: the caller asks the search engine
  },

  /** The app name Rewind keeps with a page dismissed from a Mini Lima
   * that a link from another app opened (From other apps), or null. */
  sourceFor(win) {
    const state = win?.limaMiniState;
    return state?.external ? sourceName(state.app?.name) : null;
  },
};
