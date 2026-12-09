/* Mini Lima: a transient browsing surface. Links you open from other apps
 * (Mail, Slack, Messages…) open in a compact floating window instead of
 * piling up in your sidebar: read it and dismiss it, or hand it to your main
 * window with everything intact. Temporary by default, persistent when
 * needed, transferable at any time.
 *
 * One window, three behaviours (not three modes to learn):
 *   Quick View   – the default. Escape or clicking away dismisses it, when
 *                  that loses nothing.
 *   Interactive  – entered by itself once you type into the page, play
 *                  media or download: it stays until you close it.
 *   Pinned       – the pin button: floats above other apps.
 *
 * It is an ordinary Lima window that Zen doesn't sync with your sidebar,
 * with the sidebar hidden and a 44-point toolbar in its place: back,
 * forward, reload, the site (domain first, full address on click, with its
 * connection security), share, pin, Open in Lima (with where to send it) and
 * a menu for the rest. Pages it opens in new tabs stay in it, in a strip
 * that only appears with more than one. */

import { AppConstants } from "resource://gre/modules/AppConstants.sys.mjs";
import { placeMini } from "resource://lima/ui/window-geometry.sys.mjs";
import { arrivalCue, arrivalHint } from "resource://lima/ui/mini-attention.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaFocusGuard: "resource://lima/LimaFocusGuard.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

