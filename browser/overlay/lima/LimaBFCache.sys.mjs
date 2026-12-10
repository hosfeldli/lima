/* Back-forward cache misses, per site, for Settings → Help (roadmap G4).
 *
 * Going Back to a page Firefox kept in its back-forward cache shows it
 * instantly, as you left it. Some pages can't be kept, so Back loads them
 * again. LimaBFCacheChild watches each tab's top page: when you leave a page
 * that isn't kept, it notes what kept it out (an unload handler, still
 * loading, a no-store page, another window it opened or that opened it, a
 * camera or microphone stream); when you come Back, it notes whether the page
 * was restored. Lima counts both by site and lists the sites with misses,
 * and the reasons, in Diagnostics: site names only, never addresses, in
 * memory for this session, and never for private windows. */

export const REASON_WORDS = {
  "unload-handler": "an unload handler",
  "still-loading": "still loading when you left",
  "no-store": "the site asks not to keep it (no-store)",
  opener: "another window it opened, or that opened it",
  "open-connection": "an open connection",
  "media-capture": "a camera or microphone in use",
  unknown: "a reason the page doesn't show",
};
/** How long a page's reasons wait for you to come Back to it. */
const KEEP_REASONS_MS = 30 * 60_000;

/** The site of an address, without "www.". */
export function siteOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

/** Per-site summary lines, most misses first: "example.com: 3 of 4 missed (an unload handler)". */
export function summarize(sites, limit = 8) {
  return Object.entries(sites).filter(([, entry]) => entry.misses > 0)
    .sort((a, b) => b[1].misses - a[1].misses || a[0].localeCompare(b[0])).slice(0, limit)
    .map(([site, entry]) => {
      const reasons = Object.entries(entry.reasons).sort((a, b) => b[1] - a[1]).map(([reason]) => REASON_WORDS[reason] ?? reason);
      return `${site}: ${entry.misses} of ${entry.misses + entry.hits} missed${reasons.length ? ` (${reasons.join(", ")})` : ""}`;
    });
}

const pending = new Map(); // `${browserId} ${url}` → { reasons, at }
const sites = {}; // site → { hits, misses, reasons: { code: count } }
const entryFor = site => (sites[site] ??= { hits: 0, misses: 0, reasons: {} });

export const LimaBFCache = {
  /** A page left without going into the cache, and why. */
  hidden(browserId, url, reasons = []) {
    const now = Date.now();
    for (const [key, value] of pending) if (now - value.at > KEEP_REASONS_MS) pending.delete(key);
    pending.set(`${browserId} ${url}`, { reasons: reasons.length ? reasons : ["unknown"], at: now });
    if (pending.size > 500) pending.delete(pending.keys().next().value);
  },

  /** Back or Forward showed `url`: restored from the cache, or loaded again. */
  shown(browserId, url, restored) {
    const site = siteOf(url);
    if (!site) return;
    const entry = entryFor(site);
    if (restored) { entry.hits++; return; }
    entry.misses++;
    const key = `${browserId} ${url}`;
    const reasons = pending.get(key)?.reasons ?? ["unknown"];
    pending.delete(key);
    for (const reason of reasons) entry.reasons[reason] = (entry.reasons[reason] ?? 0) + 1;
  },

  /** { site: { hits, misses, reasons } }, sites only. */
  sites() { return JSON.parse(JSON.stringify(sites)); },

  summary(limit) { return summarize(sites, limit); },

  reset() { pending.clear(); for (const key of Object.keys(sites)) delete sites[key]; },
};
