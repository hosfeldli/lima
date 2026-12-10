/* Slow-launch and tab-switch traces (rules in ui/traces.sys.mjs).
 *
 * Lima times each launch (process start to the restored session) and each
 * tab switch (choosing a tab to Firefox's TabSwitchDone). When one breaks
 * its budget, Lima arms a short Gecko profiler capture: the main thread
 * only, sampled every 5 ms into a small in-memory buffer. The next slow
 * launch (the profiler starts with it) or the next slow tab switch within
 * ten minutes is then captured, summarized and redacted, and the profiler
 * stops. Nothing is written to disk but a one-word marker saying the next
 * launch should be captured, and nothing leaves the Mac unless you leave
 * "Slow-down trace" ticked in Report Issue's preview. Private windows are
 * never timed. */

import { BUDGETS, CAPTURE_MS, QUIET_MS, brokeBudget, summarizeProfile, traceLines } from "resource://lima/ui/traces.sys.mjs";
import { readFileSync, writeFileSync } from "resource://lima/LimaSafeStart.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaFlags: "resource://lima/LimaFlags.sys.mjs",
  LimaOps: "resource://lima/LimaOps.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const ARM_FILE = "lima-trace-launch";
/** How long a tab-switch capture waits for the next slow switch. */
const ARMED_MS = 10 * 60 * 1000;
const log = message => dump(`[lima] traces: ${message}\n`);

let ours = false;
let armedKind = null;
let disarmTimer = null;
let latest = null;
const lastCapture = {};
let launchCaptured = false;

function enabled() {
  try { return lazy.LimaFlags.enabled("slow-traces"); } catch { return true; }
}

function armFile() {
  const file = Services.dirsvc.get("ProfD", Ci.nsIFile);
  file.append(ARM_FILE);
  return file;
}

function profilerActive() {
  try { return !!Services.profiler?.IsActive?.(); } catch { return false; }
}

/** The main thread only, every 5 ms, a small buffer: a few seconds of samples. */
function startProfiler(kind) {
  if (profilerActive()) { armedKind = kind; return true; }
  try {
    Services.profiler.StartProfiler(1 << 17, 5, ["js", "stackwalk"], ["GeckoMain"]);
    ours = true;
    armedKind = kind;
    return true;
  } catch (error) { log(`profiler: ${error}`); return false; }
}

function stopProfiler() {
  lazy.clearTimeout(disarmTimer);
  disarmTimer = null;
  armedKind = null;
  if (!ours) return;
  ours = false;
  try { Services.profiler.StopProfiler(); } catch {}
}

async function capture(kind, from, to, ms) {
  let profile = null;
  try { profile = await Services.profiler.getProfileDataAsync(0); } catch (error) { log(`capture: ${error}`); }
  // A few seconds at most, ending where the slow work ended.
  const summary = summarizeProfile(profile, { from: Math.max(from, to - CAPTURE_MS), to });
  stopProfiler();
  if (!summary.samples) return null;
  latest = { kind, ms, budget: BUDGETS[kind], at: Date.now(), ...summary };
  lastCapture[kind] = Date.now();
  try { lazy.LimaOps.note("trace", `${kind === "launch" ? "a slow launch" : "a slow tab switch"} took ${Math.round(ms)} ms; a trace is ready for Report Issue`); } catch {}
  log(`captured ${kind} (${Math.round(ms)} ms, ${summary.samples} samples)`);
  return latest;
}

export const LimaTraces = {
  /** LimaStartup's second step: a launch armed by the last slow one starts the profiler now. */
  start() {
    let armed = false;
    try { armed = armFile().exists(); } catch {}
    if (armed) {
      try { armFile().remove(false); } catch {}
      startProfiler("launch");
    }
    Services.obs.addObserver(function restored() {
      Services.obs.removeObserver(restored, "sessionstore-windows-restored");
      let began = 0;
      try { began = Services.startup.getStartupInfo().process?.getTime?.() ?? 0; } catch {}
      if (began) LimaTraces.measured("launch", began, Date.now()).catch(error => log(`launch: ${error}`));
      else if (armedKind === "launch") stopProfiler();
    }, "sessionstore-windows-restored");
  },

  /** Times tab switches in a (non-private) window. */
  install(win) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    let started = 0;
    win.gBrowser.tabContainer.addEventListener("TabSelect", () => { started = Date.now(); });
    win.addEventListener("TabSwitchDone", () => {
      if (!started) return;
      const from = started;
      started = 0;
      this.measured("tabSwitch", from, Date.now()).catch(error => log(`tab switch: ${error}`));
    });
  },

  /** A launch or tab switch took from → to. Over budget: capture it if
   * armed, else arm for the next one. */
  async measured(kind, from, to) {
    const ms = to - from;
    if (kind === "launch" && launchCaptured) return null;
    if (!brokeBudget(kind, ms)) {
      if (kind === "launch" && armedKind === "launch") stopProfiler();
      return null;
    }
    if (!enabled()) return null;
    if (armedKind === kind) {
      if (kind === "launch") launchCaptured = true;
      return capture(kind, from, to, ms);
    }
    if (Date.now() - (lastCapture[kind] ?? 0) < QUIET_MS) return null;
    if (kind === "launch") {
      // The next launch starts the profiler with it.
      try { writeFileSync(armFile(), "launch"); } catch {}
      return null;
    }
    if (armedKind) return null;
    if (startProfiler(kind)) {
      lazy.clearTimeout(disarmTimer);
      disarmTimer = lazy.setTimeout(() => { if (armedKind === kind) stopProfiler(); }, ARMED_MS);
    }
    return null;
  },

  /** The trace waiting for the next report, or null. */
  latest() { return latest; },
  /** Report Issue's "Slow-down trace" part: { title, lines } or null. */
  reportPart() { return latest ? { title: "Slow-down trace", lines: traceLines(latest) } : null; },
  /** Sent, or you deleted it: gone. */
  clear() { latest = null; },

  /** Lima's own tests. */
  armForTests(kind) { return startProfiler(kind); },
  get armed() { return armedKind; },
  launchArmedForTests() { try { return readFileSync(armFile()) === "launch"; } catch { return false; } },
  resetForTests() { stopProfiler(); latest = null; for (const key of Object.keys(lastCapture)) delete lastCapture[key]; launchCaptured = false; },
};
