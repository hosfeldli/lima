/* "Require a PIN to open Lima" (Settings → Privacy & Security, off by
 * default). While Lima is locked every window shows the lock screen and
 * nothing behind it: pages, the sidebar and the menus are hidden and don't
 * take clicks or keys, so Mission Control's previews show only the lock.
 *
 * The runtime keeps the PIN's salted hash, counts wrong tries and makes
 * you wait after too many (LimaRuntime/AppLock.swift), and refuses apps
 * connected over MCP while Lima is locked. Touch ID or your Mac's password
 * (macOS's own prompt) always unlocks Lima, so a forgotten PIN never locks
 * you out.
 *
 * Lima locks when it opens, and optionally after some minutes away from
 * the Mac and when the Mac sleeps. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaAppearance: "resource://lima/LimaAppearance.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
export const LOCK_PREFS = {
  enabled: "lima.lock.enabled",
  awayMinutes: "lima.lock.awayMinutes",
  onSleep: "lima.lock.onSleep",
};
export const AWAY_CHOICES = [0, 1, 5, 15, 60];

let locked = false;
let started = false;
let idleObserver = null;
let biometrics = false;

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

/** macOS's own prompt: Touch ID, or the Mac's password. */
async function confirmMacUser(win, reason) {
  const reauth = Cc["@mozilla.org/security/osreauthenticator;1"]?.getService(Ci.nsIOSReauthenticator);
  if (!reauth) throw new Error("This Mac can't confirm it's you.");
  const result = await reauth.asyncReauthenticateUser(reason, "Lima", win);
  return Array.isArray(result) ? !!result[0] : !!result;
}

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

  const input = el(doc, "input", { type: "password", inputmode: "numeric", autocomplete: "off", maxlength: "12",
    "aria-label": "PIN", placeholder: "PIN", class: "lima-lock-pin", spellcheck: "false" });
  const unlock = el(doc, "button", { type: "button", class: "lima-lock-unlock" }, "Unlock");
  const message = el(doc, "p", { class: "lima-lock-message", role: "status", "aria-live": "polite" });
  const mac = el(doc, "button", { type: "button", class: "lima-lock-mac" }, biometrics ? "Use Touch ID or Password" : "Use Mac Password");
  const overlay = el(doc, "div", { id: "lima-lock", role: "dialog", "aria-modal": "true", "aria-labelledby": "lima-lock-title" },
    el(doc, "div", { class: "lima-lock-card" },
      el(doc, "img", { class: "lima-lock-mark", src: "resource://lima-ui/marks/lima-mark.svg", alt: "" }),
      el(doc, "h1", { id: "lima-lock-title", text: "Lima is locked" }),
      el(doc, "p", { class: "lima-lock-detail", text: "Enter your PIN to continue." }),
      el(doc, "div", { class: "lima-lock-row" }, input, unlock),
      message, mac));

  let timer = 0;
  const waitFor = seconds => {
    win.clearInterval(timer);
    let left = Math.ceil(seconds);
    const tick = () => {
      if (left <= 0) {
        win.clearInterval(timer);
        input.disabled = unlock.disabled = false;
        message.textContent = "";
        input.focus();
        return;
      }
      input.disabled = unlock.disabled = true;
      message.textContent = lockMessage({ wait: left });
      left--;
    };
    tick();
    timer = win.setInterval(tick, 1000);
  };
  const tryPIN = async () => {
    const pin = input.value;
    if (!pin) { input.focus(); return; }
    unlock.disabled = true;
    try {
      const result = await lazy.LimaBridge.request("security.lock.verify", { pin });
      input.value = "";
      if (result?.ok) { LimaAppLock.unlockAll(); return; }
      if (result?.wait > 0) waitFor(result.wait);
      else message.textContent = lockMessage(result);
      overlay.querySelector(".lima-lock-card").animate?.([{ transform: "translateX(0)" }, { transform: "translateX(-6px)" },
        { transform: "translateX(6px)" }, { transform: "translateX(0)" }], { duration: 220, easing: "ease-out" });
    } catch (error) {
      input.value = "";
      const wait = /Try again in (\d+) (second|minute)/.exec(error.message ?? "");
      if (wait) waitFor(Number(wait[1]) * (wait[2] === "minute" ? 60 : 1));
      else message.textContent = lazy.LimaBridge.status === "failed"
        ? "Lima can't check your PIN right now. Use your Mac's password, or quit and reopen Lima."
        : error.message ?? "Lima couldn't check that PIN.";
    } finally {
      if (!input.disabled) { unlock.disabled = false; input.focus(); }
    }
  };
  unlock.addEventListener("click", tryPIN);
  input.addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); tryPIN(); }
  });
  // Digits only.
  input.addEventListener("input", () => { input.value = input.value.replace(/\D/g, "").slice(0, 12); });
  mac.addEventListener("click", async () => {
    try {
      if (!(await confirmMacUser(win, "unlock Lima"))) return;
      await lazy.LimaBridge.request("security.lock.release").catch(() => {});
      LimaAppLock.unlockAll();
    } catch (error) {
      message.textContent = error.message ?? "macOS couldn't confirm it's you.";
    }
  });

  // Nothing behind the lock takes keys, focus or menu commands.
  const guardKeys = event => {
    if (!root.hasAttribute("lima-locked")) return;
    const inside = overlay.contains(event.target);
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
  input.focus();
  // A wait still running from before (Lima restarted mid-lockout).
  lazy.LimaBridge.request("security.lock.status").then(status => {
    if (status?.wait > 0 && overlay.isConnected) waitFor(status.wait);
  }).catch(() => {});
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
      if (message.event === "host.connected" && !locked && enabled()) {
        lazy.LimaBridge.request("security.lock.release").catch(() => {});
      }
    });
  },

  /** Once the runtime is up: it's the authority on whether a PIN is set. */
  async sync() {
    const status = await lazy.LimaBridge.request("security.lock.status");
    biometrics = !!status?.biometrics;
    for (const win of windows()) {
      const mac = win.document.querySelector("#lima-lock .lima-lock-mac");
      if (mac) mac.textContent = biometrics ? "Use Touch ID or Password" : "Use Mac Password";
    }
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
    front?.gBrowser?.selectedBrowser?.focus();
  },

  /** Settings → Privacy & Security. */
  async manage(win, action, payload = {}) {
    const prefs = () => ({ awayMinutes: Services.prefs.getIntPref(LOCK_PREFS.awayMinutes, 0),
      onSleep: Services.prefs.getBoolPref(LOCK_PREFS.onSleep, false) });
    const withPrefs = async status => {
      status ??= await lazy.LimaBridge.request("security.lock.status");
      biometrics = !!status?.biometrics;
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
      case "disable":
        return withPrefs(await lazy.LimaBridge.request("security.lock.disable", { pin: String(payload.pin ?? "") }));
      case "disableWithMac": {
        if (!(await confirmMacUser(win, "turn off Lima's PIN"))) throw new Error("macOS didn't confirm it's you.");
        return withPrefs(await lazy.LimaBridge.request("security.lock.disable", { deviceOwner: true }));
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
