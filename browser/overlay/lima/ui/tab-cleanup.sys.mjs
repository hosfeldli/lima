/* Smart Tab Cleanup: suggestions from the tabs themselves — addresses, last
 * use, sites and folders — never from an AI. Pure functions (no Gecko APIs),
 * so `browser/tests` runs them in Node. Nothing here changes a tab: the
 * cleanup page shows every proposed change and you choose what to apply,
 * and the sidebar's broom applies `automaticChanges` to temporary tabs.
 *
 * A tab is a plain object: { id, url, title, lastAccessed, pinned, essential,
 * selected, playing, sharing, busy, agent, downloading, folder, folderId,
 * workspace, workspaceDone, space, unsavedInput, temporary, unloaded }. */

const DAY = 86_400_000;
export const INACTIVE_DAYS = 14;

/** The same page, whatever the tracking parameters and fragments. */
export function pageKey(url) {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return url;
    for (const name of [...parsed.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|mc_|ref$|ref_src$|igshid$|si$)/i.test(name)) parsed.searchParams.delete(name);
    }
    parsed.hash = "";
    return `${parsed.host.replace(/^www\./, "")}${parsed.pathname.replace(/\/$/, "")}${parsed.search}`;
  } catch { return url; }
}

/** The site a page belongs to, for grouping ("docs.google.com" → "google.com" is too broad; the host is kept). */
export function siteOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

const TEMPORARY = /\/(log-?in|sign-?in|signin|sign_in|oauth2?|authorize|auth\/|callback|sso|saml|verify|verification|confirm|confirmation|checkout\/(thank|complete|success)|order-confirmation|thank-?you|unsubscribe|2fa|mfa|otp)\b/i;

/** Why a tab must stay as it is, or null. */
export function protection(tab, now = Date.now()) {
  if (tab.pinned || tab.essential) return "Pinned";
  if (tab.selected) return "You're on this tab";
  if (tab.playing) return "Playing sound";
  if (tab.sharing) return "Sharing your camera, microphone or screen";
  if (tab.downloading) return "Downloading";
  if (tab.agent) return "An agent is using it";
  if (tab.unsavedInput) return "Has unsaved input";
  if (TEMPORARY.test(tab.url ?? "") && now - (tab.lastAccessed || 0) < 60 * 60_000) return "Signing in or confirming right now";
  if (!/^https?:/.test(tab.url ?? "")) return "A Lima or browser page";
  return null;
}

