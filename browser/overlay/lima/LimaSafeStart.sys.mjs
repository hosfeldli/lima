/* Safe start: Lima counts launches that crash or freeze before startup
 * finishes (rules in ui/safe-start.sys.mjs). After two in a row the next
 * launch skips Lima's own modules: LimaStartup runs only the steps that
 * keep a locked Lima locked and let you report the problem, no window gets
 * Lima's sidebar, and a bar says "Lima's features are off after two failed
 * starts" with Turn Back On and Send Report.
 *
 * If the launches that failed are of a build an update just installed, the
 * runtime puts the previous version back instead (update.launchHealth) and
 * that version says so.
 *
 * The record is a small file in the profile (lima-launches.json), written
 * at once, so a crash a moment later still leaves it behind. */

import { beginLaunch, finishLaunch, markFrozen, normalize, parseRecord, quitCleanly, runsInSafeStart, turnBackOn } from "resource://lima/ui/safe-start.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaFlags: "resource://lima/LimaFlags.sys.mjs",
  limaBuild: "resource://lima/LimaFlags.sys.mjs",
  LimaOps: "resource://lima/LimaOps.sys.mjs",
});

const FILE = "lima-launches.json";
export const BAR = "lima-safe-start";
const log = message => dump(`[lima] safe start: ${message}\n`);

let record = null;
let finished = false;

function file() {
  const path = Services.dirsvc.get("ProfD", Ci.nsIFile);
  path.append(FILE);
  return path;
}

/** Synchronous: this runs before anything else of Lima's, and must be on disk before a crash. */
export function readFileSync(target) {
  if (!target.exists()) return "";
  const stream = Cc["@mozilla.org/network/file-input-stream;1"].createInstance(Ci.nsIFileInputStream);
  stream.init(target, 0x01, 0, 0);
  const scriptable = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(Ci.nsIScriptableInputStream);
  scriptable.init(stream);
  try { return scriptable.read(Math.min(stream.available(), 64 * 1024)); } finally { scriptable.close(); }
}

export function writeFileSync(target, text) {
  const stream = Cc["@mozilla.org/network/safe-file-output-stream;1"].createInstance(Ci.nsIFileOutputStream);
  stream.init(target, 0x02 | 0x08 | 0x20, 0o600, 0);
  stream.write(text, text.length);
  stream.QueryInterface(Ci.nsISafeOutputStream).finish();
}

function save() {
  try { writeFileSync(file(), JSON.stringify(record)); } catch (error) { log(`couldn't save: ${error}`); }
}

const observer = {
  observe(_subject, topic) {
    if (topic === "sessionstore-windows-restored") LimaSafeStart.finish();
    else if (topic === "quit-application" && !finished) { record = quitCleanly(record); save(); }
    else if (topic === "lima-freeze-reported" && !finished) { record = markFrozen(record); save(); log("froze while starting"); }
  },
};

export const LimaSafeStart = {
  /** True when this launch is a safe start. */
  safe: false,
  failures: 0,

  /** The first thing LimaStartup does. */
  begin() {
    if (record) return this.safe;
    let previous = null;
    try { previous = parseRecord(readFileSync(file())); } catch {}
    let build = 0;
    try { build = lazy.limaBuild(); } catch {}
    const result = beginLaunch(previous, { build });
    record = result.record;
    this.safe = result.safe;
    this.failures = result.failures;
    save();
    for (const topic of ["sessionstore-windows-restored", "quit-application", "lima-freeze-reported"]) Services.obs.addObserver(observer, topic);
    if (this.safe) log(`starting safely after ${result.failures} failed starts`);
    return this.safe;
  },

  /** Whether LimaStartup runs `step` this launch. */
  runs(step) { return !this.safe || runsInSafeStart(step); },

  /** Startup finished: this launch didn't fail. */
  finish() {
    if (finished || !record) return;
    finished = true;
    record = finishLaunch(record);
    // The safe-start flag, as it stands now that prefs and the switch are in,
    // decides whether the next launch may start safely.
    try { record.disabled = !lazy.LimaFlags.enabled("safe-start"); } catch {}
    save();
  },

  get finished() { return finished; },

  /** What Diagnostics shows. */
  status() { return { safe: this.safe, failures: this.failures, finished, history: normalize(record).history }; },

  /** Turn Back On: Lima's features run from the next launch, which starts now. */
  turnBackOn({ restart = true } = {}) {
    record = turnBackOn(record);
    save();
    try { lazy.LimaOps.note("window", "turned Lima's features back on after a safe start"); } catch {}
    if (restart) Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit | Ci.nsIAppStartup.eRestart);
  },

  /** The bar in a safe start's windows. */
  async showBar(win) {
    if (!this.safe || !win?.gNotificationBox || win.gNotificationBox.getNotificationWithValue(BAR)) return null;
    const box = win.gNotificationBox;
    const bar = await box.appendNotification(BAR, {
      label: "Lima's features are off after two failed starts. This is a plain browser until you turn them back on.",
      priority: box.PRIORITY_WARNING_HIGH,
    }, [
      { label: "Turn Back On", accessKey: "T", callback: () => { this.turnBackOn(); return false; } },
      { label: "Send Report", accessKey: "S", callback: () => {
        ChromeUtils.importESModule("resource://lima/LimaOps.sys.mjs").LimaOps.openReportIssue(win);
        return true;
      } },
    ]);
    bar.persistence = -1;
    return bar;
  },

  /** E2: asks the runtime whether this build should be rolled back (it
   * failed to start, or froze again and again, right after an update). If
   * it starts the rollback, Lima quits so the previous version can go back. */
  async checkRollback() {
    let enabled = true;
    try { enabled = lazy.LimaFlags.enabled("auto-rollback"); } catch {}
    if (!enabled) return null;
    let answer = null;
    try {
      answer = await lazy.LimaBridge.request("update.launchHealth", { failures: this.failures, safe: this.safe,
        browserPid: Services.appinfo.processID, profilePath: Services.dirsvc.get("ProfD", Ci.nsIFile).path });
    } catch (error) { log(`launch health: ${error.message ?? error}`); return null; }
    if (answer?.rollingBack) {
      log(`rolling back to ${answer.version ?? "the previous version"}: ${answer.reason}`);
      record = quitCleanly(record);
      save();
      Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
    }
    return answer;
  },

  /** Lima's own tests: the record as it is on disk. */
  recordForTests() { return parseRecord(readFileSync(file())); },
};
