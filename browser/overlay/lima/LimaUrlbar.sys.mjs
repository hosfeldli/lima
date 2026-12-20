/* Lima results in Zen's own address bar (Universal Search, spec v2 §3):
 * notes, reports and Lima tools appear next to
 * history and bookmarks, and every result opens as a normal tab.
 * Gecko handles web navigation.
 *
 * Switch to Tab: when what you type means a tab that's already open (its
 * address, its site, or its title; ui/search-ranking.sys.mjs openTabMatch),
 * that tab is the first result, so Return switches to it instead of opening
 * a duplicate. ⌥Return (Firefox's action override) still opens a new tab.
 *
 * Website shortcuts: when the whole entry is a shortcut you saved ("gh"),
 * Return opens its site, or switches to a tab already on it; "gh/rest" adds
 * the rest as a path, or a search on search-style sites
 * (ui/site-shortcuts.sys.mjs; Settings → Browsing, or ⌘K). */

import { openTabMatch } from "resource://lima/ui/search-ranking.sys.mjs";
import { SHORTCUTS_PREF, shortcutTarget, shortcutTitle, shortcutURL } from "resource://lima/ui/site-shortcuts.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  UrlbarPrefs: "moz-src:///browser/components/urlbar/UrlbarPrefs.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
  UrlbarResult: "chrome://browser/content/urlbar/UrlbarResult.mjs",
  UrlbarShared: "chrome://browser/content/urlbar/UrlbarShared.mjs",
});

const icon = name => `resource://lima-ui/icons/${name}.svg`;
const SOURCE_ICONS = { note: "note", report: "context", context: "activity" };
/** capability id → icon, from the manifest (shared with rail, palette, Home). */
let capabilityIcons = new Map();

/** Maps a runtime search action to the about:lima tab that performs it. */
export function urlForAction(action, query) {
  const p = action.payload ?? {};
  const q = encodeURIComponent;
  switch (action.type) {
    case "openNote": return `about:lima?note=${q(p.id)}`;
    case "openReport": return `about:lima?view=context&report=${q(p.id)}`;
    case "openContext": return `about:lima?view=context`;
    case "runCapability": return `about:lima?run=${q(p.id)}${toolInput(query) ? `&input=${q(toolInput(query))}` : ""}`;
    case "copyText": return null;
    default: return null;
  }
}

function toolInput(query) {
  const words = String(query ?? "").trim().split(/\s+/);
  return words.slice(1).join(" ");
}

let UrlbarProviderBase = null;
let providerInstance = null;
let switchProvider = null;
let shortcutProvider = null;

/** The address a whole entry opens as a website shortcut, or null. */
export function siteShortcut(text) {
  return shortcutURL(text, Services.prefs.getStringPref(SHORTCUTS_PREF, "{}"));
}

/** Open tabs in windows of the same kind (private or not), without the
 * tab you're on. */
export function openTabs({ isPrivate = false } = {}) {
  const tabs = [];
  const front = lazy.BrowserWindowTracker.getTopWindow({ private: isPrivate });
  for (const win of lazy.BrowserWindowTracker.getOrderedWindows({ private: isPrivate })) {
    if (win.closed || !win.gBrowser || win.document.documentElement.hasAttribute("lima-mini")) continue;
    for (const tab of win.gBrowser.tabs) {
      if (tab.closing || tab.hasAttribute("zen-empty-tab") || tab.hasAttribute("zen-glance-tab") || (win === front && tab.selected)) continue;
      let url = tab.linkedBrowser?.currentURI?.spec ?? "";
      if (!url || url === "about:blank") url = lazy.tabURL(tab) ?? "";
      if (!/^(https?|about):/.test(url)) continue;
      tabs.push({ url, title: tab.label, lastUsed: tab.lastAccessed, userContextId: tab.userContextId || 0 });
    }
  }
  return tabs;
}

function makeSwitchProvider() {
  const { UrlbarProvider, UrlbarUtils } = ChromeUtils.importESModule("moz-src:///browser/components/urlbar/UrlbarUtils.sys.mjs");
  const Shared = lazy.UrlbarShared;
  return new (class LimaSwitchToTabProvider extends UrlbarProvider {
    get name() { return "LimaSwitchToTab"; }

    // A heuristic provider: the address bar waits for it, so it only reads
    // the open tabs it already has in memory.
    get type() { return Shared.PROVIDER_TYPE.HEURISTIC; }

    async isActive(queryContext) {
      return !queryContext.searchMode && (queryContext.trimmedSearchString?.length ?? 0) >= 3 && !queryContext.restrictSource
        && lazy.UrlbarPrefs.get("suggest.openpage") && Services.prefs.getBoolPref("lima.search.switchToTab", true)
        && !siteShortcut(queryContext.trimmedSearchString);
    }

    async startQuery(queryContext, addCallback) {
      const match = openTabMatch(queryContext.trimmedSearchString, openTabs({ isPrivate: queryContext.isPrivate }));
      if (!match || match.tab.url === queryContext.currentPage) return;
      const { url, title, userContextId } = match.tab;
      addCallback(this, new lazy.UrlbarResult({
        type: Shared.RESULT_TYPE.TAB_SWITCH,
        source: Shared.RESULT_SOURCE.TABS,
        heuristic: true,
        // The first heuristic group, ahead of autofill and "Search with".
        group: Shared.RESULT_GROUP.HEURISTIC_TEST,
        payload: { url, title, icon: Shared.getIconForUrl?.(url) ?? `page-icon:${url}`, userContext: UrlbarUtils.getUserContextData(userContextId) },
        highlights: { url: Shared.HIGHLIGHT.TYPED, title: Shared.HIGHLIGHT.TYPED },
      }));
    }
  })();
}

