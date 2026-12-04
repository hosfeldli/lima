/* Canvas geometry: snapping, alignment guides, what's on screen, mind-map
 * placement, frames, drawing paths and SVG export. Pure (no DOM), so
 * `browser/tests` runs it in Node and benchmarks it on large canvases. */

export const GRID = 8;

export const snap = (value, grid = GRID) => Math.round(value / grid) * grid;

/** The box around blocks: { x, y, width, height } (empty: all zero). */
export function bounds(blocks) {
  if (!blocks.length) return { x: 0, y: 0, width: 0, height: 0 };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const block of blocks) {
    minX = Math.min(minX, block.x); minY = Math.min(minY, block.y);
    maxX = Math.max(maxX, block.x + block.width); maxY = Math.max(maxY, block.y + block.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Blocks that touch the viewport (in canvas coordinates), with a margin
 * so panning a little doesn't show empty space. Frames always count when
 * any part shows. */
export function visibleBlocks(blocks, view, margin = 200) {
  const left = view.x - margin, top = view.y - margin, right = view.x + view.width + margin, bottom = view.y + view.height + margin;
  return blocks.filter(block => block.x < right && block.x + block.width > left && block.y < bottom && block.y + block.height > top);
}

/** Where a moving box lines up with the others: the nudge that snaps its
 * edges or centre to theirs (within `threshold`) and the guide lines to
 * draw. Without a match on an axis it snaps to the grid instead. */
export function alignment(moving, others, { threshold = 6, grid = GRID } = {}) {
  const xs = box => [box.x, box.x + box.width / 2, box.x + box.width];
  const ys = box => [box.y, box.y + box.height / 2, box.y + box.height];
  let best = { x: null, y: null };
  for (const other of others) {
    for (const [mine, theirs, axis] of [[xs(moving), xs(other), "x"], [ys(moving), ys(other), "y"]]) {
      for (const a of mine) for (const b of theirs) {
        const delta = b - a;
        if (Math.abs(delta) <= threshold && (best[axis] === null || Math.abs(delta) < Math.abs(best[axis].delta))) best[axis] = { delta, at: b, other };
      }
    }
  }
  const dx = best.x ? best.x.delta : snap(moving.x, grid) - moving.x;
  const dy = best.y ? best.y.delta : snap(moving.y, grid) - moving.y;
  const guides = [];
  const span = (a, b, key, size) => [Math.min(a[key], b[key]) - 12, Math.max(a[key] + a[size], b[key] + b[size]) + 12];
  const moved = { ...moving, x: moving.x + dx, y: moving.y + dy };
  if (best.x) { const [from, to] = span(moved, best.x.other, "y", "height"); guides.push({ axis: "x", at: best.x.at, from, to }); }
  if (best.y) { const [from, to] = span(moved, best.y.other, "x", "width"); guides.push({ axis: "y", at: best.y.at, from, to }); }
  return { dx, dy, guides };
}

/** Where a new idea goes in a mind map: a child to the right of its
 * parent, below the children it already has; a sibling below its sibling. */
export function childPosition(parent, children, { gapX = 80, gapY = 24 } = {}) {
  const x = parent.x + parent.width + gapX;
  if (!children.length) return { x, y: parent.y };
  const lowest = children.reduce((low, child) => Math.max(low, child.y + child.height), -Infinity);
  return { x: Math.max(x, Math.min(...children.map(child => child.x))), y: lowest + gapY };
}

/** The frame (a `frame` block) a block's centre falls in, smallest first; null if none. */
export function frameAt(block, frames) {
  const cx = block.x + block.width / 2, cy = block.y + block.height / 2;
  return frames.filter(frame => frame.id !== block.id && cx > frame.x && cx < frame.x + frame.width && cy > frame.y && cy < frame.y + frame.height)
    .sort((a, b) => a.width * a.height - b.width * b.height)[0] ?? null;
}

/** A freehand stroke as a drawing block: its box and an SVG path inside it,
 * smoothed and thinned to at most 400 points. */
export function strokeBlock(points, { padding = 6 } = {}) {
  if (points.length < 2) return null;
  const step = Math.max(1, Math.ceil(points.length / 400));
  const kept = points.filter((_, index) => index % step === 0 || index === points.length - 1);
  const box = bounds(kept.map(point => ({ x: point.x, y: point.y, width: 0, height: 0 })));
  const x = box.x - padding, y = box.y - padding;
  const local = kept.map(point => [Math.round((point.x - x) * 10) / 10, Math.round((point.y - y) * 10) / 10]);
  let d = `M${local[0][0]} ${local[0][1]}`;
  for (let i = 1; i < local.length - 1; i++) {
    const [mx, my] = [(local[i][0] + local[i + 1][0]) / 2, (local[i][1] + local[i + 1][1]) / 2];
    d += ` Q${local[i][0]} ${local[i][1]} ${Math.round(mx * 10) / 10} ${Math.round(my * 10) / 10}`;
  }
  d += ` L${local.at(-1)[0]} ${local.at(-1)[1]}`;
  return { x, y, width: Math.max(12, box.width + padding * 2), height: Math.max(12, box.height + padding * 2), path: d };
}

const escape = text => String(text ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** The words a block shows, as plain text. */
export function blockText(block) {
  if (block.type === "card") { try { const card = JSON.parse(block.content); return [card.title, card.body].filter(Boolean).join("\n"); } catch { return ""; } }
  if (["image", "drawing"].includes(block.type)) return "";
  return String(block.content ?? "").replace(/^::embed\s+/, "").replace(/[#*_`>]/g, "").trim();
}

/** Wraps text to lines of about `width` pixels at `size`. */
function wrap(text, width, size) {
  const perLine = Math.max(4, Math.floor(width / (size * 0.56)));
  const lines = [];
  for (const paragraph of String(text).split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/)) {
      if ((line + " " + word).trim().length > perLine && line) { lines.push(line); line = word; }
      else line = (line + " " + word).trim();
    }
    lines.push(line);
  }
  return lines;
}

/** The canvas as a standalone SVG (light colours): blocks, their words,
 * connectors with arrowheads, and drawings. `colors` maps palette names to
 * [fill, ink]. */
export function canvasSVG(note, colors = {}, { padding = 32 } = {}) {
  const blocks = note.blocks ?? [];
  const box = bounds(blocks);
  const width = Math.ceil(box.width + padding * 2), height = Math.ceil(box.height + padding * 2);
  const ox = padding - box.x, oy = padding - box.y;
  const byId = new Map(blocks.map(block => [block.id, block]));
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="-apple-system, BlinkMacSystemFont, Helvetica, sans-serif">`,
    `<defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path d="M0,0 L8,4 L0,8 z" fill="#555"/></marker></defs>`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`];
  for (const block of [...blocks].sort((a, b) => (a.type === "frame" ? -1 : 0) - (b.type === "frame" ? -1 : 0) || a.z - b.z)) {
    const x = block.x + ox, y = block.y + oy;
    const [fill, ink] = colors[block.style?.color] ?? (block.type === "sticky" ? ["#fff3b0", "#3d3410"] : ["#ffffff", "#242424"]);
    const shape = block.style?.shape ?? (block.type === "shape" ? "rounded" : null);
    if (block.type === "frame") {
      out.push(`<rect x="${x}" y="${y}" width="${block.width}" height="${block.height}" rx="12" fill="${colors[block.style?.color]?.[0] ?? "#f7f7f7"}" stroke="#dedede"/>`);
      out.push(`<text x="${x + 12}" y="${y + 22}" font-size="13" font-weight="600" fill="#515151">${escape(block.content || "Frame")}</text>`);
      continue;
    }
    if (block.type === "drawing") {
      let stroke = { path: "", color: null, width: 2 };
      try { stroke = { ...stroke, ...JSON.parse(block.content) }; } catch {}
      out.push(`<path transform="translate(${x} ${y})" d="${escape(stroke.path)}" fill="none" stroke="${colors[stroke.color]?.[1] ?? "#242424"}" stroke-width="${Number(stroke.width) || 2}" stroke-linecap="round" stroke-linejoin="round"/>`);
      continue;
    }
    if (shape === "ellipse") out.push(`<ellipse cx="${x + block.width / 2}" cy="${y + block.height / 2}" rx="${block.width / 2}" ry="${block.height / 2}" fill="${fill}" stroke="#bdbdbd"/>`);
    else if (shape === "diamond") out.push(`<polygon points="${x + block.width / 2},${y} ${x + block.width},${y + block.height / 2} ${x + block.width / 2},${y + block.height} ${x},${y + block.height / 2}" fill="${fill}" stroke="#bdbdbd"/>`);
    else out.push(`<rect x="${x}" y="${y}" width="${block.width}" height="${block.height}" rx="${shape === "pill" ? block.height / 2 : shape === "rectangle" ? 2 : 8}" fill="${fill}" stroke="#dedede"/>`);
    const size = block.style?.fontSize ?? 14;
    const lines = wrap(blockText(block), block.width - 20, size).slice(0, Math.max(1, Math.floor((block.height - 12) / (size * 1.35))));
    const centered = block.type === "shape" || block.style?.align === "center";
    const top = centered ? y + block.height / 2 - (lines.length - 1) * size * 0.675 + size * 0.35 : y + 10 + size;
    lines.forEach((line, index) => out.push(`<text x="${centered ? x + block.width / 2 : x + 10}" y="${top + index * size * 1.35}" font-size="${size}" ${centered ? 'text-anchor="middle" ' : ""}${block.style?.bold ? 'font-weight="650" ' : ""}fill="${ink}">${escape(line)}</text>`));
  }
  for (const connection of note.connections ?? []) {
    const a = byId.get(connection.from), b = byId.get(connection.to);
    if (!a || !b) continue;
    const [x1, y1] = edgePoint(a, b), [x2, y2] = edgePoint(b, a);
    const arrow = connection.arrow ?? "end";
    out.push(`<line x1="${x1 + ox}" y1="${y1 + oy}" x2="${x2 + ox}" y2="${y2 + oy}" stroke="${colors[connection.color]?.[1] ?? "#555"}" stroke-width="1.5"${connection.dashed ? ' stroke-dasharray="6 4"' : ""}${arrow !== "none" ? ' marker-end="url(#arrow)"' : ""}${arrow === "both" ? ' marker-start="url(#arrow)"' : ""}/>`);
    if (connection.label) out.push(`<text x="${(x1 + x2) / 2 + ox}" y="${(y1 + y2) / 2 + oy - 6}" font-size="12" text-anchor="middle" fill="#515151">${escape(connection.label)}</text>`);
  }
  out.push("</svg>");
  return { svg: out.join("\n"), width, height };
}

/** Where a line from the centre of `a` towards `b` leaves `a`'s box. */
export function edgePoint(a, b) {
  const [cx, cy] = [a.x + a.width / 2, a.y + a.height / 2];
  const [dx, dy] = [b.x + b.width / 2 - cx, b.y + b.height / 2 - cy];
  if (!dx && !dy) return [cx, cy];
  const scale = Math.min(Math.abs(a.width / 2 / (dx || 1e-9)), Math.abs(a.height / 2 / (dy || 1e-9)));
  return [cx + dx * Math.min(1, scale), cy + dy * Math.min(1, scale)];
}
