/* Shift-click opens a link in Zen's Glance (Zen's own key, kept by Lima and
 * switchable in Settings → Browsing → Advanced: `lima.glance.shiftClick`).
 * ⌘-click still opens a background tab, and ⌥-click stays Zen's split view.
 *
 * ⌥-click previews links in Zen's Glance on search result pages and pages
 * that are mostly lists of links (Settings → Browsing → Advanced, off by
 * default: `lima.glance.linkLists`).
 *
 * Glance opens through Zen's own API (gZenGlanceManager.openGlance). Zen's
 * own Glance key (⇧ by default) keeps working everywhere. Zen gives ⌥-click
 * to "open in split view"; with the setting on, and only on those pages,
 * that click previews instead. Everywhere else, and for a plain click,
 * nothing changes. While the setting is off nothing listens to pages.
 *
 * Pop-ups: a page's own new windows and new-tab links (window.open,
 * target=_blank) open in Glance over the page, sized pop-ups included, and
 * never as a new window or an Essential (`lima.glance.popups`, on). The
 * Glance is a real tab, so window.opener, postMessage and window.close()
 * keep working for sign-in pop-ups. ⌘-click and middle-click still open a
 * background tab, and a page's pop-up is no longer blocked. */

const PREF = "lima.glance.linkLists";
const POPUPS = "lima.glance.popups";
/** Shift-click opens a link in Glance (Settings → Browsing → Advanced). */
export const SHIFT_CLICK = "lima.glance.shiftClick";
const ZEN_ACTIVATION = "zen.glance.activation-method";
/** Zen 1.25.1 renamed it, and its migration sets ⌥ for profiles that never
 * chose. Lima's switch is the only Glance key setting (Zen's settings open
 * Lima's), so it sets this one. "none" turns Zen's click trigger off. */
const ZEN_MODIFIERS = "zen.glance.activation-modifiers";
/** A tab a page opened can't turn into an Essential in this long. */
const ESSENTIAL_GUARD_MS = 3000;
const ACTOR = "LimaGlanceLinks";
const PENDING_MS = 1500;
let observing = false;
let registered = false;

function sync() {
  const on = Services.prefs.getBoolPref(PREF, false);
  if (on && !registered) {
    ChromeUtils.registerWindowActor(ACTOR, {
      parent: { esModuleURI: "resource://lima/actors/LimaGlanceLinksParent.sys.mjs" },
      child: {
        esModuleURI: "resource://lima/actors/LimaGlanceLinksChild.sys.mjs",
        events: { mousedown: { capture: true }, click: { capture: true } },
      },
      matches: ["http://*/*", "https://*/*"],
      messageManagerGroups: ["browsers"],
      safeForUntrustedWebProcess: true,
    });
    registered = true;
  } else if (!on && registered) {
    ChromeUtils.unregisterWindowActor(ACTOR);
    registered = false;
  }
}

const windowOf = browser => browser?.ownerDocument?.defaultView;

/** Whether Glance takes a tab a page just opened in the foreground. `owner`
 * is the page's tab (Firefox sets it only for foreground opens, so ⌘-click
 * and middle-click, which open in the background, keep their tab). */
export function popupGoesToGlance({ enabled, owner, tab, url, ownerInGlance = false, glanceOpen = false }) {
  if (!enabled || !owner || owner === tab || ownerInGlance || glanceOpen) return false;
  // A pop-up often starts blank and then goes to its sign-in page.
  return !url || url === "about:blank" || /^(https?|file):/i.test(url);
}

function installPopups(win) {
  const glance = win?.gZenGlanceManager;
  if (!glance?.shouldOpenTabInGlance || win.limaGlancePopups) return;
  win.limaGlancePopups = true;
  const original = glance.shouldOpenTabInGlance;
  // Override: Zen previews only an Essential's links to other sites. Every
  // tab a page opens for itself (Zen calls this only for those) opens in
  // Glance, so pop-ups never become new windows or Essentials.
  glance.shouldOpenTabInGlance = function (tab, uri) {
    guardEssential(win, tab);
    const owner = tab?.owner;
    // A page that already has a Glance open keeps it; Zen opens one at a time.
    const glanceOpen = !!owner?.hasAttribute("glance-id");
    if (popupGoesToGlance({ enabled: Services.prefs.getBoolPref(POPUPS, true), owner, tab, url: uri?.spec ?? "",
      ownerInGlance: !!owner?.hasAttribute("zen-glance-tab"), glanceOpen })) return true;
    return original.call(this, tab, uri);
  };
}

/** Glance from the keyboard. Zen closes a Glance with Esc while the page has
 * focus and opens it as a tab with ⌘O; Lima adds Esc while focus is in the
 * sidebar or toolbar (not while you type in a field or a menu is open),
 * and names Zen's three Glance buttons with their keys, for the pointer
 * and VoiceOver alike. */
const GLANCE_BUTTONS = [
  [".zen-glance-sidebar-close", "Close Glance (Esc)"],
  [".zen-glance-sidebar-open", "Open as Tab (⌘O)"],
  [".zen-glance-sidebar-split", "Open in Split View"],
];

export function glanceKeyCloses(event, { glanceOpen, editable, menuOpen }) {
  return event.key === "Escape" && glanceOpen && !editable && !menuOpen && !event.defaultPrevented
    && !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey;
}

