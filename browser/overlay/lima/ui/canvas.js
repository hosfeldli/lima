/* A canvas note: an infinite board of text, stickies, shapes, frames,
 * drawings and connectors. Pan by dragging the background (or scrolling),
 * zoom with ⌘-scroll or a pinch. Moving snaps to the grid and lines up with
 * other blocks (hold ⌥ to move freely). Only blocks near the screen are
 * drawn, so a board of thousands stays quick (canvas-geometry.sys.mjs). */
import { bar, bridge, call, debounce, el, errorText, noteEmbed, onEvent, setPage } from "./lib.js";
import { alignment, bounds, canvasSVG, childPosition, frameAt, snap, strokeBlock, visibleBlocks } from "./canvas-geometry.sys.mjs";

const SVG_NS = "http://www.w3.org/2000/svg";
const TOOLS = [["select", "Select", "V"], ["hand", "Pan", "H"], ["text", "Text", "T"], ["sticky", "Sticky note", "S"], ["shape", "Shape", "R"],
  ["frame", "Frame", "F"], ["connect", "Connector", "C"], ["pen", "Draw", "P"]];
const SHAPES = [["rounded", "Rounded"], ["rectangle", "Rectangle"], ["ellipse", "Ellipse"], ["diamond", "Diamond"], ["pill", "Pill"]];
const SIZES = { text: [240, 96], sticky: [180, 160], shape: [160, 88], frame: [480, 320], flow: [200, 72], code: [280, 140] };
// Export colours: the palette's light fill and ink.
const EXPORT_COLORS = { grey: ["#eeeeee", "#333"], red: ["#fde2e1", "#8a1c1c"], orange: ["#ffe8d1", "#7a3e00"], yellow: ["#fff3b0", "#3d3410"],
  green: ["#dff3df", "#1f5a24"], teal: ["#d6f2ef", "#0f4f4a"], blue: ["#dde9fd", "#1d3f7a"], purple: ["#ece2fb", "#4b2a7a"], pink: ["#fde1ee", "#7a1f4b"], lime: ["#eef5d0", "#46561a"] };

