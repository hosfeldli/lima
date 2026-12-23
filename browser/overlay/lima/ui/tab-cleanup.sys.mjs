/* Smart Tab Cleanup: suggestions from the tabs themselves — addresses, last
 * use, sites and folders — never from an AI. Pure functions (no Gecko APIs),
 * so `browser/tests` runs them in Node. Nothing here changes a tab: the
 * cleanup page shows every proposed change and you choose what to apply,
 * and the sidebar's broom applies `automaticChanges` to temporary tabs.
 *
 * A tab is a plain object: { id, url, title, lastAccessed, pinned, essential,
 * selected, playing, sharing, busy, downloading, split, live,
 * folder, folderId, containerId, privateBrowsingId, unsavedInput, temporary,
 * unloaded, renamed, arranged, blank, applicationState, containerTemp }. `applicationState`
 * is [history state, session storage] when the page keeps its own. `arranged` marks a tab you moved by
 * hand, which Cleanup never touches; `blank` a new tab never used.
 * `containerTemp` marks one of a container's temporary tabs (opened from it,
 * at the end of its folder): it is as temporary as a loose tab, so it can
 * close, but it is never filed, grouped or renamed out of its container.
 * A folder is { id, label, parent, parentLabel, tabs, folders, kept },
 * where `tabs` and `folders` list what is directly inside it, and `kept` is
 * true for permanent and live browser folders. A loaded tab may also carry
 * `canonical` (the address it names for itself, on its own site),
 * `fingerprint` (a SimHash of its article's words) and `textLength`, from
 * page-identity, so the same article at two addresses is one page. */

import { sameArticle } from "./page-identity.sys.mjs";

const DAY = 86_400_000;
export const INACTIVE_DAYS = 14;

// Parameters that only say where a link was shared from or clicked.
const TRACKING_PARAMETERS = new Set([
  "fbclid", "gclid", "gclsrc", "msclkid", "dclid", "wbraid", "gbraid", "yclid", "twclid", "ttclid", "li_fat_id", "igshid", "igsh",
  "mc_cid", "mc_eid", "_ga", "_gl", "_hsenc", "_hsmi", "mkt_tok", "oly_anon_id", "oly_enc_id", "vero_id", "rb_clickid", "s_cid",
  "smid", "smtyp", "cmpid", "ref_src", "ref_url", "trk", "spm", "scm",
]);
// Share and click parameters that mean nothing on these sites only.
const SITE_PARAMETERS = [
  [/(^|\.)(youtube\.com|youtu\.be)$/, /^(si|feature|pp|ab_channel)$/],
  [/(^|\.)spotify\.com$/, /^(si|context|nd)$/],
  [/(^|\.)amazon\.[a-z.]+$/, /^(ref|ref_|pd_rd_\w+|pf_rd_\w+|qid|sr|crid|sprefix|dib|dib_tag|content-id|_encoding|psc|th)$/],
  [/(^|\.)(x|twitter)\.com$/, /^(s|t)$/],
  // Docs, Drive, Notion and Figma links say only how they were shared.
  [/^(docs|drive)\.google\.com$/, /^(usp|pli)$/],
  [/(^|\.)notion\.(so|site|com)$/, /^(pvs|source)$/],
  [/(^|\.)figma\.com$/, /^(t|fuid|share_link_id)$/],
];

/** Links that only pass you on: Google's, Facebook's, Reddit's, Slack's and
 * YouTube's redirect pages, each with the parameter that names where to. */