function installGlanceKeys(win) {
  if (win.limaGlanceKeys) return;
  win.limaGlanceKeys = true;
  const doc = win.document;
  const template = doc.getElementById("zen-glance-sidebar-template");
  for (const [selector, label] of GLANCE_BUTTONS) {
    const button = template?.content?.querySelector(selector);
    if (!button) continue;
    button.setAttribute("tooltiptext", label);
    button.setAttribute("aria-label", label);
  }
  win.addEventListener("keydown", event => {
    const target = event.composedTarget ?? event.target;
    // A page's own Esc is Zen's (ZenContentHandlerChild), which asks first if you typed.
    const editable = !!target?.closest?.("input, textarea, [contenteditable], #urlbar, findbar, moz-input-search, browser")
      || target?.isContentEditable;
    const menuOpen = !!doc.querySelector("menupopup[open], panel[panelopen='true']:not(#tab-preview-panel)");
    const glanceOpen = !!win.gBrowser?.selectedTab?.hasAttribute("zen-glance-tab");
    if (!glanceKeyCloses(event, { glanceOpen, editable, menuOpen })) return;
    // Zen's own Glance close (with its "unsaved?" check).
    doc.getElementById("cmd_zenGlanceClose")?.doCommand();
    event.preventDefault();
  });
}

/** A tab a page opened never stays an Essential, however it got there. */
function guardEssential(win, tab) {
  if (!tab) return;
  const opened = Date.now();
  const check = () => {
    if (!tab.isConnected || tab.closing || !tab.hasAttribute("zen-essential") || Date.now() - opened > ESSENTIAL_GUARD_MS) return;
    try { win.gZenPinnedTabManager?.removeEssentials(tab); } catch (error) { Services.console.logStringMessage(`[lima] pop-up essential: ${error}`); }
  };
  check();
  win.setTimeout(check, 0);
  win.setTimeout(check, 600);
  win.setTimeout(check, 2000);
}

/** Firefox's defaults follow the setting: with it on, sized pop-ups open as
 * tabs (so in Glance) and a page's pop-ups aren't blocked. A value you set
 * yourself in Firefox's settings still wins. */
function syncPopups() {
  const on = Services.prefs.getBoolPref(POPUPS, true);
  const defaults = Services.prefs.getDefaultBranch("");
  defaults.setIntPref("browser.link.open_newwindow.restriction", on ? 0 : 2);
  defaults.setBoolPref("dom.disable_open_during_load", !on);
}

/** Zen's Glance key follows the setting: Shift-click previews in Glance
 * (Zen's own handler, so Glance grows from the link and shrinks back to it),
 * or, with it off, Shift-click is Firefox's new window again. A key you
 * chose yourself in Zen's settings still wins. */
export function glanceActivation(shiftClick) {
  return shiftClick ? "shift" : "";
}

function syncShiftClick() {
  // Override: Zen 1.25 already uses ⇧; Lima keeps it so whatever Zen's
  // default becomes, Shift-click stays Glance, and Settings can turn it off.
  const shiftClick = Services.prefs.getBoolPref(SHIFT_CLICK, true);
  Services.prefs.getDefaultBranch("").setStringPref(ZEN_ACTIVATION, glanceActivation(shiftClick));
  const modifiers = shiftClick ? "shift" : "none";
  if (Services.prefs.getStringPref(ZEN_MODIFIERS, "") !== modifiers) Services.prefs.setStringPref(ZEN_MODIFIERS, modifiers);
}

export const LimaGlanceLinks = {
  PREF,
  install(win) {
    if (!observing) {
      observing = true;
      Services.prefs.addObserver(PREF, sync);
      sync();
      Services.prefs.addObserver(POPUPS, syncPopups);
      syncPopups();
      Services.prefs.addObserver(SHIFT_CLICK, syncShiftClick);
      syncShiftClick();
    }
    installPopups(win);
    try { installGlanceKeys(win); } catch (error) { Services.console.logStringMessage(`[lima] glance keys: ${error}`); }
    const splitter = win?.gZenViewSplitter;
    if (!splitter?.splitLink || win.limaGlanceLinks) return;
    win.limaGlanceLinks = true;
    const splitLink = splitter.splitLink;
    // Override: Zen splits on ⌥-click; with the setting on, a link you
    // ⌥-click on a results page or list of links previews in Glance instead.
    splitter.splitLink = function (data, ...rest) {
      const pending = win.limaGlancePending;
      win.limaGlancePending = null;
      if (pending && pending.url === data?.url && Date.now() < pending.until && LimaGlanceLinks.open(pending.browser, data.url, data.triggeringPrincipal)) {
        return undefined;
      }
      return splitLink.call(this, data, ...rest);
    };
  },

  /** From the page, on ⌥-mousedown: Zen's split for this link becomes a preview. */
  prefer(browser, url) {
    const win = windowOf(browser);
    if (win?.limaGlanceLinks) win.limaGlancePending = { browser, url, until: Date.now() + PENDING_MS };
  },

  /** Opens `url` in Glance over the tab showing `browser`. */
  open(browser, url, triggeringPrincipal) {
    const win = windowOf(browser);
    if (!win?.gZenGlanceManager?.openGlance || !/^https?:/i.test(url)) return false;
    // Zen measured where the link was on mousedown, so Glance grows from it.
    win.gZenGlanceManager.openGlance({ url, triggeringPrincipal });
    return true;
  },
};