export async function renderCanvasBoard(app, note, shared) {
  const { placement, trashedNotice, renderNote, styleBlock, blockContent, connectorMarkers, edgePoint, styleConnector } = shared;
  let tool = "select";
  let shape = "rounded";
  let snapping = true;
  const selection = new Set();
  let view = { x: 0, y: 0, zoom: 1 };
  const status = el("span", { class: "muted", role: "status" });
  const world = el("div", { class: "canvas-world" });
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "canvas-svg");
  const guides = document.createElementNS(SVG_NS, "g");
  guides.setAttribute("class", "canvas-guides");
  const marquee = el("div", { class: "canvas-marquee", hidden: true });
  const wrap = el("div", { class: "canvas-wrap canvas-board", tabindex: "0", role: "application", "aria-label": "Canvas" }, world, marquee);
  const title = el("input", { class: "note-title", value: note.title, "aria-label": "Title", style: { padding: "10px 16px 4px", fontSize: "18px" } });
  const zoomLabel = el("button", { type: "button", class: "ghost canvas-zoom", title: "Zoom to 100%", onclick: () => zoomTo(1) }, "100%");

  let archived = false;
  const archive = el("button", { class: "ghost", onclick: () =>
    organization.change(() => bridge.browser(archived ? "unarchiveNote" : "archiveNote", { noteId: note.id })) }, "Archive");
  const organization = placement(note.id, status, location => {
    archived = location.archived;
    archive.textContent = archived ? "Restore from archive" : "Archive";
  });
  if (!note.trashedAt) organization.node.append(archive);
  organization.node.classList.add("canvas-meta");

  // MARK: Toolbar
  const toolButtons = TOOLS.map(([id, label, key]) => el("button", { type: "button", class: "fmt canvas-tool", "data-tool": id, title: `${label} (${key})`, "aria-label": label,
    "aria-pressed": String(id === tool), onclick: () => setTool(id) }, el("span", { text: label })));
  const shapeSelect = el("select", { class: "fmt-select", "aria-label": "Shape", title: "Shape", onchange: () => { shape = shapeSelect.value; setTool("shape"); } },
    SHAPES.map(([value, text]) => el("option", { value, text })));
  const snapToggle = el("button", { type: "button", class: "fmt", "aria-pressed": "true", title: "Snap to grid and other blocks (hold ⌥ to move freely)", onclick: () => {
    snapping = !snapping;
    snapToggle.setAttribute("aria-pressed", String(snapping));
  } }, "Snap");
  const exportMenu = el("select", { class: "fmt-select", "aria-label": "Export", title: "Export", onchange: () => { const value = exportMenu.value; exportMenu.value = ""; exportAs(value); } },
    el("option", { value: "", text: "Export…" }), el("option", { value: "svg", text: "SVG image" }), el("option", { value: "png", text: "PNG image" }), el("option", { value: "print", text: "Print or PDF…" }));
  setPage(note.title || "Untitled Canvas", "canvas");
  app.replaceChildren(
    bar("", ...toolButtons, shapeSelect, el("i", { class: "sep" }),
      el("button", { class: "ghost", onclick: addEmbed }, "Embed"),
      el("button", { class: "ghost", onclick: diagram }, "Diagram from Text"),
      el("button", { class: "ghost", onclick: cleanup }, "Clean Up"),
      snapToggle, el("i", { class: "sep" }),
      el("button", { type: "button", class: "ghost", title: "Zoom out (⌘−)", "aria-label": "Zoom out", onclick: () => zoomTo(view.zoom / 1.25) }, "−"), zoomLabel,
      el("button", { type: "button", class: "ghost", title: "Zoom in (⌘+)", "aria-label": "Zoom in", onclick: () => zoomTo(view.zoom * 1.25) }, "+"),
      el("button", { type: "button", class: "ghost", title: "Fit everything (⇧1)", onclick: () => fit() }, "Fit"),
      exportMenu, status,
      el("button", { class: "ghost", onclick: () => history("notes.undo") }, "Undo"),
      el("button", { class: "ghost", onclick: () => history("notes.redo") }, "Redo")),
    trashedNotice(note, () => renderNote(app, note.id)) ?? "",
    title, organization.node, wrap);

  function setTool(id) {
    tool = id;
    for (const button of toolButtons) button.setAttribute("aria-pressed", String(button.dataset.tool === id));
    wrap.dataset.tool = id;
    status.textContent = { connect: "Drag from one block to another", pen: "Draw on the canvas", hand: "Drag to move around" }[id] ?? "";
  }

  // MARK: Edits
  async function apply(edits, label) {
    if (!edits.length) return;
    try {
      note = await call("notes.apply", { id: note.id, edits, author: "user" });
      organization.noteEdited();
      status.textContent = label ?? "";
      draw(true);
    } catch (error) { status.textContent = errorText(error); draw(true); }
  }
  async function history(method) {
    try { note = await call(method, { id: note.id, author: "user" }); draw(true); status.textContent = ""; }
    catch (error) { status.textContent = errorText(error); }
  }
  const byId = () => new Map(note.blocks.map(block => [block.id, block]));
  const topZ = () => note.blocks.reduce((max, block) => Math.max(max, block.z), 0) + 1;

  function newBlock(type, x, y, extra = {}) {
    const [width, height] = SIZES[type] ?? [240, 120];
    const content = { text: "Text", sticky: "", shape: "", frame: "Frame", flow: "Step", code: "// code" }[type] ?? "";
    return { id: crypto.randomUUID(), type, x: snap(x - width / 2), y: snap(y - height / 2), width, height, z: type === "frame" ? 0 : topZ(), content,
      ...(type === "shape" ? { style: { shape } } : type === "sticky" ? { style: { color: "yellow" } } : {}), ...extra };
  }
  async function add(type, at = centre(), { edit = true } = {}) {
    const block = newBlock(type, at.x, at.y);
    const frame = type === "frame" ? null : frameAt(block, note.blocks.filter(other => other.type === "frame"));
    if (frame) block.groupID = frame.id;
    await apply([{ addBlock: { _0: block } }]);
    select([block.id]);
    if (edit && type !== "frame") editBlock(block.id);
    return block;
  }
  const centre = () => ({ x: view.x + wrap.clientWidth / 2 / view.zoom, y: view.y + wrap.clientHeight / 2 / view.zoom });

  function addEmbed() {
    const value = window.prompt("Paste an HTTPS or local preview URL");
    if (!value) return;
    const card = noteEmbed(value.trim());
    if (!card) { status.textContent = "Enter an HTTPS or local preview URL."; return; }
    const { x, y } = centre();
    apply([{ addBlock: { _0: { id: crypto.randomUUID(), type: "text", x: snap(x - 260), y: snap(y - 210), width: 520, height: 420, z: topZ(), content: "::embed " + card.dataset.noteEmbed } } }]);
  }
  async function diagram() {
    const spec = prompt("Describe the flow, one chain per line (for example Idea -> Plan -> Ship)");
    if (!spec) return;
    const edits = await call("notes.generateDiagram", { id: note.id, spec });
    apply(edits, `Added ${edits.filter(edit => edit.addBlock).length} nodes`);
  }
  async function cleanup() {
    const report = await call("notes.cleanupLayout", { id: note.id });
    const summary = `${report.overlaps.length} overlaps, ${report.duplicates.length} duplicates, ${report.misaligned.length} off-grid, ${report.disconnected.length} disconnected`;
    if (!report.edits.length) { status.textContent = `Layout is clean (${summary})`; return; }
    if (confirm(`Clean up: ${summary}.\nMove ${report.edits.length} blocks? (Undo restores the layout.)`)) apply(report.edits, "Cleaned up");
  }

  // MARK: Mind maps and flowcharts: Tab adds a connected idea, Return a sibling.
  async function addConnected(kind) {
    const [id] = selection;
    const map = byId();
    const from = map.get(id);
    if (!from) return;
    const parentLink = note.connections.find(connection => connection.to === id);
    const parent = kind === "sibling" && parentLink ? map.get(parentLink.from) : from;
    const children = note.connections.filter(connection => connection.from === parent.id).map(connection => map.get(connection.to)).filter(Boolean);
    const spot = kind === "sibling" && !parentLink ? { x: from.x, y: from.y + from.height + 24 } : childPosition(parent, children);
    const type = from.type === "sticky" ? "sticky" : from.type === "shape" ? "shape" : "flow";
    const block = { ...newBlock(type, 0, 0), x: snap(spot.x), y: snap(spot.y), width: from.width, height: from.height, style: from.style, content: "", groupID: from.groupID };
    const edits = [{ addBlock: { _0: block } }];
    if (kind === "child" || parentLink) edits.push({ connect: { _0: { id: crypto.randomUUID(), from: parent.id, to: block.id } } });
    await apply(edits);
    select([block.id]);
    editBlock(block.id);
  }

  // MARK: Selection, frames and grouping
  function select(ids, { toggle = false } = {}) {
    if (!toggle) selection.clear();
    for (const id of ids) { if (toggle && selection.has(id)) selection.delete(id); else selection.add(id); }
    for (const node of world.querySelectorAll(".block")) node.classList.toggle("selected", selection.has(node.dataset.id));
  }
  /** The blocks a move takes along: the selection, and what's in a selected frame. */
  function moving() {
    const ids = new Set(selection);
    for (const block of note.blocks) if (block.groupID && ids.has(block.groupID)) ids.add(block.id);
    return note.blocks.filter(block => ids.has(block.id));
  }
  function groupSelection() {
    const chosen = note.blocks.filter(block => selection.has(block.id) && block.type !== "frame");
    if (!chosen.length) return;
    const box = bounds(chosen);
    const frame = { id: crypto.randomUUID(), type: "frame", x: snap(box.x - 24), y: snap(box.y - 48), width: snap(box.width + 48), height: snap(box.height + 72), z: 0, content: "Group" };
    apply([{ addBlock: { _0: frame } }, ...chosen.map(block => ({ setBlockGroup: { id: block.id, group: frame.id } }))], "Grouped in a frame");
    select([frame.id]);
  }
  function ungroupSelection() {
    const frames = note.blocks.filter(block => selection.has(block.id) && block.type === "frame");
    if (!frames.length) return;
    const ids = new Set(frames.map(frame => frame.id));
    apply([...note.blocks.filter(block => ids.has(block.groupID)).map(block => ({ setBlockGroup: { id: block.id, group: null } })),
      ...frames.map(frame => ({ removeBlock: { id: frame.id } }))], "Ungrouped");
  }
  function removeSelection() {
    if (!selection.size) return;
    apply([...selection].map(id => ({ removeBlock: { id } })), selection.size === 1 ? "Deleted" : `Deleted ${selection.size}`);
    selection.clear();
  }
  function duplicateSelection() {
    const copies = note.blocks.filter(block => selection.has(block.id)).map(block => ({ ...block, id: crypto.randomUUID(), x: block.x + 24, y: block.y + 24, z: topZ() }));
    if (!copies.length) return;
    apply(copies.map(block => ({ addBlock: { _0: block } })), "Duplicated");
    select(copies.map(block => block.id));
  }
  function nudge(dx, dy) {
    const blocks = moving();
    if (blocks.length) apply(blocks.map(block => ({ moveBlock: { id: block.id, x: block.x + dx, y: block.y + dy, width: block.width, height: block.height } })));
  }

  // MARK: Drawing
  const nodes = new Map(); // block id → { node, key }
  let frame = 0;
  function draw(changed = false) {
    if (changed) for (const [id, entry] of nodes) if (!note.blocks.some(block => block.id === id && JSON.stringify(block) === entry.key)) { entry.node.remove(); nodes.delete(id); }
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(paint);
  }
  function paint() {
    world.style.transform = `translate(${-view.x * view.zoom}px, ${-view.y * view.zoom}px) scale(${view.zoom})`;
    wrap.style.backgroundSize = `${16 * view.zoom}px ${16 * view.zoom}px`;
    wrap.style.backgroundPosition = `${-view.x * view.zoom}px ${-view.y * view.zoom}px`;
    zoomLabel.textContent = `${Math.round(view.zoom * 100)}%`;
    const shown = visibleBlocks(note.blocks, { x: view.x, y: view.y, width: wrap.clientWidth / view.zoom, height: wrap.clientHeight / view.zoom });
    const keep = new Set(shown.map(block => block.id));
    for (const [id, entry] of nodes) if (!keep.has(id)) { entry.node.remove(); nodes.delete(id); }
    for (const block of shown.sort((a, b) => (a.type === "frame" ? -1 : 0) - (b.type === "frame" ? -1 : 0) || a.z - b.z)) {
      const key = JSON.stringify(block);
      const existing = nodes.get(block.id);
      if (existing?.key === key) continue;
      const node = blockNode(block);
      if (existing) existing.node.replaceWith(node); else world.append(node);
      nodes.set(block.id, { node, key });
    }
    // Stacking follows z (frames underneath).
    for (const block of shown) { const entry = nodes.get(block.id); if (entry) entry.node.style.zIndex = block.type === "frame" ? "0" : String(1 + block.z); }
    drawConnectors();
    wrap.dataset.blocks = String(note.blocks.length);
    wrap.dataset.drawn = String(nodes.size);
  }
  function drawConnectors() {
    const box = bounds(note.blocks);
    svg.setAttribute("style", `left:${box.x - 200}px;top:${box.y - 200}px;width:${box.width + 400}px;height:${box.height + 400}px`);
    svg.setAttribute("viewBox", `${box.x - 200} ${box.y - 200} ${box.width + 400} ${box.height + 400}`);
    svg.replaceChildren();
    connectorMarkers(svg);
    svg.append(guides);
    const map = byId();
    for (const connection of note.connections) {
      const a = map.get(connection.from), b = map.get(connection.to);
      if (!a || !b) continue;
      const line = document.createElementNS(SVG_NS, "line");
      const [[x1, y1], [x2, y2]] = [edgePoint(a, b), edgePoint(b, a)];
      for (const [name, value] of Object.entries({ x1, y1, x2, y2 })) line.setAttribute(name, value);
      line.setAttribute("class", "canvas-link");
      styleConnector(line, connection);
      svg.append(line);
      if (connection.label) {
        const text = document.createElementNS(SVG_NS, "text");
        text.setAttribute("x", (x1 + x2) / 2); text.setAttribute("y", (y1 + y2) / 2 - 6);
        text.setAttribute("fill", "currentColor"); text.setAttribute("font-size", "12"); text.setAttribute("text-anchor", "middle");
        text.textContent = connection.label;
        svg.append(text);
      }
    }
    if (svg.parentNode !== world) world.prepend(svg);
  }
  function blockNode(block) {
    const node = el("div", { class: `block ${block.type}${selection.has(block.id) ? " selected" : ""}`, tabindex: "0", "data-id": block.id,
      style: { left: `${block.x}px`, top: `${block.y}px`, width: `${block.width}px`, height: `${block.height}px` } });
    styleBlock(node, block);
    if (block.type === "drawing") {
      let stroke = { path: "", color: null, width: 2 };
      try { stroke = { ...stroke, ...JSON.parse(block.content) }; } catch {}
      const drawing = document.createElementNS(SVG_NS, "svg");
      drawing.setAttribute("viewBox", `0 0 ${block.width} ${block.height}`);
      drawing.setAttribute("class", "canvas-drawing");
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", stroke.path);
      path.setAttribute("stroke-width", String(stroke.width || 2));
      if (stroke.color) path.style.stroke = `var(--canvas-${stroke.color}-ink)`;
      drawing.append(path);
      node.append(drawing);
    } else node.append(...blockContent(block));
    node.append(el("div", { class: "resize", "aria-hidden": "true" }));
    node.addEventListener("lima-embed-remove", () => { selection.clear(); selection.add(block.id); removeSelection(); });
    node.addEventListener("dblclick", event => { if (!event.target.closest(".note-embed")) editBlock(block.id); });
    return node;
  }
  function editBlock(id) {
    const block = byId().get(id);
    const node = nodes.get(id)?.node;
    if (!block || !node || ["image", "card", "drawing"].includes(block.type)) return;
    const field = el("textarea", { class: "canvas-edit", "aria-label": "Block text", spellcheck: "true" });
    field.value = block.type === "frame" ? block.content : block.content;
    node.replaceChildren(field);
    field.focus();
    field.select();
    const done = commit => {
      field.removeEventListener("blur", blur);
      if (commit && field.value !== block.content) apply([{ updateBlockContent: { id, content: field.value } }]);
      else { nodes.delete(id); node.remove(); draw(); }
      wrap.focus({ preventScroll: true });
    };
    const blur = () => done(true);
    field.addEventListener("blur", blur);
    field.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.key === "Escape") { event.preventDefault(); done(false); }
      if (event.key === "Enter" && (event.metaKey || block.type === "frame" || block.type === "shape" || block.type === "flow")) { event.preventDefault(); done(true); }
      if (event.key === "Tab") { event.preventDefault(); done(true); setTimeout(() => addConnected(event.shiftKey ? "sibling" : "child"), 0); }
    });
  }

  // MARK: Pointer
  const toCanvas = event => {
    const rect = wrap.getBoundingClientRect();
    return { x: view.x + (event.clientX - rect.left) / view.zoom, y: view.y + (event.clientY - rect.top) / view.zoom };
  };
  let spaceDown = false;
  wrap.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.target.closest("textarea, .note-embed button, .note-embed iframe")) return;
    wrap.focus({ preventScroll: true });
    const start = toCanvas(event);
    const target = event.target.closest(".block");
    const block = target && byId().get(target.dataset.id);
    // Panning: the Pan tool, Space held, or the background with Select.
    if (tool === "hand" || spaceDown || (!block && tool === "select" && event.altKey)) return pan(event);
    if (tool === "pen") return pen(event, start);
    if (["text", "sticky", "shape", "frame"].includes(tool)) { add(tool, start); setTool("select"); return; }
    if (tool === "connect") return connect(event, block);
    if (!block) {
      if (!event.shiftKey) select([]);
      return marqueeSelect(event, start);
    }
    if (event.target.classList.contains("resize")) return resize(event, block);
    if (!selection.has(block.id)) select([block.id], { toggle: event.shiftKey });
    else if (event.shiftKey) { select([block.id], { toggle: true }); return; }
    move(event, start, block);
  });
  function pan(event) {
    const origin = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y };
    wrap.setPointerCapture(event.pointerId);
    wrap.classList.add("panning");
    const step = e => { view.x = origin.vx - (e.clientX - origin.x) / view.zoom; view.y = origin.vy - (e.clientY - origin.y) / view.zoom; draw(); };
    const end = () => { wrap.removeEventListener("pointermove", step); wrap.classList.remove("panning"); };
    wrap.addEventListener("pointermove", step);
    wrap.addEventListener("pointerup", end, { once: true });
    wrap.addEventListener("pointercancel", end, { once: true });
  }
  function move(event, start, block) {
    const group = moving();
    const others = note.blocks.filter(other => !group.includes(other) && visibleBlocks([other], { x: view.x, y: view.y, width: wrap.clientWidth / view.zoom, height: wrap.clientHeight / view.zoom }).length);
    const origins = new Map(group.map(item => [item.id, { x: item.x, y: item.y }]));
    let delta = { x: 0, y: 0 };
    wrap.setPointerCapture(event.pointerId);
    const step = e => {
      const at = toCanvas(e);
      let dx = at.x - start.x, dy = at.y - start.y;
      guides.replaceChildren();
      if (snapping && !e.altKey) {
        const lead = origins.get(block.id);
        const aligned = alignment({ x: lead.x + dx, y: lead.y + dy, width: block.width, height: block.height }, others, { threshold: 6 / view.zoom });
        dx += aligned.dx; dy += aligned.dy;
        for (const guide of aligned.guides) {
          const line = document.createElementNS(SVG_NS, "line");
          const coords = guide.axis === "x" ? { x1: guide.at, x2: guide.at, y1: guide.from, y2: guide.to } : { y1: guide.at, y2: guide.at, x1: guide.from, x2: guide.to };
          for (const [name, value] of Object.entries(coords)) line.setAttribute(name, value);
          line.setAttribute("class", "canvas-guide");
          guides.append(line);
        }
      }
      delta = { x: dx, y: dy };
      for (const item of group) {
        const node = nodes.get(item.id)?.node;
        if (node) node.style.transform = `translate(${dx}px, ${dy}px)`;
      }
    };
    const end = () => {
      wrap.removeEventListener("pointermove", step);
      guides.replaceChildren();
      for (const item of group) { const node = nodes.get(item.id)?.node; if (node) node.style.transform = ""; }
      if (Math.abs(delta.x) + Math.abs(delta.y) < 1) return;
      const frames = note.blocks.filter(other => other.type === "frame" && !group.includes(other));
      const edits = [];
      for (const item of group) {
        const origin = origins.get(item.id);
        const moved = { ...item, x: Math.round(origin.x + delta.x), y: Math.round(origin.y + delta.y) };
        edits.push({ moveBlock: { id: item.id, x: moved.x, y: moved.y, width: item.width, height: item.height } });
        // Dropped into (or out of) a frame: it joins (or leaves) it.
        if (item.type !== "frame" && selection.has(item.id)) {
          const into = frameAt(moved, frames)?.id ?? null;
          if ((item.groupID ?? null) !== into) edits.push({ setBlockGroup: { id: item.id, group: into } });
        }
      }
      apply(edits);
    };
    wrap.addEventListener("pointermove", step);
    wrap.addEventListener("pointerup", end, { once: true });
    wrap.addEventListener("pointercancel", end, { once: true });
  }
  function resize(event, block) {
    const node = nodes.get(block.id)?.node;
    const origin = { x: event.clientX, y: event.clientY };
    let size = { width: block.width, height: block.height };
    wrap.setPointerCapture(event.pointerId);
    const step = e => {
      size = { width: Math.max(40, block.width + (e.clientX - origin.x) / view.zoom), height: Math.max(30, block.height + (e.clientY - origin.y) / view.zoom) };
      if (snapping && !e.altKey) size = { width: snap(block.x + size.width) - block.x, height: snap(block.y + size.height) - block.y };
      if (node) { node.style.width = `${size.width}px`; node.style.height = `${size.height}px`; }
    };
    const end = () => {
      wrap.removeEventListener("pointermove", step);
      if (size.width !== block.width || size.height !== block.height) apply([{ moveBlock: { id: block.id, x: block.x, y: block.y, width: Math.round(size.width), height: Math.round(size.height) } }]);
    };
    wrap.addEventListener("pointermove", step);
    wrap.addEventListener("pointerup", end, { once: true });
    wrap.addEventListener("pointercancel", end, { once: true });
  }
  function marqueeSelect(event, start) {
    const rect = wrap.getBoundingClientRect();
    wrap.setPointerCapture(event.pointerId);
    let box = null;
    const step = e => {
      const at = toCanvas(e);
      box = { x: Math.min(start.x, at.x), y: Math.min(start.y, at.y), width: Math.abs(at.x - start.x), height: Math.abs(at.y - start.y) };
      Object.assign(marquee.style, { left: `${(box.x - view.x) * view.zoom}px`, top: `${(box.y - view.y) * view.zoom}px`, width: `${box.width * view.zoom}px`, height: `${box.height * view.zoom}px` });
      marquee.hidden = box.width * view.zoom < 3;
    };
    const end = () => {
      wrap.removeEventListener("pointermove", step);
      marquee.hidden = true;
      if (!box || box.width * view.zoom < 3) return;
      select(note.blocks.filter(block => block.x >= box.x && block.y >= box.y && block.x + block.width <= box.x + box.width && block.y + block.height <= box.y + box.height).map(block => block.id), { toggle: event.shiftKey });
      status.textContent = selection.size ? `${selection.size} selected · ⌘G groups them in a frame` : "";
    };
    void rect;
    wrap.addEventListener("pointermove", step);
    wrap.addEventListener("pointerup", end, { once: true });
    wrap.addEventListener("pointercancel", end, { once: true });
  }
  function connect(event, from) {
    if (!from) return;
    const line = document.createElementNS(SVG_NS, "line");
    line.setAttribute("class", "canvas-link pending");
    const [cx, cy] = [from.x + from.width / 2, from.y + from.height / 2];
    line.setAttribute("x1", cx); line.setAttribute("y1", cy); line.setAttribute("x2", cx); line.setAttribute("y2", cy);
    svg.append(line);
    wrap.setPointerCapture(event.pointerId);
    const step = e => { const at = toCanvas(e); line.setAttribute("x2", at.x); line.setAttribute("y2", at.y); };
    const end = e => {
      wrap.removeEventListener("pointermove", step);
      line.remove();
      const at = toCanvas(e);
      const to = note.blocks.find(block => block.id !== from.id && at.x >= block.x && at.x <= block.x + block.width && at.y >= block.y && at.y <= block.y + block.height && block.type !== "frame");
      if (to) apply([{ connect: { _0: { id: crypto.randomUUID(), from: from.id, to: to.id } } }], "Connected");
    };
    wrap.addEventListener("pointermove", step);
    wrap.addEventListener("pointerup", end, { once: true });
    wrap.addEventListener("pointercancel", () => { wrap.removeEventListener("pointermove", step); line.remove(); }, { once: true });
  }
  function pen(event, start) {
    const points = [start];
    const path = document.createElementNS(SVG_NS, "polyline");
    path.setAttribute("class", "canvas-stroke-live");
    svg.append(path);
    wrap.setPointerCapture(event.pointerId);
    const step = e => {
      for (const sample of e.getCoalescedEvents?.() ?? [e]) points.push(toCanvas(sample));
      path.setAttribute("points", points.map(point => `${point.x},${point.y}`).join(" "));
    };
    const end = () => {
      wrap.removeEventListener("pointermove", step);
      path.remove();
      const stroke = strokeBlock(points);
      if (!stroke) return;
      apply([{ addBlock: { _0: { id: crypto.randomUUID(), type: "drawing", x: Math.round(stroke.x), y: Math.round(stroke.y), width: Math.round(stroke.width), height: Math.round(stroke.height),
        z: topZ(), content: JSON.stringify({ path: stroke.path, width: 2 }) } } }]);
    };
    wrap.addEventListener("pointermove", step);
    wrap.addEventListener("pointerup", end, { once: true });
    wrap.addEventListener("pointercancel", end, { once: true });
  }

  // MARK: Zoom and scroll
  function zoomTo(zoom, around = null) {
    const next = Math.min(4, Math.max(0.1, zoom));
    const point = around ?? { clientX: wrap.getBoundingClientRect().left + wrap.clientWidth / 2, clientY: wrap.getBoundingClientRect().top + wrap.clientHeight / 2 };
    const before = toCanvas(point);
    view.zoom = next;
    const after = toCanvas(point);
    view.x += before.x - after.x;
    view.y += before.y - after.y;
    draw();
  }
  function fit() {
    if (!note.blocks.length) { view = { x: -40, y: -40, zoom: 1 }; draw(); return; }
    const box = bounds(note.blocks);
    const zoom = Math.min(2, Math.max(0.1, Math.min((wrap.clientWidth - 64) / Math.max(1, box.width), (wrap.clientHeight - 64) / Math.max(1, box.height))));
    view = { zoom, x: box.x - (wrap.clientWidth / zoom - box.width) / 2, y: box.y - (wrap.clientHeight / zoom - box.height) / 2 };
    draw();
  }
  wrap.addEventListener("wheel", event => {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) zoomTo(view.zoom * Math.exp(-event.deltaY * 0.01), event);
    else { view.x += event.deltaX / view.zoom; view.y += event.deltaY / view.zoom; draw(); }
  }, { passive: false });
  new ResizeObserver(() => draw()).observe(wrap);

  // MARK: Keys
  wrap.addEventListener("keydown", event => {
    if (event.target !== wrap && event.target.closest?.("textarea, input")) return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (event.key === " ") { spaceDown = true; wrap.classList.add("can-pan"); event.preventDefault(); return; }
    if (mod && key === "z") { event.preventDefault(); if (event.shiftKey || !organization.undo(true)) history(event.shiftKey ? "notes.redo" : "notes.undo"); return; }
    if (mod && key === "a") { event.preventDefault(); select(note.blocks.map(block => block.id)); return; }
    if (mod && key === "d") { event.preventDefault(); duplicateSelection(); return; }
    if (mod && key === "g") { event.preventDefault(); if (event.shiftKey) ungroupSelection(); else groupSelection(); return; }
    if (mod && (key === "=" || key === "+")) { event.preventDefault(); zoomTo(view.zoom * 1.25); return; }
    if (mod && key === "-") { event.preventDefault(); zoomTo(view.zoom / 1.25); return; }
    if (mod && key === "0") { event.preventDefault(); zoomTo(1); return; }
    if (event.shiftKey && event.key === "!") { event.preventDefault(); fit(); return; }
    if (event.key === "Backspace" || event.key === "Delete") { event.preventDefault(); removeSelection(); return; }
    if (event.key === "Escape") { select([]); setTool("select"); return; }
    if (event.key === "Tab" && selection.size === 1) { event.preventDefault(); addConnected(event.shiftKey ? "sibling" : "child"); return; }
    if (event.key === "Enter" && selection.size === 1) { event.preventDefault(); if (event.shiftKey) addConnected("sibling"); else editBlock([...selection][0]); return; }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (arrows && selection.size) { event.preventDefault(); const step = event.shiftKey ? 10 : 1; nudge(arrows[0] * step, arrows[1] * step); return; }
    if (!mod && !event.altKey) {
      const chosen = TOOLS.find(([, , shortcut]) => shortcut.toLowerCase() === key);
      if (chosen) { event.preventDefault(); setTool(chosen[0]); }
    }
  });
  wrap.addEventListener("keyup", event => { if (event.key === " ") { spaceDown = false; wrap.classList.remove("can-pan"); } });

  // MARK: Export
  function download(name, blob) {
    const link = el("a", { href: URL.createObjectURL(blob), download: name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  }
  async function exportAs(kind) {
    if (!kind) return;
    const name = (title.value.trim() || "Canvas").replace(/[\\/:*?"<>|]+/g, "-");
    const { svg: text, width, height } = canvasSVG(note, EXPORT_COLORS);
    if (kind === "svg") return download(`${name}.svg`, new Blob([text], { type: "image/svg+xml" }));
    if (kind === "png") {
      const image = new Image();
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
      try { await image.decode(); } catch { status.textContent = "Couldn't draw the canvas as a picture."; return; }
      const scale = Math.min(2, 8000 / Math.max(width, height));
      const canvas = el("canvas", { width: String(Math.round(width * scale)), height: String(Math.round(height * scale)) });
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(blob => blob && download(`${name}.png`, blob), "image/png");
      return;
    }
    // Print: the whole canvas on one page, as the SVG.
    const sheet = el("div", { class: "canvas-print-sheet" });
    sheet.innerHTML = text;
    document.body.append(sheet);
    document.body.classList.add("printing-canvas");
    const done = () => { sheet.remove(); document.body.classList.remove("printing-canvas"); };
    addEventListener("afterprint", done, { once: true });
    print();
    setTimeout(done, 60_000);
  }

  // MARK: Title and live changes
  const saveTitle = debounce(() => apply([{ setTitle: { _0: title.value || "Untitled Canvas" } }]), 500);
  title.addEventListener("input", saveTitle);
  const unsubscribe = onEvent(message => {
    if (message.event === "notes.changed" && message.data.id === note.id && message.data.revision > note.revision) {
      note = message.data;
      setPage(note.title, "canvas");
      if (document.activeElement !== title) title.value = note.title;
      if (!document.activeElement?.closest?.(".canvas-edit")) draw(true);
    }
  });
  window.addEventListener("pagehide", unsubscribe, { once: true });
  setTool("select");
  requestAnimationFrame(() => { fit(); if (view.zoom > 1) zoomTo(1); });
  /* For tests: the board's state and a way to time drawing. */
  window.limaCanvas = { get view() { return { ...view }; }, fit, zoomTo, select: ids => select(ids), selection: () => [...selection], drawnCount: () => nodes.size,
    paintNow: () => { cancelAnimationFrame(frame); paint(); }, panBy: (dx, dy) => { view.x += dx; view.y += dy; cancelAnimationFrame(frame); paint(); }, addConnected, groupSelection, exportSVG: () => canvasSVG(note, EXPORT_COLORS).svg, setTool, add };
}
