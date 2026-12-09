/* Pure helpers for Lima's finishing details (round 8, D1–D3): no DOM, no
 * Services, so they run in node tests, the chrome and about:lima alike.
 *
 *   middleTruncate   "Quarterly-report-final…v2.pdf": cut the middle, keep the end that tells things apart
 *   opticalScale     how much to grow or shrink a favicon so every icon looks the same size
 *   ring             the download ring's dash for a fraction done
 *   Rate             a download's speed, smoothed, and the time left
 *   aim              which way the download arrow points, toward where the file went
 */

/** Timings and sizes the polish pass shares (ms and factors). */
export const POLISH = Object.freeze({
  hoverDelay: 40,
  glide: 120,
  crossfade: 100,
  pressScale: 0.97,
  tint: 150,
  grow: 160,
});

const SEPARATORS = /\s+[-–—|·•:]\s+(?=[^-–—|·•:]+$)/;

/** How many characters at the end of `text` say the most: a file's
 * extension and the last few characters of its name, a title's site
 * ("… - The Verge"), or its last word. */
export function usefulEnd(text) {
  const value = String(text ?? "");
  const extension = /\.([a-z0-9]{1,8})$/i.exec(value);
  if (extension && !/\s/.test(extension[0]) && value.length > extension[0].length + 1) {
    return Math.min(value.length, extension[0].length + 5);
  }
  const site = SEPARATORS.exec(value);
  if (site) {
    const tail = value.length - site.index;
    if (tail <= 28) return tail;
  }
  const word = /(\S+)$/.exec(value);
  return Math.min(value.length, Math.max(4, Math.min(word ? word[1].length : 6, 14)));
}

/** True when `text` has an end worth keeping (an extension or a site name). */
export function hasUsefulEnd(text) {
  const value = String(text ?? "");
  if (/\S\.[a-z0-9]{1,8}$/i.test(value)) return true;
  const site = SEPARATORS.exec(value);
  return Boolean(site) && value.length - site.index <= 28;
}

/** The longest "head…end" of `text` that `fits` accepts, cutting from the
 * middle and keeping `usefulEnd(text)` characters at the end. `fits(s)`
 * measures; it's called O(log n) times. */
export function middleTruncate(text, fits, { end = usefulEnd(text), ellipsis = "…" } = {}) {
  const value = String(text ?? "");
  if (fits(value)) return value;
  const tail = value.slice(value.length - Math.min(end, value.length - 1));
  let low = 1;
  let high = value.length - tail.length - 1;
  let best = ellipsis + tail;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const candidate = value.slice(0, middle).trimEnd() + ellipsis + tail;
    if (fits(candidate)) { best = candidate; low = middle + 1; } else high = middle - 1;
  }
  return best;
}

/** A width-based `fits` for middleTruncate: `measure(s)` gives a width. */
export const fitsWidth = (measure, width) => text => measure(text) <= width;

/** How much to scale a favicon (and nudge it) so it reads at the same
 * optical size as the rest: icons drawn small inside a padded canvas grow,
 * solid full-bleed squares shrink a little. `alpha` is the icon's alpha
 * channel, `size`×`size`, 0–255. Measured once per icon and cached. */
export function opticalScale(alpha, size) {
  const threshold = 24;
  let top = size, left = size, bottom = -1, right = -1, filled = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (alpha[y * size + x] <= threshold) continue;
      filled++;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (bottom < 0) return { scale: 1, x: 0, y: 0 };
  const width = right - left + 1, height = bottom - top + 1;
  const extent = Math.max(width, height) / size;
  // How much of its own box the icon fills: a solid square is ~1, a circle
  // ~.79, a line drawing much less.
  const density = filled / (width * height);
  let scale = 1;
  if (extent < 0.86) scale = 0.92 / extent;
  if (extent >= 0.9 && density > 0.9) scale *= 0.88;
  else if (extent >= 0.9 && density > 0.72) scale *= 0.94;
  scale = Math.round(Math.min(1.3, Math.max(0.85, scale)) * 100) / 100;
  // A padded icon drawn off-centre is brought back to the middle.
  const x = extent < 0.86 ? Math.round(((size - 1) / 2 - (left + right) / 2) / size * 100) / 100 : 0;
  const y = extent < 0.86 ? Math.round(((size - 1) / 2 - (top + bottom) / 2) / size * 100) / 100 : 0;
  return { scale, x: x || 0, y: y || 0 };
}