const REDIRECTS = [
  [/^(www\.)?google\.[a-z.]+$/, /^\/url$/, ["q", "url"]],
  [/^l\.(facebook|instagram|messenger)\.com$/, /^\/l\.php$/, ["u"]],
  [/^out\.reddit\.com$/, /^\//, ["url"]],
  [/^slack-redir\.net$/, /^\/link$/, ["url"]],
  [/^(www\.)?youtube\.com$/, /^\/redirect$/, ["q"]],
];

/** Where a redirect link leads, or the address itself. */
export function unwrapRedirect(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    for (const [site, path, names] of REDIRECTS) {
      if (!site.test(host) || !path.test(parsed.pathname)) continue;
      for (const name of names) {
        const target = parsed.searchParams.get(name);
        if (target && /^https?:\/\//i.test(target)) return target;
      }
    }
  } catch {}
  return url;
}

/** A fragment that is an app's own route or state (#/inbox, #!/a,
 * #inbox/12, #view=2, Gmail's #sent) makes a different page. One that only
 * names a spot in a document (/docs/fetch#syntax, /repo#readme) doesn't.
 * An address ending in "/" is an app's or a site's front page, so its
 * fragment counts too. */
const APP_HOSTS = /^(mail|calendar|chat|keep|contacts)\.google\.com$|^outlook\.(live|office|office365)\.com$|^app\.|^web\./;
const isRoute = ({ hash, pathname, hostname }) => /^#[!/]|[/=&?]/.test(hash) || pathname.endsWith("/") || APP_HOSTS.test(hostname);

/** The page an address shows, for finding copies: the full address without
 * recognized tracking or share parameters, redirect wrappers or in-page
 * anchors. Parameters a site uses (?v=, ?authuser=, /u/1/) stay. */
export function pageKey(url) {
  try {
    const parsed = new URL(unwrapRedirect(url));
    if (!/^https?:$/.test(parsed.protocol)) return url;
    const host = parsed.hostname.toLowerCase();
    const local = SITE_PARAMETERS.find(([site]) => site.test(host))?.[1];
    if (parsed.search) {
      // Retain the original encoding and order of parameters the site may use.
      const query = parsed.search.slice(1).split("&").filter(parameter => {
        const name = new URLSearchParams(parameter).keys().next().value ?? "";
        return name && !TRACKING_PARAMETERS.has(name) && !name.startsWith("utm_") && !local?.test(name);
      });
      parsed.search = query.join("&");
    }
    // Amazon puts its click trail in the path too: /dp/B0…/ref=sr_1_1.
    if (/(^|\.)amazon\./.test(host)) parsed.pathname = parsed.pathname.replace(/\/ref=[^/]*$/, "");
    if (parsed.hash && !isRoute(parsed)) parsed.hash = "";
    return parsed.href;
  } catch { return url; }
}

/** The site a page belongs to, for grouping ("docs.google.com" → "google.com" is too broad; the host is kept). */
export function siteOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

const TEMPORARY = /\/(log-?in|sign-?in|signin|sign_in|oauth2?|authorize|auth\/|callback|sso|saml|verify|verification|confirm|confirmation|checkout\/(thank|complete|success)|order-confirmation|thank-?you|unsubscribe|2fa|mfa|otp)\b/i;

/** Work in progress: what every way of closing tabs keeps, Clear All, the
 * broom, Review Cleanup, Close Folder and Delete Selected alike. A call
 * (live, or in the ten minutes after one, while it may be reconnecting),
 * sound playing, a download under way, text you typed and haven't sent,
 * and a sign-in or confirmation from the last hour. The kind, or null. */
export function workInProgress(tab, now = Date.now()) {
  if (tab.sharing) return "call";
  if (tab.recentCall) return "recentCall";
  if (tab.playing) return "playing";
  if (tab.downloading) return "downloading";
  if (tab.unsavedInput) return "typed";
  if (TEMPORARY.test(tab.url ?? "") && now - (tab.lastAccessed || 0) < 60 * 60_000) return "signin";
  return null;
}

const WORK_REASONS = { call: "In a call or sharing a device", recentCall: "Recently in a call", playing: "Playing sound",
  downloading: "Downloading", typed: "Has unsaved input", signin: "Signing in or confirming right now" };
/** The sentence Review shows for a kind of work in progress. */
export const workReason = kind => WORK_REASONS[kind] ?? null;

/** What a clear kept, for its toast: "1 call kept", "3 kept: 1 call,
 * 2 playing". `kept` counts each kind from workInProgress (a recent call
 * counts as a call). Empty when nothing was kept. */
export function keptWords(kept = {}) {
  const nouns = [["call", "call", "calls"], ["playing", "playing", "playing"], ["downloading", "downloading", "downloading"],
    ["typed", "with typing", "with typing"], ["signin", "signing in", "signing in"]];
  const counts = { ...kept, call: (kept.call ?? 0) + (kept.recentCall ?? 0) };
  const parts = nouns.filter(([kind]) => counts[kind] > 0).map(([kind, one, many]) => `${counts[kind]} ${counts[kind] === 1 ? one : many}`);
  if (!parts.length) return "";
  if (parts.length === 1) return `${parts[0]} kept`;
  const total = nouns.reduce((sum, [kind]) => sum + (counts[kind] > 0 ? counts[kind] : 0), 0);
  return `${total} kept: ${parts.join(", ")}`;
}

/** Why a tab must stay as it is, or null. */
export function protection(tab, now = Date.now()) {
  if (tab.pinned || tab.essential) return "Pinned";
  if (tab.selected) return "You're on this tab";
  const work = workInProgress(tab, now);
  if (work) return WORK_REASONS[work];
  if (tab.split) return "In a split view";
  if (tab.live) return "In a live folder, which updates itself";
  // A new tab you never typed into is the one browser page Cleanup may close.
  if (tab.blank) return null;
  if (!/^https?:/.test(tab.url ?? "")) return "A Lima or browser page";
  return null;
}

const BLANK = new Set(["", "about:blank", "about:newtab", "about:home", "about:privatebrowsing"]);

/** A new tab that never went anywhere: a blank page with no history behind it. */
export function isBlankTab({ url, historyLength = 1 }) {
  return BLANK.has(String(url ?? "")) && historyLength <= 1;
}

/** Loaded background tabs unused for this long are offered for unloading. */
export const HEAVY_MINUTES = 60;

/** Folder names from a site: "github.com" → "GitHub", "docs.python.org" → "Python Docs". */
const KNOWN = { "github.com": "GitHub", "gitlab.com": "GitLab", "youtube.com": "YouTube", "youtu.be": "YouTube", "google.com": "Google", "docs.google.com": "Google Docs",
  "amazon.com": "Amazon", "reddit.com": "Reddit", "wikipedia.org": "Wikipedia", "en.wikipedia.org": "Wikipedia", "stackoverflow.com": "Stack Overflow",
  "nytimes.com": "New York Times", "developer.mozilla.org": "MDN", "mozilla.org": "Mozilla", "linkedin.com": "LinkedIn", "x.com": "X", "bbc.com": "BBC",
  "bbc.co.uk": "BBC", "cnn.com": "CNN", "npr.org": "NPR", "theverge.com": "The Verge", "arstechnica.com": "Ars Technica", "ebay.com": "eBay",
  "bestbuy.com": "Best Buy", "airbnb.com": "Airbnb", "figma.com": "Figma", "notion.so": "Notion", "notion.com": "Notion", "npmjs.com": "npm",
  "pypi.org": "PyPI", "hackernews.com": "Hacker News", "news.ycombinator.com": "Hacker News", "apple.com": "Apple", "chatgpt.com": "ChatGPT", "claude.ai": "Claude" };
/** A well-known site's own name, or null. */
export const knownName = site => KNOWN[String(site ?? "").replace(/^www\./, "")] ?? null;

export function folderName(site) {
  if (knownName(site)) return knownName(site);
  if (/^[\d.]+$|^\[|^localhost$/.test(site)) return site;
  // The top-level domain (and a country's "co.", "com." …) says nothing.
  const labels = site.split(".");
  const cut = labels.length > 2 && labels.at(-1).length === 2 && ["co", "com", "org", "net", "ac", "gov"].includes(labels.at(-2)) ? 2 : labels.length > 1 ? 1 : 0;
  const parts = labels.slice(0, labels.length - cut).filter(part => part && !["www", "m", "app"].includes(part));
  return parts.reverse().map(part => part[0].toUpperCase() + part.slice(1)).join(" ") || site;
}

const fold = text => String(text ?? "").normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();

/** A shorter title made only of the page's own words, or null. It drops an
 * unread count and the site's name, which the icon already shows. */
export function clearerTitle(title, url) {
  const full = String(title ?? "").replace(/\s+/g, " ").trim();
  const site = siteOf(url);
  if (full.length < 32 || !site) return null;
  const names = new Set([site, folderName(site), ...site.split(".").slice(0, -1)].map(fold).filter(name => name.length > 1));
  const parts = full.replace(/^\(\d[\d.,]*\+?\)\s*/, "").split(/\s+[|·•–—-]\s+/);
  while (parts.length > 1 && names.has(fold(parts.at(-1)))) parts.pop();
  while (parts.length > 1 && names.has(fold(parts[0]))) parts.shift();
  const short = parts.length === 1 ? parts[0] : full.slice(full.indexOf(parts[0]), full.lastIndexOf(parts.at(-1)) + parts.at(-1).length);
  return short.length >= 6 && full.length - short.length >= 6 ? short : null;
}

/** Identifies one suggestion, with everything it would do. Before applying,
 * Lima looks again and skips any suggestion it would no longer make. */
export function changeKey({ action, tabId = null, folderId = null, into = null, destination = null, url = null, keepTabId = null, parent = null }) {
  const key = [action, tabId, folderId, into, url, keepTabId, ["group", "rename"].includes(action) ? destination : null];
  // A new folder inside the folder you're reviewing.
  if (parent) key.push(parent);
  return JSON.stringify(key);
}

/** Every action a Cleanup suggestion can take. */
const ACTIONS = new Set(["close", "archive", "unload", "group", "file", "rename", "removeFolder", "mergeFolder", "unwrapFolder", "flattenFolder"]);

/** The change a key names, as Review showed it (changeKey's inverse), or
 * null for anything that isn't one. Applying acts on what you reviewed, not
 * on a fresh look that can differ in ways that don't matter (a page's own
 * address read since, a title's unread count). */
export function changeFromKey(key) {
  let parts;
  try { parts = JSON.parse(String(key)); } catch { return null; }
  if (!Array.isArray(parts) || parts.length < 7 || parts.length > 8) return null;
  const [action, tabId, folderId, into, url, keepTabId, destination, parent = null] = parts;
  if (!ACTIONS.has(action) || ![tabId, folderId, into, url, keepTabId, destination, parent].every(part => part === null || typeof part === "string")) return null;
  if (!tabId && !folderId) return null;
  return { action, tabId, folderId, into, url, keepTabId, destination, parent };
}

const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** Empty folders, folders that repeat a neighbour's name, and folders that
 * hold nothing but one other folder. Each folder is in at most one change. */
function folderChanges(folders) {
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const open = folders.filter(folder => !folder.kept);
  const taken = new Set();
  const where = folder => folder.parentLabel ? `in ${folder.parentLabel}` : "at the top level";
  const empty = open.filter(folder => !folder.tabs.length && !folder.folders.length).map(folder => {
    taken.add(folder.id);
    return { folderId: folder.id, title: folder.label, action: "removeFolder", reason: `Nothing in it (${where(folder)})` };
  });
  const merges = [];
  const named = new Map();
  for (const folder of open) {
    const name = String(folder.label ?? "").trim().toLowerCase();
    if (taken.has(folder.id) || !name) continue;
    const key = JSON.stringify([folder.parent, name]);
    const first = named.get(key);
    if (!first) { named.set(key, folder); continue; }
    taken.add(first.id);
    taken.add(folder.id);
    merges.push({ folderId: folder.id, into: first.id, title: folder.label, action: "mergeFolder", items: folder.tabs.length + folder.folders.length,
      reason: `Another folder named ${first.label} is also ${where(folder)}` });
  }
  for (const folder of open) {
    const only = folder.folders.length === 1 && !folder.tabs.length ? byId.get(folder.folders[0]) : null;
    if (!only || only.kept || taken.has(folder.id) || taken.has(only.id)) continue;
    taken.add(folder.id);
    taken.add(only.id);
    merges.push({ folderId: folder.id, into: only.id, title: folder.label, action: "unwrapFolder", reason: `It holds only the folder ${only.label}, which takes its place` });
  }
  return { empty, merges };
}

/** Suggested changes, by category, and the tabs left alone (with why).
 * Every change has a `reason`, and none is made of anything but the tabs'
 * own titles, addresses, times and folders. */
export function analyze(tabs, { now = Date.now(), inactiveDays = INACTIVE_DAYS, folders = [], archive = true, scope = null, scopeLabel = "this folder", revisit = {} } = {}) {
  const protectedTabs = [];
  const open = [];
  // Reviewing one folder (Clean Up This Folder…): what's in it is what you
  // asked to tidy, so its duplicates and its sites count even though every
  // tab there is saved, and moving a tab in by hand doesn't protect it.
  const scoped = tab => !!scope && tab.folderId === scope;
  // Saved in a folder (a container's temporary tabs only sit in one).
  const saved = tab => !!(tab.folderId || tab.folder) && !tab.containerTemp;
  for (const tab of tabs) {
    // Tabs you arranged by hand stay exactly where you put them.
    const reason = protection(tab, now) ?? (tab.arranged && !scope ? "You arranged it by hand" : null);
    if (reason) protectedTabs.push({ id: tab.id, title: tab.title, url: tab.url, reason });
    else open.push(tab);
  }
  const suggestions = [];
  const taken = new Set();
  const take = (tab, change) => { taken.add(tab.id); return { tabId: tab.id, title: tab.title, url: tab.url, ...change }; };
  const suggest = (id, title, detail, changes) => { if (changes.length) suggestions.push({ id, title, detail, changes }); };

  // New tabs that never went anywhere.
  const blank = open.filter(tab => tab.blank && tab.temporary)
    .map(tab => take(tab, { title: tab.title || "New Tab", action: "close", reason: "A new tab you never used" }));
  suggest("blank", "Empty new tabs", `${plural(blank.length, "new tab")} you never used.`, blank);
  for (const tab of open) if (tab.blank) taken.add(tab.id);

  // The same page (minus tracking parameters) in the same browsing identity.
  // A copy you kept (pinned, an Essential or in a folder) stays and loose
  // copies of it close; otherwise the copy you used last stays. Tabs in
  // groups you made and tabs you renamed stay where they are.
  // A page that names its own address (rel=canonical or og:url, on its own
  // site) counts as that address.
  const identity = tab => JSON.stringify([tab.containerId ?? 0, tab.privateBrowsingId ?? 0, pageKey(tab.canonical || tab.url)]);
  const keptCopies = new Map();
  for (const tab of tabs) {
    if (!/^https?:/.test(tab.url ?? "") || !(tab.pinned || tab.essential || saved(tab) && !scoped(tab) || tab.selected)) continue;
    // The one you're on wins over any other copy.
    if (!keptCopies.has(identity(tab)) || tab.selected) keptCopies.set(identity(tab), tab);
  }
  const byPage = new Map();
  // The copy that stays has no change of its own, but can still be grouped.
  const keepers = new Set();
  for (const tab of open) {
    if (tab.blank || (tab.grouped && !tab.automatic && !tab.containerTemp && !scoped(tab)) || saved(tab) && !scoped(tab) || tab.renamed || !/^https?:/.test(tab.url ?? "")) continue;
    const key = identity(tab);
    if (!byPage.has(key)) byPage.set(key, []);
    byPage.get(key).push(tab);
  }
  // The same article at two addresses (nearly the same words, the same site
  // and title): the two groups are one page.
  const article = tab => ({ url: tab.url, title: tab.title, fingerprint: tab.fingerprint, length: tab.textLength });
  const withText = [...byPage.keys()].filter(key => byPage.get(key).some(tab => tab.fingerprint));
  const merged = new Set();
  for (let i = 0; i < withText.length; i++) {
    const into = withText[i];
    if (merged.has(into)) continue;
    for (const other of withText.slice(i + 1)) {
      if (merged.has(other) || JSON.parse(into)[0] !== JSON.parse(other)[0]) continue;
      if (!byPage.get(into).some(a => byPage.get(other).some(b => sameArticle(article(a), article(b))))) continue;
      for (const tab of byPage.get(other)) tab.sameArticle = true;
      byPage.get(into).push(...byPage.get(other));
      byPage.delete(other);
      merged.add(other);
    }
  }
  const duplicates = [...byPage].flatMap(([key, group]) => {
    const kept = keptCopies.get(key);
    if (kept) {
      return group.map(tab => take(tab, { action: "close", keepTabId: kept.id,
        reason: kept.selected ? "The copy you're on stays open" : kept.folder ? `Already open in ${kept.folder}` : kept.essential ? "Already on the Shelf" : "Already open as a pinned tab" }));
    }
    if (group.length < 2) return [];
    const [keep, ...rest] = [...group].sort((a, b) => (b.selected - a.selected) || (b.lastAccessed || 0) - (a.lastAccessed || 0));
    taken.add(keep.id);
    keepers.add(keep.id);
    return rest.map(tab => take(tab, { action: "close", keepTabId: keep.id,
      reason: tab.sameArticle || keep.sameArticle ? "The same article is open at another address" : "The copy you used last stays open" }));
  }).map(change => {
    // A web app that kept its own state in this copy (where you were in
    // it) says so in Review.
    const tab = tabs.find(item => item.id === change.tabId);
    return tab?.applicationState?.[0] ? { ...change, stateful: true, reason: `${change.reason}. This copy has its own place in the app` } : change;
  });
  suggest("duplicates", "Duplicate tabs", `${plural(duplicates.length, "tab")} ${duplicates.length === 1 ? "repeats" : "repeat"} a page that's already open.`, duplicates);

  // Sign-in, confirmation and thank-you pages you've moved on from.
  const temporary = open.filter(tab => !taken.has(tab.id) && TEMPORARY.test(tab.url))
    .map(tab => take(tab, { action: "close", reason: "A sign-in or confirmation page you've finished with" }));
  suggest("temporary", "Temporary pages", `${plural(temporary.length, "sign-in or confirmation page")}.`, temporary);

  // Unused: loose tabs go to Browsing Rewind. Ones you filed stay where they
  // are and are only unloaded.
  const days = tab => Math.floor((now - tab.lastAccessed) / DAY);
  const unused = open.filter(tab => !taken.has(tab.id) && now - (tab.lastAccessed || now) > inactiveDays * DAY);
  const archived = archive ? unused.filter(tab => tab.temporary && (!tab.grouped || tab.containerTemp) && !tab.renamed)
    .map(tab => take(tab, { action: "archive", reason: `Not used for ${plural(days(tab), "day")}` })) : [];
  suggest("archive", "Unused tabs", `${plural(archived.length, "open tab")} you haven't used for ${inactiveDays} days. Archived tabs are in History for 30 days.`, archived);

  // Loose tabs join a folder that already holds only their site. Otherwise,
  // three or more from one site become a folder.
  const bySite = new Map();
  for (const tab of open) {
    const site = !taken.has(tab.id) && !tab.folder && !tab.grouped && !tab.renamed ? siteOf(tab.url) : "";
    if (!site) continue;
    if (!bySite.has(site)) bySite.set(site, []);
    bySite.get(site).push(tab);
  }
  const sitesByFolder = new Map();
  for (const tab of tabs) {
    if (!tab.folderId) continue;
    const sites = sitesByFolder.get(tab.folderId) ?? new Set();
    sites.add(siteOf(tab.url));
    sitesByFolder.set(tab.folderId, sites);
  }
  const homes = new Map();
  for (const folder of folders) {
    const sites = sitesByFolder.get(folder.id);
    const site = sites?.values().next().value;
    if (!folder.kept && folder.tabs.length >= 2 && site && sites.size === 1 && !homes.has(site)) homes.set(site, folder);
  }
  const related = [];
  const filed = [];
  for (const [site, group] of bySite) {
    const home = homes.get(site);
    if (home) filed.push(...group.map(tab => take(tab, { action: "file", into: home.id, destination: home.label, reason: `Everything in ${home.label} is from ${site}` })));
    else if (group.length >= 2) related.push(...group.map(tab => take(tab, { action: "group", destination: folderName(site), reason: `${group.length} open tabs are from ${site}` })));
  }
  // In a folder you're reviewing, two or more tabs from one site can have a
  // folder of their own inside it, when the folder holds other sites too.
  if (scope) {
    const direct = open.filter(tab => (!taken.has(tab.id) || keepers.has(tab.id)) && scoped(tab) && !tab.renamed && siteOf(tab.url));
    const sites = new Map();
    for (const tab of direct) sites.set(siteOf(tab.url), [...sites.get(siteOf(tab.url)) ?? [], tab]);
    const everything = tabs.filter(tab => tab.folderId === scope).length;
    for (const [site, group] of sites) {
      if (group.length < 2 || group.length >= everything) continue;
      related.push(...group.map(tab => take(tab, { action: "group", parent: scope, destination: folderName(site),
        reason: `${group.length} tabs in ${scopeLabel} are from ${site}` })));
    }
  }
  suggest("related", "Related tabs", `${plural(related.length, "tab")} could form ${plural(new Set(related.map(change => change.destination)).size, "folder")}.`, related);
  suggest("file", "Tabs that fit a folder", `${plural(filed.length, "tab")} could join the rest of ${filed.length === 1 ? "its" : "their"} site.`, filed);

  // A name sticks even when its page changes, so only pages you filed, which
  // stay put, get one. Never a name another tab already has.
  const names = new Set(tabs.map(tab => fold(tab.title)));
  const renamed = [];
  for (const tab of open) {
    if (taken.has(tab.id) || tab.renamed || !tab.folder || tab.keptFolder) continue;
    const title = clearerTitle(tab.title, tab.url);
    if (!title || names.has(fold(title))) continue;
    names.add(fold(title));
    renamed.push(take(tab, { action: "rename", destination: title, reason: "Leaves out what the site's icon already shows" }));
  }
  suggest("titles", "Clearer titles", `${plural(renamed.length, "saved tab")} could have a shorter name, from the page's own title.`, renamed);

  // Loaded pages in the background you haven't used for an hour hold memory.
  // Unloading keeps them in the sidebar; they load again when you open them.
  const idle = tab => now - (tab.lastAccessed || now);
  const ago = tab => idle(tab) >= DAY ? plural(days(tab), "day") : plural(Math.floor(idle(tab) / 3_600_000), "hour");
  const heavy = open.filter(tab => !taken.has(tab.id) && !tab.unloaded && idle(tab) > HEAVY_MINUTES * 60_000)
    // With on-device learning on, sites you rarely come back to come first.
    .sort((a, b) => (revisit[a.url] ?? 0) - (revisit[b.url] ?? 0) || (a.lastAccessed || 0) - (b.lastAccessed || 0))
    .map(tab => take(tab, { action: "unload", reason: `Not used for ${ago(tab)}. It stays in the sidebar` }));
  suggest("inactive", "Background tabs using memory", `${plural(heavy.length, "loaded tab")} you haven't used for an hour or more. They reload when you open them.`, heavy);

  const { empty, merges } = folderChanges(folders);
  suggest("empty", "Empty folders", `${plural(empty.length, "folder")} with nothing inside.`, empty);
  suggest("folders", "Folders to combine", `${plural(merges.length, "folder")} you may not need. Everything inside is kept.`, merges);
  return { suggestions, protected: protectedTabs, total: tabs.length };
}

/** What the broom closes on one click: exact duplicates and new tabs never
 * used, among loose temporary tabs you haven't arranged by hand. (It also
 * groups related tabs, files tabs by your folder rules and removes empty
 * temporary groups; those need the sidebar, so LimaTabCleanup.tidy does them.) */
export const ONE_CLICK = ["duplicates", "blank"];

/** Folders to offer first when you move `tabs` by hand ({ url, title }),
 * best first: ones whose rule takes them, then ones that already hold
 * pages from the same site. `folders` are { id, label, urls, rule? }, with
 * `matches(tab, rule)` from folder-rules. At most `limit`, each with why. */
export function folderSuggestions(tabs, folders, { matches = () => false, limit = 2 } = {}) {
  const sites = new Set(tabs.map(tab => siteOf(tab.url)).filter(Boolean));
  if (!sites.size) return [];
  const scored = [];
  for (const folder of folders) {
    if (tabs.length && tabs.every(tab => folder.urls.includes(tab.url))) continue;
    const ruled = folder.rule && tabs.every(tab => matches(tab, folder.rule));
    const same = folder.urls.filter(url => sites.has(siteOf(url))).length;
    // One stray page from the site isn't a home for it.
    if (!ruled && (same < 2 && !(same === 1 && folder.urls.length === 1))) continue;
    const site = [...sites][0];
    scored.push({ id: folder.id, label: folder.label, score: (ruled ? 1000 : 0) + same * 10 + (same === folder.urls.length ? 5 : 0),
      reason: ruled ? "Its rule matches" : `${same} from ${sites.size === 1 ? site : "these sites"}` });
  }
  return scored.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label)).slice(0, limit).map(({ score, ...rest }) => rest);
}
/** A temporary tab Cleanup may tidy: loose, or in a group the broom made. */
export const isLoose = tab => !!tab.temporary && (!tab.grouped || !!tab.automatic || !!tab.containerTemp) && !tab.renamed && !tab.arranged;
export function automaticChanges(tabs, options) {
  const loose = new Set(tabs.filter(isLoose).map(tab => tab.id));
  // Every tab is looked at, so a loose copy of a page you kept can close.
  return analyze(tabs, { ...options, archive: false }).suggestions
    .filter(suggestion => ONE_CLICK.includes(suggestion.id))
    .flatMap(suggestion => suggestion.changes.map(change => ({ ...change, kind: suggestion.id })))
    // A copy that kept its own place in a web app still closes: real sites
    // keep per-tab state all the time, and Undo or Rewind brings it back.
    .filter(change => loose.has(change.tabId));
}

