/* Trackpad feedback: one light tap from the Force Touch trackpad when a tab
 * snaps into a folder, a group forms or a split view locks in (macOS's
 * NSHapticFeedbackManager, through the runtime's `system.haptic`).
 *
 * Only for something you just did with the pointer in a window that's in
 * front: macOS taps only while a finger is on the trackpad, and not at all
 * with "Force Click and haptic feedback" off in System Settings. Private
 * windows tap too (nothing is recorded). Lima never taps twice within
 * 150 ms. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
});

export const HAPTIC_PATTERNS = ["snap", "group", "split"];
const GAP_MS = 150;
let last = 0;

/** Whether a tap for `pattern` should be sent now. */
export function hapticAllowed({ pattern, focused, now = Date.now(), lastAt = 0 }) {
  return HAPTIC_PATTERNS.includes(pattern) && focused && now - lastAt >= GAP_MS;
}

/** Taps the trackpad once for `pattern` ("snap", "group" or "split"). */
export function haptic(win, pattern) {
  const focused = !!win && !win.closed && Services.focus.activeWindow === win;
  const now = Date.now();
  if (!hapticAllowed({ pattern, focused, now, lastAt: last })) return false;
  last = now;
  lazy.LimaBridge.request("system.haptic", { pattern }).catch(() => {});
  return true;
}

export const LimaHaptics = {
  /** Split views: Zen reports when tabs lock into one. */
  install(win) {
    if (win.limaHaptics) return;
    win.limaHaptics = true;
    win.addEventListener("ZenSplitViewTabsSplit", () => haptic(win, "split"));
  },
};
