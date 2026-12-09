/* Lima never takes focus away from another app on its own.
 *
 * Gecko's chrome code raises a window with `win.focus()`, and on macOS
 * that activates the app (nsCocoaWindow::SetFocus calls
 * -activateIgnoringOtherApps:) even when you're working somewhere else. It
 * bounces the Dock with `win.getAttention()`. This guard wraps both on every
 * chrome window:
 *
 * - While Lima is the frontmost app, focus() moves between Lima's windows
 *   as usual.
 * - While you're in another app, focus() waits: the window comes forward
 *   only when you return to Lima. The exceptions are the moments you asked
 *   for Lima: a Lima shortcut (⌘Space, ⌃⌘V, ⇧⌘2), and a link or command
 *   you sent to Lima from another app. Those call `permit()` first.
 * - getAttention() never bounces the Dock on its own; only `bounce()`
 *   does, for a page you sent to Mini Lima that macOS kept behind another
 *   app.
 *
 * Content can't raise windows either: `dom.disable_window_flip` is locked
 * in lima.cfg. Native code activates Lima only for its own shortcuts
 * (Runtime.bringLimaForward). See docs/architecture/focus.md. */

const PERMIT_MS = 4000;
let permitUntil = 0;
let started = false;
let pending = null;
const originals = new WeakMap();

/** Whether Lima is the frontmost app. Gecko has an active window only then. */
function appActive() {
  if (LimaFocusGuard.testActive !== null) return LimaFocusGuard.testActive;
  return !!Services.focus.activeWindow;
}

function log(message) {
  LimaFocusGuard.blocked.push(message);
  if (LimaFocusGuard.blocked.length > 20) LimaFocusGuard.blocked.shift();
  Services.console.logStringMessage(`[lima] focus guard: ${message}`);
}

/** When you come back to Lima, the window that asked comes forward. */
function onActivate() {
  const win = pending?.deref();
  pending = null;
  if (!win || win.closed) return;
  originals.get(win)?.focus?.call(win);
}

export const LimaFocusGuard = {
  /** What the guard held back (newest last), for diagnostics and tests. */
  blocked: [],
  /** Tests set true or false to stand in for macOS's frontmost app. */
  testActive: null,

  /** You asked for Lima (its shortcut, a link you sent it): for a few
   * seconds a window may come forward. */
  permit(ms = PERMIT_MS) {
    permitUntil = Date.now() + ms;
  },

  /** One Dock bounce for `win`, past the guard: only for something you
   * asked for that macOS kept behind another app (a link you sent to Mini
   * Lima). Returns whether it bounced. */
  bounce(win) {
    const original = originals.get(win)?.getAttention ?? win?.getAttention;
    if (typeof original !== "function") return false;
    try { original.call(win); return true; } catch { return false; }
  },

  /** Whether a window may take focus from another app right now. */
  mayRaise() {
    return appActive() || Date.now() < permitUntil;
  },

  guard(win) {
    if (!win || originals.has(win) || typeof win.focus !== "function") return;
    const focus = win.focus;
    const getAttention = win.getAttention;
    const getAttentionWithCycleCount = win.getAttentionWithCycleCount;
    originals.set(win, { focus, getAttention, getAttentionWithCycleCount });
    win.focus = function limaGuardedFocus(...args) {
      if (LimaFocusGuard.mayRaise()) return focus.apply(win, args);
      pending = new WeakRef(win);
      log(`held back focus for ${win.document?.documentElement?.getAttribute("windowtype") ?? "a window"} until you return`);
      return undefined;
    };
    // The Dock never bounces for Lima.
    if (typeof getAttention === "function") win.getAttention = () => { log("skipped a Dock bounce"); };
    if (typeof getAttentionWithCycleCount === "function") win.getAttentionWithCycleCount = () => { log("skipped a Dock bounce"); };
    win.addEventListener("activate", onActivate);
  },

  /** Resolves once Lima is the frontmost app (now, if it already is). */
  whenActive() {
    if (appActive()) return Promise.resolve();
    return new Promise(resolve => {
      const windows = [...Services.wm.getEnumerator(null)];
      const done = () => {
        for (const win of windows) win.removeEventListener("activate", done);
        Services.obs.removeObserver(check, "lima-focus-guard-active");
        resolve();
      };
      const check = () => { if (appActive()) done(); };
      for (const win of windows) win.addEventListener("activate", done);
      Services.obs.addObserver(check, "lima-focus-guard-active");
    });
  },

  /** Every chrome window, now and later: browser windows, dialogs, prompts. */
  start() {
    if (started) return;
    started = true;
    for (const win of Services.wm.getEnumerator(null)) this.guard(win);
    Services.ww.registerNotification((subject, topic) => {
      if (topic !== "domwindowopened") return;
      const win = subject;
      // The window's own document replaces about:blank's; wrap that one.
      win.addEventListener("DOMContentLoaded", () => this.guard(win), { once: true });
    });
  },
};
