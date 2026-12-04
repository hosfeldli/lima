import assert from "node:assert/strict";
import test from "node:test";
import { alignment, bounds, canvasSVG, childPosition, frameAt, snap, strokeBlock, visibleBlocks } from "../overlay/lima/ui/canvas-geometry.sys.mjs";

const block = (id, x, y, width = 100, height = 60, extra = {}) => ({ id, type: "text", x, y, width, height, z: 0, content: id, ...extra });

test("moving a block snaps to the grid, or lines up with a neighbour", () => {
  assert.equal(snap(13), 16);
  const lone = alignment(block("m", 13, 29), []);
  assert.deepEqual([lone.dx, lone.dy, lone.guides.length], [3, 3, 0]);
  const near = alignment(block("m", 203, 104), [block("a", 200, 300)]);
  assert.equal(near.dx, -3, "left edges line up");
  assert.equal(near.guides[0].axis, "x");
  assert.equal(near.guides[0].at, 200);
  const centres = alignment(block("m", 500, 52, 100, 60), [block("a", 100, 40, 200, 80)]);
  assert.equal(centres.dy, 0 - 2, "vertical centres line up");
});

test("mind maps grow to the right, then down", () => {
  const parent = block("p", 0, 0, 200, 72);
  assert.deepEqual(childPosition(parent, []), { x: 280, y: 0 });
  assert.deepEqual(childPosition(parent, [block("c", 280, 0, 200, 72)]), { x: 280, y: 96 });
});

test("a block dropped in a frame joins the smallest frame around it", () => {
  const big = block("big", 0, 0, 800, 600, { type: "frame" });
  const small = block("small", 100, 100, 300, 200, { type: "frame" });
  assert.equal(frameAt(block("x", 150, 150), [big, small]).id, "small");
  assert.equal(frameAt(block("x", 600, 500), [big, small]).id, "big");
  assert.equal(frameAt(block("x", 900, 900), [big, small]), null);
});

test("a stroke becomes a drawing block with a smooth path inside its box", () => {
  const points = Array.from({ length: 2000 }, (_, i) => ({ x: 100 + i / 10, y: 50 + Math.sin(i / 100) * 20 }));
  const stroke = strokeBlock(points);
  assert.ok(stroke.x <= 100 && stroke.y <= 30);
  assert.ok(stroke.width >= 200 && stroke.height >= 40);
  assert.ok(stroke.path.startsWith("M6 "));
  assert.ok((stroke.path.match(/Q/g) ?? []).length <= 400, "thinned");
  assert.equal(strokeBlock([{ x: 0, y: 0 }]), null);
});

test("export draws every block, connector and drawing as SVG", () => {
  const note = { blocks: [block("a", 0, 0, 120, 60, { content: "Start & go" }), block("b", 300, 0, 120, 60, { type: "shape", style: { shape: "diamond", color: "blue" }, content: "Decide" }),
    block("d", 0, 200, 80, 40, { type: "drawing", content: JSON.stringify({ path: "M0 0 L80 40", width: 2 }) })],
  connections: [{ id: "c", from: "a", to: "b", label: "next" }] };
  const { svg, width, height } = canvasSVG(note, { blue: ["#dde9fd", "#1d3f7a"] });
  assert.equal(width, 420 + 64);
  assert.equal(height, 240 + 64);
  assert.match(svg, /Start &amp; go/);
  assert.match(svg, /<polygon[^>]+fill="#dde9fd"/);
  assert.match(svg, /marker-end="url\(#arrow\)"/);
  assert.match(svg, />next</);
  assert.match(svg, /d="M0 0 L80 40"/);
});

test("a large canvas finds what's on screen quickly", () => {
  // 20,000 blocks on a 200 × 100 grid.
  const blocks = [];
  for (let row = 0; row < 100; row++) for (let column = 0; column < 200; column++) blocks.push(block(`${row}-${column}`, column * 260, row * 160, 240, 140));
  const view = { x: 5000, y: 3000, width: 1400, height: 900 };
  let shown;
  const start = performance.now();
  for (let i = 0; i < 60; i++) shown = visibleBlocks(blocks, { ...view, x: view.x + i * 10 });
  const perFrame = (performance.now() - start) / 60;
  assert.ok(shown.length > 20 && shown.length < 200, `${shown.length} on screen`);
  assert.ok(perFrame < 8, `culling took ${perFrame.toFixed(2)} ms a frame`);
  const box = bounds(blocks);
  assert.deepEqual([box.width, box.height], [199 * 260 + 240, 99 * 160 + 140]);
  // Snapping while dragging past 40 neighbours stays well inside a frame.
  const neighbours = shown.slice(0, 40);
  const t = performance.now();
  for (let i = 0; i < 1000; i++) alignment(block("m", 5003 + i, 3007, 240, 140), neighbours);
  assert.ok((performance.now() - t) / 1000 < 1, "alignment per move");
});
