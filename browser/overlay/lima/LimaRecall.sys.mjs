/* Remember what you read (Settings → Privacy & Security). Five switches, each
 * off until you turn it on:
 *
 *   J1 Remember pages I read: the readable text of pages you actually read
 *      (20 seconds on screen, or 10 with a scroll), kept sealed on this Mac
 *      with a meaning vector per passage, for 30, 90 or 365 days. Lima
 *      Search finds them by words or by meaning, with dates ("that article
 *      about Postgres vacuum from last month").
 *   J2 A scrubbable past for each tab (LimaTabPast).
 *   J3 What changed since your last visit: a soft lime underline under the
 *      paragraphs that changed, on the sites you choose (or every site).
 *   J4 Search inside open tabs (LimaReadIndex): their live text, in memory
 *      only; a result jumps to the tab and the line.
 *   J5 Text in pictures: macOS reads the larger pictures of pages you read,
 *      only while the Mac is idle on power, and their text becomes searchable.
 *
 * Never for private windows, the vault, throwaway containers or containers
 * you exclude, sites you exclude, or sign-in, banking and health pages
 * (ui/recall.sys.mjs decides; the runtime refuses excluded sites again).
 * Clearing History clears it too. While every switch is off, nothing
 * listens to pages: the actor isn't even registered. */

import { RECALL_PREFS as P, READ_SECONDS, RETENTION_CHOICES, agoText, onSite, pageFeatures, parseList, siteOf } from "resource://lima/ui/recall.sys.mjs";
import { parseTimeFilter } from "resource://lima/ui/search-ranking.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ContextualIdentityService: "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaBackground: "resource://lima/LimaBackground.sys.mjs",
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  LimaReadIndex: "resource://lima/LimaReadIndex.sys.mjs",
  LimaTabPast: "resource://lima/LimaTabPast.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const ACTOR = "LimaRecall";

/** Pictures wait in the runtime until LimaBackground says the Mac is idle
 * on power; it reads them while allowed and stops at a key press. */
function readPicturesLater() {
  lazy.LimaBackground.register("recall-pictures", async signal => {
    const call = (method, params) => lazy.LimaBridge.request(method, params);
    await call("recall.images.allow", { allowed: true });
    try {
      while (!signal.aborted) {
        const status = await call("recall.status").catch(() => null);
        if (!status?.queued) break;
        await new Promise(resolve => lazy.setTimeout(resolve, 2000));
      }
    } finally {
      await call("recall.images.allow", { allowed: false }).catch(() => {});
    }
  });
  lazy.LimaBackground.request("recall-pictures");
}
const FEATURES = Object.freeze({ read: P.read, images: P.images, changes: P.changes, tabsText: P.tabsText, tabPast: P.tabPast });
const VAULT_PREF = "lima.vault.container";
const CONTAINER_SETTINGS = "lima.containers.settings";
const log = message => Services.console.logStringMessage(`[lima] recall: ${message}`);

let started = false;
let registered = false;
let configureTimer = null;

export const recallFeatures = () => Object.fromEntries(Object.entries(FEATURES).map(([key, pref]) => [key, Services.prefs.getBoolPref(pref, false)]));
const anyOn = () => Object.values(recallFeatures()).some(Boolean);
const retention = () => {
  const days = Services.prefs.getIntPref(P.retentionDays, 90);
  return RETENTION_CHOICES.includes(days) ? days : 90;
};
const readSeconds = () => Math.max(1, Math.min(600, Services.prefs.getIntPref(P.readSeconds, READ_SECONDS)));
const excludedSites = () => parseList(Services.prefs.getStringPref(P.excludedSites, ""));
const changeSites = () => parseList(Services.prefs.getStringPref(P.changeSites, ""));
const excludedContainers = () => Services.prefs.getStringPref(P.excludedContainers, "").split(",").map(Number).filter(id => Number.isInteger(id) && id > 0);
function throwawayContainers() {
  try {
    return Object.entries(JSON.parse(Services.prefs.getStringPref(CONTAINER_SETTINGS, "{}")) ?? {})
      .filter(([, value]) => value?.throwaway === true).map(([id]) => Number(id));
  } catch { return []; }
}

