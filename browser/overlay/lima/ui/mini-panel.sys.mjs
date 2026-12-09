/* The AppKit numbers Mini Lima's panel uses (LimaMiniPanel), as data.
 * Pure, so `browser/tests/mini-view.test.mjs` runs it in Node. */

/** NSWindowCollectionBehavior bits. CanJoinAllSpaces and MoveToActiveSpace
 * can't be set together, nor FullScreenPrimary with FullScreenAuxiliary
 * (AppKit throws), so `panelBehavior` clears the ones that clash. */
export const BEHAVIOR = Object.freeze({
  canJoinAllSpaces: 1 << 0,
  moveToActiveSpace: 1 << 1,
  managed: 1 << 2,
  transient: 1 << 3,
  stationary: 1 << 4,
  fullScreenPrimary: 1 << 7,
  fullScreenAuxiliary: 1 << 8,
  fullScreenNone: 1 << 9,
  fullScreenAllowsTiling: 1 << 11,
  fullScreenDisallowsTiling: 1 << 12,
});
/** NSWindowLevel: normal 0, floating 3 (utility panels, pinned windows). */
export const LEVEL = Object.freeze({ normal: 0, floating: 3 });

/** The collection behaviour Mini Lima's window takes, from what Gecko set:
 * on every Space and allowed over full-screen apps; nothing that clashes. */
export function panelBehavior(current = 0) {
  const clear = BEHAVIOR.moveToActiveSpace | BEHAVIOR.fullScreenPrimary | BEHAVIOR.fullScreenNone | BEHAVIOR.fullScreenAllowsTiling
    | BEHAVIOR.transient | BEHAVIOR.stationary;
  return (Number(current) & ~clear) | BEHAVIOR.canJoinAllSpaces | BEHAVIOR.fullScreenAuxiliary | BEHAVIOR.managed | BEHAVIOR.fullScreenDisallowsTiling;
}

/** "0x12ab…" (nsIBaseWindow.nativeHandle) → a BigInt, or 0n. */
export function parseHandle(text) {
  const value = String(text ?? "").trim();
  if (!/^(0x)?[0-9a-f]+$/i.test(value)) return 0n;
  try { return BigInt(/^0x/i.test(value) ? value : `0x${value}`); } catch { return 0n; }
}
