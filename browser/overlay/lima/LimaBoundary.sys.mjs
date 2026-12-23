/* Error boundaries: every LimaStartup step and each sidebar feature's event
 * handlers run inside one, named for the feature (rules in
 * ui/boundary.sys.mjs).
 *
 * An error inside a boundary is reported (the console and Report Issue's
 * activity journal) and stops there. A feature that keeps failing is
 * switched off: its handlers return at once, new windows don't install it,
 * its startup step is skipped, Diagnostics lists it with the error and
 * Turn Back On, and a quiet toast says so once. Zen's sidebar keeps working
 * whatever a feature does.
 *
 * Event handlers: while a feature installs itself into a window
 * (LimaWindow), listeners it adds are wrapped in its boundary. The window's
 * addEventListener is patched once to do that, and removeEventListener
 * finds the wrapped copy, so a feature can still remove its own listener. */

import { NEVER_OFF, describeError, noteFailure, noteLaunch, readTripped } from "resource://lima/ui/boundary.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaFlags: "resource://lima/LimaFlags.sys.mjs",
  limaBuild: "resource://lima/LimaFlags.sys.mjs",
  LimaOps: "resource://lima/LimaOps.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
});

export const TRIPPED_PREF = "lima.boundary.off";
const STREAKS_PREF = "lima.boundary.stepStreaks";
const log = message => dump(`[lima] boundary: ${message}\n`);

let counts = {};
const toasted = new Set();
/** The feature whose install is running (its listeners join its boundary). */
let installing = null;
const wrapped = new WeakMap();
const patched = new WeakSet();

function tripped() {
  let build = 0;
  try { build = lazy.limaBuild(); } catch {}
  return readTripped(Services.prefs.getStringPref(TRIPPED_PREF, ""), build);
}

function boundariesOn() {
  try { return lazy.LimaFlags.enabled("error-boundaries"); } catch { return true; }
}

function recentWindow() {
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  return win && !win.closed && !win.limaMini ? win : null;
}

/** The function `listener` stands for, inside `feature`'s boundary. */
function guarded(feature, listener) {
  if (typeof listener !== "function" && typeof listener?.handleEvent !== "function") return listener;
  let byFeature = wrapped.get(listener);
  if (!byFeature) wrapped.set(listener, byFeature = new Map());
  let fn = byFeature.get(feature);
  if (!fn) {
    fn = function (...args) {
      if (LimaBoundary.isOff(feature)) return undefined;
      return LimaBoundary.run(feature, () => (typeof listener === "function" ? listener.apply(this, args) : listener.handleEvent(...args)));
    };
    byFeature.set(feature, fn);
  }
  return fn;
}

export const LimaBoundary = {
  /** Whether a boundary switched `feature` off (this build). */
  isOff(feature) {
    if (NEVER_OFF.has(feature)) return false;
    return Object.hasOwn(tripped(), feature) && boundariesOn();
  },

  /** Runs `fn` inside `feature`'s boundary. Errors (thrown, or a rejected
   * promise it returns) are reported and counted, never rethrown. */
  run(feature, fn) {
    try {
      const result = fn();
      if (result && typeof result.then === "function") return result.catch(error => { this.report(feature, error); return undefined; });
      return result;
    } catch (error) {
      this.report(feature, error);
      return undefined;
    }
  },

  /** `fn` inside `feature`'s boundary, and a no-op once it's switched off. */
  wrap(feature, fn) {
    return guarded(feature, fn);
  },

  report(feature, error) {
    try { Cu.reportError(error); } catch {}
    log(`${feature}: ${error}\n${error?.stack ?? ""}`);
    try { lazy.LimaOps.note("error", `${feature}: ${describeError(error)}`); } catch {}
    const { state, trip } = noteFailure(counts, feature);
    counts = state;
    if (trip && boundariesOn()) this.switchOff(feature, error);
  },

  switchOff(feature, error, { quiet = false } = {}) {
    if (NEVER_OFF.has(feature)) return false;
    const all = tripped();
    if (Object.hasOwn(all, feature)) return false;
    let build = 0;
    try { build = lazy.limaBuild(); } catch {}
    all[feature] = { build, at: Date.now(), error: describeError(error) };
    Services.prefs.setStringPref(TRIPPED_PREF, JSON.stringify(all));
    log(`switched off ${feature}`);
    try { lazy.LimaOps.note("error", `switched off ${feature} after repeated errors`); } catch {}
    Services.obs.notifyObservers(null, "lima-boundary-tripped", feature);
    const win = quiet ? null : recentWindow();
    if (win && !toasted.has(feature)) {
      toasted.add(feature);
      try {
        lazy.showToast(win, { title: `Lima switched off ${feature}`, tone: "warn",
          detail: "It kept failing, so Lima carries on without it. Turn it back on in Settings → About Lima → Diagnostics and support." });
      } catch {}
    }
    return true;
  },

  /** Diagnostics' Turn Back On. */
  turnOn(feature) {
    const all = tripped();
    delete all[feature];
    delete counts[feature];
    toasted.delete(feature);
    if (Object.keys(all).length) Services.prefs.setStringPref(TRIPPED_PREF, JSON.stringify(all));
    else Services.prefs.clearUserPref(TRIPPED_PREF);
  },

  /** Every switched-off feature: [{ feature, at, error }]. */
  list() {
    return Object.entries(tripped()).map(([feature, entry]) => ({ feature, at: entry.at, error: entry.error ?? "" }));
  },

  /** End of startup: steps that failed this launch. A step failing launch
   * after launch is switched off for the next one. */
  noteLaunch(failedSteps) {
    let previous = {};
    try { previous = JSON.parse(Services.prefs.getStringPref(STREAKS_PREF, "{}")) ?? {}; } catch {}
    const { streaks, trip } = noteLaunch(previous, failedSteps);
    if (Object.keys(streaks).length) Services.prefs.setStringPref(STREAKS_PREF, JSON.stringify(streaks));
    else Services.prefs.clearUserPref(STREAKS_PREF);
    if (boundariesOn()) for (const step of trip) this.switchOff(step, new Error(`failed on ${streaks[step]} launches in a row`), { quiet: true });
    return trip;
  },

  /** Installs `feature` into `win` inside its boundary: errors while
   * installing count, and the listeners it adds are guarded. Skipped once
   * the feature is switched off. */
  install(win, feature, install) {
    if (this.isOff(feature)) return undefined;
    this.patch(win);
    const outer = installing;
    installing = feature;
    try {
      return this.run(feature, install);
    } finally {
      installing = outer;
    }
  },

  /** Patches `win`'s addEventListener and removeEventListener (once). */
  patch(win) {
    const proto = win?.EventTarget?.prototype;
    if (!proto || patched.has(proto)) return;
    patched.add(proto);
    const add = proto.addEventListener, remove = proto.removeEventListener;
    proto.addEventListener = function (type, listener, ...rest) {
      return add.call(this, type, installing && listener ? guarded(installing, listener) : listener, ...rest);
    };
    proto.removeEventListener = function (type, listener, ...rest) {
      const copies = listener && (typeof listener === "function" || typeof listener === "object") ? wrapped.get(listener) : null;
      if (copies) for (const copy of copies.values()) remove.call(this, type, copy, ...rest);
      return remove.call(this, type, listener, ...rest);
    };
  },

  /** Lima's own tests. */
  resetForTests() {
    counts = {};
    toasted.clear();
    Services.prefs.clearUserPref(TRIPPED_PREF);
    Services.prefs.clearUserPref(STREAKS_PREF);
  },
};
