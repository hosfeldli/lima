/* Censor Mode: pages, Lima's own pages, the sidebar and the toolbar blur,
 * websites are locked, and a PIN in the middle of the window is the only
 * thing that takes focus, until you unlock. Nothing is sent; it's for
 * showing your screen, or stepping away, without showing what's on it.
 *
 *   ⌘K "Censor Mode", ⌃⌘H, the sidebar's ⋯ menu and Settings → Privacy &
 *   Security turn it on; ⌃⌘H again, or simply typing the PIN, turns it off.
 *
 * While it's on, a shield covers each window: no click, key, scroll or swipe
 * reaches a page, the sidebar or the toolbar (sideways swipes can't go back
 * or forward a page), menus wait, and Tab goes round the PIN card and never
 * leaves it. Quit, Hide, Minimize and ⌃⌘H still work. Pages keep running
 * underneath: a call stays connected, media keeps playing.
 *
 * Turning it on never asks. Turning it off asks to unlock with the same
 * check as App Lock: the PIN (wrong PINs wait, counted by the runtime),
 * Touch ID or the Mac's password. Lima remembers only the name of the method
 * used last and offers it first. Connected apps (MCP) have no way to turn it
 * off.
 *
 * The runtime keeps whether it's on (`security.censor.*`, in the encrypted
 * store) and turns it off only after the right PIN or macOS's check. The
 * `lima.censor.on` pref is a locked mirror, so pages blur from the first
 * paint: changed in about:config it snaps back, and edited in prefs.js while
 * Lima is closed it's corrected from the runtime as Lima opens. */
import { censorKeyAllowed, cycleFocus, firstCheck, SWIPE_EVENTS } from "resource://lima/ui/censor.sys.mjs";
import { lengthFromStatus, newPINSteps, pinDots, unlockOption } from "resource://lima/ui/pin-entry.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  lockMessage: "resource://lima/LimaAppLock.sys.mjs",
  offerNewPIN: "resource://lima/LimaAppLock.sys.mjs",
});

export const CENSOR_PREFS = {
  on: "lima.censor.on",
  /** "touchid", "password" or "pin": how you last turned it off. Never the PIN. */
  method: "lima.censor.unlockMethod",
  /** The first time it's turned on without a PIN, Lima offers to set one. */
  offered: "lima.censor.setupOffered",
};

const HTML = "http://www.w3.org/1999/xhtml";
const SHARED_KEY = "lima.censor";
const SHIELD = "lima-censor-shield";

let on = Services.prefs.getBoolPref(CENSOR_PREFS.on, false);
// Pages read this as they load, so a relaunched Lima's first pages blur too.
try { Services.ppmm.sharedData.set(SHARED_KEY, on); Services.ppmm.sharedData.flush(); } catch {}

/** Writes the mirror pref and locks it, so about:config can't change it. */
let writing = false;
function writePref(value) {
  writing = true;
  try {
    // (Unlocking a pref that doesn't exist yet throws.)
    try { Services.prefs.unlockPref(CENSOR_PREFS.on); } catch {}
    Services.prefs.getDefaultBranch("").setBoolPref(CENSOR_PREFS.on, value);
    Services.prefs.setBoolPref(CENSOR_PREFS.on, value);
    Services.prefs.lockPref(CENSOR_PREFS.on);
  } catch (error) {
    Cu.reportError(error);
  } finally {
    writing = false;
  }
}
writePref(on);
// Anyone else changing it: put it back, then ask the runtime.
Services.prefs.addObserver(CENSOR_PREFS.on, () => {
  if (writing) return;
  let value = on;
  try { value = Services.prefs.getBoolPref(CENSOR_PREFS.on, on); } catch {}
  if (value === on) return;
  writePref(on);
  LimaCensor.reconcile().catch(() => {});
});

