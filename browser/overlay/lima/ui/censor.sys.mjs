/* The Lock's rules (Censor Mode's look became Lima's one Lock), shared by
 * the browser (LimaCensor, LimaAppLock) and pages (LimaCensorChild). Pure,
 * so they're tested in Node.
 *
 * While Lima is locked, pages, Lima's own pages and the sidebar are
 * blurred, nothing behind takes clicks, keys, focus or scrolling (sideways
 * swipes included, so a swipe can't go back a page), and a PIN in the middle
 * of the window is the only thing that takes focus. */

/** How much pages blur, in CSS pixels: enough that no text or face reads. */
export const PAGE_BLUR_PX = 18;
/** How much Lima's own chrome (sidebar, toolbar) blurs. */
export const CHROME_BLUR_PX = 7;

/** Which check comes first when you unlock Lima, from what's set
 * up and the method you used last (only its name is kept): "mac" for
 * macOS's Touch ID or password prompt, "pin" for the PIN field. */
export function firstCheck({ pinSet = false, biometrics = false, method = "" } = {}) {
  if (!pinSet) return "mac";
  if (method === "touchid") return biometrics ? "mac" : "pin";
  if (method === "password") return "mac";
  return "pin";
}

/** Whether a key goes through while Lima is locked. `inside`: it was
 * pressed in the PIN card. There, typing, Tab, Return, Escape and editing
 * (⌘A, ⌘C, ⌘V, ⌘X, ⌘Z) work; anywhere, Quit, Hide, Minimize and ⌃⌘H
 * (which brings up the unlock) do. Everything else waits. */
export function censorKeyAllowed(event, inside = false) {
  const key = String(event?.key ?? "").toLowerCase();
  const { metaKey = false, ctrlKey = false, altKey = false } = event ?? {};
  if (metaKey && ctrlKey && !altKey && key === "h") return true;
  if (metaKey && !ctrlKey && !altKey && ["q", "h", "m"].includes(key)) return true;
  if (!inside) return false;
  if (!metaKey && !ctrlKey) return true;
  return metaKey && !ctrlKey && !altKey && ["a", "c", "v", "x", "z"].includes(key);
}

/** Tab and ⇧Tab in the card: the next control round the card, never out of
 * it. `count` controls, `index` the focused one (-1: none). */
export function cycleFocus(count, index, backwards = false) {
  if (count <= 0) return -1;
  if (index < 0) return backwards ? count - 1 : 0;
  return (index + (backwards ? count - 1 : 1)) % count;
}

/** The gesture and scroll events that move a page sideways (or back and
 * forward through history): the browser stops them all while it's on. */
export const SWIPE_EVENTS = ["MozSwipeGestureMayStart", "MozSwipeGestureStart", "MozSwipeGestureUpdate", "MozSwipeGestureEnd", "MozSwipeGesture"];

/** App Lock's and Censor Mode's settings, merged into the one Lock's, once.
 * Takes what was saved (undefined: never set) and returns what to keep:
 *   method       how you last unlocked (App Lock's wins, else Censor's);
 *   offered      the first-time "set a PIN?" was already shown;
 *   awayMinutes  0 (cleared) unless Lima locked on open, since away and
 *   onSleep      sleep did nothing without it; otherwise left as they are
 *                (undefined: unchanged). */
export function mergedLockPrefs({ lockOnOpen, awayMinutes, onSleep, lockMethod, censorMethod, censorOffered } = {}) {
  const known = method => ["touchid", "password", "pin"].includes(method) ? method : "";
  const active = lockOnOpen === true;
  return {
    method: known(lockMethod) || known(censorMethod) || "",
    offered: censorOffered === true,
    awayMinutes: !active && awayMinutes !== undefined ? 0 : undefined,
    onSleep: !active && onSleep !== undefined ? false : undefined,
  };
}
