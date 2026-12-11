/* "Require a PIN to open Lima" (Settings → Privacy & Security, off by
 * default). While Lima is locked every window shows the lock screen and
 * nothing behind it: pages, the sidebar and the menus are hidden and don't
 * take clicks or keys, so Mission Control's previews show only the lock.
 *
 * The runtime keeps the PIN's salted hash, counts wrong tries and makes
 * you wait after too many (LimaRuntime/AppLock.swift), and refuses apps
 * connected over MCP while Lima is locked. Touch ID or your Mac's password
 * (Lima's unlock card, LimaUnlockCard) always unlocks Lima, so a forgotten PIN never locks
 * you out.
 *
 * Lima locks when it opens, and optionally after some minutes away from
 * the Mac and when the Mac sleeps. */

import { lengthFromStatus, pinDots, PIN_LENGTH, unlockOption } from "resource://lima/ui/pin-entry.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaAppearance: "resource://lima/LimaAppearance.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  LimaUnlockCard: "resource://lima/LimaUnlockCard.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
export const LOCK_PREFS = {
  enabled: "lima.lock.enabled",
  awayMinutes: "lima.lock.awayMinutes",
  onSleep: "lima.lock.onSleep",
  /** How you unlocked last: "touchid", "password" or "pin". Never the PIN. */
  method: "lima.lock.method",
  /** The one-time "PINs are now 4 digits" notice was shown. */
  newPINAsked: "lima.lock.newPINAsked",
};
export const AWAY_CHOICES = [0, 1, 5, 15, 60];

let locked = false;
/** The runtime's token for this unlocked session: a runtime that restarts
 * while you're using Lima starts locked, and this puts it back. */
let resumeToken = null;
const keepResume = answer => { if (typeof answer?.resume === "string") resumeToken = answer.resume; };
let started = false;
let idleObserver = null;
let biometrics = false;
/** Dots on the lock screen: 4, or null for an older PIN of unknown length. */
let pinLength = PIN_LENGTH;

function windows() {
  return [...Services.wm.getEnumerator("navigator:browser")].filter(win => !win.closed);
}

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

function el(doc, tag, props = {}, ...children) {
  const node = doc.createElementNS(HTML, tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) if (child) node.append(child);
  return node;
}

/** How the card confirmed it's you, for offering it first next time. */
const methodOf = answer => (answer.method === "touchid" || answer.method === "system" && biometrics ? "touchid" : "password");

/** Keys that still work on the lock screen: editing the PIN, and Quit,
 * Hide and Minimize. Everything else (new tabs, windows, menus) waits. */
function allowedKey(event, insideLock) {
  if (!event.metaKey && !event.ctrlKey) return insideLock;
  if (!event.metaKey) return false;
  return ["q", "h", "m"].includes(event.key.toLowerCase()) && !event.altKey && !event.ctrlKey ||
    insideLock && ["a", "c", "v", "x", "z"].includes(event.key.toLowerCase());
}

