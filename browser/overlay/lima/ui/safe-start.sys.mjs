/* Safe start (LimaSafeStart), pure so it's tested in Node.
 *
 * Each launch is written down as it begins ("pending") and crossed off once
 * startup finishes. A launch that is still pending when Lima next starts
 * crashed or was force-quit while frozen; one that froze (no answer to the
 * runtime's pings for 10 seconds) before it finished counts too. After two
 * such launches in a row the next one starts safely: Lima's own modules are
 * skipped and a plain browser opens with a bar. It stays safe until you
 * turn Lima's features back on, or a different build (an update with a
 * fix) starts. Quitting normally while starting never counts. */

export const FAILED_STARTS = 2;
/** Launches remembered for Diagnostics. */
const HISTORY = 6;

export function emptyRecord() {
  return { build: 0, pending: false, froze: false, failures: 0, safe: false, disabled: false, history: [] };
}

export function normalize(record) {
  const base = emptyRecord();
  if (!record || typeof record !== "object") return base;
  return {
    build: Number.isInteger(record.build) ? record.build : 0,
    pending: record.pending === true,
    froze: record.froze === true,
    failures: Number.isInteger(record.failures) && record.failures >= 0 ? Math.min(record.failures, 99) : 0,
    safe: record.safe === true,
    // The safe-start flag was off last time (the remote switch or this Mac's override).
    disabled: record.disabled === true,
    history: Array.isArray(record.history) ? record.history.filter(item => item && typeof item === "object").slice(-HISTORY) : [],
  };
}

export function parseRecord(text) {
  try { return normalize(JSON.parse(text)); } catch { return emptyRecord(); }
}

/** A launch begins. Returns { record, safe, failures, lastFailed }: the record
 * to write now (this launch pending) and whether to start safely. */
export function beginLaunch(previous, { build = 0, now = Date.now() } = {}) {
  const last = normalize(previous);
  const lastFailed = last.pending || last.froze;
  const sameBuild = !last.build || last.build === build;
  let failures = lastFailed ? last.failures + 1 : last.failures;
  let safe = last.safe;
  // A different build gets its own chance: an update may be the fix.
  if (!sameBuild) { failures = lastFailed ? 1 : 0; safe = false; }
  if (failures >= FAILED_STARTS) safe = true;
  if (last.disabled) safe = false;
  const history = [...last.history, ...(last.build && (last.pending || last.froze) ? [{ build: last.build, outcome: last.froze ? "froze" : "crashed" }] : [])]
    .slice(-HISTORY);
  return { record: { build, pending: true, froze: false, failures, safe, disabled: last.disabled, history, startedAt: now }, safe, failures, lastFailed };
}

/** Startup finished: this launch didn't fail (unless it froze on the way). */
export function finishLaunch(current, { now = Date.now() } = {}) {
  const record = normalize(current);
  if (!record.pending) return record;
  const failures = record.froze ? record.failures + 1 : 0;
  const history = [...record.history, { build: record.build, outcome: record.froze ? "froze" : "ok", at: now }].slice(-HISTORY);
  return { ...record, pending: false, froze: false, failures, safe: record.safe || failures >= FAILED_STARTS, history };
}

/** The main thread froze before startup finished. */
export function markFrozen(current) {
  const record = normalize(current);
  return record.pending ? { ...record, froze: true } : record;
}

/** Quitting normally before startup finished isn't a failure. */
export function quitCleanly(current) {
  const record = normalize(current);
  return record.pending ? { ...record, pending: false, froze: false } : record;
}

/** Turn Back On: Lima's features run again from the next launch. */
export function turnBackOn(current) {
  return { ...normalize(current), failures: 0, safe: false, froze: false };
}

/** The LimaStartup steps that still run in a safe start: what keeps a
 * locked Lima locked, keeps the store's key out of the Keychain, keeps the
 * vault's guard up, and lets you report the problem (about:lima, the freeze
 * watch and the activity journal). Everything else of Lima's is skipped. */
export const ESSENTIAL_STEPS = new Set(["ui substitution", "about:lima", "window actor", "branding", "app lock", "censor", "key store",
  "vault", "hang watch", "operations journal", "operations journal window", "report issue menu", "safe start", "error boundaries", "feature flags", "snapshot restore"]);

export function runsInSafeStart(step) { return ESSENTIAL_STEPS.has(step); }
