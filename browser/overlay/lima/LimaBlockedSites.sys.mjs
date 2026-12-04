/* Pages Lima never opens: Zen's own site (welcome, release notes, donate,
 * share links, …). Lima is a rebranded Zen, so those pages only confuse.
 * Every page or frame load to zen-browser.app or a subdomain is cancelled in
 * the parent process before it reaches the network; a tab that was opened
 * just for it closes, and a tab with history stays on the page it was on.
 *
 * And the sites you block (Settings → Privacy & Security → Blocked Sites,
 * off until you add one): a page on one of them shows Lima's "Blocked"
 * page instead, with Allow for 15 Minutes and Allow for Today. Those
 * exceptions last only while Lima is open. Frames from a blocked site
 * simply don't load.
 *
 * A focus session (LimaFocus) adds its distracting sites for as long as it
 * lasts; their Blocked page says when they open again. */

import { blockingRule, endOfDay, excepted, parseBlockList } from "resource://lima/ui/site-permissions.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, { setTimeout: "resource://gre/modules/Timer.sys.mjs" });

const RULES_PREF = "lima.blockedSites";
let rules = null;
// rule → until (ms); only while Lima is open.
const exceptions = new Map();

function userRules() {
  rules ??= parseBlockList(Services.prefs.getStringPref(RULES_PREF, ""));
  return rules;
}

// A focus session's sites, until it ends.
let focus = { rules: [], until: 0 };
const focusRules = () => (focus.until > Date.now() ? focus.rules : []);

/** The rule that blocks `url` right now (a site you blocked, not excepted), or null. */
export function userBlock(url) {
  let host;
  try { const parsed = new URL(url); if (!/^https?:$/.test(parsed.protocol)) return null; host = parsed.hostname; } catch { return null; }
  const rule = blockingRule(host, userRules()) ?? blockingRule(host, focusRules());
  return rule && !excepted(exceptions, rule) ? rule : null;
}

/** Whether `rule` is blocked only by the focus session. */
export const focusBlocked = rule => focusRules().includes(rule) && !userRules().includes(rule);

export const blockedPageURL = (rule, url) => `about:lima?view=blocked&site=${encodeURIComponent(rule)}&url=${encodeURIComponent(url)}` +
  (focusBlocked(rule) ? `&focus=${focus.until}` : "");

/** Shows the Blocked page in the tab whose load was stopped. */
function showBlockedPage(context, rule, url) {
  const browser = context?.top?.embedderElement;
  if (!browser?.loadURI || !browser.ownerDocument?.defaultView?.gBrowser) return;
  const page = blockedPageURL(rule, url);
  // The stopped load finishes tearing down after this; a page loaded too
  // soon is stopped with it, so look again and load once more if needed.
  const show = tries => lazy.setTimeout(() => {
    if (!browser.isConnected || browser.currentURI?.spec === page) return;
    browser.loadURI(Services.io.newURI(page), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    if (tries > 1) show(tries - 1);
  }, tries === 3 ? 60 : 700);
  show(3);
}

const BLOCKED = ["zen-browser.app"];

const DOCUMENT_TYPES = new Set([Ci.nsIContentPolicy.TYPE_DOCUMENT, Ci.nsIContentPolicy.TYPE_SUBDOCUMENT]);

export function isBlockedHost(host) {
  const name = String(host ?? "").toLowerCase().replace(/\.$/, "");
  return BLOCKED.some(domain => name === domain || name.endsWith("." + domain));
}

export function isBlockedURL(url) {
  try { return isBlockedHost(new URL(url).hostname); } catch { return false; }
}

/** The tab showing browsing context `id` (by its top context), if any. */
function tabFor(id) {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    for (const tab of win.gBrowser?.tabs ?? []) {
      const context = tab.linkedBrowser?.browsingContext;
      if (context && (context.id === id || context.top?.id === id)) return { win, tab };
    }
  }
  return null;
}

/** A tab opened just for the blocked page closes once the load has stopped.
 * It's looked up afterwards: when the first request of a new tab goes out,
 * its browser isn't attached to the tab yet. */
