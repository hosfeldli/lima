/* Lima's one Lock: its settings and when it locks. The lock itself, the
 * blur over every window with the PIN card in the middle, is LimaCensor's
 * (Censor Mode became the Lock's look; there is no separate Censor Mode).
 *
 *   ⌃⌘H, ⌘K "Lock Lima", the sidebar's ⋯ menu and Settings → Privacy &
 *   Security → Lock lock Lima now. It also locks when it opens (with "Lock
 *   when Lima opens", which needs a PIN), after some minutes away from the
 *   Mac, and when the Mac sleeps, as you choose.
 *
 * Unlock with the PIN (4 dots), or Touch ID or your Mac's password in
 * Lima's own unlock card (LimaUnlockCard); with no PIN the card is the way.
 * The runtime keeps the PIN's salted hash, counts wrong tries and makes you
 * wait after too many (LimaRuntime/AppLock.swift), and refuses connected
 * apps (MCP) while Lima is locked.
 *
 * Settings from before the merge (App Lock's lima.lock.*, Censor Mode's
 * lima.censor.*) move over once (migratePrefs). */

import { mergedLockPrefs } from "resource://lima/ui/censor.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaCensor: "resource://lima/LimaCensor.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  LimaUnlockCard: "resource://lima/LimaUnlockCard.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
});

export const LOCK_PREFS = {
  /** Lock when Lima opens (a PIN is set and asked for as Lima opens). */
  enabled: "lima.lock.enabled",
  awayMinutes: "lima.lock.awayMinutes",
  onSleep: "lima.lock.onSleep",
  /** How you unlocked last: "touchid", "password" or "pin". Never the PIN. */
  method: "lima.lock.method",
  /** The one-time "PINs are now 4 digits" notice was shown. */
  newPINAsked: "lima.lock.newPINAsked",
  /** The first time Lima locks without a PIN, the card offers to set one. */
  offered: "lima.lock.setupOffered",
  /** App Lock and Censor Mode's settings were merged into these. */
  merged: "lima.lock.merged",
};
/** Censor Mode's settings before the merge. */
const OLD_CENSOR = { method: "lima.censor.unlockMethod", offered: "lima.censor.setupOffered" };
export const AWAY_CHOICES = [0, 1, 5, 15, 60];

/** The runtime's token for this unlocked session: a runtime that restarts
 * while you're using Lima starts locked, and this puts it back. */
let resumeToken = null;
const keepResume = answer => { if (typeof answer?.resume === "string") resumeToken = answer.resume; };
let started = false;
let idleObserver = null;
let biometrics = false;

const enabled = () => Services.prefs.getBoolPref(LOCK_PREFS.enabled, false);

/** "Wrong PIN" and the wait that follows, in words. */
export function lockMessage(result) {
  const wait = Math.ceil(Number(result?.wait) || 0);
  if (wait > 0) {
    const time = wait < 60 ? `${wait} second${wait === 1 ? "" : "s"}` : `${Math.ceil(wait / 60)} minute${Math.ceil(wait / 60) === 1 ? "" : "s"}`;
    return `Too many wrong PINs. Try again in ${time}, or use your Mac's password.`;
  }
  const left = Number(result?.attemptsBeforeWait);
  if (Number.isFinite(left) && left > 0 && left <= 2) return `Wrong PIN. ${left} more ${left === 1 ? "try" : "tries"} before Lima makes you wait.`;
  return "Wrong PIN. Try again.";
}

const remember = method => Services.prefs.setStringPref(LOCK_PREFS.method, method);
function learn(status) {
  keepResume(status);
  biometrics = !!status?.biometrics;
}

/** Once, after a PIN from before PINs were 4 digits unlocks Lima: set a
 * new one (Settings), or later. */
export function offerNewPIN(win) {
  if (!win || Services.prefs.getBoolPref(LOCK_PREFS.newPINAsked, false)) return;
  Services.prefs.setBoolPref(LOCK_PREFS.newPINAsked, true);
  win.setTimeout(() => {
    lazy.showToast(win, {
      title: "PINs are now 4 digits",
      detail: "Your PIN still works. Set a new 4-digit PIN when you're ready.",
      tone: "ask",
      actions: [
        ["Set New PIN", () => lazy.LimaTabs.openOrFocus(win, "about:lima?view=integrations&section=privacy&pin=change")],
        ["Later", () => {}],
      ],
    })?.querySelector(".lima-toast-actions button")?.classList.add("lima-toast-primary");
  }, 300);
}

