import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { POLISH, Rate, aim, formatLeft, formatProgress, formatSpeed, hasUsefulEnd, innerRadius, middleTruncate, opticalScale, percent, ring, usefulEnd }
  from "../overlay/lima/ui/polish.sys.mjs";

// One character is one unit wide: enough to test where the cut falls.
const fits = width => text => text.length <= width;

test("middle truncation keeps a file's extension and the end of its name", () => {
  const name = "Quarterly-report-for-the-board-final-v2.pdf";
  const short = middleTruncate(name, fits(24));
  assert.equal(short.length, 24);
  assert.ok(short.endsWith("al-v2.pdf"), short);
  assert.ok(short.startsWith("Quarterly-rep"), short);
  assert.ok(short.includes("…"));
});

test("middle truncation keeps a title's site name", () => {
  const title = "How the new sidebar works and why we changed it - The Verge";
  const short = middleTruncate(title, fits(30));
  assert.ok(short.endsWith("- The Verge"), short);
  assert.ok(short.length <= 30);
  assert.equal(hasUsefulEnd(title), true);
  assert.equal(hasUsefulEnd("A plain long title with no site name at all"), false);
  assert.equal(hasUsefulEnd("archive.zip"), true);
});

test("text that fits is left alone, and the cut never empties the end", () => {
  assert.equal(middleTruncate("short.pdf", fits(40)), "short.pdf");
  const tiny = middleTruncate("a-very-long-name.tar", fits(3));
  assert.ok(tiny.startsWith("…"), tiny);
  assert.ok(usefulEnd("report.pdf") >= 4);
});

test("middle truncation measures only a handful of times", () => {
  let calls = 0;
  middleTruncate("x".repeat(400) + ".pdf", text => { calls++; return text.length <= 60; });
  assert.ok(calls <= 12, `measured ${calls} times`);
});

/** An alpha channel with a filled rectangle (or circle) in it. */
function canvas(size, draw) {
  const alpha = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (draw(x, y)) alpha[y * size + x] = 255;
  return alpha;
}

test("a favicon drawn small in a padded canvas grows to the common size", () => {
  const padded = canvas(32, (x, y) => x >= 8 && x < 24 && y >= 8 && y < 24 && (x === 8 || y === 8 || x === 23 || y === 23));
  const { scale, x, y } = opticalScale(padded, 32);
  assert.ok(scale > 1.2, `scale ${scale}`);
  assert.equal(x, 0);
  assert.equal(y, 0);
});

test("a solid full-bleed square shrinks a little; a full-bleed circle barely", () => {
  const square = opticalScale(canvas(32, () => true), 32);
  const circle = opticalScale(canvas(32, (x, y) => (x - 15.5) ** 2 + (y - 15.5) ** 2 <= 16 ** 2), 32);
  const line = opticalScale(canvas(32, (x, y) => x === 0 || y === 0 || x === 31 || y === 31), 32);
  assert.equal(square.scale, 0.88);
  assert.equal(circle.scale, 0.94);
  assert.equal(line.scale, 1);
  assert.deepEqual(opticalScale(new Uint8Array(16 * 16), 16), { scale: 1, x: 0, y: 0 });
});

test("an off-centre padded icon is nudged back to the middle", () => {
  const corner = canvas(32, (x, y) => x < 12 && y < 12);
  const { x, y } = opticalScale(corner, 32);
  assert.ok(x > 0 && y > 0);
});

test("the download ring's dash and percentage", () => {
  const half = ring(0.5, 10);
  const [done, rest] = half.dash.split(" ").map(Number);
  assert.ok(Math.abs(done - rest) < 0.02);
  assert.equal(ring(2, 10).dash.split(" ")[1], "0");
  assert.equal(ring(NaN, 10).dash.split(" ")[0], "0");
  assert.equal(percent(999, 1000), 99);
  assert.equal(percent(1000, 1000, true), 100);
  assert.equal(percent(5, 0), null);
});