/** Tells the runtime (the record that counts). Off goes through unlock. */
function save(params) {
  return lazy.LimaBridge.request("security.censor.set", params);
}
const listeners = new Set();
/** Everyone waiting for it to turn off (set(false) resolves once you unlock). */
let waiters = [];
/** The last `security.lock.status`: whether a PIN is set, Touch ID, a wait. */
let status = null;
/** The first-time choice (set a PIN, Touch ID or neither) is showing. */
let offering = false;
let listening = false;

function windows() {
  return [...Services.wm.getEnumerator("navigator:browser")].filter(win => !win.closed && win.gBrowser);
}

/** Tells every page in `win`, frames included. */
function tellPages(win) {
  for (const browser of win.gBrowser.browsers ?? []) {
    let contexts = [];
    try { contexts = browser.browsingContext?.getAllBrowsingContextsInSubtree() ?? []; } catch {}
    for (const context of contexts) {
      try { context.currentWindowGlobal?.getActor("LimaCensor").sendAsyncMessage("set", { on }); } catch {}
    }
  }
}

function node(doc, tag, props = {}, ...children) {
  const element = doc.createElementNS(HTML, tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") element.textContent = value;
    else if (key === "class") element.className = value;
    else if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
    else element.setAttribute(key, value === true ? "" : value);
  }
  element.append(...children.flat().filter(Boolean));
  return element;
}

/** macOS's own prompt: Touch ID, or the Mac's password. */
async function confirmMacUser(win) {
  const reauth = Cc["@mozilla.org/security/osreauthenticator;1"]?.getService(Ci.nsIOSReauthenticator);
  if (!reauth) throw new Error("This Mac can't confirm it's you.");
  const result = await reauth.asyncReauthenticateUser("turn off Censor Mode", "Lima", win);
  return Array.isArray(result) ? !!result[0] : !!result;
}

const pinSet = () => !!status?.pinSet || !!status?.enabled;
const biometrics = () => !!status?.biometrics;
const remember = method => Services.prefs.setStringPref(CENSOR_PREFS.method, method);

/** Asks the runtime what's set up, and repaints every card. */
async function refreshStatus() {
  try { status = await lazy.LimaBridge.request("security.lock.status") ?? status; } catch {}
  for (const win of windows()) win.document.getElementById(SHIELD)?.limaSync?.();
  return status;
}

/** The shield over a window and the card in its middle: the PIN (or the
 * first-time choice, or setting a PIN). */