/** Folder names from a site: "github.com" → "GitHub", "docs.python.org" → "Python Docs". */
export function folderName(site) {
  const known = { "github.com": "GitHub", "youtube.com": "YouTube", "google.com": "Google", "docs.google.com": "Google Docs", "amazon.com": "Amazon",
    "reddit.com": "Reddit", "wikipedia.org": "Wikipedia", "en.wikipedia.org": "Wikipedia", "stackoverflow.com": "Stack Overflow", "nytimes.com": "New York Times" };
  if (known[site]) return known[site];
  if (/^[\d.]+$|^\[|^localhost$/.test(site)) return site;
  const parts = site.split(".").filter(part => !["com", "org", "net", "io", "co", "app", "dev", "uk", "www"].includes(part));
  return parts.reverse().map(part => part[0].toUpperCase() + part.slice(1)).join(" ") || site;
}

/** Suggested changes, by category, and the tabs left alone (with why). */
export function analyze(tabs, { now = Date.now(), inactiveDays = INACTIVE_DAYS } = {}) {
  const protectedTabs = [];
  const open = [];
  for (const tab of tabs) {
    const reason = protection(tab, now);
    if (reason) protectedTabs.push({ id: tab.id, title: tab.title, url: tab.url, reason });
    else open.push(tab);
  }
  const suggestions = [];
  const taken = new Set();
  const take = (tab, change) => { taken.add(tab.id); return { tabId: tab.id, title: tab.title, url: tab.url, ...change }; };

  // Exact duplicates: keep the most recently used copy.
  const byPage = new Map();
  for (const tab of open) {
    const key = pageKey(tab.url);
    if (!byPage.has(key)) byPage.set(key, []);
    byPage.get(key).push(tab);
  }
  const duplicates = [...byPage.values()].filter(group => group.length > 1).flatMap(group => {
    const [keep, ...rest] = [...group].sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
    return rest.map(tab => take(tab, { action: "close", destination: `Keeps the copy you used last (${keep.title})` }));
  });
  if (duplicates.length) suggestions.push({ id: "duplicates", title: "Duplicate tabs", detail: `${duplicates.length} tab${duplicates.length === 1 ? "" : "s"} repeat a page that's already open.`, changes: duplicates });

  // Finished agent research: the board stays, its supporting tabs go.
  const finished = open.filter(tab => !taken.has(tab.id) && tab.workspace && tab.workspaceDone).map(tab => take(tab, { action: "close", destination: "The workspace keeps its notes and results" }));
  if (finished.length) suggestions.push({ id: "completed", title: "Completed research", detail: `${finished.length} tab${finished.length === 1 ? "" : "s"} from finished agent tasks.`, changes: finished });

  // Sign-in, confirmation and thank-you pages you've moved on from.
  const temporary = open.filter(tab => !taken.has(tab.id) && TEMPORARY.test(tab.url)).map(tab => take(tab, { action: "close", destination: "Sign-in and confirmation pages aren't needed again" }));
  if (temporary.length) suggestions.push({ id: "temporary", title: "Temporary pages", detail: `${temporary.length} sign-in or confirmation page${temporary.length === 1 ? "" : "s"}.`, changes: temporary });

  // Inactive: unloaded, not closed (they stay where they are).
  const inactive = open.filter(tab => !taken.has(tab.id) && now - (tab.lastAccessed || now) > inactiveDays * DAY)
    .map(tab => take(tab, { action: "unload", destination: `Unused for ${Math.floor((now - tab.lastAccessed) / DAY)} days; stays in the sidebar` }));
  if (inactive.length) suggestions.push({ id: "inactive", title: "Inactive tabs", detail: `${inactive.length} tab${inactive.length === 1 ? "" : "s"} unused for ${inactiveDays}+ days.`, changes: inactive });

  // Related loose tabs: three or more from one site become a folder.
  const loose = open.filter(tab => !taken.has(tab.id) && !tab.folder && !tab.workspace);
  const bySite = new Map();
  for (const tab of loose) {
    const site = siteOf(tab.url);
    if (!site) continue;
    if (!bySite.has(site)) bySite.set(site, []);
    bySite.get(site).push(tab);
  }
  const related = [...bySite.entries()].filter(([, group]) => group.length >= 3)
    .flatMap(([site, group]) => group.map(tab => take(tab, { action: "group", destination: folderName(site) })));
  if (related.length) {
    const folders = new Set(related.map(change => change.destination));
    suggestions.push({ id: "related", title: "Related tabs", detail: `${related.length} tabs could form ${folders.size} folder${folders.size === 1 ? "" : "s"} (${[...folders].slice(0, 3).join(", ")}).`, changes: related });
  }
  return { suggestions, protected: protectedTabs, total: tabs.length };
}

/** What the broom does without asking: only to temporary tabs (the loose
 * ones below the bar), compared only with each other. It closes and unloads
 * but never groups, since a folder would make them saved tabs. */
export function automaticChanges(tabs, options) {
  const temporary = tabs.filter(tab => tab.temporary);
  const unloaded = new Set(temporary.filter(tab => tab.unloaded).map(tab => tab.id));
  return analyze(temporary, options).suggestions.flatMap(suggestion => suggestion.changes)
    .filter(change => change.action === "close" || (change.action === "unload" && !unloaded.has(change.tabId)));
}