function closeIfEmpty(contextID) {
  if (!contextID) return;
  lazy.setTimeout(() => {
    const found = tabFor(contextID);
    if (!found) return;
    const { win, tab } = found;
    const browser = tab.linkedBrowser;
    if (browser.canGoBack) return;
    const spec = browser.currentURI?.spec ?? "about:blank";
    if (!["about:blank", "about:newtab", "about:home"].includes(spec) && !isBlockedURL(spec)) return;
    if (win.gBrowser.tabs.length > 1) win.gBrowser.removeTab(tab, { animate: false });
  }, 250);
}

const observer = {
  observe(subject) {
    const channel = subject.QueryInterface?.(Ci.nsIHttpChannel);
    const loadInfo = channel?.loadInfo;
    if (!loadInfo || !DOCUMENT_TYPES.has(loadInfo.externalContentPolicyType)) return;
    const rule = userRules().length || focusRules().length ? userBlock(channel.URI?.spec) : null;
    if (rule) {
      channel.cancel(Cr.NS_BINDING_ABORTED);
      if (loadInfo.externalContentPolicyType === Ci.nsIContentPolicy.TYPE_DOCUMENT) {
        showBlockedPage(loadInfo.browsingContext ?? BrowsingContext.get(loadInfo.browsingContextID), rule, channel.URI.spec);
      }
      return;
    }
    if (!isBlockedHost(channel.URI?.host)) return;
    // Aborted, not "blocked": no error page, the tab stays where it was.
    channel.cancel(Cr.NS_BINDING_ABORTED);
    dump(`[lima] blocked ${channel.URI.spec}\n`);
    if (loadInfo.externalContentPolicyType === Ci.nsIContentPolicy.TYPE_DOCUMENT) {
      const context = loadInfo.browsingContext ?? BrowsingContext.get(loadInfo.browsingContextID);
      closeIfEmpty(context?.top?.id ?? loadInfo.browsingContextID);
    }
  },
};

let started = false;

export const LimaBlockedSites = {
  start() {
    if (started) return;
    started = true;
    Services.obs.addObserver(observer, "http-on-modify-request");
    Services.prefs.addObserver(RULES_PREF, () => { rules = null; });
  },

  /** { sites: ["x.com"], exceptions: [{ site, until }] } */
  userRules() {
    const now = Date.now();
    return { sites: [...userRules()],
      exceptions: [...exceptions].filter(([, until]) => until > now).map(([site, until]) => ({ site, until })) };
  },

  /** Saves the list from Settings ("x.com, news.example.org", one per line). */
  setUserRules(text) {
    const sites = parseBlockList(text);
    if (sites.length) Services.prefs.setStringPref(RULES_PREF, sites.join("\n"));
    else Services.prefs.clearUserPref(RULES_PREF);
    rules = sites;
    for (const site of [...exceptions.keys()]) if (!sites.includes(site)) exceptions.delete(site);
    return this.userRules();
  },

  /** A focus session's sites, blocked until `until` (ms); [] ends it. */
  setFocus(sites, until) {
    focus = { rules: parseBlockList(Array.isArray(sites) ? sites.join("\n") : sites), until: Number(until) || 0 };
    for (const site of [...exceptions.keys()]) if (focus.rules.includes(site) && !userRules().includes(site)) exceptions.delete(site);
    return { sites: [...focus.rules], until: focus.until };
  },

  /** From the Blocked page: lets `site` through for `minutes`, or until midnight. */
  allow(site, { minutes = 15, today = false } = {}) {
    const rule = [...userRules(), ...focusRules()].find(item => item === String(site ?? "").toLowerCase());
    if (!rule) throw new Error("That site isn't blocked.");
    const until = today ? endOfDay() : Date.now() + Math.max(1, Math.min(240, Number(minutes) || 15)) * 60_000;
    exceptions.set(rule, until);
    return { site: rule, until };
  },

  /** Blocks `site` again at once. */
  endException(site) { exceptions.delete(String(site ?? "").toLowerCase()); return this.userRules(); },
};