function buildShield(win) {
  const doc = win.document;
  const root = doc.documentElement;
  const title = node(doc, "h1", { id: "lima-censor-title", text: "Censor Mode is on" });
  const detail = node(doc, "p", { class: "lima-censor-detail" });
  const body = node(doc, "div", { class: "lima-censor-body" });
  const card = node(doc, "div", { class: "lima-censor-card" },
    node(doc, "span", { class: "lima-censor-glyph", "aria-hidden": "true" }), title, detail, body);
  const shield = node(doc, "div", { id: SHIELD, role: "dialog", "aria-modal": "true", "aria-labelledby": "lima-censor-title" }, card);

  /** "unlock" (the PIN, or macOS's prompt), "setup" (the first-time choice)
   * or "newpin" (enter a PIN twice). */
  let view = "unlock";
  let dots = null;
  let message = null;
  let timer = 0;
  let asking = false;
  let option = null;

  const focusables = () => [...card.querySelectorAll("input, button")]
    .filter(item => !item.disabled && !item.closest("[hidden]") && item.getClientRects().length);
  /** The PIN, or else the card's first button. */
  const focusCard = () => {
    if (root.hasAttribute("lima-locked")) return;
    if (dots && !dots.disabled && dots.element.isConnected && !dots.element.closest("[hidden]")) dots.focus();
    else focusables()[0]?.focus();
  };

  const waitFor = seconds => {
    win.clearInterval(timer);
    let left = Math.ceil(seconds);
    const tick = () => {
      if (!dots) return win.clearInterval(timer);
      if (left <= 0) {
        win.clearInterval(timer);
        dots.disabled = false;
        message.textContent = "";
        dots.focus();
        return;
      }
      dots.disabled = true;
      message.textContent = lazy.lockMessage({ wait: left });
      left--;
    };
    tick();
    timer = win.setInterval(tick, 1000);
  };

  /** macOS's Touch ID or password prompt. Cancelled: the PIN, ready to type. */
  async function askMac() {
    if (asking) return;
    // Never over another app: wait until you come back to this window.
    if (Services.focus.activeWindow !== win) {
      win.addEventListener("activate", () => { if (shield.isConnected) askMac(); }, { once: true });
      return;
    }
    asking = true;
    option?.paint({ biometrics: biometrics(), asking: true });
    let ok = false;
    try {
      ok = await confirmMacUser(win);
      if (ok) {
        remember(biometrics() ? "touchid" : "password");
        // The runtime's record turns off too; your Mac's password also
        // clears wrong-PIN waits, as on the lock screen.
        await save({ on: false, deviceOwner: true }).catch(error => Cu.reportError(error));
        apply(false);
      }
    } catch (error) {
      if (message) message.textContent = error?.message ?? "macOS couldn't confirm it's you.";
    } finally {
      asking = false;
      option?.paint({ biometrics: biometrics() });
      if (!ok && shield.isConnected) focusCard();
    }
  }

  async function submit(pin) {
    message.textContent = "";
    try {
      // The runtime checks the PIN and turns its record off in one step.
      const result = await save({ on: false, pin });
      if (result?.ok) {
        remember("pin");
        // Once in a hundred: a celebration over the dots, on its own layer.
        dots.celebrate();
        apply(false);
        if (result.pinNeedsUpdate) lazy.offerNewPIN(win);
        return;
      }
      await dots.wrong();
      if (result?.wait > 0) waitFor(result.wait);
      else message.textContent = lazy.lockMessage(result);
    } catch (error) {
      dots.clear();
      const match = /Try again in (\d+) (second|minute)/.exec(error?.message ?? "");
      if (match) waitFor(Number(match[1]) * (match[2] === "minute" ? 60 : 1));
      else message.textContent = "Lima can't check your PIN right now. Use your Mac's password instead.";
    } finally {
      if (shield.isConnected && dots && !dots.disabled) dots.focus();
    }
  }

  function paintUnlock() {
    view = "unlock";
    win.clearInterval(timer);
    card.className = "lima-censor-card lima-censor-unlock";
    title.textContent = "Censor Mode is on";
    message = node(doc, "p", { class: "lima-censor-message", role: "status", "aria-live": "polite" });
    if (pinSet() || !status) {
      const length = lengthFromStatus(status ?? { pinSet: true, pinLength: 4 });
      detail.textContent = "Enter your PIN to show the screen.";
      dots = pinDots(doc, { length, onComplete: pin => submit(pin), onRefused: text => { message.textContent = text; } });
      dots.input.classList.add("lima-censor-pin");
      const hint = node(doc, "p", { class: "lima-censor-hint", hidden: length != null, text: "Press Return when you're done." });
      option = unlockOption(doc, { biometrics: biometrics(), onClick: askMac });
      body.replaceChildren(node(doc, "div", { class: "lima-censor-entry" }, dots.element, hint), message, option.divider, option.button);
      if (status?.wait > 0) waitFor(status.wait);
    } else {
      // No PIN: macOS's prompt is the only way, and a PIN is a click away.
      dots = null;
      detail.textContent = biometrics() ? "Unlock with Touch ID to show the screen." : "Unlock with your Mac's password to show the screen.";
      option = unlockOption(doc, { biometrics: biometrics(), onClick: askMac });
      option.button.classList.add("primary");
      body.replaceChildren(
        option.button,
        message,
        node(doc, "button", { type: "button", class: "lima-censor-other", onclick: paintNewPIN }, "Set a PIN…"));
    }
    focusCard();
  }

  /** The first time it's on with no PIN: set one, use Touch ID, or neither
   * (the Mac's password then). It's on either way. */
  function paintSetup() {
    view = "setup";
    dots = null;
    card.className = "lima-censor-card lima-censor-setup";
    title.textContent = "Censor Mode is on";
    detail.textContent = biometrics() ? "To turn it off, you'll unlock it. Choose how." : "To turn it off, you'll unlock it with a PIN or your Mac's password.";
    const done = method => {
      offering = false;
      if (method) remember(method);
      for (const other of windows()) other.document.getElementById(SHIELD)?.limaSync?.();
    };
    body.replaceChildren(node(doc, "div", { class: "lima-action-buttons" },
      node(doc, "button", { type: "button", class: "primary", onclick: paintNewPIN }, "Set a PIN…"),
      biometrics() ? node(doc, "button", { type: "button", onclick: () => done("touchid") }, "Use Touch ID") : null,
      node(doc, "button", { type: "button", onclick: () => done() }, "Not Now")));
    focusCard();
  }

  /** Four dots, twice: "Enter a 4-digit PIN", then "Enter it again". */
  function paintNewPIN() {
    view = "newpin";
    card.className = "lima-censor-card lima-censor-setup lima-censor-newpin";
    title.textContent = "Set a PIN for Censor Mode";
    detail.textContent = "Lima still opens without it.";
    const steps = newPINSteps();
    const prompt = node(doc, "p", { class: "lima-pin-prompt lima-censor-prompt", text: steps.prompt });
    message = node(doc, "p", { class: "lima-censor-message", role: "status", "aria-live": "polite" });
    dots = pinDots(doc, { label: "New PIN", onRefused: text => { message.textContent = text; }, onComplete: async pin => {
      const next = steps.enter(pin);
      if (next.step === "again") {
        dots.clear();
        message.textContent = "";
        prompt.textContent = steps.prompt;
        return;
      }
      if (next.step === "first") {
        await dots.wrong();
        prompt.textContent = steps.prompt;
        message.textContent = next.error;
        return;
      }
      try {
        await lazy.LimaBridge.request("security.lock.setPIN", { pin: next.pin, lockOnOpen: false });
        remember("pin");
        offering = false;
        view = "unlock";
        await refreshStatus();
      } catch (error) {
        await dots.wrong();
        steps.reset();
        prompt.textContent = steps.prompt;
        message.textContent = String(error?.message ?? error).replace(/^(Error: )+/, "");
      }
    } });
    dots.input.classList.add("lima-censor-pin");
    body.replaceChildren(prompt, node(doc, "div", { class: "lima-censor-entry" }, dots.element), message,
      node(doc, "div", { class: "lima-action-buttons" },
        node(doc, "button", { type: "button", onclick: () => (offering ? paintSetup() : paintUnlock()) }, "Back")));
    focusCard();
  }

  /** Repaints from the latest status (not while you're setting a PIN). */
  shield.limaSync = () => {
    if (view === "newpin") return;
    if (offering && !pinSet()) paintSetup();
    else paintUnlock();
  };
  /** ⌃⌘H, the ⌘K command, Settings: unlock now. The method used last comes
   * first; macOS's prompt only when you asked, never on its own. */
  shield.limaAsk = () => {
    if (view !== "unlock") paintUnlock();
    const first = firstCheck({ pinSet: pinSet(), biometrics: biometrics(), method: Services.prefs.getStringPref(CENSOR_PREFS.method, "") });
    if (first === "mac" && status) askMac();
    else focusCard();
  };
  shield.limaFocus = focusCard;
  /** A digit, Delete or Return pressed outside the PIN field (after a
   * click on the card or the page): it goes to the field. */
  shield.limaType = event => !!dots && dots.element.isConnected && !dots.element.closest("[hidden]") && dots.type(event);
  // A click anywhere but a control keeps the PIN field focused.
  shield.addEventListener("mousedown", event => {
    if (event.target.closest?.("button, input") || root.hasAttribute("lima-locked")) return;
    event.preventDefault();
    focusCard();
  });
  /** Tab and ⇧Tab go round the card. */
  shield.limaCycle = backwards => {
    const items = focusables();
    const next = cycleFocus(items.length, items.indexOf(doc.activeElement), backwards);
    items[next]?.focus();
  };
  shield.limaStop = () => win.clearInterval(timer);
  shield.limaSync();
  return shield;
}

