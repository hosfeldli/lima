/* Self-repair of the saved session, at launch (with the runtime's checks of
 * the store and the search index: SelfRepair.swift).
 *
 * Once the first window is up, every session file is read back. One that
 * doesn't (damaged on disk) is moved aside as <name>.damaged, never deleted.
 * Firefox's session store already falls back to its backups; when it still
 * started with nothing, Lima reopens the newest whole copy, from the backups
 * or its own snapshot (lima-last-good.jsonlz4), as long as every open tab is
 * blank, so nothing you opened is replaced. What happened goes to
 * Diagnostics (Settings → About Lima → Diagnostics, "Self-repair").
 *
 * The snapshot is refreshed after the session store writes, at most every
 * ten minutes, and only from a copy that reads back whole. No timers. */
import { onlyBlank, planRepair, readsBack, ZEN_BACKUP_FOLDER, ZEN_SESSION_FILE, SESSION_FILES, shouldSnapshot, SNAPSHOT_FILE, tabCount } from "resource://lima/ui/session-repair.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  SessionStartup: "moz-src:///browser/components/sessionstore/SessionStartup.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const log = message => Services.console.logStringMessage(`[lima] session repair: ${message}`);
const path = relative => PathUtils.join(PathUtils.profileDir, ...relative.split("/"));

let lastSnapshot = 0;

/** Firefox's copies from before an update (upgrade.jsonlz4-<build>), and
 * Zen's own session file and its copies. */
async function upgradeBackups() {
  const list = async (folder, test) => {
    try {
      return (await IOUtils.getChildren(path(folder))).map(file => PathUtils.filename(file))
        .filter(name => test(name) && !name.endsWith(".damaged")).sort().reverse().map(name => `${folder}/${name}`);
    } catch { return []; }
  };
  return [...await list("sessionstore-backups", name => name.startsWith("upgrade.jsonlz4-")), ZEN_SESSION_FILE,
    ...await list(ZEN_BACKUP_FOLDER, name => name.endsWith("lz4"))];
}
let started = false;

async function readSession(relative) {
  const file = path(relative);
  if (!(await IOUtils.exists(file))) return { file: relative, exists: false, ok: false, tabs: 0 };
  try {
    const state = await IOUtils.readJSON(file, { decompress: true });
    return { file: relative, exists: true, ok: readsBack(relative, state), tabs: tabCount(state), state };
  } catch {
    return { file: relative, exists: true, ok: false, tabs: 0 };
  }
}

export const LimaSessionRepair = {
  /** The last check's result, for Diagnostics' "Saved tabs" row. */
  last: null,

  start(win) {
    if (started) return;
    started = true;
    Services.obs.addObserver(() => { this.snapshot().catch(error => log(`snapshot: ${error}`)); }, "sessionstore-state-write-complete");
    this.check(win).catch(error => log(`check: ${error}`));
  },

  /** Reads every session file back and repairs what it can. */
  async check(win) {
    await lazy.SessionStore.promiseInitialized;
    const checks = [];
    for (const file of [...SESSION_FILES, ...(await upgradeBackups()), SNAPSHOT_FILE]) checks.push(await readSession(file));
    const openURLs = [];
    for (const window of Services.wm.getEnumerator("navigator:browser")) {
      for (const tab of window.gBrowser?.tabs ?? []) openURLs.push(lazy.tabURL(tab));
    }
    // What the session store put back: its own count, or the pages open now.
    let startupRestored = openURLs.filter(url => !onlyBlank([url])).length;
    try {
      await lazy.SessionStartup.onceInitialized;
      startupRestored = Math.max(startupRestored, tabCount(lazy.SessionStartup.state));
    } catch {}
    const restoresSession = Services.prefs.getIntPref("browser.startup.page", 1) === 3
      || Services.prefs.getBoolPref("browser.sessionstore.resume_session_once", false);
    const plan = planRepair(checks, { startupRestored, restoresSession, openURLs });
    for (const file of plan.damaged) {
      try { await IOUtils.move(path(file), `${path(file)}.damaged`); } catch (error) { log(`keep ${file}: ${error}`); }
    }
    let restored = 0;
    if (plan.restoreFrom) {
      const source = checks.find(check => check.file === plan.restoreFrom);
      try {
        lazy.SessionStore.setBrowserState(JSON.stringify(source.state));
        restored = source.tabs;
      } catch (error) {
        log(`restore from ${plan.restoreFrom}: ${error}`);
      }
    }
    const good = checks.filter(check => check.exists && check.ok).length;
    this.last = { at: Date.now(), damaged: plan.damaged, restoredFrom: restored ? plan.restoreFrom : null, restored, good, note: plan.note };
    if (plan.note) {
      log(plan.note);
      await lazy.LimaBridge.request("support.repairNote", { part: "session", detail: plan.note }).catch(error => log(`note: ${error}`));
    }
    // A whole recovery copy becomes the first snapshot.
    await this.snapshot().catch(() => {});
    return this.last;
  },

  /** Copies the newest recovery file to Lima's snapshot when it reads back
   * whole and holds tabs (at most every ten minutes). */
  async snapshot({ force = false } = {}) {
    const now = Date.now();
    if (!force && !shouldSnapshot({ lastAt: lastSnapshot, now, tabs: 1 })) return false;
    const recovery = await readSession("sessionstore-backups/recovery.jsonlz4");
    if (!recovery.ok || !recovery.tabs) return false;
    await IOUtils.writeJSON(path(SNAPSHOT_FILE), recovery.state, { compress: true, tmpPath: `${path(SNAPSHOT_FILE)}.tmp` });
    lastSnapshot = now;
    return true;
  },

  /** For Diagnostics: what the session files hold now. */
  async describe() {
    const checks = [];
    for (const file of [...SESSION_FILES, ...(await upgradeBackups()), SNAPSHOT_FILE]) checks.push(await readSession(file));
    const present = checks.filter(check => check.exists);
    const damaged = present.filter(check => !check.ok);
    return { present: present.length, damaged: damaged.map(check => check.file), last: this.last };
  },
};
