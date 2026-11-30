/* How the toolbar follows the top of the page (LimaWebSurface.sys.mjs).
 * Pure, so `browser/tests` runs it in Node. */

export const FAST_MS = 33;      // about 30 a second while the page is moving
export const STEADY_MS = 66;    // something that never stops, such as a video
export const IDLE_MS = 240;     // nothing is changing
export const HOLD_MS = 700;     // stays fast this long after the last change
export const LONG_MS = 5000;    // moving for this long counts as never stopping
export const BLEND_MS = 45;     // how quickly the toolbar eases to a new sample
export const SETTLE_MS = 240;   // and when it lands exactly on it

/** How long after one sample starts the next is due. */
export function sampleDelay({ now, activeUntil, activeSince, focused = true }) {
  if (!focused || now >= activeUntil) return IDLE_MS;
  return now - activeSince > LONG_MS ? STEADY_MS : FAST_MS;
}

/** How much of the new sample to mix in after `elapsed` ms, whatever the frame rate. */
export function blendAmount(elapsed) {
  return 1 - Math.exp(-Math.max(0, elapsed) / BLEND_MS);
}

/** Dark or light ink, with a gap between the two thresholds so colours near
 * the middle don't flip it back and forth. */
export function surfaceTone(luma, previous) {
  if (previous === "dark") return luma > 156 ? "light" : "dark";
  if (previous === "light") return luma < 124 ? "dark" : "light";
  return luma < 140 ? "dark" : "light";
}

/** Average lightness of a row of RGBA pixels, and a few of its pixels to compare with the next. */
export function readStrip(data) {
  const marks = [];
  let total = 0;
  for (let i = 0; i < data.length; i += 32) {
    total += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    marks.push(data[i], data[i + 1], data[i + 2]);
  }
  return { luma: total / Math.max(1, marks.length / 3), marks };
}

export function stripChanged(a, b) {
  return !a || a.length !== b.length || b.some((value, index) => Math.abs(value - a[index]) > 2);
}
