/* Censor Mode: every character on screen becomes a random one of about the
 * same width, in pages (LimaCensorChild), Lima's own pages, and the
 * sidebar's tab and folder names, until you turn it off. Nothing is sent;
 * it's for showing your screen without showing what's on it.
 *
 *   ⌘K "Censor Mode", ⌃⌘H, the sidebar's ⋯ menu and Settings → Privacy &
 *   Security turn it on and off.
 *
 * Turning it on never asks. Turning it off, every way, asks to unlock with
 * the same check as App Lock: the PIN (wrong PINs wait, counted by the
 * runtime), Touch ID or the Mac's password. Lima remembers only the name of
 * the method used last and offers it first. Connected apps (MCP) have no
 * way to turn it off.
 *
 * Only what's drawn changes: tab titles keep their real text (Lima shows a
 * scrambled copy over it), form values and the clipboard are untouched. It
 * is saved (`lima.censor.on`), so a relaunched Lima opens censored. */
import { firstCheck, scrambleText } from "resource://lima/ui/censor.sys.mjs";
import { lengthFromStatus, newPINSteps, pinDots } from "resource://lima/ui/pin-entry.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  lockMessage: "resource://lima/LimaAppLock.sys.mjs",
  offerNewPIN: "resource://lima/LimaAppLock.sys.mjs",
  openSheet: "resource://lima/LimaToast.sys.mjs",
});

export const CENSOR_PREFS = {
  on: "lima.censor.on",
  /** "touchid", "password" or "pin": how you last turned it off. Never the PIN. */
  method: "lima.censor.unlockMethod",
  /** The first time it's turned on without a PIN, Lima offers to set one. */
  offered: "lima.censor.setupOffered",
};

const HTML = "http://www.w3.org/1999/xhtml";
/** Sidebar names Censor Mode covers: tabs, folders, and the space name. */
const LABELS = ".tab-label, .tab-group-label, .zen-current-workspace-indicator-name";
const SHARED_KEY = "lima.censor";

let on = Services.prefs.getBoolPref(CENSOR_PREFS.on, false);
// Pages read this as they load, so a relaunched Lima's first pages censor too.
try { Services.ppmm.sharedData.set(SHARED_KEY, on); Services.ppmm.sharedData.flush(); } catch {}
const listeners = new Set();
let unlocking = null;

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

/** Puts a scrambled copy over each sidebar name (CSS shows it in place of
 * the real text, which Zen and Firefox keep using). */
function paintLabels(win) {
  for (const label of win.document.querySelectorAll(LABELS)) {
    const text = label.textContent ?? "";
    if (label.limaCensorSource === text && label.hasAttribute("lima-censor-text")) continue;
    label.limaCensorSource = text;
    label.setAttribute("lima-censor-text", scrambleText(text));
  }
}

function clearLabels(win) {
  for (const label of win.document.querySelectorAll("[lima-censor-text]")) {
    label.removeAttribute("lima-censor-text");
    delete label.limaCensorSource;
  }
}

function indicator(win) {
  const doc = win.document;
  let node = doc.getElementById("lima-censor-indicator");
  if (node) return node;
  node = doc.createElementNS(HTML, "button");
  node.id = "lima-censor-indicator";
  node.setAttribute("type", "button");
  node.setAttribute("title", "Censor Mode is on. Click or press ⌃⌘H to unlock and show text again.");
  const glyph = doc.createElementNS(HTML, "span");
  glyph.className = "lima-glyph";
  glyph.style.maskImage = 'url("resource://lima-ui/icons/eye-off.svg")';
  const label = doc.createElementNS(HTML, "span");
  label.textContent = "Censor Mode";
  node.append(glyph, label);
  node.addEventListener("click", () => LimaCensor.set(false, { win }));
  const dock = doc.getElementById("lima-dock-main");
  if (dock) dock.prepend(node);
  else (doc.getElementById("browser") ?? doc.documentElement).append(node);
  return node;
}

