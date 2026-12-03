/* "You're back": the moment you return to your Mac after time away, for
 * Automations' "When you come back to your Mac" trigger and the Today page.
 *
 * Away means the Mac slept, or nobody touched it for ten minutes (macOS's
 * idle time, through Gecko's idle service). Back is the first input after
 * that, whichever app you're in. It fires at most once every two minutes
 * and only while Lima is running; nothing here starts the native runtime
 * or watches anything else. Listeners must never bring Lima to the front. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  clearInterval: "resource://gre/modules/Timer.sys.mjs",
  setInterval: "resource://gre/modules/Timer.sys.mjs",
});

export const AWAY_SECONDS = 600;
const QUIET_MS = 120_000;

const listeners = new Set();
let installed = false;
let away = false;
let lastFired = 0;
let wakePoll = null;

function idleService() {
  return Cc["@mozilla.org/widget/useridleservice;1"].getService(Ci.nsIUserIdleService);
}

function fire(reason) {
  away = false;
  if (wakePoll) { lazy.clearInterval(wakePoll); wakePoll = null; }
  if (Date.now() - lastFired < QUIET_MS) return;
  lastFired = Date.now();
  for (const listener of [...listeners]) {
    try { listener(reason); } catch (error) { Cu.reportError(error); }
  }
}

const observer = {
  observe(_subject, topic) {
    if (topic === "idle" || topic === "sleep_notification") away = true;
    else if (topic === "active" && away) fire("idle");
    else if (topic === "wake_notification") {
      away = true;
      // After a wake the idle service may never have called us idle; the
      // first input after the screen unlocks resets macOS's idle time.
      if (wakePoll) lazy.clearInterval(wakePoll);
      const started = Date.now();
      wakePoll = lazy.setInterval(() => {
        let idle = Infinity;
        try { idle = idleService().idleTime; } catch {}
        if (idle < 3000) fire("wake");
        else if (Date.now() - started > 30 * 60_000) { lazy.clearInterval(wakePoll); wakePoll = null; }
      }, 4000);
    }
  },
  QueryInterface: ChromeUtils.generateQI(["nsIObserver"]),
};

function install() {
  if (installed) return;
  installed = true;
  try { idleService().addIdleObserver(observer, AWAY_SECONDS); } catch (error) { Cu.reportError(error); }
  Services.obs.addObserver(observer, "wake_notification");
  Services.obs.addObserver(observer, "sleep_notification");
  Services.obs.addObserver(() => {
    try { idleService().removeIdleObserver(observer, AWAY_SECONDS); } catch {}
    if (wakePoll) lazy.clearInterval(wakePoll);
  }, "quit-application");
}

export const LimaComeBack = {
  /** Calls `listener(reason)` ("idle" or "wake") each time you come back. Returns a function that stops it. */
  listen(listener) {
    install();
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  /** For tests: as if you'd been away and just came back. */
  simulate(reason = "idle") {
    lastFired = 0;
    fire(reason);
  },
};
