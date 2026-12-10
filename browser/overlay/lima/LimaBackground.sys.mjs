/* Background work, only when the Mac is idle and on power (roadmap G2).
 *
 * Work nobody is waiting for (compacting the Notebook's sync log, pruning
 * page snapshots, anything another feature adds) asks for a moment here
 * instead of running on the spot. It runs once you've left the Mac alone for
 * a minute (Gecko's nsIUserIdleService), on power, with the battery charged
 * and Low Power Mode off; the first key or click aborts it (its AbortSignal
 * fires) and it waits for the next idle moment. Jobs registered `daily` also
 * run on Gecko's `idle-daily`.
 *
 *   import { LimaBackground } from "resource://lima/LimaBackground.sys.mjs";
 *   LimaBackground.run("notebook-compact", async signal => { ... if (signal.aborted) return; ... });
 *   LimaBackground.register("snapshot-prune", prune, { daily: true });
 *
 * A job checks `signal.aborted` between steps (or passes the signal on) and
 * may be stopped at any of them: it must leave things consistent. Nothing
 * polls: an idle observer is registered only while a job waits. Settings →
 * Help lists the jobs and why one is waiting (LimaDiagnostics). */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaPower: "resource://lima/LimaPower.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

export const IDLE_PREF = "lima.background.idleSeconds";
export const DEFAULT_IDLE_SECONDS = 60;
/** On battery, even light jobs wait below this charge. */
export const LOW_BATTERY_PERCENT = 30;
export const BACKGROUND_TOPIC = "lima-background";

const log = message => Services.console.logStringMessage(`[lima] background: ${message}`);

/** Whether a job may run now, and if not, why. `power` is LimaPower's state
 * ({ onBattery, lowPower, batteryPercent }); `idleSeconds` how long since the
 * last key or click; `needsPower` false lets a light job run on a charged
 * battery. */
export function mayRun({ idleSeconds = 0, idleNeeded = DEFAULT_IDLE_SECONDS, power = {}, needsPower = true } = {}) {
  if (power.lowPower) return { ok: false, reason: "Low Power Mode" };
  if (power.onBattery && needsPower) return { ok: false, reason: "on battery" };
  if (power.onBattery && typeof power.batteryPercent === "number" && power.batteryPercent < LOW_BATTERY_PERCENT) {
    return { ok: false, reason: "low battery" };
  }
  if (idleSeconds < idleNeeded) return { ok: false, reason: "in use" };
  return { ok: true, reason: "" };
}

const jobs = new Map();
let observing = 0; // the idle threshold registered with the idle service, or 0
let running = null; // { name, controller }
let retry = null;
const idleService = () => Cc["@mozilla.org/widget/useridleservice;1"].getService(Ci.nsIUserIdleService);
const idleNeeded = () => Math.max(1, Services.prefs.getIntPref(IDLE_PREF, DEFAULT_IDLE_SECONDS));

function environment() {
  if (LimaBackground.testEnvironment) return LimaBackground.testEnvironment;
  let idleSeconds = 0;
  try { idleSeconds = idleService().idleTime / 1000; } catch {}
  return { idleSeconds, power: lazy.LimaPower.state() };
}

const waiting = () => [...jobs.values()].filter(job => job.pending);

/** Watches for the Mac going idle only while some job waits. */
function watch() {
  const want = waiting().length ? idleNeeded() : 0;
  if (want === observing) return;
  try {
    if (observing) idleService().removeIdleObserver(observer, observing);
    if (want) idleService().addIdleObserver(observer, want);
  } catch (error) {
    log(error);
  }
  observing = want;
}

const observer = {
  QueryInterface: ChromeUtils.generateQI(["nsIObserver"]),
  observe(_subject, topic, data) {
    switch (topic) {
      case "idle":
        LimaBackground.poke("idle");
        break;
      case "active":
        // A key or click: whatever runs stops at its next step.
        LimaBackground.interrupt("active");
        break;
      case "idle-daily":
        for (const job of jobs.values()) if (job.daily) job.pending = true;
        LimaBackground.poke("idle-daily");
        break;
      case "lima-power-changed":
        if (data === "saving") LimaBackground.interrupt("power");
        else LimaBackground.poke("power");
        break;
    }
  },
};

