/* Site settings from ⌘K. "meet camera", "camera for meet.google.com" or
 * "block notifications github" offer Allow, Always Ask and Block for that
 * site (Gecko's SitePermissions, the same store the site panel uses), and
 * Show Site Settings, which opens the site panel at that permission. The
 * site has to be open in a tab or in your history. "site settings" lists
 * the current site's permissions, each changeable in place.
 * ui/site-permissions.sys.mjs reads the query. */

import { COMMON_PERMISSIONS, PERMISSION, matchSite, parseSiteQuery } from "resource://lima/ui/site-permissions.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SitePermissions: "resource:///modules/SitePermissions.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

// History lookups by what was typed: { host, origin } or null once known.
const fromHistory = new Map();
const pending = new Set();

const originOf = url => { try { const parsed = new URL(url); return /^https?:$/.test(parsed.protocol) ? parsed.origin : null; } catch { return null; } };
const hostOf = origin => new URL(origin).host;

/** Sites open in tabs of `win`'s kind: host → { origin, tab }, this window first. */
function openSites(win) {
  const isPrivate = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  const sites = new Map();
  const windows = [win, ...[...Services.wm.getEnumerator("navigator:browser")].filter(other => other !== win && !other.closed
    && lazy.PrivateBrowsingUtils.isWindowPrivate(other) === isPrivate)];
  for (const other of windows) {
    const tabs = [other.gBrowser.selectedTab, ...[...other.gBrowser.tabs].sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))];
    for (const tab of tabs) {
      const origin = originOf(lazy.tabURL(tab) ?? "");
      if (origin && !sites.has(hostOf(origin))) sites.set(hostOf(origin), { origin, tab });
    }
  }
  return sites;
}

async function lookUp(site) {
  const db = await lazy.PlacesUtils.promiseDBConnection();
  const like = `%${site.replace(/[\\%_]/g, c => `\\${c}`)}%`;
  const rows = await db.executeCached(
    `SELECT url FROM moz_places WHERE hidden = 0 AND (url LIKE :https OR url LIKE :http) AND url LIKE :pattern ESCAPE '\\'
      ORDER BY frecency DESC LIMIT 60`, { pattern: like, https: "https://%", http: "http://%" });
  const origins = new Map();
  for (const row of rows) {
    const origin = originOf(row.getResultByName("url"));
    if (origin && !origins.has(hostOf(origin))) origins.set(hostOf(origin), origin);
  }
  const host = matchSite(site, [...origins.keys()]);
  return host ? { host, origin: origins.get(host) } : null;
}

function principalFor(origin, isPrivate) {
  return Services.scriptSecurityManager.createContentPrincipalFromOrigin(isPrivate ? `${origin}^privateBrowsingId=1` : origin);
}

function stateName(state) {
  const P = lazy.SitePermissions;
  if (state === P.ALLOW) return "Allow";
  if (state === P.BLOCK || state === P.AUTOPLAY_BLOCKED_ALL) return "Block";
  return "Ask";
}

/** The choices a permission offers, as { state, name }: Allow, Ask, Block. */
function choices(id) {
  const order = { Allow: 0, Ask: 1, Block: 2 };
  return lazy.SitePermissions.getAvailableStates(id).map(state => ({ state, name: stateName(state) }))
    .filter((choice, index, all) => all.findIndex(other => other.name === choice.name) === index)
    .sort((a, b) => order[a.name] - order[b.name]);
}

function current(principal, id) {
  const found = lazy.SitePermissions.getForPrincipal(principal, id);
  return found?.state ?? lazy.SitePermissions.getDefault(id);
}

function set(principal, id, state, browser) {
  lazy.SitePermissions.setForPrincipal(principal, id, state, lazy.SitePermissions.SCOPE_PERSISTENT, browser ?? null);
}

const sentence = (name, label, host) => name === "Ask" ? `Always Ask for ${label} on ${host}` : `${name} ${label} on ${host}`;

const available = id => !!PERMISSION[id] && (() => { try { return lazy.SitePermissions.listPermissions().includes(id); } catch { return true; } })();

const ZOOM = "browser.content.full-zoom";
const contentPrefs = () => Cc["@mozilla.org/content-pref/service;1"].getService(Ci.nsIContentPrefService2);
const zoomOf = (url, context) => new Promise(resolve => {
  let value = null;
  contentPrefs().getByDomainAndName(url, ZOOM, context, {
    handleResult: pref => { value = pref.value; }, handleCompletion: () => resolve(value), handleError: () => resolve(null),
  });
});
const setZoom = (url, value, context) => new Promise(resolve => {
  const done = { handleCompletion: resolve, handleError: resolve };
  if (value == null) contentPrefs().removeByDomainAndName(url, ZOOM, context, done);
  else contentPrefs().set(url, ZOOM, value, context, done);
});

