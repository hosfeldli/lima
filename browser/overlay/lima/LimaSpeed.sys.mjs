/* Speed and network (round 8): starts each piece once, and attaches the
 * per-window ones. Each lives in its own module:
 *   LimaBackground       background work only when idle and on power (G2)
 *   LimaParallelDownloads parallel, resumable downloads (G3)
 *   LimaBFCache          back-forward cache misses per site (G4)
 *   LimaNetworkRecovery  recovery after Wi-Fi, VPN or wake (G5)
 *   LimaPrewarm          pre-warm the likeliest next tab (G6)
 *   LimaForegroundFirst  the tab in front first on the network (G7)
 *   LimaInstantRestore   a still copy of unloaded tabs (G8)
 *   LimaPrerender        preload the page you're about to open (G9)
 *   LimaTabCrash         a crashed tab reloads by itself (E15)
 * Settings → Help shows what they saw (LimaDiagnostics). */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBFCache: "resource://lima/LimaBFCache.sys.mjs",
  LimaBackground: "resource://lima/LimaBackground.sys.mjs",
  LimaForegroundFirst: "resource://lima/LimaForegroundFirst.sys.mjs",
  LimaInstantRestore: "resource://lima/LimaInstantRestore.sys.mjs",
  LimaNetworkRecovery: "resource://lima/LimaNetworkRecovery.sys.mjs",
  LimaParallelDownloads: "resource://lima/LimaParallelDownloads.sys.mjs",
  LimaPrerender: "resource://lima/LimaPrerender.sys.mjs",
  LimaPrewarm: "resource://lima/LimaPrewarm.sys.mjs",
  LimaTabCrash: "resource://lima/LimaTabCrash.sys.mjs",
});

const log = (name, error) => Services.console.logStringMessage(`[lima] speed: ${name}: ${error}`);
const attempt = (name, fn) => { try { const result = fn(); result?.catch?.(error => log(name, error)); } catch (error) { log(name, error); } };

let started = false;
export const LimaSpeed = {
  start() {
    if (started) return;
    started = true;
    attempt("network recovery", () => lazy.LimaNetworkRecovery.start());
    attempt("foreground first", () => lazy.LimaForegroundFirst.start());
    // Pages report whether Back restored them from the cache (G4).
    ChromeUtils.registerWindowActor("LimaBFCache", {
      parent: { esModuleURI: "resource://lima/actors/LimaBFCacheParent.sys.mjs" },
      child: { esModuleURI: "resource://lima/actors/LimaBFCacheChild.sys.mjs", events: { pageshow: {}, pagehide: {} } },
      matches: ["http://*/*", "https://*/*"],
      messageManagerGroups: ["browsers"],
      safeForUntrustedWebProcess: true,
    });
    // Instant restore's still copy of a page, made only when asked (G8).
    ChromeUtils.registerWindowActor("LimaSnapshot", {
      parent: { esModuleURI: "resource://lima/actors/LimaSnapshotParent.sys.mjs" },
      child: { esModuleURI: "resource://lima/actors/LimaSnapshotChild.sys.mjs" },
      matches: ["http://*/*", "https://*/*"],
      messageManagerGroups: ["browsers"],
      safeForUntrustedWebProcess: true,
    });
    // The download list loads once the window has painted and the main thread is idle.
    ChromeUtils.idleDispatch(() => attempt("parallel downloads", () => lazy.LimaParallelDownloads.start()), { timeout: 5000 });
  },

  install(win) {
    if (win.limaSpeed) return;
    win.limaSpeed = true;
    for (const [name, module] of [["foreground first", "LimaForegroundFirst"], ["prewarm", "LimaPrewarm"],
      ["instant restore", "LimaInstantRestore"], ["prerender", "LimaPrerender"], ["tab crash", "LimaTabCrash"]]) {
      attempt(name, () => lazy[module].install(win));
    }
  },

  /** Diagnostics lines for Settings → Help: sites only, never addresses. */
  diagnostics() {
    const lines = [];
    const bfcache = lazy.LimaBFCache.summary(6);
    lines.push({ id: "bfcache", name: "Back-forward cache", state: bfcache.length ? "warn" : "ok",
      detail: bfcache.length ? `Back reloaded these sites: ${bfcache.join("; ")}.` : "Back restored every page it could this session." });
    const crashes = lazy.LimaTabCrash.recent();
    const crashSites = [...new Set(crashes.map(entry => entry.site).filter(Boolean))];
    lines.push({ id: "tab-crashes", name: "Crashed tabs", state: crashes.length ? "warn" : "ok",
      detail: crashes.length ? `${crashes.length} this session, on ${crashSites.join(", ") || "pages"}.` : "None this session." });
    const jobs = lazy.LimaBackground.status();
    lines.push({ id: "background", name: "Background work", state: "ok",
      detail: jobs.length ? jobs.map(job => `${job.name}: ${job.pending ? `waiting (${job.blocked || "for idle"})` : job.lastOutcome || "idle"}`).join("; ") + "."
        : "Nothing waiting." });
    const network = lazy.LimaNetworkRecovery.status();
    lines.push({ id: "network-recovery", name: "Network changes", state: "ok",
      detail: network.recoveries ? `Recovered ${network.recoveries} time${network.recoveries === 1 ? "" : "s"}, retrying ${network.retried} tab${network.retried === 1 ? "" : "s"}.` : "No network change this session." });
    return lines;
  },
};