function makeShortcutProvider() {
  const { UrlbarProvider, UrlbarUtils } = ChromeUtils.importESModule("moz-src:///browser/components/urlbar/UrlbarUtils.sys.mjs");
  const Shared = lazy.UrlbarShared;
  return new (class LimaSiteShortcutProvider extends UrlbarProvider {
    get name() { return "LimaSiteShortcut"; }

    // Heuristic, like Switch to Tab: one pref read, nothing awaited.
    get type() { return Shared.PROVIDER_TYPE.HEURISTIC; }

    async isActive(queryContext) {
      return !queryContext.searchMode && !queryContext.restrictSource && !!siteShortcut(queryContext.trimmedSearchString);
    }

    async startQuery(queryContext, addCallback) {
      const target = shortcutTarget(queryContext.trimmedSearchString, Services.prefs.getStringPref(SHORTCUTS_PREF, "{}"));
      if (!target) return;
      const { url } = target;
      // A tab already on that site is where you're going.
      const open = lazy.UrlbarPrefs.get("suggest.openpage") ? openTabMatch(url, openTabs({ isPrivate: queryContext.isPrivate })) : null;
      const title = shortcutTitle(target);
      if (open && open.tab.url !== queryContext.currentPage) {
        addCallback(this, new lazy.UrlbarResult({
          type: Shared.RESULT_TYPE.TAB_SWITCH, source: Shared.RESULT_SOURCE.TABS, heuristic: true, group: Shared.RESULT_GROUP.HEURISTIC_TEST,
          payload: { url: open.tab.url, title: open.tab.title || title, icon: `page-icon:${open.tab.url}`,
            userContext: UrlbarUtils.getUserContextData(open.tab.userContextId) },
        }));
        return;
      }
      addCallback(this, new lazy.UrlbarResult({
        type: Shared.RESULT_TYPE.URL, source: Shared.RESULT_SOURCE.OTHER_LOCAL, heuristic: true, group: Shared.RESULT_GROUP.HEURISTIC_TEST,
        payload: { url, title, icon: `page-icon:${url}` },
        highlights: { title: Shared.HIGHLIGHT.TYPED },
      }));
    }
  })();
}

function makeProvider() {
  const { UrlbarProvider } = ChromeUtils.importESModule("moz-src:///browser/components/urlbar/UrlbarUtils.sys.mjs");
  UrlbarProviderBase = UrlbarProvider;

  return new (class LimaUrlbarProvider extends UrlbarProvider {
    get name() {
      return "Lima";
    }

    get type() {
      return lazy.UrlbarShared.PROVIDER_TYPE.PROFILE;
    }

    async isActive(queryContext) {
      return !!queryContext.trimmedSearchString && queryContext.trimmedSearchString.length >= 2 && !queryContext.isPrivate;
    }

    async startQuery(queryContext, addCallback) {
      const query = queryContext.trimmedSearchString;
      let response;
      try {
        response = await lazy.LimaBridge.request("search.query", { query, limit: 8 });
      } catch {
        return;
      }
      let added = 0;
      for (const result of response.results) {
        // The address bar already handles web search and URL navigation;
        // open tabs and apps are left to Zen and Spotlight.
        if (["web", "tab", "app"].includes(result.source)) continue;
        if (/^(?:ai|chat|workspace)\./.test(result.action.payload?.id ?? "")) continue;
        const url = urlForAction(result.action, query);
        if (!url) continue;
        addCallback(this, new lazy.UrlbarResult({
          type: lazy.UrlbarShared.RESULT_TYPE.URL,
          source: lazy.UrlbarShared.RESULT_SOURCE.OTHER_LOCAL,
          payload: {
            url,
            title: result.subtitle ? `${result.title} — ${result.subtitle}` : result.title,
            icon: icon(result.action.type === "runCapability" ? capabilityIcons.get(result.action.payload.id) ?? "bolt" : SOURCE_ICONS[result.source] ?? "search"),
          },
        }));
        if (++added >= 6) break;
      }
    }
  })();
}

export const LimaUrlbar = {
  register() {
    if (providerInstance) return true;
    try {
      const { ProvidersManager } = ChromeUtils.importESModule("moz-src:///browser/components/urlbar/UrlbarProvidersManager.sys.mjs");
      providerInstance = makeProvider();
      ProvidersManager.getInstanceForSap("urlbar").registerProvider(providerInstance);
      try {
        switchProvider = makeSwitchProvider();
        ProvidersManager.getInstanceForSap("urlbar").registerProvider(switchProvider);
      } catch (error) { dump(`[lima] switch-to-tab provider unavailable: ${error}\n`); }
      try {
        shortcutProvider = makeShortcutProvider();
        ProvidersManager.getInstanceForSap("urlbar").registerProvider(shortcutProvider);
      } catch (error) { dump(`[lima] website shortcut provider unavailable: ${error}\n`); }
      lazy.LimaBridge.request("capabilities.list")
        .then(manifest => { capabilityIcons = new Map(manifest.map(c => [c.id, c.icon])); })
        .catch(() => {});
      return true;
    } catch (error) {
      dump(`[lima] urlbar provider unavailable: ${error}\n`);
      return false;
    }
  },
};