function applyChrome(win) {
  const doc = win.document;
  const root = doc.documentElement;
  if (on) {
    root.setAttribute("lima-censor", "true");
    paintLabels(win);
    indicator(win).hidden = false;
    if (!win.limaCensorObserver) {
      let queued = false;
      win.limaCensorObserver = new win.MutationObserver(() => {
        if (queued) return;
        queued = true;
        win.requestAnimationFrame(() => { queued = false; if (on) paintLabels(win); });
      });
      const toolbox = doc.getElementById("navigator-toolbox") ?? root;
      win.limaCensorObserver.observe(toolbox, { childList: true, characterData: true, subtree: true });
    }
    // The window's own title (Mission Control, the Window menu).
    win.limaCensorTitle ??= doc.title;
    doc.title = "Lima";
  } else {
    root.removeAttribute("lima-censor");
    win.limaCensorObserver?.disconnect();
    win.limaCensorObserver = null;
    clearLabels(win);
    doc.getElementById("lima-censor-indicator")?.remove();
    if (win.limaCensorTitle !== undefined) {
      try { win.gBrowser.updateTitlebar(); } catch { doc.title = win.limaCensorTitle; }
      win.limaCensorTitle = undefined;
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

/** macOS's own prompt: Touch ID, or the Mac's password. */
async function confirmMacUser(win) {
  const reauth = Cc["@mozilla.org/security/osreauthenticator;1"]?.getService(Ci.nsIOSReauthenticator);
  if (!reauth) throw new Error("This Mac can't confirm it's you.");
  const result = await reauth.asyncReauthenticateUser("turn off Censor Mode", "Lima", win);
  return Array.isArray(result) ? !!result[0] : !!result;
}

/** "Wrong PIN" and the wait that follows, in App Lock's words. */
const pinMessage = result => lazy.lockMessage(result);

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

async function lockStatus() {
  try { return await lazy.LimaBridge.request("security.lock.status"); } catch { return null; }
}

/** Asks to unlock; resolves true once you've shown it's you. */
async function unlock(win) {
  const status = await lockStatus();
  const pinSet = !!status?.pinSet || !!status?.enabled;
  const biometrics = !!status?.biometrics;
  const remember = method => Services.prefs.setStringPref(CENSOR_PREFS.method, method);
  const mac = async () => {
    if (!(await confirmMacUser(win))) return false;
    remember(biometrics ? "touchid" : "password");
    // Your Mac's password also clears wrong-PIN waits, as on the lock screen.
    if (pinSet) lazy.LimaBridge.request("security.lock.check", { deviceOwner: true }).catch(() => {});
    return true;
  };
  const method = Services.prefs.getStringPref(CENSOR_PREFS.method, "");
  const first = firstCheck({ pinSet, biometrics, method });
  // No PIN: macOS's prompt is the only way.
  if (!pinSet) {
    try { return await mac(); } catch { return false; }
  }
  return pinSheet(win, { biometrics, mac, remember, first: first === "mac" && biometrics ? "touchid" : first === "mac" ? "mac" : "pin",
    length: lengthFromStatus(status), waitFor: Number(status?.wait) || 0 });
}

/** The sheet that unlocks Censor Mode: four dots checked on the last digit,
 * or (Touch ID used last) macOS's Touch ID prompt with "Use PIN Instead". */
function pinSheet(win, { biometrics, mac, remember, first = "pin", length, waitFor = 0 }) {
  const doc = win.document;
  // Your Mac's password used last: its prompt first, then the PIN if you cancel.
  if (first === "mac") {
    return mac().catch(() => false).then(ok => ok || pinSheet(win, { biometrics, mac, remember, length, waitFor }));
  }
  const sheet = lazy.openSheet(win, { tone: "ask", label: "Turn off Censor Mode" });
  if (!sheet) return mac().catch(() => false);
  sheet.notice.classList.add("lima-censor-unlock");
  return new Promise(resolve => {
    let answered = false;
    const answer = value => { if (answered) return; answered = true; resolve(value); sheet.close(); };
    sheet.closed.then(() => { if (!answered) { answered = true; resolve(false); } });
    const message = node(doc, "span", { class: "lima-censor-message", role: "status", "aria-live": "polite" });
    const dots = pinDots(doc, { length, onComplete: pin => submit(pin), onRefused: text => { message.textContent = text; } });
    dots.input.classList.add("lima-censor-pin");
    const hint = node(doc, "span", { class: "lima-censor-hint", hidden: length != null, text: "Press Return when you're done." });
    const title = node(doc, "strong", { text: "Unlock to turn off Censor Mode" });
    const pinPane = node(doc, "div", { class: "lima-censor-entry" }, dots.element, hint);
    const touch = node(doc, "button", { type: "button", class: "primary lima-censor-touch" }, "Use Touch ID");
    const touchPane = node(doc, "div", { class: "lima-action-buttons lima-censor-entry" }, touch);
    const other = node(doc, "button", { type: "button", class: "lima-censor-other" });
    let mode = "pin";
    let asking = false;
    const askMac = async () => {
      if (asking) return;
      asking = true;
      try { if (await mac()) answer(true); }
      catch (error) { message.textContent = error?.message ?? "macOS couldn't confirm it's you."; }
      finally { asking = false; }
    };
    /** "pin": the dots. "touchid": macOS's prompt, and no dots. */
    const setMode = next => {
      mode = next === "touchid" && biometrics ? "touchid" : "pin";
      sheet.notice.setAttribute("mode", mode);
      pinPane.hidden = mode !== "pin";
      touchPane.hidden = mode !== "touchid";
      other.textContent = mode === "touchid" ? "Use PIN Instead" : biometrics ? "Use Touch ID" : "Use Mac Password";
      message.textContent = "";
      if (mode === "pin") dots.focus();
      else askMac();
    };
    let timer = 0;
    const wait = seconds => {
      win.clearInterval(timer);
      let left = Math.ceil(seconds);
      const tick = () => {
        if (left <= 0) { win.clearInterval(timer); dots.disabled = false; message.textContent = ""; dots.focus(); return; }
        dots.disabled = true;
        message.textContent = pinMessage({ wait: left });
        left--;
      };
      tick();
      timer = win.setInterval(tick, 1000);
    };
    sheet.closed.then(() => win.clearInterval(timer));
    async function submit(pin) {
      message.textContent = "";
      try {
        const result = await lazy.LimaBridge.request("security.lock.check", { pin });
        if (result?.ok) {
          remember("pin");
          answer(true);
          if (result.pinNeedsUpdate) lazy.offerNewPIN(win);
          return;
        }
        await dots.wrong();
        if (result?.wait > 0) wait(result.wait);
        else message.textContent = pinMessage(result);
      } catch (error) {
        dots.clear();
        const match = /Try again in (\d+) (second|minute)/.exec(error?.message ?? "");
        if (match) wait(Number(match[1]) * (match[2] === "minute" ? 60 : 1));
        else message.textContent = "Lima can't check your PIN right now. Use your Mac's password instead.";
      } finally {
        if (!dots.disabled && mode === "pin") dots.focus();
      }
    }
    dots.input.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); answer(false); }
    });
    touch.addEventListener("click", askMac);
    other.addEventListener("click", () => {
      if (mode === "touchid") setMode("pin");
      else if (biometrics) setMode("touchid");
      else askMac();
    });
    sheet.paint(title, pinPane, touchPane, message, other);
    sheet.popIn();
    setMode(first);
    if (waitFor > 0) wait(waitFor);
  });
}

