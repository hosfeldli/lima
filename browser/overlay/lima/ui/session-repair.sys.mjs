/* Self-repair of the saved session (LimaSessionRepair): the decisions, kept
 * pure so node can test them.
 *
 * Gecko keeps the session in sessionstore.jsonlz4 (after a clean quit) and
 * sessionstore-backups/ (recovery.jsonlz4 every few seconds, recovery.baklz4
 * the one before, previous.jsonlz4 the last session's). Lima adds
 * lima-last-good.jsonlz4: the newest recovery copy that read back whole,
 * refreshed at most every ten minutes. */

/** The files checked, newest first, relative to the profile. */
export const SESSION_FILES = Object.freeze([
  "sessionstore.jsonlz4",
  "sessionstore-backups/recovery.jsonlz4",
  "sessionstore-backups/recovery.baklz4",
  "sessionstore-backups/previous.jsonlz4",
]);
export const SNAPSHOT_FILE = "sessionstore-backups/lima-last-good.jsonlz4";
/** Zen keeps its sidebar (Spaces, folders, pinned tabs) in its own file and
 * dated copies; they're checked too, but only Firefox's format can be put
 * back by Lima. */
export const ZEN_SESSION_FILE = "zen-sessions.jsonlz4";
export const ZEN_BACKUP_FOLDER = "zen-sessions-backup";
export const isZenFile = file => file === ZEN_SESSION_FILE || String(file).startsWith(`${ZEN_BACKUP_FOLDER}/`);

/** Whether what a file held reads back: Firefox's files need windows, Zen's an object. */
export function readsBack(file, state) {
  return isZenFile(file) ? !!state && typeof state === "object" && !Array.isArray(state) : isSession(state);
}
export const SNAPSHOT_EVERY_MS = 10 * 60_000;

/** How many tabs a session state holds (0 for anything that isn't one). */
export function tabCount(state) {
  if (!state || typeof state !== "object" || !Array.isArray(state.windows)) return 0;
  return state.windows.reduce((sum, win) => sum + (Array.isArray(win?.tabs) ? win.tabs.length : 0), 0);
}

/** A state that reads back as a session at all. */
export const isSession = state => !!state && typeof state === "object" && Array.isArray(state.windows);

const BLANK = /^(about:(blank|newtab|home|lima(\?.*)?)|)$/;

/** Whether the windows open now hold only blank and new-tab pages, so
 * putting a session back loses nothing. `urls` is every open tab's address. */
export function onlyBlank(urls) {
  return urls.every(url => BLANK.test(String(url ?? "")));
}

/**
 * What to do, from what each file held: `checks` is
 * [{ file, exists, ok, tabs }] in SESSION_FILES order plus the snapshot.
 *
 *  - damaged: files that exist but don't read back (moved aside, kept);
 *  - restoreFrom: the newest whole file with tabs, when something was damaged,
 *    Gecko started with nothing, Lima reopens the last session, and every
 *    open tab is blank;
 *  - note: a line for Diagnostics, or "" when nothing was wrong.
 */
export function planRepair(checks, { startupRestored = 0, restoresSession = true, openURLs = [] } = {}) {
  const damaged = checks.filter(check => check.exists && !check.ok).map(check => check.file);
  if (!damaged.length) return { damaged, restoreFrom: null, note: "" };
  const good = checks.find(check => check.exists && check.ok && check.tabs > 0 && !isZenFile(check.file)) ?? null;
  const names = damaged.map(file => file.split("/").pop()).join(", ");
  if (startupRestored > 0) {
    return { damaged, restoreFrom: null, note: `A saved session file was damaged (${names}). Firefox's session store used a backup, so your tabs came back.` };
  }
  if (good && restoresSession && onlyBlank(openURLs)) {
    return { damaged, restoreFrom: good.file,
      note: `A saved session file was damaged (${names}). Lima restored ${good.tabs} ${good.tabs === 1 ? "tab" : "tabs"} from ${good.file.split("/").pop()}.` };
  }
  return { damaged, restoreFrom: null,
    note: good ? `A saved session file was damaged (${names}). A whole copy is in ${good.file.split("/").pop()}.`
      : `A saved session file was damaged (${names}) and no backup held tabs.` };
}

/** Whether to refresh Lima's snapshot from a recovery copy just written. */
export function shouldSnapshot({ lastAt = 0, now = Date.now(), tabs = 0 } = {}) {
  return tabs > 0 && now - lastAt >= SNAPSHOT_EVERY_MS;
}