/** What you changed for a site: its saved permissions, its zoom and
 * whether Lima's page cleanup is off there. */
async function siteChanges(tab) {
  const url = lazy.tabURL(tab) ?? "";
  const origin = originOf(url);
  if (!origin) return null;
  const win = tab.ownerDocument.defaultView;
  const isPrivate = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  const principal = principalFor(origin, isPrivate);
  const permissions = lazy.SitePermissions.getAllByPrincipal(principal)
    .filter(item => item.scope === lazy.SitePermissions.SCOPE_PERSISTENT && item.state !== lazy.SitePermissions.getDefault(item.id));
  const context = tab.linkedBrowser?.loadContext ?? null;
  const zoom = context ? await zoomOf(url, context) : null;
  const host = hostOf(origin);
  const { OFF_SITES } = ChromeUtils.importESModule("resource://lima/actors/LimaSearchCleanChild.sys.mjs");
  const offSites = Services.prefs.getStringPref(OFF_SITES, "").split(",").filter(Boolean);
  const cleanupOff = offSites.some(site => site === host || site === host.replace(/^www\./, ""));
  return { url, host, principal, permissions, zoom, context, cleanupOff, OFF_SITES };
}

export const LimaSiteSettings = {
  /** How many settings you changed for `tab`'s site (0 when none). */
  async changedCount(tab) {
    const found = await siteChanges(tab);
    return found ? found.permissions.length + (found.zoom != null ? 1 : 0) + (found.cleanupOff ? 1 : 0) : 0;
  },

  /** Puts every setting you changed for `tab`'s site back to its default:
   * permissions, zoom, and Lima's page cleanup. Returns { host, count,
   * undo() } or null when there was nothing to reset. Site data and
   * cookies are untouched (Clear Cookies and Site Data does that). */
  async reset(tab) {
    const found = await siteChanges(tab);
    if (!found) return null;
    const { url, host, principal, permissions, zoom, context, cleanupOff, OFF_SITES } = found;
    const browser = tab.linkedBrowser ?? null;
    for (const item of permissions) lazy.SitePermissions.removeFromPrincipal(principal, item.id, browser);
    if (zoom != null && context) await setZoom(url, null, context);
    const withoutHost = list => list.split(",").filter(site => site && site !== host && site !== host.replace(/^www\./, "")).join(",");
    const offBefore = Services.prefs.getStringPref(OFF_SITES, "");
    if (cleanupOff) Services.prefs.setStringPref(OFF_SITES, withoutHost(offBefore));
    const count = permissions.length + (zoom != null ? 1 : 0) + (cleanupOff ? 1 : 0);
    return {
      host, count,
      undo: async () => {
        for (const item of permissions) lazy.SitePermissions.setForPrincipal(principal, item.id, item.state, item.scope, browser);
        if (zoom != null && context) await setZoom(url, zoom, context);
        if (cleanupOff) Services.prefs.setStringPref(OFF_SITES, offBefore);
      },
    };
  },

  /** Resets `tab`'s site with a toast that offers Undo. */
  async resetWithToast(win, tab) {
    const { showToast } = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
    const result = await this.reset(tab);
    if (!result?.count) {
      showToast(win, { title: "Nothing to reset", detail: result?.host ? `${result.host} uses the defaults` : "" });
      return result;
    }
    showToast(win, { title: "Site settings reset", detail: `${result.count} on ${result.host}`, undo: () => result.undo() });
    return result;
  },

  /** ⌘K commands for `text` in `win`, or []. When the site is only in
   * history, the first call starts a lookup and `onLater` runs once it
   * answers, so the palette can show them. */
  commands(win, text, { onLater = null } = {}) {
    const parsed = parseSiteQuery(text);
    if (!parsed) return [];
    const isPrivate = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
    const open = openSites(win);
    let site = null;
    if (parsed.siteSettings && !parsed.site) {
      const origin = originOf(lazy.tabURL(win.gBrowser.selectedTab) ?? "");
      if (origin) site = { host: hostOf(origin), origin, tab: win.gBrowser.selectedTab };
    } else {
      const host = matchSite(parsed.site, [...open.keys()]);
      if (host) site = { host, ...open.get(host) };
      else if (!isPrivate) {
        const known = fromHistory.get(parsed.site);
        if (known) site = { ...known, tab: null };
        else if (known === undefined && !pending.has(parsed.site)) {
          pending.add(parsed.site);
          lookUp(parsed.site).then(found => { fromHistory.set(parsed.site, found); if (found) onLater?.(); })
            .catch(() => fromHistory.set(parsed.site, null)).finally(() => pending.delete(parsed.site));
        }
      }
    }
    if (!site) return [];
    const principal = principalFor(site.origin, isPrivate);
    const browser = site.tab?.linkedBrowser ?? null;
    const base = { icon: "lock", group: "Site Settings", private: true, transient: true, contexts: [] };
    const show = permission => site.tab ? [{ ...base, id: `site:${site.host}:show`, title: `Show Site Settings for ${site.host}`,
      description: permission ? `The site panel, at ${PERMISSION[permission].label}` : "The site panel, with its permissions",
      run: ctx => { this.showPanel(ctx.win, site.tab, permission); } }] : [];

    if (parsed.permission) {
      const id = parsed.permission;
      if (!available(id)) return [];
      const { label } = PERMISSION[id];
      const now = stateName(current(principal, id));
      const options = choices(id).map(choice => ({ ...base, id: `site:${site.host}:${id}:${choice.name}`,
        title: sentence(choice.name, label, site.host),
        description: choice.name === now ? `${label} is set to ${now} now` : `Now: ${now}`,
        run: () => {
          set(principal, id, choice.state, browser);
          return { notice: `${label}: ${choice.name} on ${site.host}` };
        } }));
      const wanted = options.find(option => option.id.endsWith(`:${({ allow: "Allow", ask: "Ask", block: "Block" })[parsed.intent]}`));
      const rest = options.filter(option => option !== wanted).sort((a, b) => (a.id.endsWith(`:${now}`) ? 1 : 0) - (b.id.endsWith(`:${now}`) ? 1 : 0));
      return [...(wanted ? [wanted] : []), ...rest, ...show(id)];
    }

    // "site settings": every common permission, changed in place.
    const rows = COMMON_PERMISSIONS.filter(available).map(id => {
      const { label } = PERMISSION[id];
      const options = choices(id);
      const now = current(principal, id);
      return { ...base, id: `site:${site.host}:${id}`, title: `${label} on ${site.host}`, valueLabel: stateName(now),
        description: `Allow, ask or block ${label.toLowerCase()} for this site`,
        form: { type: "object", required: ["value"], properties: { value: { title: label,
          oneOf: options.map(choice => ({ const: choice.name, title: choice.name })), default: stateName(now) } } },
        run: (_ctx, values) => {
          const choice = options.find(option => option.name === values.value);
          if (!choice) throw new Error("Choose Allow, Ask or Block.");
          set(principal, id, choice.state, browser);
          return { notice: `${label}: ${choice.name} on ${site.host}` };
        } };
    });
    return [...show(null), ...rows];
  },

  /** The site panel for `tab`'s site (Zen's site data panel), with the
   * permission's row in view and focused; Page Info's permissions if the
   * panel isn't there. */
  async showPanel(win, tab, permission = null) {
    const owner = tab.ownerGlobal ?? win;
    owner.focus();
    owner.gBrowser.selectedTab = tab;
    const doc = owner.document;
    const anchor = doc.getElementById("zen-site-data-icon-button");
    if (!anchor || anchor.hidden || !anchor.getBoundingClientRect().width) {
      owner.BrowserCommands?.pageInfo?.(null, "permTab");
      return;
    }
    // Let the tab switch settle so the panel shows this site.
    await new Promise(resolve => owner.setTimeout(resolve, 60));
    anchor.click();
    if (!permission) return;
    for (let tries = 0; tries < 30; tries++) {
      await new Promise(resolve => owner.setTimeout(resolve, 50));
      const item = [...doc.querySelectorAll(`.permission-popup-permission-item-${owner.CSS.escape(permission)}`)].find(node => node.getBoundingClientRect().height);
      if (!item) continue;
      item.scrollIntoView({ block: "nearest" });
      item.setAttribute("lima-focus", "true");
      owner.setTimeout(() => item.removeAttribute("lima-focus"), 1600);
      (item.querySelector("toolbarbutton, button") ?? item).focus?.();
      return;
    }
  },
};