/** The first time Censor Mode is turned on with no PIN set: set one, use
 * Touch ID, or neither (the Mac's password then). It's on either way. */
function offerSetup(win, biometrics) {
  const doc = win.document;
  const sheet = lazy.openSheet(win, { tone: "ask", label: "How to turn off Censor Mode" });
  if (!sheet) return;
  sheet.notice.classList.add("lima-censor-setup");
  const detail = biometrics ? "To turn it off, you'll unlock it. Choose how." : "To turn it off, you'll unlock it with a PIN or your Mac's password.";
  function choices() {
    sheet.paint(node(doc, "strong", { text: "Censor Mode is on" }), node(doc, "span", { text: detail }),
      node(doc, "div", { class: "lima-action-buttons" },
        node(doc, "button", { type: "button", class: "primary", onclick: setPIN }, "Set a PIN…"),
        biometrics ? node(doc, "button", { type: "button", onclick: () => {
          Services.prefs.setStringPref(CENSOR_PREFS.method, "touchid");
          sheet.close();
        } }, "Use Touch ID") : null,
        node(doc, "button", { type: "button", onclick: () => sheet.close() }, "Not Now")));
  }
  // Four dots, twice: "Enter a 4-digit PIN", then "Enter it again".
  function setPIN() {
    const steps = newPINSteps();
    const prompt = node(doc, "span", { class: "lima-pin-prompt lima-censor-prompt", text: steps.prompt });
    const message = node(doc, "span", { class: "lima-censor-message", role: "status", "aria-live": "polite" });
    const dots = pinDots(doc, { label: "New PIN", onRefused: text => { message.textContent = text; }, onComplete: async pin => {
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
        Services.prefs.setStringPref(CENSOR_PREFS.method, "pin");
        sheet.close();
      } catch (error) {
        await dots.wrong();
        steps.reset();
        prompt.textContent = steps.prompt;
        message.textContent = String(error?.message ?? error).replace(/^(Error: )+/, "");
      }
    } });
    dots.input.classList.add("lima-censor-pin");
    sheet.paint(node(doc, "strong", { text: "Set a PIN for Censor Mode" }),
      node(doc, "span", { text: "Lima still opens without it." }),
      prompt, node(doc, "div", { class: "lima-censor-entry" }, dots.element), message,
      node(doc, "div", { class: "lima-action-buttons" },
        node(doc, "button", { type: "button", onclick: choices }, "Back")));
    dots.focus();
  }
  choices();
  sheet.popIn();
}