/** Temporary groups left with nothing in them. `groups` are { id, label, size }. */
export function emptyGroups(groups) {
  return groups.filter(group => group.size === 0).map(group => ({ groupId: group.id, title: group.label, action: "removeGroup", reason: "Nothing left in it" }));
}

/** The sidebar as it is (`layout`: sections of rows; a row is a tab
 * { id, title } or a group { id, label, kind, tabs }) and as it would be after
 * `changes`, for Review Cleanup's side-by-side view. Pure, so the page can
 * redraw it as you tick changes. */
export function previewLayout(layout, changes) {
  const byTab = new Map(changes.filter(change => change.tabId).map(change => [change.tabId, change]));
  const byFolder = new Map(changes.filter(change => change.folderId).map(change => [change.folderId, change]));
  const gone = change => ["close", "archive"].includes(change?.action);
  const lookTab = tab => {
    const change = byTab.get(tab.id);
    if (gone(change)) return null;
    return { ...tab, title: change?.action === "rename" ? change.destination : tab.title, unloaded: tab.unloaded || change?.action === "unload",
      changed: !!change };
  };
  const moved = new Map();
  const newGroups = new Map();
  for (const change of changes) {
    if (change.action === "file" && change.into) moved.set(change.tabId, change.into);
    if (change.action === "group" && change.destination) newGroups.set(change.destination, [...newGroups.get(change.destination) ?? [], change.tabId]);
  }
  const allTabs = new Map(layout.flatMap(section => section.rows.flatMap(row => row.tabs ? row.tabs : [row])).map(tab => [tab.id, tab]));
  const grouped = new Set([...newGroups.values()].flat());
  const merges = new Map([...byFolder.values()].filter(change => change.into).map(change => [change.folderId, change.into]));
  const intoFolder = new Map();
  for (const [tabId, folderId] of moved) intoFolder.set(folderId, [...intoFolder.get(folderId) ?? [], tabId]);
  const sections = layout.map(section => ({ ...section, rows: section.rows.flatMap(row => {
    if (!row.tabs) {
      if (moved.has(row.id) || grouped.has(row.id)) return [];
      const tab = lookTab(row);
      return tab ? [tab] : [];
    }
    const change = byFolder.get(row.id);
    if (change?.action === "removeFolder" || change?.action === "removeGroup" || merges.has(row.id)) return [];
    const extra = [...intoFolder.get(row.id) ?? [], ...[...merges].filter(([, into]) => into === row.id)
      .flatMap(([from]) => layout.flatMap(item => item.rows).find(item => item.id === from)?.tabs.map(tab => tab.id) ?? [])]
      .map(id => allTabs.get(id)).filter(Boolean).map(tab => ({ ...tab, changed: true }));
    const tabs = [...row.tabs.filter(tab => !moved.has(tab.id) && !grouped.has(tab.id)).map(lookTab).filter(Boolean), ...extra];
    if (!tabs.length && row.kind !== "folder") return [];
    return [{ ...row, tabs, changed: extra.length > 0 || tabs.some(tab => tab.changed) }];
  }) }));
  // New groups lead the temporary tabs, or, when you're reviewing one
  // folder, they're new folders at the top of it.
  const temporary = sections.find(section => section.id === "tabs") ?? sections.find(section => section.id === "folder");
  if (temporary) {
    const kind = temporary.id === "folder" ? "folder" : "group";
    for (const [label, ids] of newGroups) {
      const tabs = ids.map(id => allTabs.get(id)).filter(Boolean).map(tab => ({ ...tab, changed: true }));
      if (tabs.length) temporary.rows.unshift({ id: `new:${label}`, label, kind, tabs, changed: true, made: true });
    }
  }
  return sections;
}

