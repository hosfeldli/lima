/* Search inside open tabs (Remember what you read → J4), and the text of any
 * tab for other features.
 *
 * With "Search inside open tabs" on, each loaded tab's visible text comes
 * from the LimaRecall actor when it loads and again (at most every five
 * seconds) after it changes a lot. It stays in this process's memory only,
 * never on disk, and goes with the tab, with the switch, or when Lima quits.
 * A tab Lima unloads keeps its last text, so it's still found. Lima Search
 * shows matching lines; choosing one switches to the tab, scrolls to the
 * line and washes it in lime.
 *
 * The API (docs/architecture/recall.md):
 *
 *   const { LimaReadIndex } = ChromeUtils.importESModule("resource://lima/LimaReadIndex.sys.mjs");
 *   const page = await LimaReadIndex.textFor(tabOrUrl);
 *   // → { url, title, text, at, source: "live" | "page" | "remembered" } or null
 *
 * `textFor` takes a tab or an address. For a tab: the text Search inside
 * open tabs keeps, else the loaded page's text read now (while any part of
 * Remember what you read is on), else what Remember pages I read kept for
 * its address. For an address: what Remember pages I read kept. Never
 * anything from a private window, the vault or an excluded container or
 * site. */

import { searchTabsText, tidyText } from "resource://lima/ui/recall.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaRecall: "resource://lima/LimaRecall.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  featuresFor: "resource://lima/LimaRecall.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

/** All open tabs' text together stays under this many characters. */
const BUDGET = 20_000_000;
const PENDING_MS = 30_000;
/** tab → { url, title, text, at } */
const entries = new Map();
/** address (without its fragment) → { passage, until } */
const pending = new Map();
const withoutHash = url => String(url ?? "").replace(/#.*$/, "");

function tabFor(browser) {
  const own = browser?.ownerDocument?.defaultView?.gBrowser?.getTabForBrowser?.(browser);
  if (own) return own;
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    const tab = win.gBrowser?.getTabForBrowser?.(browser);
    if (tab) return tab;
  }
  return null;
}

function trim() {
  let total = 0;
  for (const entry of entries.values()) total += entry.text.length;
  for (const [tab, entry] of [...entries].sort((a, b) => a[1].at - b[1].at)) {
    if (total <= BUDGET) break;
    entries.delete(tab);
    total -= entry.text.length;
  }
}

const actorOf = tab => {
  try { return tab?.linkedBrowser?.browsingContext?.currentWindowGlobal?.getActor(lazy.LimaRecall.ACTOR) ?? null; } catch { return null; }
};

export const LimaReadIndex = {
  install(win) {
    if (win.limaReadIndex) return;
    win.limaReadIndex = true;
    win.gBrowser.tabContainer.addEventListener("TabClose", event => entries.delete(event.target));
  },

  put(browser, data) {
    const tab = tabFor(browser);
    if (!tab || lazy.PrivateBrowsingUtils.isBrowserPrivate(browser)) return;
    entries.set(tab, { url: String(data.url ?? ""), title: String(data.title ?? "").slice(0, 300), text: tidyText(data.text, 200_000), at: Date.now() });
    trim();
  },

  count() { return entries.size; },
  clear() { entries.clear(); pending.clear(); },
  /** Keeps only the tabs `keep(browser)` allows. */
  prune(keep) {
    for (const tab of [...entries.keys()]) {
      try { if (!tab.isConnected || !keep(tab.linkedBrowser)) entries.delete(tab); } catch { entries.delete(tab); }
    }
  },

  /** Lima Search rows: lines in this window's open tabs with every word. */
  searchRows(win, query) {
    const tabs = [...win.gBrowser.tabs].filter(tab => entries.has(tab) && !tab.closing && tab.isConnected);
    const found = searchTabsText(tabs.map(tab => ({ key: tab, title: tab.label, text: entries.get(tab).text })), query, { limit: 6 });
    return found.map(({ key: tab, line, score }) => {
      const url = lazy.tabURL(tab);
      return { key: `tabtext:${tab.linkedPanel ?? url}`, kind: "tab", icon: "tab", title: tab.label, url, tab,
        subtitle: `In this tab · “${line}”`, action: "Switch to tab", score: 700 + score, lastUsed: tab.lastAccessed,
        run: () => { win.gBrowser.selectedTab = tab; this.highlight(tab, line); } };
    });
  },

  /** Scrolls `tab` to `passage` and washes it in lime (after it loads, if it hasn't). */
  highlight(tab, passage) {
    const actor = actorOf(tab);
    const url = lazy.tabURL(tab);
    if (actor && !tab.hasAttribute("pending") && !tab.hasAttribute("busy")) {
      actor.sendQuery("highlight", { text: passage }).then(done => { if (!done) this.highlightAfterLoad(url, passage); }).catch(() => {});
      return;
    }
    this.highlightAfterLoad(url, passage);
  },

  highlightAfterLoad(url, passage) {
    if (!/^https?:/.test(url) || !passage) return;
    pending.set(withoutHash(url), { passage: String(passage).slice(0, 400), until: Date.now() + PENDING_MS });
  },

  /** The passage waiting for `url` to load, once. */
  takePending(browser, url) {
    const key = withoutHash(url);
    const item = pending.get(key);
    if (!item) return null;
    pending.delete(key);
    return item.until > Date.now() ? item.passage : null;
  },

  /** The text of a tab or an address (see the top of this file). */
  async textFor(tabOrUrl) {
    if (tabOrUrl && typeof tabOrUrl === "object") {
      const tab = tabOrUrl;
      const browser = tab.linkedBrowser;
      if (!browser || lazy.PrivateBrowsingUtils.isBrowserPrivate(browser)) return null;
      const url = lazy.tabURL(tab);
      const allowed = lazy.featuresFor(browser, url);
      if (allowed.reason && allowed.reason !== "sensitive") return null;
      const kept = entries.get(tab);
      if (kept && withoutHash(kept.url) === withoutHash(url)) return { ...kept, source: "live" };
      const actor = actorOf(tab);
      if (actor && !tab.hasAttribute("pending")) {
        try {
          const page = await actor.sendQuery("text", {});
          if (page?.text) return { url: page.url, title: page.title, text: page.text, at: Date.now(), source: "page" };
        } catch {}
      }
      return this.remembered(url);
    }
    return this.remembered(String(tabOrUrl ?? ""));
  },

  async remembered(url) {
    if (!/^https?:/.test(url)) return null;
    const page = await lazy.LimaBridge.request("recall.text", { url }).catch(() => null);
    return page?.text ? { url: page.url, title: page.title, text: page.text, at: page.at, source: "remembered" } : null;
  },
};