function watchIdle() {
  const service = Cc["@mozilla.org/widget/useridleservice;1"]?.getService(Ci.nsIUserIdleService);
  if (!service) return;
  if (idleObserver) {
    try { service.removeIdleObserver(idleObserver, idleObserver.seconds); } catch {}
    idleObserver = null;
  }
  const minutes = Services.prefs.getIntPref(LOCK_PREFS.awayMinutes, 0);
  if (!AWAY_CHOICES.includes(minutes) || minutes <= 0) return;
  idleObserver = { seconds: minutes * 60, observe(_subject, topic) { if (topic === "idle") LimaAppLock.lockAll(); } };
  service.addIdleObserver(idleObserver, idleObserver.seconds);
}

/** Once: App Lock's and Censor Mode's settings become the Lock's. How you
 * last unlocked either one is kept; "away" and "sleep" only ever applied
 * with a PIN on open, so without one they start off, as they behaved. */
export function migratePrefs(prefs = Services.prefs) {
  if (prefs.getIntPref(LOCK_PREFS.merged, 0) >= 1) return false;
  const read = (name, kind) => {
    if (!prefs.prefHasUserValue(name)) return undefined;
    return kind === "bool" ? prefs.getBoolPref(name, false) : kind === "int" ? prefs.getIntPref(name, 0) : prefs.getStringPref(name, "");
  };
  const next = mergedLockPrefs({
    lockOnOpen: read(LOCK_PREFS.enabled, "bool"),
    awayMinutes: read(LOCK_PREFS.awayMinutes, "int"),
    onSleep: read(LOCK_PREFS.onSleep, "bool"),
    lockMethod: read(LOCK_PREFS.method),
    censorMethod: read(OLD_CENSOR.method),
    censorOffered: read(OLD_CENSOR.offered, "bool"),
  });
  if (next.awayMinutes === 0) prefs.clearUserPref(LOCK_PREFS.awayMinutes);
  if (next.onSleep === false) prefs.clearUserPref(LOCK_PREFS.onSleep);
  if (next.method) prefs.setStringPref(LOCK_PREFS.method, next.method);
  if (next.offered) prefs.setBoolPref(LOCK_PREFS.offered, true);
  for (const name of Object.values(OLD_CENSOR)) prefs.clearUserPref(name);
  prefs.setIntPref(LOCK_PREFS.merged, 1);
  return true;
}