const bridge = (method, params) => lazy.LimaBridge.request(method, params);

/** The vault, throwaway and excluded containers, and excluded sites: what
 * other features that keep page content (Instant Restore) also skip. */
export function recallExclusions() {
  return { vault: Services.prefs.getIntPref(VAULT_PREF, 0), throwaway: throwawayContainers(), excludedContainers: excludedContainers(),
    excludedSites: excludedSites() };
}

function containerOf(browser) {
  const attribute = Number(browser?.getAttribute?.("usercontextid"));
  if (attribute) return attribute;
  try { return browser?.contentPrincipal?.originAttributes?.userContextId ?? 0; } catch { return 0; }
}

/** What `url`, shown in `browser`, may have. */
export function featuresFor(browser, url) {
  let isPrivate = true;
  try { isPrivate = lazy.PrivateBrowsingUtils.isBrowserPrivate(browser); } catch {}
  return pageFeatures(recallFeatures(), {
    url, isPrivate, container: containerOf(browser), vault: Services.prefs.getIntPref(VAULT_PREF, 0), throwaway: throwawayContainers(),
    excludedContainers: excludedContainers(), excludedSites: excludedSites(), changeSites: changeSites(),
    changesEverywhere: Services.prefs.getBoolPref(P.changesEverywhere, false),
  });
}

const withoutHash = url => String(url ?? "").replace(/#.*$/, "");

/** The runtime keeps its own copy of the settings it enforces. */
function configureSoon() {
  lazy.clearTimeout(configureTimer);
  configureTimer = lazy.setTimeout(() => {
    configureTimer = null;
    const on = recallFeatures();
    const rewind = Services.prefs.getIntPref("lima.rewind.retentionDays", 30);
    bridge("recall.configure", { settings: { read: on.read, changes: on.changes, images: on.images, tabPast: on.tabPast, retentionDays: retention(),
      rewindDays: [7, 30, 90, 365].includes(rewind) ? rewind : 30, excludedSites: excludedSites() } })
      .catch(error => log(`configure: ${error}`));
  }, 100);
}

function sync() {
  const on = anyOn();
  if (on && !registered) {
    ChromeUtils.registerWindowActor(ACTOR, {
      parent: { esModuleURI: "resource://lima/actors/LimaRecallParent.sys.mjs" },
      child: {
        esModuleURI: "resource://lima/actors/LimaRecallChild.sys.mjs",
        events: { pageshow: {}, pagehide: {}, scroll: { capture: true, mozSystemGroup: true }, visibilitychange: {} },
      },
      matches: ["http://*/*", "https://*/*"],
      messageManagerGroups: ["browsers"],
      safeForUntrustedWebProcess: true,
    });
    registered = true;
    // Pages already open start now, with what's on.
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      for (const tab of win.gBrowser?.tabs ?? []) {
        try { tab.linkedBrowser?.browsingContext?.currentWindowGlobal?.getActor(ACTOR)?.sendAsyncMessage("begin", {}); } catch {}
      }
    }
  } else if (!on && registered) {
    ChromeUtils.unregisterWindowActor(ACTOR);
    registered = false;
  }
  if (!recallFeatures().tabsText) lazy.LimaReadIndex.clear();
  if (!recallFeatures().tabPast) lazy.LimaTabPast.clear();
  registerCommands();
}