export const PREFS = {
  external: "lima.mini.externalLinks",
  reuse: "lima.mini.reuseWindow",
  rememberSize: "lima.mini.rememberSize",
  outside: "lima.mini.outsideClick", // "dismiss" (when safe) or "keep"
  pinned: "lima.mini.pinnedByDefault",
  restoreFocus: "lima.mini.restoreFocus",
  hints: "lima.mini.hints",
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

/** Size and place for a new window on the display you're working on. */
async function geometry(opener) {
  let screen = null;
  try { screen = await lazy.LimaBridge.request("system.pointerScreen"); } catch {}
  const area = screen ?? { left: opener.screenX, top: opener.screenY, width: opener.outerWidth, height: opener.outerHeight, layout: "" };
  const key = `size:${area.layout || "default"}`;
  const stored = bool(PREFS.rememberSize, true) ? Services.xulStore.getValue(AppConstants.BROWSER_CHROME_URL, STORE_ID, key) : "";
  return { ...placeMini(area, stored), key };
}

function openWindow(opener, url, { width, height, left, top, pinned, principal, userContextId = 0 }) {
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
  const features = `chrome,dialog=no,all,width=${width},height=${height},left=${left},top=${top}${pinned ? ",alwaysontop" : ""}`;
  const win = Services.ww.openWindow(opener, AppConstants.BROWSER_CHROME_URL, null, features, args);
  // Zen keeps windows in sync with your sidebar; this one stays on its own.
  win._zenStartupSyncFlag = "unsynced";
  win.limaMini = true;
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
  // A link clicked in another app: Lima itself comes forward (Gecko's
  // focus() only orders the window front within Lima, so without this
  // Mini Lima opened behind the app you clicked in).
  if (activate) {
    // You sent this link to Lima: it may come forward (LimaFocusGuard holds
    // focus back from other moments, and the command line's permit may
    // have run out while Mini Lima opened).
    lazy.LimaFocusGuard.permit();
    activateLima();
  }
  try { win.focus(); } catch {}
  try { win.gBrowser?.selectedBrowser?.focus(); } catch {}
}

/** Makes Lima the active app, as clicking its Dock icon would. Only for
 * something you just asked for (a link you clicked, Mini Lima's shortcut). */
export function activateLima() {
  try { Cc["@mozilla.org/widget/macdocksupport;1"].getService(Ci.nsIMacDockSupport).activateApplication(true); } catch {}
}

/** A moment after a page arrives (once macOS has settled which app is in
 * front): raise Mini Lima if another Lima window covered it, or, when
 * another app is in front, bounce the Dock icon once and come forward when
 * you switch to Lima (ui/mini-attention). Then the in-window cue. */
function settleAttention(win, { joined = false, app = "", external = false, retried = false } = {}) {
  lazy.setTimeout(() => {
    if (!win || win.closed || win.limaMiniState?.closing) return;
    const active = Services.focus.activeWindow;
    const cue = arrivalCue({ appActive: !!active, miniActive: active === win });
    win.limaMiniState.lastCue = cue;
    if (cue === "raise") bringToFront(win);
    // A link you clicked: macOS sometimes hands the click's app the focus
    // back as Lima opens. Ask once more before falling back to the Dock.
    if (cue === "bounce" && external && !retried) {
      bringToFront(win, { activate: true });
      settleAttention(win, { joined, app, external, retried: true });
      return;
    }
    if (cue === "bounce") {
      // The note waits until you're looking.
      win.limaMiniState.unseen = { joined, app };
      // The focus guard keeps the Dock still otherwise; this is one you asked for.
      lazy.LimaFocusGuard.bounce(win);
      return;
    }
    win.limaMiniControls?.arrived?.({ joined, app });
  }, 400);
}

/** Lima came to the front with a Mini Lima you haven't seen yet: that's
 * what you came for, so it comes forward. */
function raiseUnseen() {
  const mini = miniWindows().find(win => win.limaMiniState?.unseen && !win.limaMiniState.closing);
  if (!mini) return;
  bringToFront(mini);
}

/** The app a link came from ("Slack"), for Mini Lima's note; "" when unknown. */
async function sourceApp(external) {
  if (!external) return "";
  const app = await lazy.LimaBridge.request("system.previousApp").catch(() => null);
  return String(app?.name ?? "").slice(0, 40);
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

  /** Opens `url` (or the quick search) in Mini Lima: the open Quick View is
   * reused, with a new temporary tab when its page has your input. */
  async open(url = START, { triggeringPrincipal = system(), external = false, pinned = bool(PREFS.pinned, false), userContextId = 0 } = {}) {
    const reusable = bool(PREFS.reuse, true) && miniWindows().find(win => win.limaMiniState && !win.limaMiniState.closing);
    if (reusable && url !== START) {
      const state = reusable.limaMiniState;
      const current = reusable.gBrowser.currentURI?.spec;
      // A page from a container tab stays in its container (LimaContainerRules).
      const otherContainer = (Number(reusable.gBrowser.selectedTab.getAttribute("usercontextid")) || 0) !== userContextId;
      if (otherContainer || state.dirty || state.hasPage || (current && current !== START && current !== "about:blank")) {
        // Zen may put a new tab on top; keep pages in the order they came.
        const last = [...reusable.gBrowser.tabs].findLast(tab => !tab.closing && !tab.hasAttribute("zen-empty-tab"));
        const tab = reusable.gBrowser.addTab(url, { triggeringPrincipal, userContextId });
        if (last) reusable.gBrowser.moveTabAfter(tab, last);
        reusable.gBrowser.selectedTab = tab;
      } else {
        reusable.gBrowser.selectedBrowser.fixupAndLoadURIString(url, { triggeringPrincipal });
      }
      const joined = state.hasPage || reusable.gBrowser.tabs.length > 1;
      state.hasPage = true;
      if (external) state.external = true;
      bringToFront(reusable, { activate: external });
      sourceApp(external).then(app => settleAttention(reusable, { joined, app, external }));
      return reusable;
    }
    const opener = mainWindow() ?? lazy.BrowserWindowTracker.getTopWindow({ private: false });
    if (!opener) return null;
    const place = await geometry(opener);
    const win = openWindow(opener, url, { ...place, pinned, principal: triggeringPrincipal, userContextId });
    win.limaMiniState = { mode: "quick", pinned, dirty: false, hasPage: url !== START, external, sizeKey: place.key, closing: false };
    // Raised and focused as soon as it can take focus, and once more when
    // its first page is in (Zen settles focus as the window starts).
    started(win).then(() => {
      bringToFront(win, { activate: external });
      sourceApp(external).then(app => settleAttention(win, { joined: false, app, external }));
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

  /** A mini window: hide the sidebar, add the toolbar, wire its behaviour. */
  setup(win) {
    const doc = win.document;
    const root = doc.documentElement;
    root.setAttribute("lima-mini", "true");
    const gBrowser = win.gBrowser;
    const state = win.limaMiniState ??= { mode: "quick", pinned: false, dirty: false, external: false, sizeKey: "size:default", closing: false };
    const el = (tag, attrs = {}, ...children) => {
      const node = doc.createElementNS(HTML, tag);
      for (const [key, value] of Object.entries(attrs)) {
        if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
        else if (value !== false && value != null) node.setAttribute(key, value === true ? "" : value);
      }
      node.append(...children);
      return node;
    };
    const glyph = name => el("span", { class: "lima-mini-glyph", style: `mask-image: url("${ICON(name)}")`, "aria-hidden": "true" });
    const button = (label, iconName, onclick, extra = {}) =>
      el("button", { type: "button", class: "lima-mini-icon", title: label, "aria-label": label, onclick, ...extra }, glyph(iconName));

    // MARK: Toolbar
    const back = button("Back (⌘[)", "arrow", () => gBrowser.goBack(), { "data-flip": "" });
    const forward = button("Forward (⌘])", "arrow", () => gBrowser.goForward());
    const reload = button("Reload (⌘R)", "redo", () => gBrowser.selectedBrowser.isNavigating ? gBrowser.stop() : gBrowser.reload());
    const identity = el("button", { type: "button", class: "lima-mini-identity", "aria-label": "Site information" });
    const hostText = el("span", { class: "lima-mini-host" });
    const pathText = el("span", { class: "lima-mini-path" });
    const shown = el("span", { class: "lima-mini-shown" }, hostText, pathText);
    const field = el("input", { class: "lima-mini-field", type: "text", spellcheck: "false", "aria-label": "Address", hidden: true });
    const address = el("div", { class: "lima-mini-address", role: "group", "aria-label": "Address" }, identity, shown, field);
    const share = button("Share", "external", event => sharePage(event.currentTarget), { "data-wide": "" });
    const pin = button("Keep on top", "pin", () => togglePin(), { "aria-pressed": String(!!state.pinned) });
    // The label, or in a narrow window Lima's mark alone (the tooltip says it).
    const handoff = el("button", { type: "button", class: "lima-mini-handoff", title: "Open in Lima (⌘O)", "aria-label": "Open in Lima", onclick: () => moveToMain() },
      glyph("lima"), el("span", { class: "lima-mini-handoff-label" }, "Open in Lima"));
    const handoffMore = el("button", { type: "button", class: "lima-mini-handoff-more", title: "Open in… (⇧⌘O)",
      "aria-label": "Choose where to open it", onclick: event => openHandoffMenu(event.currentTarget) }, glyph("chevron"));
    const more = button("More", "more", event => openMoreMenu(event.currentTarget));
    const bar = el("div", { id: "lima-mini-bar", role: "toolbar", "aria-label": "Mini Lima" },
      el("div", { class: "lima-mini-nav" }, back, forward, reload),
      address,
      el("div", { class: "lima-mini-actions" }, share, pin, el("div", { class: "lima-mini-split" }, handoff, handoffMore), more));
    const strip = el("div", { id: "lima-mini-tabs", role: "tablist", "aria-label": "Mini Lima tabs", hidden: true });
    const hint = el("div", { id: "lima-mini-hint", role: "status", hidden: true });
    const box = doc.getElementById("tabbrowser-tabbox");
    box?.parentNode.insertBefore(bar, box);
    bar.after(strip);
    (doc.getElementById("browser") ?? root).append(hint);

    // MARK: Site identity
    const secure = () => gBrowser.securityUI?.state & Ci.nsIWebProgressListener.STATE_IS_SECURE;
    function paintAddress() {
      const uri = gBrowser.currentURI;
      const spec = uri?.spec ?? "";
      let host = "";
      let path = "";
      try {
        const url = new URL(spec);
        if (/^https?:$/.test(url.protocol)) {
          host = url.host.replace(/^www\./, "");
          path = (url.pathname === "/" ? "" : url.pathname) + url.search;
        } else if (spec.startsWith("about:lima")) host = "Mini Lima";
        else host = spec;
      } catch { host = spec; }
      hostText.textContent = host;
      pathText.textContent = path;
      address.title = spec.startsWith("about:lima") ? "" : spec;
      const kind = spec.startsWith("about:") ? "page" : secure() ? "secure" : /^http:/.test(spec) ? "insecure" : "page";
      identity.dataset.kind = kind;
      identity.replaceChildren(glyph(kind === "insecure" ? "warning" : kind === "secure" ? "key" : "globe"));
      identity.title = kind === "secure" ? `Connection to ${host} is secure` : kind === "insecure" ? `Connection to ${host} isn't secure` : "Site information";
      back.disabled = !gBrowser.canGoBack;
      forward.disabled = !gBrowser.canGoForward;
      const loading = gBrowser.selectedBrowser.isNavigating;
      reload.replaceChildren(glyph(loading ? "close" : "redo"));
      reload.title = loading ? "Stop" : "Reload (⌘R)";
      handoff.disabled = handoffMore.disabled = spec === START || spec === "about:blank";
      share.disabled = !/^https?:/.test(spec) || !Services.zen?.canShare?.();
      const tab = gBrowser.selectedTab;
      win.document.title = tab?.label && spec !== START ? `${tab.label} — Mini Lima` : "Mini Lima";
    }
    identity.addEventListener("click", () => {
      try { (win.BrowserCommands?.pageInfo?.bind(win.BrowserCommands) ?? win.BrowserPageInfo)(gBrowser.selectedBrowser.currentURI.spec, "securityTab", null, gBrowser.selectedBrowser.browsingContext); } catch (error) { log(error); }
    });

    // The address: the domain, emphasized; click (or ⌘L) to see and edit the whole URL.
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

    // MARK: Temporary tabs: a strip only when there's more than one page.
    function paintTabs() {
      const tabs = [...gBrowser.tabs].filter(tab => !tab.closing && !tab.hasAttribute("zen-empty-tab") && !tab.hidden);
      strip.hidden = tabs.length < 2;
      root.toggleAttribute("lima-mini-tabs", !strip.hidden);
      if (strip.hidden) { strip.replaceChildren(); return; }
      strip.replaceChildren(...tabs.map(tab => {
        const image = tab.getAttribute("image");
        const item = el("div", { class: "lima-mini-tab", role: "tab", "aria-selected": String(tab.selected), title: tab.label },
          image ? el("img", { src: image, alt: "" }) : glyph("globe"),
          el("span", { class: "lima-mini-tab-label" }, tab.label || "New Tab"),
          el("button", { type: "button", class: "lima-mini-tab-close", "aria-label": `Close ${tab.label}`,
            onclick: event => { event.stopPropagation(); gBrowser.removeTab(tab); } }, glyph("close")));
        item.addEventListener("click", () => { gBrowser.selectedTab = tab; });
        return item;
      }));
    }

    // MARK: Interactive mode: typing into the page, media or a download
    // means you're doing something; Mini Lima then stays until you close it.
    function becomeInteractive(reason) {
      if (state.mode === "interactive") return;
      state.mode = "interactive";
      root.setAttribute("lima-mini-mode", "interactive");
      log(`interactive (${reason})`);
    }
    win.addEventListener("keydown", event => {
      const inPage = event.target?.localName === "browser" || event.target?.closest?.("browser");
      if (inPage && !event.metaKey && !event.ctrlKey && (event.key.length === 1 || event.key === "Backspace")) {
        state.dirty = true;
        becomeInteractive("typing");
      }
    }, true);
    gBrowser.tabContainer.addEventListener("TabAttrModified", event => {
      if (event.detail?.changed?.includes("soundplaying") && event.target.hasAttribute("soundplaying")) becomeInteractive("media");
      if (event.detail?.changed?.some(name => ["image", "label"].includes(name))) { paintTabs(); paintAddress(); }
    });

    // MARK: Dismissing, safely
    const downloading = () => {
      try {
        const { DownloadsCommon } = ChromeUtils.importESModule("resource:///modules/DownloadsCommon.sys.mjs");
        return DownloadsCommon.getData(win).downloads?.some?.(download => !download.stopped) ?? false;
      } catch { return false; }
    };
    const popupsOpen = () => lazy.BrowserWindowTracker.getOrderedWindows({ private: false }).some(other => other !== win && other.opener?.top === win);
    function safeToDismiss() {
      return !state.dirty && !downloading() && !popupsOpen();
    }
    function showHint(text) {
      hint.textContent = text;
      hint.hidden = false;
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
    function dismiss(source) {
      if (state.pinned && source === "escape") { togglePin(false); return; }
      if (safeToDismiss()) { close(); return; }
      showHint(state.dirty ? "This page has your input. Press ⌘W to close it anyway." : "A download or sign-in is still going. Press ⌘W to close.");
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
    // Clicking away from a Quick View dismisses it when that loses nothing.
    win.addEventListener("deactivate", () => {
      if (state.mode !== "quick" || state.pinned || Services.prefs.getStringPref(PREFS.outside, "dismiss") !== "dismiss") return;
      win.setTimeout(() => {
        if (state.closing || Services.focus.activeWindow === win || !safeToDismiss()) return;
        // Not while one of its own windows (a sign-in popup, a dialog) is in front.
        if (Services.focus.activeWindow?.opener?.top === win) return;
        close();
      }, 180);
    });

    // MARK: Pinning: Mini Lima floats above other apps. A window can't
    // change that once open, so the page moves to a floating one (live,
    // with its history) in the same place.
    function togglePin(next = !state.pinned) {
      if (next === state.pinned) return;
      const tab = gBrowser.selectedTab;
      const floating = openWindow(win, "about:blank", { width: win.outerWidth, height: win.outerHeight, left: win.screenX, top: win.screenY, pinned: next });
      floating.limaMiniState = { ...state, pinned: next, mode: next ? "interactive" : state.mode, closing: false };
      floating.addEventListener("load", () => {
        floating.gBrowser?.tabContainer && Promise.resolve().then(() => {
          const moved = floating.gBrowser.adoptTab(tab, { selectTab: true });
          for (const blank of [...floating.gBrowser.tabs]) if (blank !== moved && blank.linkedBrowser?.currentURI?.spec === "about:blank") floating.gBrowser.removeTab(blank);
        });
      }, { once: true });
    }

    // MARK: Handoff to your main window, keeping the page live (its history,
    // scroll, sign-in, form contents and playback travel with it).
    function moveToMain({ then } = {}) {
      let main = mainWindow();
      const tab = gBrowser.selectedTab;
      if (!tab || handoff.disabled) return null;
      if (!main) { win.OpenBrowserWindow(); main = mainWindow(); }
      if (!main) return null;
      // Every page in this Mini Lima goes together; the one you're on is selected.
      const others = [...gBrowser.tabs].filter(item => item !== tab && !item.closing && !item.hasAttribute("zen-empty-tab")
        && !["about:blank", START].includes(item.linkedBrowser?.currentURI?.spec));
      const moved = main.gBrowser.adoptTab(tab, { selectTab: true });
      for (const item of others) main.gBrowser.adoptTab(item, { selectTab: false });
      if (moved) {
        main.focus();
        state.closing = true;
        then?.(main, moved);
      }
      return moved;
    }
    function openHandoffMenu(anchor) {
      const popup = doc.createXULElement("menupopup");
      const item = (label, run, key) => {
        const node = doc.createXULElement("menuitem");
        node.setAttribute("label", label);
        if (key) node.setAttribute("acceltext", key);
        node.addEventListener("command", run);
        return node;
      };
      popup.append(item("Open in Lima", () => moveToMain(), "⌘O"));
      popup.append(
        doc.createXULElement("menuseparator"),
        item("Save for Later", () => saveForLater()));
      (doc.getElementById("mainPopupSet") ?? root).append(popup);
      popup.addEventListener("popuphidden", () => popup.remove(), { once: true });
      popup.openPopup(anchor, "after_end");
    }
    async function saveForLater() {
      const uri = gBrowser.currentURI;
      try {
        const parent = lazy.PlacesUtils.bookmarks.unfiledGuid;
        let folder = (await lazy.PlacesUtils.bookmarks.search({ title: "Saved for Later" })).find(entry => entry.type === lazy.PlacesUtils.bookmarks.TYPE_FOLDER);
        folder ??= await lazy.PlacesUtils.bookmarks.insert({ parentGuid: parent, type: lazy.PlacesUtils.bookmarks.TYPE_FOLDER, title: "Saved for Later" });
        await lazy.PlacesUtils.bookmarks.insert({ parentGuid: folder.guid, url: uri.spec, title: gBrowser.selectedTab.label || uri.spec });
        showHint("Saved in Bookmarks → Saved for Later");
        win.setTimeout(close, 900);
      } catch (error) { showHint(`Couldn't save it: ${error.message}`); }
    }
    function sharePage(anchor) {
      const uri = gBrowser.currentURI;
      const rect = anchor.getBoundingClientRect();
      try { Services.zen.share(uri, "", "", rect.left, win.innerHeight - rect.bottom, rect.width, rect.height); } catch (error) { log(error); }
    }
    function openMoreMenu(anchor) {
      const popup = doc.createXULElement("menupopup");
      const item = (label, run, key) => {
        const node = doc.createXULElement("menuitem");
        node.setAttribute("label", label);
        if (key) node.setAttribute("acceltext", key);
        node.addEventListener("command", () => { try { run(); } catch (error) { log(error); } });
        return node;
      };
      popup.append(
        item("Find in Page…", () => win.gLazyFindCommand("onFindCommand"), "⌘F"),
        item("Reader View", () => win.AboutReaderParent.toggleReaderMode({ target: gBrowser.selectedBrowser })),
        doc.createXULElement("menuseparator"),
        item("Zoom In", () => win.FullZoom.enlarge(), "⌘+"),
        item("Zoom Out", () => win.FullZoom.reduce(), "⌘−"),
        item("Actual Size", () => win.FullZoom.reset(), "⌘0"),
        doc.createXULElement("menuseparator"),
        item("Copy Link", () => win.gZenCommonActions.copyCurrentURLToClipboard(), "⇧⌘C"),
        // Share's button hides in a narrow window; it's here then.
        ...(share.checkVisibility() || share.disabled ? [] : [item("Share…", () => sharePage(anchor))]),
        item("Print…", () => win.PrintUtils.startPrintWindow(gBrowser.selectedBrowser.browsingContext), "⌘P"),
        item("Downloads", () => moveToMainURL("about:downloads")),
        doc.createXULElement("menuseparator"),
        item("Close Mini Lima", () => close(), "⌘W"));
      (doc.getElementById("mainPopupSet") ?? root).append(popup);
      popup.addEventListener("popuphidden", () => popup.remove(), { once: true });
      popup.openPopup(anchor, "after_end");
    }
    function moveToMainURL(url) {
      const main = mainWindow();
      if (!main) return;
      main.gBrowser.selectedTab = main.gBrowser.addTrustedTab(url);
      main.focus();
    }

    // MARK: Wiring
    gBrowser.addProgressListener({
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      onLocationChange: () => paintAddress(),
      onStateChange: () => paintAddress(),
      onSecurityChange: () => paintAddress(),
    });
    gBrowser.tabContainer.addEventListener("TabSelect", () => { paintAddress(); paintTabs(); });
    gBrowser.tabContainer.addEventListener("TabOpen", () => win.setTimeout(paintTabs, 0));
    gBrowser.tabContainer.addEventListener("TabClose", () => win.setTimeout(paintTabs, 0));
    paintAddress();
    paintTabs();
    root.setAttribute("lima-mini-mode", state.mode);
    pin.setAttribute("aria-pressed", String(!!state.pinned));
    root.toggleAttribute("lima-mini-pinned", !!state.pinned);
    // Seen: no need to come forward later.
    win.addEventListener("activate", () => {
      const waiting = state.unseen;
      state.unseen = null;
      if (waiting) arrived(waiting);
    });
    // A page arrived (settleAttention): where it came from, and a brief ring
    // on its tab when it joined pages already here. The shortcuts the first time.
    let hinted = false;
    function arrived({ joined = false, app = "" } = {}) {
      const text = arrivalHint({ app, joined, first: !hinted && bool(PREFS.hints, true) });
      hinted = true;
      if (text) showHint(text);
      if (!joined) return;
      const tab = strip.querySelector('.lima-mini-tab[aria-selected="true"]');
      if (!tab) return;
      tab.removeAttribute("data-arrived");
      // (Read layout so the ring starts over for a second page in a row.)
      void tab.offsetWidth;
      tab.setAttribute("data-arrived", "");
      win.setTimeout(() => tab.removeAttribute("data-arrived"), 1400);
    }

    // New tabs (target=_blank, sign-in pop-ups' follow-ups) stay here as
    // temporary tabs; nothing is pushed into your main window on its own.
    wrapLinkHandler(win, (original, uri, openWindowInfo, where, flags, principal, csp) =>
      original.openURI(uri, openWindowInfo, where, flags & ~Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL, principal, csp));

    // Override: Mini Lima (opt-in) has its own address field, so ⌘L edits it
    // and ⌘T opens a tab here; ⌘O and ⇧⌘O hand the page to a main window.
    win.addEventListener("keydown", event => {
      const meta = event.metaKey && !event.ctrlKey;
      if (meta && !event.altKey && !event.shiftKey && event.code === "KeyO") { event.preventDefault(); moveToMain(); }
      else if (meta && !event.altKey && event.shiftKey && event.code === "KeyO") { event.preventDefault(); openHandoffMenu(handoffMore); }
      else if (meta && !event.altKey && !event.shiftKey && event.code === "KeyL") { event.preventDefault(); editAddress(); }
      else if (meta && !event.altKey && !event.shiftKey && event.code === "KeyT") {
        event.preventDefault();
        gBrowser.selectedTab = gBrowser.addTrustedTab(START);
      }
      else if (matchesShortcut(event)) { event.preventDefault(); LimaMini.open(); }
    }, true);
    // Remember the size you leave it at, per display arrangement.
    win.addEventListener("resize", () => {
      if (!bool(PREFS.rememberSize, true)) return;
      win.clearTimeout(win.limaMiniResize);
      win.limaMiniResize = win.setTimeout(() => {
        Services.xulStore.setValue(AppConstants.BROWSER_CHROME_URL, STORE_ID, state.sizeKey, `${Math.round(win.outerWidth)}x${Math.round(win.outerHeight)}`);
      }, 400);
    });
    win.limaMiniControls = { close, dismiss, togglePin, moveToMain, editAddress, arrived, state };
  },

  /** For the quick-search page: what to load for typed text. */
  destination(text) {
    const value = String(text ?? "").trim();
    if (!value) return null;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value;
    if (/^[^\s]+\.[a-z]{2,}(?:[/:?#][^\s]*)?$/i.test(value)) return `https://${value}`;
    return null; // a search: the caller asks the search engine
  },
};
