import assert from "node:assert/strict";
import test from "node:test";
import { MINI_SIZE, placeMini, scanCardPlace } from "../overlay/lima/ui/window-geometry.sys.mjs";

const laptop = { left: 0, top: 25, width: 1512, height: 920 };

test("Mini Lima opens centred on the display under the pointer", () => {
  const place = placeMini(laptop);
  assert.deepEqual([place.width, place.height], [960, 718]);
  assert.equal(place.left, 276);
  assert.ok(place.top >= laptop.top && place.top + place.height <= laptop.top + laptop.height);
});

test("a display left of or above the main one keeps the window on it", () => {
  for (const area of [{ left: -1920, top: 0, width: 1920, height: 1055 }, { left: 200, top: -1080, width: 1920, height: 1050 }]) {
    const place = placeMini(area);
    assert.ok(place.left >= area.left && place.left + place.width <= area.left + area.width, JSON.stringify(place));
    assert.ok(place.top >= area.top && place.top + place.height <= area.top + area.height, JSON.stringify(place));
  }
});

test("the size you left it at comes back, but never larger than the display", () => {
  assert.deepEqual(placeMini(laptop, "700x500").width, 700);
  const small = { left: 0, top: 25, width: 1024, height: 640 };
  const place = placeMini(small, "1600x1200");
  assert.equal(place.width, 984);
  assert.equal(place.height, 600);
  assert.ok(place.top + place.height <= small.top + small.height);
  assert.deepEqual(placeMini(laptop, "garbage").width, 960);
  assert.equal(placeMini({ left: 0, top: 0, width: 300, height: 200 }).width, MINI_SIZE.minWidth);
});

test("Scan Text's card appears near where you let go, inside the window", () => {
  const win = { screenX: 100, screenY: 50, width: 1200, height: 800 };
  const card = { width: 340, height: 220 };
  assert.deepEqual(scanCardPlace({ x: 400, y: 250 }, win, card), { left: 312, top: 212 }, "below and right of the pointer");
  assert.deepEqual(scanCardPlace({ x: 1250, y: 800 }, win, card), { left: 798, top: 518 }, "flips above and left near the far corner");
  assert.deepEqual(scanCardPlace({ x: 5000, y: -400 }, win, card), { left: 848, top: 12 }, "a drag outside the window lands at its nearest edge");
  assert.deepEqual(scanCardPlace(null, win, card), { left: 430, top: 96 }, "no pointer: centred near the top");
});