/** What a suggestion does, in a few words. */
export function actionLabel({ action, destination }) {
  return { close: "Close", archive: "Archive", unload: "Unload", removeFolder: "Remove folder", removeGroup: "Remove group", mergeFolder: "Combine", unwrapFolder: "Move contents up" }[action] ??
    (action === "rename" ? `Rename to “${destination}”` : action === "group" ? `New folder: ${destination}` : `Move to ${destination}`);
}

/** "Closed 2 tabs, removed 1 folder", or an empty string. */
export function cleanupSummary(done = {}) {
  const parts = [["closed", "closed", "tab"], ["archived", "archived", "tab"], ["unloaded", "unloaded", "tab"], ["grouped", "grouped", "tab"], ["sorted", "sorted", "tab"],
    ["filed", "filed", "tab"], ["renamed", "renamed", "tab"], ["removed", "removed", "folder"], ["combined", "combined", "folder"]]
    .filter(([name]) => done[name] > 0).map(([name, verb, noun]) => `${verb} ${plural(done[name], noun)}`).join(", ");
  return parts && parts[0].toUpperCase() + parts.slice(1);
}

/** The order suggestions are listed in, the brief's offers first (Review
 * Cleanup and the folder panel share it). */
export const SUGGESTION_ORDER = ["archive", "temporary", "titles", "folders", "inactive", "duplicates", "blank", "related", "file", "empty"];