/** The ring's stroke for `fraction` done on a circle of `radius`:
 * { length, dash: "done rest" } for stroke-dasharray. */
export function ring(fraction, radius) {
  const length = 2 * Math.PI * radius;
  const done = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0)) * length;
  return { length: Math.round(length * 100) / 100, dash: `${Math.round(done * 100) / 100} ${Math.round((length - done) * 100) / 100}` };
}

/** A whole percentage for the ring's label, never 100 until it's done. */
export function percent(current, total, done = false) {
  if (done) return 100;
  if (!(total > 0)) return null;
  return Math.min(99, Math.max(0, Math.floor((current / total) * 100)));
}

/** Download speed over the last few seconds, smoothed, so the time left
 * doesn't jump about. Feed it (bytes so far, now in ms). Samples are taken
 * over windows of at least `window` ms, so a burst (the first buffer
 * filling, a stall) can't swing it; until the first window closes the
 * speed isn't known. */
export class Rate {
  constructor({ halfLife = 2000, window = 500 } = {}) {
    this.halfLife = halfLife;
    this.window = window;
    this.speed = 0;
    this.anchor = null;
    this.last = null;
  }

  add(bytes, now) {
    if (!this.anchor) this.anchor = { bytes, time: now };
    const span = now - this.anchor.time;
    if (span >= this.window) {
      const instant = Math.max(0, (bytes - this.anchor.bytes) / (span / 1000));
      const weight = 1 - 0.5 ** (span / this.halfLife);
      this.speed = this.speed ? this.speed + (instant - this.speed) * weight : instant;
      this.anchor = { bytes, time: now };
    }
    if (!this.last || now >= this.last.time) this.last = { bytes, time: now };
    return this.speed;
  }

  /** Seconds left for `total` bytes, or NaN while the speed isn't known. */
  left(total) {
    if (!(this.speed > 0) || !this.last || !(total > 0)) return NaN;
    return Math.max(0, (total - this.last.bytes) / this.speed);
  }
}

/** "1.2 MB/s" */
export function formatSpeed(bytesPerSecond) {
  if (!(bytesPerSecond > 0)) return "";
  const units = ["B/s", "KB/s", "MB/s", "GB/s"];
  let value = bytesPerSecond, unit = 0;
  while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit++; }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** "0.8 / 8.0 MB": both amounts in the total's unit, so the line stays short
 * and its numbers line up (they're set in tabular numerals). */
export function formatProgress(current, total) {
  if (!(total > 0)) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let unit = 0, scale = 1;
  while (total / scale >= 1000 && unit < units.length - 1) { scale *= 1000; unit++; }
  const digits = unit === 0 ? 0 : 1;
  return `${(Math.max(0, current) / scale).toFixed(digits)} / ${(total / scale).toFixed(digits)} ${units[unit]}`;
}

/** "8 s left", "3 min left", "1 h 5 min left" (NaN: ""). */
export function formatLeft(seconds) {
  if (!Number.isFinite(seconds)) return "";
  if (seconds < 1) return "Almost done";
  if (seconds < 60) return `${Math.ceil(seconds)} s left`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} min left`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
}

/** Degrees to turn the download arrow (drawn pointing down) so it points
 * from `from` toward `to` (two {x, y} centres). It never points up, which
 * would read as upload: anything above points straight down into the tray.
 * Turned at most 60° either way. */
export function aim(from, to) {
  const dx = to.x - from.x, dy = to.y - from.y;
  if (Math.hypot(dx, dy) < 24 || dy <= 0) return 0;
  // 0° is down; positive turns clockwise (toward the left of the screen).
  const degrees = Math.atan2(-dx, dy) * 180 / Math.PI;
  return Math.round(Math.max(-60, Math.min(60, degrees))) || 0;
}

/** The page frame's corner radius, concentric with the window's: the
 * window's radius (`outer`, Zen's --zen-border-radius) less the gap between
 * them, never under Zen's own 5 px floor; with no gap, the window's own.
 * polish.css computes the same in CSS. */
export function innerRadius(outer, gap) {
  return Math.max(5, Math.round(outer - gap));
}