function apply(value) {
  on = value;
  Services.prefs.setBoolPref(CENSOR_PREFS.on, on);
  Services.ppmm.sharedData.set(SHARED_KEY, on);
  Services.ppmm.sharedData.flush();
  for (const win of windows()) {
    try { hookWindow(win); applyChrome(win); } catch (error) { Cu.reportError(error); }
    tellPages(win);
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

  /** Turns Censor Mode on at once, or off once you unlock. Resolves to
   * whether it's on afterwards. `win` is the window to ask in. */
  async set(value, { win = null } = {}) {
    value = !!value;
    if (value === on) return on;
    const front = win ?? Services.wm.getMostRecentWindow("navigator:browser");
    if (value) {
      apply(true);
      if (front && !Services.prefs.getBoolPref(CENSOR_PREFS.offered, false)) {
        // Asked once, and only once the runtime can say whether a PIN is set.
        const status = await lockStatus();
        if (status) Services.prefs.setBoolPref(CENSOR_PREFS.offered, true);
        if (status && !status.pinSet && !status.enabled) offerSetup(front, !!status.biometrics);
      }
      return on;
    }
    // One question at a time, however many ways you asked.
    unlocking ??= (async () => {
      if (!front) return false;
      try { return await unlock(front); } catch (error) { Cu.reportError(error); return false; }
    })().finally(() => { unlocking = null; });
    if (await unlocking) apply(false);
    return on;
  },

  toggle(options = {}) { return this.set(!on, options); },

  /** Lima's own packaged tests only: no check. Nothing a page, Lima's
   * pages or a connected app can reach calls it. */
  setUnchecked(value) { return apply(!!value); },

  /** A new window joins in while Censor Mode is on. */
  install(win) {
    hookWindow(win);
    if (on) { applyChrome(win); tellPages(win); }
  },
};