export const LimaAppLock = {
  get locked() { return !!lazy.LimaCensor.on; },

  /** Before any window shows: lock if Lima locks when it opens. */
  start() {
    if (started) return;
    started = true;
    try { migratePrefs(); } catch (error) { Cu.reportError(error); }
    // Every window that opens from here is covered as it shows (LimaWindow
    // installs the lock in each); pages blur from their first paint.
    if (enabled()) lazy.LimaCensor.engage();
    Services.obs.addObserver(() => {
      if (Services.prefs.getBoolPref(LOCK_PREFS.onSleep, false)) this.lockAll();
    }, "sleep_notification");
    Services.prefs.addObserver(LOCK_PREFS.awayMinutes, watchIdle);
    watchIdle();
    // A runtime that restarted while you were using Lima starts locked;
    // you already unlocked, so connected apps carry on.
    lazy.LimaBridge.onEvent(message => {
      if (message.event === "host.connected" && !lazy.LimaCensor.on && resumeToken) {
        lazy.LimaBridge.request("security.lock.release", { resume: resumeToken }).catch(() => {});
      }
    });
  },

  /** Once the runtime is up, as Lima opens: it's the authority on whether
   * Lima locks when it opens. Then the unlock you used last is offered. */
  async sync() {
    const status = await lazy.LimaBridge.request("security.lock.status");
    learn(status);
    if (!!status?.enabled !== enabled()) Services.prefs.setBoolPref(LOCK_PREFS.enabled, !!status?.enabled);
    if (status?.enabled) {
      await lazy.LimaCensor.lock();
      // Opening Lima is asking: Touch ID first when you used it last.
      lazy.LimaCensor.ask(Services.wm.getMostRecentWindow("navigator:browser"), { onOpen: true });
    }
    return status;
  },

  /** The runtime's word that this session is unlocked (a PIN, the card). */
  noteUnlocked(answer) { keepResume(answer); },

  /** Lock now: ⌃⌘H, Lock Lima, away, asleep. */
  lockAll() {
    return lazy.LimaCensor.lock();
  },

  /** Asks to unlock (the PIN card); resolves once you have. */
  unlockAll(win = null) {
    return lazy.LimaCensor.set(false, { win });
  },

  /** Settings → Privacy & Security. */
  async manage(win, action, payload = {}) {
    const prefs = () => ({ awayMinutes: Services.prefs.getIntPref(LOCK_PREFS.awayMinutes, 0),
      onSleep: Services.prefs.getBoolPref(LOCK_PREFS.onSleep, false), method: Services.prefs.getStringPref(LOCK_PREFS.method, ""),
      locked: !!lazy.LimaCensor.on });
    const withPrefs = async status => {
      status ??= await lazy.LimaBridge.request("security.lock.status");
      learn(status);
      Services.prefs.setBoolPref(LOCK_PREFS.enabled, !!status?.enabled);
      return { ...status, ...prefs() };
    };
    switch (action) {
      case "status":
        return withPrefs();
      // Set or change the PIN; a new one locks Lima as it opens only when
      // you asked for that (`lockOnOpen`).
      case "setPIN": {
        const answer = await lazy.LimaBridge.request("security.lock.setPIN",
          { pin: String(payload.pin ?? ""), current: payload.current == null ? undefined : String(payload.current),
            lockOnOpen: typeof payload.lockOnOpen === "boolean" ? payload.lockOnOpen : undefined });
        remember("pin");
        return withPrefs(answer);
      }
      // Lock when Lima opens, with the PIN you have; or stop (the PIN stays).
      case "requireOnOpen":
        return withPrefs(await lazy.LimaBridge.request("security.lock.requireOnOpen", { pin: String(payload.pin ?? ""), on: payload.on !== false }));
      case "stopOnOpenWithMac": {
        const answer = await lazy.LimaUnlockCard.confirm(win, { purpose: "settings", detail: "Touch ID to stop locking Lima when it opens." });
        if (answer.result !== "authenticated") throw new Error("Lima didn't confirm it's you.");
        return withPrefs(await lazy.LimaBridge.request("security.lock.requireOnOpen", { on: false, ...lazy.LimaUnlockCard.ownerProof(answer) }));
      }
      // Changing the PIN: the current one first. Wrong tries count.
      case "check": {
        const result = await lazy.LimaBridge.request("security.lock.check", { pin: String(payload.pin ?? "") });
        return { ok: !!result?.ok, wait: result?.wait ?? 0, message: result?.ok ? "" : lockMessage(result) };
      }
      case "disable":
        return withPrefs(await lazy.LimaBridge.request("security.lock.disable", { pin: String(payload.pin ?? "") }));
      case "disableWithMac": {
        const answer = await lazy.LimaUnlockCard.confirm(win, { purpose: "settings", detail: "Touch ID to remove Lima's PIN." });
        if (answer.result !== "authenticated") throw new Error("Lima didn't confirm it's you.");
        return withPrefs(await lazy.LimaBridge.request("security.lock.disable", lazy.LimaUnlockCard.ownerProof(answer)));
      }
      case "prefs": {
        if (AWAY_CHOICES.includes(payload.awayMinutes)) Services.prefs.setIntPref(LOCK_PREFS.awayMinutes, payload.awayMinutes);
        if (typeof payload.onSleep === "boolean") Services.prefs.setBoolPref(LOCK_PREFS.onSleep, payload.onSleep);
        return withPrefs();
      }
      case "lockNow":
        await this.lockAll();
        return null;
    }
    throw new Error("Unknown lock setting.");
  },
};
