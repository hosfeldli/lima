/* Every way into the browser's settings opens Lima's Settings (Liam, round 7):
 * the app menu's Settings… (⌘,), the toolbar menu, Zen's settings window,
 * `openPreferences()` from anywhere, and a tab that loads about:preferences
 * or about:settings. Lima's Settings holds every Firefox and Zen setting
 * (ui/browser-settings.sys.mjs), so nothing is lost.
 *
 * Support can still reach the originals: Settings → About Lima →
 * Diagnostics and support → "Open Firefox settings" and "Open Zen settings"
 * call `openOriginal`, which lets that one window or tab through. See
 * docs/architecture/settings-coverage.md. */
import { limaSectionForPane, limaSettingsURL } from "resource://lima/ui/browser-settings.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ZenSettings: "resource:///modules/zen/settings/ZenSettings.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
});

/** How long an "Open Firefox settings" request lets about:preferences through. */
const ESCAPE_MS = 8000;
let escapeUntil = 0;
let zenPatched = false;

const isBrowserSettings = uri => uri?.schemeIs?.("about") && /^(preferences|settings)([?#]|$)/i.test(uri.pathQueryRef);

/** The pane an about:preferences address names ("#privacy", "?…#search"). */
function paneOf(uri) {
  const ref = uri.pathQueryRef.split("#")[1] ?? "";
  return ref || null;
}

/** Opens Lima's Settings in `win` (a tab, reused when one is open). */
export function openLimaSettings(win, section = null) {
  const target = win && !win.closed && win.gBrowser ? win : lazy.BrowserWindowTracker.getTopWindow({ private: false }) ?? lazy.BrowserWindowTracker.getTopWindow();
  if (!target) return;
  lazy.LimaTabs.openOrFocus(target, limaSettingsURL(section));
  target.focus();
}

function patchZenSettings() {
  if (zenPatched) return;
  zenPatched = true;
  let zen;
  try { zen = lazy.ZenSettings; } catch { return; }
  if (!zen) return;
  const original = zen.open.bind(zen);
  zen.limaOriginalOpen = original;
  // Zen's settings window (its own pane names: general, appearance, tabs…).
  zen.open = pane => {
    if (Date.now() < escapeUntil) return original(pane);
    openLimaSettings(lazy.BrowserWindowTracker.getTopWindow(), limaSectionForPane(pane));
    return null;
  };
}

export const LimaSettingsRoute = {
  install(win) {
    if (win.limaSettingsRoute) return;
    win.limaSettingsRoute = true;
    patchZenSettings();
    // openPreferences() is a global in every browser window: the app menu's
    // Settings… (⌘,), the toolbar and hamburger menus, site permission
    // panels and Firefox's own "Manage…" links all call it.
    const original = win.openPreferences;
    if (typeof original === "function") {
      win.limaOriginalOpenPreferences = original;
      win.openPreferences = (paneID, extraArgs) => {
        if (Date.now() < escapeUntil) return original.call(win, paneID, extraArgs);
        openLimaSettings(win, limaSectionForPane(paneID));
        return Promise.resolve();
      };
    }
    // A tab that loads about:preferences or about:settings (typed, a link,
    // a restored session) becomes Lima's Settings, without a history entry.
    const listener = {
      onLocationChange(browser, webProgress, request, location) {
        if (!webProgress?.isTopLevel || !isBrowserSettings(location)) return;
        if (browser.limaFirefoxSettings) return;
        if (Date.now() < escapeUntil) { browser.limaFirefoxSettings = true; return; }
        const url = limaSettingsURL(limaSectionForPane(paneOf(location)));
        win.setTimeout(() => {
          if (!isBrowserSettings(browser.currentURI)) return;
          browser.fixupAndLoadURIString(url, {
            triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
            loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_REPLACE_HISTORY,
          });
        }, 0);
      },
    };
    win.gBrowser.addTabsProgressListener(listener);
    win.addEventListener("unload", () => win.gBrowser?.removeTabsProgressListener(listener), { once: true });
  },

  /** Settings → About Lima → Diagnostics and support: the original
   * Firefox ("firefox") or Zen ("zen") settings, for support. */
  openOriginal(win, which, pane = null) {
    escapeUntil = Date.now() + ESCAPE_MS;
    if (which === "zen") {
      const open = lazy.ZenSettings.limaOriginalOpen ?? lazy.ZenSettings.open.bind(lazy.ZenSettings);
      open(pane ?? undefined);
      return;
    }
    const open = win.limaOriginalOpenPreferences ?? win.openPreferences;
    open.call(win, pane ?? "paneGeneral");
  },
};
