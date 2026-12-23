/* Free Up Space (Settings → Data → Free Up Space, on by default; "Cleanup"
 * in Lima means tab cleanup only).
 *
 * When you've been away from the Mac for five minutes while Lima is open,
 * and the last cleanup was a day or more ago, Lima prunes:
 *
 *  - the browser's own leftovers: cache entries Firefox already discarded
 *    (cache2/doomed) and page thumbnails nothing opened in 30 days;
 *  - in the runtime (AutoCleanup.swift): expired Browsing Rewind pages,
 *    unused thumbnails and attachment files, orphaned files, the store's log.
 *
 * It never touches tabs, notes, bookmarks, history, cookies, sign-ins, saved
 * sessions or backups. The idle signal comes from macOS through Gecko's idle
 * service and the run goes through LimaBackground (idle, on power): nothing polls. "Free Up Space Now" runs the same thing at once. */
import { storageCleanupDue, CLEANUP_AUTOMATIC_PREF, CLEANUP_IDLE_SECONDS, CLEANUP_LAST_PREF, THUMBNAIL_MAX_AGE_MS } from "resource://lima/ui/auto-cleanup.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaBackground: "resource://lima/LimaBackground.sys.mjs",
});

const log = message => Services.console.logStringMessage(`[lima] cleanup: ${message}`);

async function sizeOf(file) {
  try {
    const info = await IOUtils.stat(file);
    if (info.type !== "directory") return info.size ?? 0;
    let total = 0;
    for (const child of await IOUtils.getChildren(file)) total += await sizeOf(child);
    return total;
  } catch {
    return 0;
  }
}

let running = null;
let observer = null;

export const LimaAutoCleanup = {
  start() {
    if (observer) return;
    // Away for five minutes: the cleanup waits its turn with Lima's other
    // background work, which also wants power and stops at a key press.
    lazy.LimaBackground.register("storage-cleanup", async signal => { if (!signal.aborted) await this.idle(); });
    observer = { observe: (_subject, topic) => { if (topic === "idle") lazy.LimaBackground.request("storage-cleanup"); } };
    try {
      const idle = Cc["@mozilla.org/widget/useridleservice;1"].getService(Ci.nsIUserIdleService);
      idle.addIdleObserver(observer, Services.prefs.getIntPref("lima.cleanup.idleSeconds", CLEANUP_IDLE_SECONDS));
    } catch (error) {
      log(`no idle service: ${error}`);
    }
  },

  /** macOS says you've been away: clean up if it's due. */
  async idle(now = Date.now()) {
    const due = storageCleanupDue({ automatic: Services.prefs.getBoolPref(CLEANUP_AUTOMATIC_PREF, true),
      lastRun: Number(Services.prefs.getStringPref(CLEANUP_LAST_PREF, "0")) || 0, now });
    if (!due) return null;
    return this.run("idle");
  },

  /** The browser's part: what it frees in its own caches, in bytes. */
  async pruneBrowserCaches(now = Date.now()) {
    let freed = 0;
    const local = Services.dirsvc.get("ProfLD", Ci.nsIFile).path;
    // Entries Firefox's cache already discarded but hadn't removed yet.
    const doomed = PathUtils.join(local, "cache2", "doomed");
    if (await IOUtils.exists(doomed)) {
      for (const child of await IOUtils.getChildren(doomed)) {
        freed += await sizeOf(child);
        await IOUtils.remove(child, { recursive: true, ignoreAbsent: true }).catch(() => {});
      }
    }
    // Page thumbnails nothing opened in 30 days.
    for (const root of new Set([local, PathUtils.profileDir])) {
      const thumbnails = PathUtils.join(root, "thumbnails");
      if (!(await IOUtils.exists(thumbnails))) continue;
      for (const child of await IOUtils.getChildren(thumbnails)) {
        try {
          const info = await IOUtils.stat(child);
          if (info.type === "directory" || now - (info.lastModified ?? now) < THUMBNAIL_MAX_AGE_MS) continue;
          freed += info.size ?? 0;
          await IOUtils.remove(child, { ignoreAbsent: true });
        } catch {}
      }
    }
    return freed;
  },

  /** Runs both parts once (Clean Up Now, or idle). Returns the runtime's report. */
  run(reason = "now") {
    running ??= (async () => {
      try {
        const browserBytes = await this.pruneBrowserCaches();
        const report = await lazy.LimaBridge.request("data.cleanup", { browserBytes });
        Services.prefs.setStringPref(CLEANUP_LAST_PREF, String(Date.now()));
        log(`${reason}: ${report.bytes} bytes`);
        Services.obs.notifyObservers(null, "lima-cleanup-finished", JSON.stringify(report));
        return report;
      } finally {
        running = null;
      }
    })();
    return running;
  },

  async status() {
    const report = await lazy.LimaBridge.request("data.cleanupStatus").catch(() => null);
    return { automatic: Services.prefs.getBoolPref(CLEANUP_AUTOMATIC_PREF, true), report };
  },

  setAutomatic(on) {
    Services.prefs.setBoolPref(CLEANUP_AUTOMATIC_PREF, !!on);
    return this.status();
  },
};