function watchHistory() {
  const forget = params => bridge("recall.forget", params).catch(() => {});
  Services.obs.addObserver((subject, topic, data) => {
    const since = data ? Number(data) / 1000 : null;
    lazy.LimaTabPast.clear();
    if (since != null && Number.isFinite(since)) forget({ since });
    else bridge("recall.forgetAll", {}).catch(() => {});
  }, "browser:purge-session-history");
  Services.obs.addObserver((subject, topic, host) => {
    if (!host) return;
    lazy.LimaTabPast.clear(url => { try { const page = new URL(url).hostname; return page === host || page.endsWith(`.${host}`); } catch { return false; } });
    forget({ site: host });
  }, "browser:purge-session-history-for-domain");
  PlacesObservers.addListener(["page-removed", "history-cleared"], events => {
    for (const event of events) {
      if (event.type === "history-cleared") { lazy.LimaTabPast.clear(); bridge("recall.forgetAll", {}).catch(() => {}); return; }
      if (event.isRemovedFromStore && /^https?:/.test(event.url)) forget({ url: event.url });
    }
  });
}

// MARK: Commands (⌘K)

function registerCommands() {
  let commands;
  try { commands = lazy.LimaCommands; } catch { return; }
  commands.unregisterPrefix?.("recall:");
  const on = recallFeatures();
  const pageOf = ctx => {
    const tab = ctx.win?.gBrowser?.selectedTab;
    const url = tab ? lazy.tabURL(tab) : "";
    return { tab, url, site: siteOf(url) };
  };
  if (on.read || on.images) {
    commands.register({ id: "recall:forget-page", title: "Forget This Page", description: "Remember what you read forgets this page's text and pictures.",
      icon: "eye-off", group: "Privacy", aliases: ["forget page", "remember what you read"],
      run: async ctx => {
        const { url } = pageOf(ctx);
        if (!/^https?:/.test(url)) throw new Error("Open a web page first.");
        await bridge("recall.forget", { url });
        return { notice: "Lima forgot this page" };
      } });
    commands.register({ id: "recall:never-site", title: "Never Remember This Site", description: "Forgets what Lima kept from this site and never keeps more.",
      icon: "eye-off", group: "Privacy", aliases: ["exclude site", "don't remember"],
      run: async ctx => {
        const { site } = pageOf(ctx);
        if (!site) throw new Error("Open a web page first.");
        LimaRecall.excludeSite(site);
        return { notice: `Lima won't remember ${site}` };
      } });
  }
  if (on.changes) {
    commands.register({ id: "recall:watch-site", title: "Show What Changed on This Site", description: "Underlines paragraphs that changed since your last visit.",
      icon: "diff", group: "Privacy", aliases: ["what changed", "changes since last visit"],
      run: async ctx => {
        const { site } = pageOf(ctx);
        if (!site) throw new Error("Open a web page first.");
        const sites = changeSites();
        const watching = sites.includes(site);
        Services.prefs.setStringPref(P.changeSites, (watching ? sites.filter(item => item !== site) : [...sites, site]).join(","));
        return { notice: watching ? `Lima stopped showing changes on ${site}` : `Lima shows what changed on ${site} from your next visit` };
      } });
  }
  if (on.tabPast) {
    commands.register({ id: "recall:tab-past", title: "Scrub Through This Tab's Past", description: "Snapshots of this tab, with where you were and what you typed.",
      icon: "history", group: "Tabs", aliases: ["tab past", "scrub", "rewind tab"],
      run: ctx => { lazy.LimaTabPast.open(ctx.win, ctx.win.gBrowser.selectedTab); } });
  }
}