/** The folder panel's rows, from a review's suggestions: one per change,
 * except that tabs gathered into one new folder are one row ("New folder:
 * GitHub", 3 tabs from github.com), so approving it never makes a folder of
 * one. Each row is { id, group, title, detail, action, keys, tabIds }. */
export function panelItems(suggestions = []) {
  const sorted = [...suggestions].sort((a, b) => SUGGESTION_ORDER.indexOf(a.id) - SUGGESTION_ORDER.indexOf(b.id));
  const items = [];
  for (const suggestion of sorted) {
    const folders = new Map();
    for (const change of suggestion.changes) {
      const key = change.key ?? changeKey(change);
      if (change.action !== "group") {
        items.push({ id: key, group: suggestion.id, title: change.title || "New Tab", detail: change.reason ?? "", action: actionLabel(change),
          keys: [key], tabIds: change.tabId ? [change.tabId] : [] });
        continue;
      }
      const id = `group:${JSON.stringify([change.destination, change.parent ?? null])}`;
      if (!folders.has(id)) {
        const item = { id, group: suggestion.id, title: `New folder: ${change.destination}`, detail: "", action: "Make folder", keys: [], tabIds: [] };
        folders.set(id, item);
        items.push(item);
      }
      const item = folders.get(id);
      item.keys.push(key);
      item.tabIds.push(change.tabId);
      const site = /are from (.+)$/.exec(change.reason ?? "")?.[1];
      item.detail = site ? `${plural(item.keys.length, "tab")} from ${site}` : plural(item.keys.length, "tab");
    }
  }
  return items.filter(item => !item.id.startsWith("group:") || item.keys.length >= 2);
}