/** While it's on, nothing behind the card takes keys, focus, clicks,
 * scrolling or swipes. App Lock's screen, when it's up, wins. */
function guard(win) {
  const doc = win.document;
  const root = doc.documentElement;
  const shield = () => doc.getElementById(SHIELD);
  const locked = () => root.hasAttribute("lima-locked");
  const onKey = event => {
    const host = shield();
    if (!host || locked()) return;
    const inside = host.contains(event.target);
    if (inside && event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === "keydown") host.limaCycle(event.shiftKey);
      return;
    }
    if (!inside && host.limaType?.(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (censorKeyAllowed(event, inside)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onFocus = event => {
    const host = shield();
    if (!host || locked() || host.contains(event.target)) return;
    win.setTimeout(() => { if (shield() && !locked() && !host.contains(doc.activeElement)) host.limaFocus(); }, 0);
  };
  // A page, the sidebar or the toolbar never scrolls, and a swipe never
  // goes back or forward: the card is the only thing that moves.
  const onWheel = event => {
    if (!shield()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  // Stopping MozSwipeGestureMayStart (never preventing it) is what keeps
  // Firefox's history swipe from starting.
  const onSwipe = event => { if (shield()) event.stopImmediatePropagation(); };
  const onMenu = event => {
    if (!shield() || locked()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of ["keydown", "keypress", "keyup"]) win.addEventListener(type, onKey, true);
  win.addEventListener("focusin", onFocus, true);
  win.addEventListener("wheel", onWheel, { capture: true, passive: false });
  win.addEventListener("contextmenu", onMenu, true);
  for (const type of SWIPE_EVENTS) win.addEventListener(type, onSwipe, true);
  const menus = [...(doc.getElementById("main-menubar")?.children ?? [])].filter(menu => !menu.hasAttribute("disabled"));
  for (const menu of menus) menu.setAttribute("disabled", "true");
  return () => {
    for (const type of ["keydown", "keypress", "keyup"]) win.removeEventListener(type, onKey, true);
    win.removeEventListener("focusin", onFocus, true);
    win.removeEventListener("wheel", onWheel, { capture: true });
    win.removeEventListener("contextmenu", onMenu, true);
    for (const type of SWIPE_EVENTS) win.removeEventListener(type, onSwipe, true);
    // Unless App Lock disabled them since (it re-enables its own).
    if (!root.hasAttribute("lima-locked")) for (const menu of menus) menu.removeAttribute("disabled");
  };
}

function applyChrome(win) {
  const doc = win.document;
  const root = doc.documentElement;
  if (on) {
    root.setAttribute("lima-censor", "true");
    if (!doc.getElementById(SHIELD) && doc.body) {
      for (const popup of doc.querySelectorAll("panel[panelopen], menupopup[open]")) {
        try { popup.hidePopup(); } catch {}
      }
      win.limaCensorUnguard = guard(win);
      doc.body.append(buildShield(win));
      // Lima Search and the like close; the card takes focus.
      win.setTimeout(() => doc.getElementById(SHIELD)?.limaFocus(), 0);
    }
    // The window's own title (Mission Control, the Window menu).
    win.limaCensorTitle ??= doc.title;
    doc.title = "Lima";
  } else {
    root.removeAttribute("lima-censor");
    const shield = doc.getElementById(SHIELD);
    shield?.limaStop?.();
    shield?.remove();
    win.limaCensorUnguard?.();
    win.limaCensorUnguard = null;
    if (win.limaCensorTitle !== undefined) {
      try { win.gBrowser.updateTitlebar(); } catch { doc.title = win.limaCensorTitle; }
      win.limaCensorTitle = undefined;
    }
    // Back to where you were.
    if (Services.focus.activeWindow === win && !root.hasAttribute("lima-locked")) {
      try { win.gBrowser.selectedBrowser.focus(); } catch {}
    }
  }
}

function hookWindow(win) {
  if (win.limaCensorHooked) return;
  win.limaCensorHooked = true;
  // Tab tooltips would show the real title.
  win.document.getElementById("tabbrowser-tab-tooltip")?.addEventListener("popupshowing", event => {
    if (on) event.preventDefault();
  }, true);
  // Firefox rewrites the window title as you switch tabs.
  const gBrowser = win.gBrowser;
  const original = gBrowser.updateTitlebar;
  if (typeof original === "function") {
    gBrowser.updateTitlebar = function (...args) {
      const result = original.apply(this, args);
      if (on) win.document.title = "Lima";
      return result;
    };
  }
}

function apply(value) {
  on = value;
  writePref(on);
  Services.ppmm.sharedData.set(SHARED_KEY, on);
  Services.ppmm.sharedData.flush();
  if (!on) offering = false;
  for (const win of windows()) {
    try { hookWindow(win); applyChrome(win); } catch (error) { Cu.reportError(error); }
    tellPages(win);
  }
  if (!on) {
    const waiting = waiters;
    waiters = [];
    for (const resolve of waiting) resolve(false);
  }
  for (const listener of listeners) {
    try { listener(on); } catch (error) { Cu.reportError(error); }
  }
  return on;
}

export const LimaCensor = {
  get on() { return on; },

  /** Calls `listener(on)` on every change; returns an unsubscribe. */
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  /** Turns Censor Mode on at once, or brings up the unlock (the PIN in the
   * middle of `win`, or macOS's prompt when you used it last) and resolves
   * once you've unlocked. Resolves to whether it's on afterwards. */
  async set(value, { win = null } = {}) {
    value = !!value;
    if (value === on) return on;
    const front = win && !win.closed && win.gBrowser ? win : Services.wm.getMostRecentWindow("navigator:browser");
    if (value) {
      apply(true);
      await save({ on: true }).catch(error => Cu.reportError(error));
      const known = await refreshStatus();
      // Asked once, and only once the runtime can say whether a PIN is set.
      if (known && !Services.prefs.getBoolPref(CENSOR_PREFS.offered, false)) {
        Services.prefs.setBoolPref(CENSOR_PREFS.offered, true);
        if (!known.pinSet && !known.enabled) {
          offering = true;
          for (const other of windows()) other.document.getElementById(SHIELD)?.limaSync?.();
        }
      }
      return on;
    }
    const off = new Promise(resolve => waiters.push(resolve));
    await refreshStatus();
    if (!on) return on;
    const shield = front?.document.getElementById(SHIELD);
    if (shield) shield.limaAsk();
    await off;
    return on;
  },

  toggle(options = {}) { return this.set(!on, options); },

  /** Lima's own packaged tests only: no check. Nothing a page, Lima's
   * pages or a connected app can reach calls it. */
  async setUnchecked(value) {
    await save(value ? { on: true } : { on: false, deviceOwner: true }).catch(() => {});
    return apply(!!value);
  },

  /** As Lima opens, when the runtime reconnects and whenever the pref is
   * changed behind Lima's back: the runtime's record wins. A record from
   * before there was one takes the pref's word, once. */
  async reconcile() {
    const saved = await lazy.LimaBridge.request("security.censor.status");
    if (!saved) return on;
    if (!saved.known) {
      await save({ on });
      return on;
    }
    if (!!saved.on !== on) {
      apply(!!saved.on);
      if (on) refreshStatus();
    }
    return on;
  },

  /** A new window joins in while Censor Mode is on. */
  install(win) {
    if (!listening) {
      listening = true;
      // A runtime that restarted: check again.
      lazy.LimaBridge.onEvent(message => {
        if (message.event === "host.connected") LimaCensor.reconcile().catch(() => {});
      });
    }
    hookWindow(win);
    if (on) {
      applyChrome(win);
      tellPages(win);
      if (!status) refreshStatus();
    }
  },
};
