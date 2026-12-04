/* Where Mini Lima opens: on the display you're working on (the one under
 * the pointer, in desktop coordinates, so displays left of or above the
 * main one have negative positions), at the size you last left it on that
 * arrangement of displays, never larger than the display and never off it.
 * Pure, so `browser/tests` runs it in Node. */

export const MINI_SIZE = { width: 960, height: 720, minWidth: 420, minHeight: 320 };

/** `area`: { left, top, width, height } of the display's usable part.
 * `saved`: "960x720" or "". Returns { width, height, left, top }. */
export function placeMini(area, saved = "", size = MINI_SIZE) {
  const [savedWidth, savedHeight] = String(saved || "").split("x").map(Number);
  // About 72% of the display's width and 78% of its height, at most 960 × 720.
  let width = savedWidth > 0 ? savedWidth : Math.min(size.width, Math.round(area.width * 0.72));
  let height = savedHeight > 0 ? savedHeight : Math.min(size.height, Math.round(area.height * 0.78));
  width = Math.round(Math.max(size.minWidth, Math.min(width, area.width - 40)));
  height = Math.round(Math.max(size.minHeight, Math.min(height, area.height - 40)));
  const left = Math.round(area.left + Math.max(0, (area.width - width) / 2));
  const top = Math.round(area.top + Math.max(Math.min(12, Math.max(0, area.height - height)), (area.height - height) * 0.42));
  return { width, height, left, top };
}

/** Where Scan Text's card goes: near the point where you let go of the
 * drag (screen points from the top-left of the main display), inside the
 * window, below and to the right of it when there's room. Pure. */
export function scanCardPlace(pointer, { screenX, screenY, width, height }, card = { width: 340, height: 220 }, margin = 12) {
  const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));
  if (!pointer || !Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) {
    return { left: Math.round((width - card.width) / 2), top: Math.round(Math.min(96, height / 5)) };
  }
  const x = pointer.x - screenX;
  const y = pointer.y - screenY;
  const left = x + margin + card.width <= width - margin ? x + margin : x - margin - card.width;
  const top = y + margin + card.height <= height - margin ? y + margin : y - margin - card.height;
  return { left: Math.round(clamp(left, margin, width - card.width - margin)), top: Math.round(clamp(top, margin, height - card.height - margin)) };
}
