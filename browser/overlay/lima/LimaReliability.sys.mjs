/* Settings' side of round 8's reliability features (LimaParent's
 * "reliability" action, from Lima Settings only):
 *
 * - status: feature flags (LimaFlags), features a boundary switched off
 *   (LimaBoundary), how this launch started (LimaSafeStart) and whether a
 *   slow-down trace is waiting (LimaTraces);
 * - setFlag / setChannel / turnOn: this Mac's overrides;
 * - trace: Report Issue's "Slow-down trace" part, or forgetting it;
 * - restoreSnapshot: puts back the store, folders and session from a
 *   snapshot taken before an update or migration (the runtime swaps the
 *   store as it next starts; the browser copies the session files back as
 *   it next starts, before Zen reads them), then restarts. */

import { readFileSync, writeFileSync } from "resource://lima/LimaSafeStart.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBoundary: "resource://lima/LimaBoundary.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaFlags: "resource://lima/LimaFlags.sys.mjs",
  LimaSafeStart: "resource://lima/LimaSafeStart.sys.mjs",
  LimaStartup: "resource://lima/LimaStartup.sys.mjs",
  LimaTraces: "resource://lima/LimaTraces.sys.mjs",
});

/** In the profile: the snapshot whose session files go back at the next start. */
const PENDING = "lima-restore-pending";
/** The files that hold Zen's tabs, folders, Spaces and containers. */
export const SESSION_FILES = ["sessionstore.jsonlz4", "zen-sessions.jsonlz4", "sessionstore-backups/recovery.jsonlz4",
  "sessionstore-backups/recovery.baklz4", "sessionstore-backups/previous.jsonlz4", "containers.json"];
const log = message => dump(`[lima] reliability: ${message}\n`);

function profileFile(...parts) {
  const file = Services.dirsvc.get("ProfD", Ci.nsIFile);
  for (const part of parts) for (const piece of part.split("/")) file.append(piece);
  return file;
}

export const LimaReliability = {
  async action(win, action, data) {
    switch (action) {
      case "status": return this.status();
      case "setFlag":
        lazy.LimaFlags.setOverride(String(data.name ?? ""), data.value === null || data.value === undefined ? null : !!data.value);
        return this.status();
      case "setChannel":
        lazy.LimaFlags.setChannel(data.channel === "beta" ? "beta" : "stable");
        return this.status();
      case "turnOn":
        lazy.LimaBoundary.turnOn(String(data.feature ?? ""));
        return this.status();
      case "turnBackOn":
        lazy.LimaSafeStart.turnBackOn({ restart: data.restart !== false });
        return null;
      case "trace":
        if (data.clear) { lazy.LimaTraces.clear(); return null; }
        return lazy.PrivateBrowsingUtils?.isWindowPrivate?.(win) ? null : lazy.LimaTraces.reportPart();
      case "restoreSnapshot":
        return this.restoreSnapshot(String(data.id ?? ""), { restart: data.restart !== false });
      default:
        throw new Error(`Unknown action ${action}`);
    }
  },

  status() {
    return {
      ...lazy.LimaFlags.list(),
      switchedOff: lazy.LimaBoundary.list(),
      safeStart: lazy.LimaSafeStart.status(),
      skippedSteps: [...lazy.LimaStartup.skipped],
      trace: !!lazy.LimaTraces.latest(),
    };
  },

  /** Asks the runtime to put the store back and keeps the snapshot's own
   * copy of the session files for the next start. */
  async restoreSnapshot(id, { restart = true } = {}) {
    const answer = await lazy.LimaBridge.request("storage.restoreSafety", { id });
    if (answer?.profile) writeFileSync(profileFile(PENDING), String(answer.profile));
    // The runtime swaps the store as it opens; one still running (it can
    // outlive a restart while an app is connected) stops now and the next
    // request starts it again.
    await lazy.LimaBridge.request("host.shutdown").catch(() => {});
    if (restart) Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit | Ci.nsIAppStartup.eRestart);
    return answer;
  },

  /** LimaStartup's first steps: session files from a snapshot you chose to
   * restore go back before Zen reads them. What was there is kept beside
   * them (lima-before-restore). Only a folder inside Lima's own snapshots. */
  applyPendingRestore() {
    const marker = profileFile(PENDING);
    if (!marker.exists()) return false;
    const source = readFileSync(marker).trim();
    marker.remove(false);
    const folder = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    try { folder.initWithPath(source); } catch { return false; }
    if (!folder.exists() || !folder.isDirectory() || !/\/safety\/[\w.-]+\/profile$/.test(folder.path) || folder.path.includes("..")) {
      log(`ignored a restore from ${source}`);
      return false;
    }
    const aside = profileFile("lima-before-restore");
    try { if (aside.exists()) aside.remove(true); } catch {}
    let restored = 0;
    for (const name of SESSION_FILES) {
      const from = folder.clone();
      for (const piece of name.split("/")) from.append(piece);
      const to = profileFile(name);
      try {
        if (to.exists()) {
          const kept = aside.clone();
          for (const piece of name.split("/")) kept.append(piece);
          if (!kept.parent.exists()) kept.parent.create(Ci.nsIFile.DIRECTORY_TYPE, 0o700);
          to.copyTo(kept.parent, kept.leafName);
          to.remove(false);
        }
        if (from.exists()) {
          if (!to.parent.exists()) to.parent.create(Ci.nsIFile.DIRECTORY_TYPE, 0o700);
          from.copyTo(to.parent, to.leafName);
          restored++;
        }
      } catch (error) { log(`restore ${name}: ${error}`); }
    }
    log(`restored ${restored} session files from ${folder.parent.leafName}`);
    return restored > 0;
  },
};

ChromeUtils.defineESModuleGetters(lazy, { PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs" });