test("speed is smoothed and gives a steady time left", () => {
  const rate = new Rate({ halfLife: 1000 });
  rate.add(0, 0);
  rate.add(1_000_000, 1000);
  rate.add(2_000_000, 2000);
  rate.add(2_200_000, 2100); // a burst doesn't swing it wildly
  assert.ok(rate.speed > 900_000 && rate.speed < 1_300_000, String(rate.speed));
  assert.ok(Math.abs(rate.left(10_200_000) - 8_000_000 / rate.speed) < 1e-6);
  assert.ok(Number.isNaN(new Rate().left(100)));
  assert.equal(formatSpeed(1_250_000), "1.3 MB/s");
  assert.equal(formatSpeed(0), "");
  assert.equal(formatProgress(754_000, 8_000_000), "0.8 / 8.0 MB");
  assert.equal(formatProgress(512, 900), "512 / 900 B");
  assert.equal(formatProgress(5, 0), "");
  assert.equal(formatLeft(8.2), "9 s left");
  assert.equal(formatLeft(125), "3 min left");
  assert.equal(formatLeft(3900), "1 h 5 min left");
  assert.equal(formatLeft(NaN), "");
});

test("the download arrow points toward where the file went, never up", () => {
  assert.equal(aim({ x: 100, y: 100 }, { x: 100, y: 300 }), 0);
  assert.equal(aim({ x: 100, y: 300 }, { x: 100, y: 100 }), 0);
  assert.ok(aim({ x: 600, y: 40 }, { x: 120, y: 700 }) > 30);
  assert.ok(aim({ x: 100, y: 40 }, { x: 700, y: 120 }) === -60);
  assert.equal(aim({ x: 0, y: 0 }, { x: 3, y: 4 }), 0);
});

test("page corners follow the window's", () => {
  assert.equal(innerRadius(11, 0), 11);
  assert.equal(innerRadius(20, 8), 12);
  assert.equal(innerRadius(11, 8), 5);
});

test("the polish timings are the ones the checklist names", () => {
  assert.equal(POLISH.hoverDelay, 40);
  assert.equal(POLISH.glide, 120);
  assert.equal(POLISH.crossfade, 100);
  assert.equal(POLISH.pressScale, 0.97);
  assert.equal(POLISH.tint, 150);
});

test("icons.json is one family: one path each, on the 24 grid, with the l. mark untouched", () => {
  const icons = JSON.parse(readFileSync(new URL("../overlay/lima/ui/icons.json", import.meta.url), "utf8"));
  assert.equal(icons.lima, "M8 3.5h8A4.5 4.5 0 0 1 20.5 8v8a4.5 4.5 0 0 1-4.5 4.5H8A4.5 4.5 0 0 1 3.5 16V8A4.5 4.5 0 0 1 8 3.5zM9.5 8v8M14.2 15a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0");
  for (const name of ["folder", "folder-open", "folder-live", "container", "trash", "trash-open", "download", "download-done", "broom", "sliders", "sun", "globe", "notebook", "keyboard", "integrations", "lock", "archive"]) {
    assert.ok(icons[name], `${name} is in the set`);
  }
  for (const [name, d] of Object.entries(icons)) {
    assert.match(d, /^[Mm][\d\s.,MmLlHhVvCcSsQqTtAaZz-]+$/, name);
    // Absolute coordinates stay on the canvas (a lid lifted in motion may reach the edge).
    for (const match of d.matchAll(/[ML]\s*(-?[\d.]+)[\s,]+(-?[\d.]+)/g)) {
      const [x, y] = [Number(match[1]), Number(match[2])];
      assert.ok(x >= 1 && x <= 23 && y >= 1 && y <= 23, `${name}: ${x},${y} is off the grid`);
    }
  }
  // Frames use the family's rounded corners, not square ones.
  for (const name of ["box", "stop", "table", "image", "terminal", "lock", "camera", "screen", "keyboard", "app", "calc", "copy"]) {
    assert.match(icons[name], /a2(\.5)? 2(\.5)? 0 0 1/, `${name} has rounded corners`);
  }
});