export const LimaRecall = {
  ACTOR,
  /** Whether the actor listens to pages (only while a switch is on). */
  get registered() { return registered; },
  start() {
    if (started) return;
    started = true;
    for (const pref of [...Object.values(FEATURES)]) Services.prefs.addObserver(pref, () => { sync(); configureSoon(); });
    for (const pref of [P.retentionDays, P.excludedSites, "lima.rewind.retentionDays"]) Services.prefs.addObserver(pref, configureSoon);
    // Excluding a container forgets nothing kept elsewhere; its pages are
    // simply never kept, and its open tabs' text goes.
    Services.prefs.addObserver(P.excludedContainers, () => lazy.LimaReadIndex.prune(browser => featuresFor(browser, browser.currentURI?.spec).tabsText));
    sync();
    if (anyOn()) configureSoon();
    watchHistory();
  },

  install(win) {
    this.start();
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    lazy.LimaReadIndex.install(win);
    lazy.LimaTabPast.install(win);
  },

  /** From the LimaRecall actor. Every message is checked against what the
   * page may have now, at the address the browser shows. */
  async receive(actor, browser, name, data) {
    const url = String(data.url ?? "");
    const shown = browser.currentURI?.spec ?? "";
    if (name !== "leave" && withoutHash(url) !== withoutHash(shown)) return null;
    const allowed = featuresFor(browser, url);
    try {
      switch (name) {
        case "hello": {
          const pending = { restore: lazy.LimaTabPast.takePending(browser, url), highlight: lazy.LimaReadIndex.takePending(browser, url) };
          return { ...allowed, readSeconds: readSeconds(), ...pending };
        }
        case "read":
          if (!allowed.read) return null;
          return await bridge("recall.index", { url, title: String(data.title ?? "").slice(0, 300), text: String(data.text ?? "").slice(0, 60_000),
            container: containerOf(browser) || undefined });
        case "images": {
          if (!allowed.images) return null;
          const images = (Array.isArray(data.images) ? data.images : []).slice(0, 6)
            .filter(image => typeof image?.data === "string" && /^data:image\/(jpeg|png|webp);base64,/.test(image.data) && image.data.length < 4_000_000)
            .map(image => ({ src: String(image.src ?? "").slice(0, 2048), data: image.data }));
          if (!images.length) return null;
          const added = await bridge("recall.images.add", { url, title: String(data.title ?? "").slice(0, 300), images });
          if (added?.queued) readPicturesLater();
          return added;
        }
        case "changes": {
          if (!allowed.changes || !Array.isArray(data.print)) return null;
          const previous = await bridge("recall.prints.get", { url });
          await bridge("recall.prints.put", { url, paragraphs: data.print.slice(0, 800) });
          return previous?.paragraphs ?? null;
        }
        case "changed":
          return null;
        case "live":
          if (allowed.tabsText) lazy.LimaReadIndex.put(browser, data);
          return null;
        case "stop":
        case "leave":
          if (featuresFor(browser, url).tabPast) await lazy.LimaTabPast.stop(browser, name, data);
          return null;
      }
    } catch (error) {
      log(`${name}: ${error}`);
    }
    return null;
  },

  /** Whether `site` is one you told Lima never to remember. */
  siteExcluded(site) {
    const clean = siteOf(site);
    return !!clean && excludedSites().some(item => onSite(clean, item));
  },

  /** The site panel's switch turned back on: Lima may remember `site` again. */
  includeSite(site) {
    const clean = siteOf(site);
    if (!clean) return;
    Services.prefs.setStringPref(P.excludedSites, excludedSites().filter(item => !onSite(clean, item)).join(","));
  },

  excludeSite(site) {
    const clean = siteOf(site);
    if (!clean) return;
    Services.prefs.setStringPref(P.excludedSites, [...new Set([...excludedSites(), clean])].join(","));
    bridge("recall.forget", { site: clean }).catch(() => {});
    lazy.LimaReadIndex.prune(browser => featuresFor(browser, browser.currentURI?.spec).tabsText);
  },

  // MARK: Lima Search

  /** Rows for Lima Search: lines in open tabs (J4), then pages you read (J1,
   * J5), by words or meaning, in the time you named. */
  async searchRows(panel, text) {
    const on = recallFeatures();
    const rows = [];
    if (!text || text.trim().length < 2) return rows;
    if (on.tabsText) rows.push(...lazy.LimaReadIndex.searchRows(panel.win, text));
    if (on.read || on.images) {
      const when = parseTimeFilter(text);
      const query = when ? when.text : text;
      if (query.trim().length >= 2 || when) {
        const hits = await bridge("recall.search", { query, limit: 6, ...(when ? { since: when.since, until: when.until } : {}) }).catch(() => []);
        for (const hit of Array.isArray(hits) ? hits : []) {
          rows.push({ key: `recall:${hit.url}`, kind: "history", icon: hit.image ? "image" : "history", title: hit.title || hit.host, url: hit.url,
            subtitle: `${hit.image ? "Text in a picture" : "You read this"} ${agoText(hit.at)} · ${String(hit.host ?? "").replace(/^www\./, "")}${hit.snippet ? ` · “${hit.snippet.slice(0, 120)}”` : ""}`,
            why: hit.match === "meaning" ? "meaning" : null, action: "Open", browser: true, lastUsed: hit.at,
            score: when ? 900 : hit.match === "meaning" ? 450 : 650,
            run: () => {
              if (hit.passage) lazy.LimaReadIndex.highlightAfterLoad(hit.url, hit.passage);
              panel.openURL(hit.url);
            } });
        }
      }
    }
    return rows;
  },

  // MARK: Settings → Privacy → Remember what you read

  async handle(win, payload = {}) {
    if (!win || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open Lima Settings in a normal window.");
    switch (payload.action) {
      case "set": {
        const { key, value } = payload;
        if (Object.hasOwn(FEATURES, key) || key === "changesEverywhere") Services.prefs.setBoolPref(P[key], value === true);
        else if (key === "retentionDays" && RETENTION_CHOICES.includes(Number(value))) Services.prefs.setIntPref(P.retentionDays, Number(value));
        else if (key === "excludedSites") {
          const sites = parseList(Array.isArray(value) ? value.join(",") : value);
          Services.prefs.setStringPref(P.excludedSites, sites.join(","));
          for (const site of sites) await bridge("recall.forget", { site }).catch(() => {});
          lazy.LimaReadIndex.prune(browser => featuresFor(browser, browser.currentURI?.spec).tabsText);
        } else if (key === "changeSites") Services.prefs.setStringPref(P.changeSites, parseList(Array.isArray(value) ? value.join(",") : value).join(","));
        else if (key === "excludedContainers") {
          Services.prefs.setStringPref(P.excludedContainers, (Array.isArray(value) ? value : []).map(Number).filter(id => Number.isInteger(id) && id > 0).join(","));
        } else throw new Error("Lima doesn't have that setting.");
        return this.state();
      }
      case "forgetSite":
        await bridge("recall.forget", { site: String(payload.site ?? "") });
        return this.state();
      case "forgetAll":
        await bridge("recall.forgetAll", {});
        lazy.LimaReadIndex.clear();
        lazy.LimaTabPast.clear();
        return this.state();
      default:
        return this.state();
    }
  },

  async state() {
    const on = recallFeatures();
    const vault = Services.prefs.getIntPref(VAULT_PREF, 0);
    const throwaway = new Set(throwawayContainers());
    let containers = [];
    try {
      containers = lazy.ContextualIdentityService.getPublicIdentities().map(item => ({
        id: item.userContextId, name: lazy.ContextualIdentityService.getUserContextLabel(item.userContextId) || item.name || `Container ${item.userContextId}`,
        vault: item.userContextId === vault, throwaway: throwaway.has(item.userContextId),
      }));
    } catch {}
    const [status, sites] = await Promise.all([bridge("recall.status", {}).catch(() => null), bridge("recall.sites", {}).catch(() => [])]);
    return {
      ...on, changesEverywhere: Services.prefs.getBoolPref(P.changesEverywhere, false), retentionDays: retention(),
      excludedSites: excludedSites(), changeSites: changeSites(), excludedContainers: excludedContainers(), containers,
      openTabs: lazy.LimaReadIndex.count(), status, sites,
    };
  },
};
