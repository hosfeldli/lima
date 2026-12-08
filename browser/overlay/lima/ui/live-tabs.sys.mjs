/* Live tabs: the items Zen's live folders (an RSS feed, GitHub pull
 * requests or issues) keep up to date in the sidebar. Lima's options for
 * them live in Settings → Organization → Advanced → Live folders; this module is the pure part
 * (LimaLiveTabs applies it to Zen's live folders).
 *
 *   How often they check     lima.liveTabs.intervalMinutes  (Zen's 30 minutes)
 *   How many items show      lima.liveTabs.maxItems         (0: all)
 *   New items light up       lima.liveTabs.markNew          until you open one
 *   Opened items dim         lima.liveTabs.dimRead
 *   Opened items sleep       lima.liveTabs.unloadAfterMinutes after you leave (0: never)
 *   Pause on battery         lima.liveTabs.pauseOnBattery   while Lima saves energy */

export const LIVE_PREFS = Object.freeze({
  interval: ["lima.liveTabs.intervalMinutes", 30],
  maxItems: ["lima.liveTabs.maxItems", 0],
  markNew: ["lima.liveTabs.markNew", true],
  dimRead: ["lima.liveTabs.dimRead", true],
  unloadAfter: ["lima.liveTabs.unloadAfterMinutes", 0],
  pauseOnBattery: ["lima.liveTabs.pauseOnBattery", true],
});

/** The choices Settings offers, as [value, label]. */
export const INTERVAL_CHOICES = [[15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"], [120, "2 hours"], [360, "6 hours"]];
export const MAX_ITEM_CHOICES = [[0, "All items"], [5, "5 items"], [10, "10 items"], [20, "20 items"]];
export const UNLOAD_CHOICES = [[0, "Never"], [5, "5 minutes"], [15, "15 minutes"], [60, "1 hour"]];

/** The attribute Zen gives a live folder's item tabs. */
export const ITEM_ATTRIBUTE = "zen-live-folder-item-id";
/** Lima's mark on an item you've opened (kept across restarts). */
export const READ_ATTRIBUTE = "lima-live-read";

/** How often a live folder checks, in ms: at least 5 minutes, at most a day. */
export function intervalMs(minutes) {
  const value = Number.isFinite(Number(minutes)) ? Number(minutes) : 30;
  return Math.max(5, Math.min(1440, Math.round(value))) * 60_000;
}

/** The items a live folder shows: the first `limit` (the feed's own order,
 * newest first for feeds and GitHub), or all of them for 0. An error (a
 * string) passes through untouched. */
export function limitItems(items, limit) {
  if (!Array.isArray(items) || !(limit > 0)) return items;
  return items.slice(0, limit);
}

/** Item ids that arrived in this fetch: not shown before and not dismissed.
 * A folder's first fill isn't news, so nothing in it counts as new. */
export function arrivedIds(items, { shown = [], dismissed = [], folderId = "" } = {}) {
  if (!Array.isArray(items) || !shown.length) return [];
  const before = new Set(shown);
  const gone = new Set(dismissed);
  return items.map(item => `${folderId}:${item.id}`).filter(id => !before.has(id) && !gone.has(id));
}

/** Whether a live tab you've left should sleep now. */
export function shouldUnload({ selected, loaded, playing = false, inCall = false, leftAt = 0, now = Date.now(), afterMinutes = 0 }) {
  if (!(afterMinutes > 0) || selected || !loaded || playing || inCall || !leftAt) return false;
  return now - leftAt >= afterMinutes * 60_000;
}

/** Whether live folders hold off checking: on battery or in Low Power Mode,
 * while Lima saves energy and this option is on. */
export function paused({ pauseOnBattery, saving }) {
  return !!pauseOnBattery && !!saving;
}
