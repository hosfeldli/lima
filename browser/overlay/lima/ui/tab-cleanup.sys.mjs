/* Smart Tab Cleanup: suggestions from the tabs themselves — addresses, last
 * use, sites and folders — never from an AI. Pure functions (no Gecko APIs),
 * so `browser/tests` runs them in Node. Nothing here changes a tab: the
 * cleanup page shows every proposed change and you choose what to apply,
 * and the sidebar's broom applies `automaticChanges` to temporary tabs.
 *
 * A tab is a plain object: { id, url, title, lastAccessed, pinned, essential,
 * selected, playing, sharing, busy, agent, downloading, shared, split, live,
 * folder, folderId, workspace, workspaceDone, unsavedInput, temporary,
 * unloaded, renamed }.
 * A folder is { id, label, parent, parentLabel, space, tabs, folders, kept },
 * where `tabs` and `folders` list what is directly inside it, and `kept` is
 * true for workspaces, anything in one, Lima's own folders and live folders. */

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
  if (tab.shared) return "Shared with a workspace";
  if (tab.split) return "In a split view";
  if (tab.live) return "In a live folder, which updates itself";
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
export function changeKey({ action, tabId = null, folderId = null, into = null, destination = null }) {
  return JSON.stringify([action, tabId, folderId, into, ["group", "rename"].includes(action) ? destination : null]);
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
    const key = JSON.stringify([folder.space, folder.parent, name]);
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
export function analyze(tabs, { now = Date.now(), inactiveDays = INACTIVE_DAYS, folders = [], archive = true } = {}) {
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
  const suggest = (id, title, detail, changes) => { if (changes.length) suggestions.push({ id, title, detail, changes }); };

  // Exact duplicates: keep the most recently used copy. The same page in two
  // workspaces isn't a duplicate, because each workspace needs its own.
  const byPage = new Map();
  for (const tab of open) {
    const key = JSON.stringify([tab.workspace ?? null, pageKey(tab.url)]);
    if (!byPage.has(key)) byPage.set(key, []);
    byPage.get(key).push(tab);
  }
  const duplicates = [...byPage.values()].filter(group => group.length > 1).flatMap(group => {
    const [keep, ...rest] = [...group].sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
    taken.add(keep.id);
    return rest.map(tab => take(tab, { action: "close", reason: `The copy you used last stays open${keep.folder ? ` in ${keep.folder}` : ""}` }));
  });
  suggest("duplicates", "Duplicate tabs", `${plural(duplicates.length, "tab")} ${duplicates.length === 1 ? "repeats" : "repeat"} a page that's already open.`, duplicates);

  // Finished agent research: the workspace keeps its notes, its pages go.
  const finished = open.filter(tab => !taken.has(tab.id) && tab.workspace && tab.workspaceDone)
    .map(tab => take(tab, { action: "archive", reason: "Its task has finished. The workspace keeps its notes, chats and files" }));
  suggest("completed", "Completed research", `${plural(finished.length, "page")} from finished agent tasks.`, finished);

  // Sign-in, confirmation and thank-you pages you've moved on from.
  const temporary = open.filter(tab => !taken.has(tab.id) && TEMPORARY.test(tab.url))
    .map(tab => take(tab, { action: "close", reason: "A sign-in or confirmation page you've finished with" }));
  suggest("temporary", "Temporary pages", `${plural(temporary.length, "sign-in or confirmation page")}.`, temporary);

  // Unused: loose tabs go to Browsing Rewind. Ones you filed stay where they
  // are and are only unloaded.
  const days = tab => Math.floor((now - tab.lastAccessed) / DAY);
  const unused = open.filter(tab => !taken.has(tab.id) && now - (tab.lastAccessed || now) > inactiveDays * DAY);
  const archived = archive ? unused.filter(tab => tab.temporary && !tab.workspace)
    .map(tab => take(tab, { action: "archive", reason: `Not used for ${plural(days(tab), "day")}` })) : [];
  suggest("archive", "Unused tabs", `${plural(archived.length, "open tab")} you haven't used for ${inactiveDays} days. Archived tabs are in Browsing Rewind for 30 days.`, archived);
  const inactive = unused.filter(tab => !taken.has(tab.id) && !tab.unloaded)
    .map(tab => take(tab, { action: "unload", reason: `Not used for ${plural(days(tab), "day")}. It stays in the sidebar` }));
  suggest("inactive", "Inactive tabs", `${plural(inactive.length, "tab")} taking up memory, unused for ${inactiveDays} days.`, inactive);

  // Loose tabs join a folder that already holds only their site. Otherwise,
  // three or more from one site become a folder.
  const bySite = new Map();
  for (const tab of open) {
    const site = !taken.has(tab.id) && !tab.folder && !tab.workspace && !tab.grouped ? siteOf(tab.url) : "";
    if (!site) continue;
    if (!bySite.has(site)) bySite.set(site, []);
    bySite.get(site).push(tab);
  }
  const homes = new Map();
  for (const folder of folders) {
    const sites = new Set(tabs.filter(tab => tab.folderId === folder.id).map(tab => siteOf(tab.url)));
    const site = [...sites][0];
    if (!folder.kept && folder.tabs.length >= 2 && sites.size === 1 && site && !homes.has(site)) homes.set(site, folder);
  }
  const related = [];
  const filed = [];
  for (const [site, group] of bySite) {
    const home = homes.get(site);
    if (home) filed.push(...group.map(tab => take(tab, { action: "file", into: home.id, destination: home.label, reason: `Everything in ${home.label} is from ${site}` })));
    else if (group.length >= 3) related.push(...group.map(tab => take(tab, { action: "group", destination: folderName(site), reason: `${group.length} open tabs are from ${site}` })));
  }
  suggest("related", "Related tabs", `${plural(related.length, "tab")} could form ${plural(new Set(related.map(change => change.destination)).size, "folder")}.`, related);
  suggest("file", "Tabs that fit a folder", `${plural(filed.length, "tab")} could join the rest of ${filed.length === 1 ? "its" : "their"} site.`, filed);

  // A name sticks even when its page changes, so only pages you filed, which
  // stay put, get one. Never a name another tab already has.
  const names = new Set(tabs.map(tab => fold(tab.title)));
  const renamed = [];
  for (const tab of open) {
    if (taken.has(tab.id) || tab.renamed || !tab.folder || tab.workspace) continue;
    const title = clearerTitle(tab.title, tab.url);
    if (!title || names.has(fold(title))) continue;
    names.add(fold(title));
    renamed.push(take(tab, { action: "rename", destination: title, reason: "Leaves out what the site's icon already shows" }));
  }
  suggest("titles", "Clearer titles", `${plural(renamed.length, "saved tab")} could have a shorter name, from the page's own title.`, renamed);

  const { empty, merges } = folderChanges(folders);
  suggest("empty", "Empty folders", `${plural(empty.length, "folder")} with nothing inside.`, empty);
  suggest("folders", "Folders to combine", `${plural(merges.length, "folder")} you may not need. Everything inside is kept.`, merges);
  return { suggestions, protected: protectedTabs, total: tabs.length };
}

/** What the broom does without asking: only to temporary tabs (the loose
 * ones below the bar), compared only with each other. It closes and unloads
 * but never groups, since a folder would make them saved tabs. */
export function automaticChanges(tabs, options) {
  return analyze(tabs.filter(tab => tab.temporary), { ...options, archive: false }).suggestions
    .flatMap(suggestion => suggestion.changes).filter(change => ["close", "unload"].includes(change.action));
}

/** What a suggestion does, in a few words. */
export function actionLabel({ action, destination }) {
  return { close: "Close", archive: "Archive", unload: "Unload", removeFolder: "Remove folder", mergeFolder: "Combine", unwrapFolder: "Move contents up" }[action] ??
    (action === "rename" ? `Rename to “${destination}”` : action === "group" ? `New folder: ${destination}` : `Move to ${destination}`);
}

/** "Closed 2 tabs, removed 1 folder", or an empty string. */
export function cleanupSummary(done = {}) {
  const parts = [["closed", "closed", "tab"], ["archived", "archived", "tab"], ["unloaded", "unloaded", "tab"], ["grouped", "grouped", "tab"], ["sorted", "sorted", "tab"],
    ["filed", "filed", "tab"], ["renamed", "renamed", "tab"], ["removed", "removed", "folder"], ["combined", "combined", "folder"]]
    .filter(([name]) => done[name] > 0).map(([name, verb, noun]) => `${verb} ${plural(done[name], noun)}`).join(", ");
  return parts && parts[0].toUpperCase() + parts.slice(1);
}