function cover(win) {
  const doc = win.document;
  if (!doc?.body || doc.getElementById("lima-lock")) return;
  const root = doc.documentElement;
  root.setAttribute("lima-locked", "true");
  // Lima's look, before the window has been set up (LimaWindow).
  root.setAttribute("lima-window", "true");
  if (!root.hasAttribute("lima-theme")) root.setAttribute("lima-theme", lazy.LimaAppearance.theme());

  // Four dots over a hidden field; the PIN is checked on its last digit.
  let statusReady = null;
  const message = el(doc, "p", { class: "lima-lock-message", role: "status", "aria-live": "polite" });
  const dots = pinDots(doc, { length: pinLength, onComplete: pin => tryPIN(pin),
    onRefused: text => { message.textContent = text; } });
  const input = dots.input;
  input.classList.add("lima-lock-pin");
  const hint = el(doc, "p", { class: "lima-lock-hint", hidden: true, text: "Press Return when you're done." });
  const detail = el(doc, "p", { class: "lima-lock-detail", text: "Enter your PIN." });
  // Touch ID first (you used it last time): a fingerprint that waits on
  // Lima's unlock card over the window, and no dots.
  const touch = el(doc, "button", { type: "button", class: "lima-lock-touch", "aria-label": "Unlock with Touch ID" },
    el(doc, "span", { class: "lima-lock-print", "aria-hidden": "true" }));
  const touchNote = el(doc, "p", { class: "lima-lock-touch-note", text: "Touch the sensor" });
  const pinInstead = el(doc, "button", { type: "button", class: "lima-lock-pin-instead" }, "Use PIN Instead");
  // Under the dots: "or", then Touch ID (or the Mac's password).
  const option = unlockOption(doc, { biometrics, onClick: () => (biometrics ? setMode("touchid") : askMac()) });
  const mac = option.button;
  mac.classList.add("lima-lock-mac");
  const pinPane = el(doc, "div", { class: "lima-lock-entry" }, dots.element, hint);
  const touchPane = el(doc, "div", { class: "lima-lock-entry lima-lock-touch-pane", hidden: true }, touch, touchNote);
  const overlay = el(doc, "div", { id: "lima-lock", role: "dialog", "aria-modal": "true", "aria-labelledby": "lima-lock-title" },
    el(doc, "div", { class: "lima-lock-card" },
      el(doc, "img", { class: "lima-lock-mark", src: "resource://lima-ui/marks/lima-mark.svg", alt: "" }),
      el(doc, "h1", { id: "lima-lock-title", text: "Lima is locked" }),
      detail, pinPane, touchPane, message, option.divider, mac, pinInstead));

  let mode = "pin";
  const showLength = length => {
    dots.length = length;
    hint.hidden = length != null;
  };
  /** "pin" shows the dots; "touchid" asks macOS for Touch ID instead. */
  const setMode = (next, { prompt = true } = {}) => {
    mode = next === "touchid" && biometrics ? "touchid" : "pin";
    overlay.setAttribute("mode", mode);
    pinPane.hidden = mode !== "pin";
    touchPane.hidden = pinInstead.hidden = mode !== "touchid";
    mac.hidden = option.divider.hidden = mode === "touchid";
    detail.textContent = mode === "touchid" ? "Unlock with Touch ID." : "Enter your PIN.";
    message.textContent = "";
    if (mode === "pin") { option.paint({ biometrics }); dots.focus(); }
    else if (prompt) askMac();
  };
  let timer = 0;
  const waitFor = seconds => {
    win.clearInterval(timer);
    let left = Math.ceil(seconds);
    const tick = () => {
      if (left <= 0) {
        win.clearInterval(timer);
        dots.disabled = false;
        message.textContent = "";
        dots.focus();
        return;
      }
      dots.disabled = true;
      message.textContent = lockMessage({ wait: left });
      left--;
    };
    tick();
    timer = win.setInterval(tick, 1000);
  };
  async function tryPIN(pin) {
    // Lima may still be learning the PIN's length (it's opening): never
    // check 4 digits of a longer PIN.
    if (statusReady) await statusReady;
    if (dots.length != null && pin.length !== dots.length) return;
    message.textContent = "";
    try {
      const result = await lazy.LimaBridge.request("security.lock.verify", { pin });
      if (result?.ok) {
        keepResume(result);
        remember("pin");
        // Once in a hundred: a celebration over the dots, on its own layer.
        dots.celebrate();
        dots.clear();
        LimaAppLock.unlockAll();
        if (result.pinNeedsUpdate) offerNewPIN(win);
        return;
      }
      await dots.wrong();
      if (result?.wait > 0) waitFor(result.wait);
      else message.textContent = lockMessage(result);
    } catch (error) {
      dots.clear();
      const wait = /Try again in (\d+) (second|minute)/.exec(error.message ?? "");
      if (wait) waitFor(Number(wait[1]) * (wait[2] === "minute" ? 60 : 1));
      else message.textContent = lazy.LimaBridge.status === "failed"
        ? "Lima can't check your PIN right now. Use your Mac's password, or quit and reopen Lima."
        : error.message ?? "Lima couldn't check that PIN.";
    } finally {
      if (!dots.disabled) dots.focus();
    }
  }
  let asking = false;
  async function askMac() {
    if (asking) return;
    // Never over another app: wait until you come back to this window.
    if (Services.focus.activeWindow !== win) {
      win.addEventListener("activate", () => { if (mode === "touchid" && overlay.isConnected) askMac(); }, { once: true });
      return;
    }
    asking = true;
    overlay.toggleAttribute("data-asking", true);
    if (mode === "pin") option.paint({ biometrics, asking: true });
    let unlocked = false;
    try {
      // Lima's card over this window: Touch ID in the card, or the Mac's
      // password, or "Use PIN" back to the dots.
      const answer = await lazy.LimaUnlockCard.confirm(win, { purpose: "unlock", allowPIN: true });
      if (answer.result !== "authenticated") return;
      remember(methodOf(answer));
      // The card already unlocked the runtime; macOS's own prompt (no card
      // in this build) still has to tell it.
      keepResume(answer);
      if (answer.fallback) keepResume(await lazy.LimaBridge.request("security.lock.release", { deviceOwner: true }).catch(() => null));
      unlocked = true;
      LimaAppLock.unlockAll();
    } catch (error) {
      message.textContent = error.message ?? "macOS couldn't confirm it's you.";
    } finally {
      asking = false;
      overlay.removeAttribute("data-asking");
      option.paint({ biometrics });
      // Cancelled: the PIN, ready to type.
      if (!unlocked && overlay.isConnected) {
        const said = message.textContent;
        if (mode !== "pin") setMode("pin", { prompt: false });
        message.textContent = said;
        dots.focus();
      }
    }
  }
  touch.addEventListener("click", askMac);
  pinInstead.addEventListener("click", () => setMode("pin"));
  overlay.limaSync = () => {
    option.paint({ biometrics });
    showLength(pinLength);
    if (mode === "pin" && firstMode() === "touchid" && !input.value) setMode("touchid");
  };

  // Nothing behind the lock takes keys, focus or menu commands.
  const guardKeys = event => {
    if (!root.hasAttribute("lima-locked")) return;
    const inside = overlay.contains(event.target);
    // A digit, Delete or Return after a click took focus off the field.
    if (!inside && mode === "pin" && dots.type(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (allowedKey(event, inside)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const guardFocus = event => {
    if (!root.hasAttribute("lima-locked") || overlay.contains(event.target)) return;
    win.setTimeout(() => { if (root.hasAttribute("lima-locked") && !input.disabled) input.focus(); }, 0);
  };
  for (const type of ["keydown", "keypress", "keyup"]) win.addEventListener(type, guardKeys, true);
  win.addEventListener("focusin", guardFocus, true);
  // A click anywhere but a control keeps the PIN field focused.
  overlay.addEventListener("mousedown", event => {
    if (event.target.closest?.("button, input") || mode !== "pin") return;
    event.preventDefault();
    dots.focus();
  });
  const menus = [...(doc.getElementById("main-menubar")?.children ?? [])].filter(menu => !menu.hasAttribute("disabled"));
  for (const menu of menus) menu.setAttribute("disabled", "true");
  for (const popup of doc.querySelectorAll("panel[panelopen], menupopup[open]")) {
    try { popup.hidePopup(); } catch {}
  }

  overlay.limaRelease = () => {
    win.clearInterval(timer);
    for (const type of ["keydown", "keypress", "keyup"]) win.removeEventListener(type, guardKeys, true);
    win.removeEventListener("focusin", guardFocus, true);
    for (const menu of menus) menu.removeAttribute("disabled");
    overlay.remove();
    root.removeAttribute("lima-locked");
  };
  doc.body.append(overlay);
  try { Services.focus.clearFocus(win); } catch {}
  setMode(firstMode());
  // The PIN's length, and a wait still running from before (Lima
  // restarted mid-lockout).
  statusReady = lazy.LimaBridge.request("security.lock.status").then(status => {
    if (!status) return;
    learn(status);
    if (!overlay.isConnected) return;
    overlay.limaSync();
    if (status.wait > 0) waitFor(status.wait);
  }).catch(() => {}).finally(() => { statusReady = null; });
}

/** How you unlocked last ("touchid", "password" or "pin"), never the PIN. */
const remember = method => Services.prefs.setStringPref(LOCK_PREFS.method, method);
/** Touch ID first when you used it last and this Mac has it. */
const firstMode = () => (biometrics && Services.prefs.getStringPref(LOCK_PREFS.method, "") === "touchid" ? "touchid" : "pin");
function learn(status) {
  keepResume(status);
  biometrics = !!status?.biometrics;
  pinLength = lengthFromStatus(status);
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
  if (!enabled() || !AWAY_CHOICES.includes(minutes) || minutes <= 0) return;
  idleObserver = { seconds: minutes * 60, observe(_subject, topic) { if (topic === "idle") LimaAppLock.lockAll(); } };
  service.addIdleObserver(idleObserver, idleObserver.seconds);
}

export const LimaAppLock = {
  get locked() { return locked; },

  /** Before any window shows: lock if a PIN is set. */
  start() {
    if (started) return;
    started = true;
    locked = enabled();
    Services.obs.addObserver(win => { if (locked) cover(win); }, "browser-window-before-show");
    Services.obs.addObserver(() => {
      if (enabled() && Services.prefs.getBoolPref(LOCK_PREFS.onSleep, false)) this.lockAll();
    }, "sleep_notification");
    Services.prefs.addObserver(LOCK_PREFS.awayMinutes, watchIdle);
    Services.prefs.addObserver(LOCK_PREFS.enabled, watchIdle);
    watchIdle();
    // A runtime that restarted while you were using Lima starts locked;
    // you already unlocked, so connected apps carry on.
    lazy.LimaBridge.onEvent(message => {
      if (message.event === "host.connected" && !locked && enabled() && resumeToken) {
        lazy.LimaBridge.request("security.lock.release", { resume: resumeToken }).catch(() => {});
      }
    });
  },

  /** Once the runtime is up: it's the authority on whether a PIN is set. */
  async sync() {
    const status = await lazy.LimaBridge.request("security.lock.status");
    learn(status);
    for (const win of windows()) win.document.getElementById("lima-lock")?.limaSync?.();
    if (!!status?.enabled !== enabled()) Services.prefs.setBoolPref(LOCK_PREFS.enabled, !!status?.enabled);
    if (status?.enabled && !locked) this.lockAll();
    else if (!status?.enabled && locked) this.unlockAll();
    return status;
  },

  lockAll() {
    if (!enabled()) return;
    locked = true;
    for (const win of windows()) cover(win);
    lazy.LimaBridge.request("security.lock.lock").catch(() => {});
  },

  unlockAll() {
    locked = false;
    for (const win of windows()) win.document.getElementById("lima-lock")?.limaRelease?.();
    const front = Services.wm.getMostRecentWindow("navigator:browser");
    // Censor Mode still on underneath: its PIN is next, ready to type.
    const censor = front?.document.getElementById("lima-censor-shield");
    if (censor) censor.limaFocus?.();
    else front?.gBrowser?.selectedBrowser?.focus();
  },

  /** Settings → Privacy & Security. */
  async manage(win, action, payload = {}) {
    const prefs = () => ({ awayMinutes: Services.prefs.getIntPref(LOCK_PREFS.awayMinutes, 0),
      onSleep: Services.prefs.getBoolPref(LOCK_PREFS.onSleep, false) });
    const withPrefs = async status => {
      status ??= await lazy.LimaBridge.request("security.lock.status");
      learn(status);
      Services.prefs.setBoolPref(LOCK_PREFS.enabled, !!status?.enabled);
      return { ...status, ...prefs() };
    };
    switch (action) {
      case "status":
        return withPrefs();
      case "setPIN":
        return withPrefs(await lazy.LimaBridge.request("security.lock.setPIN",
          { pin: String(payload.pin ?? ""), current: payload.current == null ? undefined : String(payload.current) }));
      // A PIN already set for Censor Mode: ask for it when Lima opens too.
      case "requireOnOpen":
        return withPrefs(await lazy.LimaBridge.request("security.lock.requireOnOpen", { pin: String(payload.pin ?? ""), on: true }));
      // Changing the PIN: the current one first. Wrong tries count.
      case "check": {
        const result = await lazy.LimaBridge.request("security.lock.check", { pin: String(payload.pin ?? "") });
        return { ok: !!result?.ok, wait: result?.wait ?? 0, message: result?.ok ? "" : lockMessage(result) };
      }
      case "disable":
        return withPrefs(await lazy.LimaBridge.request("security.lock.disable", { pin: String(payload.pin ?? "") }));
      case "disableWithMac": {
        const answer = await lazy.LimaUnlockCard.confirm(win, { purpose: "settings", detail: "Touch ID to turn off Lima's PIN." });
        if (answer.result !== "authenticated") throw new Error("Lima didn't confirm it's you.");
        return withPrefs(await lazy.LimaBridge.request("security.lock.disable", lazy.LimaUnlockCard.ownerProof(answer)));
      }
      case "prefs": {
        if (AWAY_CHOICES.includes(payload.awayMinutes)) Services.prefs.setIntPref(LOCK_PREFS.awayMinutes, payload.awayMinutes);
        if (typeof payload.onSleep === "boolean") Services.prefs.setBoolPref(LOCK_PREFS.onSleep, payload.onSleep);
        return withPrefs();
      }
      case "lockNow":
        this.lockAll();
        return null;
    }
    throw new Error("Unknown lock setting.");
  },
};