let started = false;
function start() {
  if (started) return;
  started = true;
  Services.obs.addObserver(observer, "idle-daily");
  Services.obs.addObserver(observer, "lima-power-changed");
  Services.obs.addObserver(() => {
    LimaBackground.interrupt("quit");
    try { if (observing) idleService().removeIdleObserver(observer, observing); } catch {}
    observing = 0;
  }, "quit-application-granted");
}

export const LimaBackground = {
  /** Set by tests: `{ idleSeconds, power }` in place of the Mac's own. */
  testEnvironment: null,

  /** Defines a job. `run(signal)` may be async. `needsPower` (default true)
   * keeps it off battery entirely; `daily` also queues it on idle-daily. */
  register(name, run, { needsPower = true, daily = false } = {}) {
    start();
    const job = jobs.get(name) ?? { name, pending: false, runs: 0, interrupted: 0, lastRun: 0, lastOutcome: "", blocked: "" };
    Object.assign(job, { run, needsPower, daily });
    jobs.set(name, job);
    return job;
  },

  /** Asks for job `name` to run at the next idle moment (once, however often it's asked). */
  request(name) {
    const job = jobs.get(name);
    if (!job) throw new Error(`No background job ${name}`);
    job.pending = true;
    watch();
    this.poke("request");
  },

  /** register + request: a one-off job. */
  run(name, run, options = {}) {
    this.register(name, run, options);
    this.request(name);
  },

  /** Runs the waiting jobs if the Mac is idle and on power; otherwise they keep waiting. */
  poke(why = "") {
    if (running) return;
    const jobsWaiting = waiting();
    if (!jobsWaiting.length) return watch();
    // Each waiting job says why it waits; the first that may run, runs.
    const env = environment();
    let next = null, verdict = null;
    for (const job of jobsWaiting) {
      const answer = mayRun({ ...env, idleNeeded: idleNeeded(), needsPower: job.needsPower });
      job.blocked = answer.reason;
      if (answer.ok && !next) { next = job; verdict = answer; }
    }
    if (!next) verdict = mayRun({ ...env, idleNeeded: idleNeeded(), needsPower: jobsWaiting[0].needsPower });
    if (!next) {
      // In use: the idle observer calls back. Battery: the power topic does.
      // The power state is cached; ask again if it may be stale.
      if (verdict.reason !== "in use" && !this.testEnvironment) lazy.LimaPower.refresh(null).catch(() => {});
      return watch();
    }
    const controller = new AbortController();
    running = { name: next.name, controller };
    next.pending = false;
    next.blocked = "";
    const started = Date.now();
    Services.obs.notifyObservers(null, BACKGROUND_TOPIC, `start:${next.name}`);
    Promise.resolve().then(() => next.run(controller.signal)).then(
      () => controller.signal.aborted ? "interrupted" : "done",
      error => controller.signal.aborted ? "interrupted" : (log(`${next.name}: ${error}`), "failed"),
    ).then(outcome => {
      running = null;
      next.runs++;
      next.lastRun = Date.now();
      next.lastMs = next.lastRun - started;
      next.lastOutcome = outcome;
      // Interrupted work waits for the next idle moment.
      if (outcome === "interrupted") { next.pending = true; next.interrupted++; }
      Services.obs.notifyObservers(null, BACKGROUND_TOPIC, `${outcome}:${next.name}`);
      lazy.clearTimeout(retry);
      retry = lazy.setTimeout(() => this.poke("next"), 0);
      watch();
    });
    void why;
  },

  /** Stops the running job at its next step (a key, a click, power lost). */
  interrupt(reason = "active") {
    if (!running) return false;
    running.controller.abort(reason);
    return true;
  },

  /** Each job: name, waiting, why it waits, runs, and the last outcome. */
  status() {
    return [...jobs.values()].map(({ name, pending, blocked, runs, interrupted, lastRun, lastMs, lastOutcome, needsPower, daily }) =>
      ({ name, pending, blocked, runs, interrupted, lastRun, lastMs, lastOutcome, needsPower, daily, running: running?.name === name }));
  },

  /** The idle service's observer, for tests that stand in for a key press. */
  observer,
};
