/* A canvas note: an infinite board of text, stickies, shapes, frames,
 * images, links, notes, drawings and connectors, made by hand as easily as
 * an app makes it over MCP (docs/architecture/notes-canvas-parity.md).
 * Double-click to write, paste or drop images, links, tabs and notes, drag
 * from a block's edge dot to connect it, right-click anything for what it
 * can do. Pan by scrolling or dragging the background with Space held,
 * zoom with a pinch or ⌘-scroll. Moving snaps to the grid and lines up with
 * other blocks (hold ⌥ to move freely). Only blocks near the screen are
 * drawn, so a board of thousands stays quick (canvas-geometry.sys.mjs). */
import { bar, bridge, call, debounce, el, errorText, icon, noteEmbed, onEvent, setPage } from "./lib.js";
import { toast } from "./components.js";
import { alignment, bounds, canvasSVG, childPosition, frameAt, snap, strokeBlock, visibleBlocks } from "./canvas-geometry.sys.mjs";
import { CANVAS_MIME, copyBlocks, imageSize, linkMarkdown, noteMarkdown, pasteEdits, readTransfer, textSize } from "./canvas-input.sys.mjs";
import { closeCanvasMenu, menuButton, showCanvasMenu } from "./canvas-menu.js";

const SVG_NS = "http://www.w3.org/2000/svg";
// [id, name, key, what the toolbar shows]: short words keep the toolbar on one row.
const TOOLS = [["select", "Select", "V"], ["hand", "Pan", "H"], ["text", "Text", "T"], ["sticky", "Sticky note", "S", "Sticky"], ["shape", "Shape", "R"],
  ["frame", "Frame", "F"], ["connect", "Connector", "C", "Connect"], ["pen", "Draw", "P"]];
const SHAPES = [["rounded", "Rounded"], ["rectangle", "Rectangle"], ["ellipse", "Ellipse"], ["diamond", "Diamond"], ["pill", "Pill"]];
const COLORS = ["grey", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "lime"];
// The sizes and colours canvas_add gives new items, so a board looks the same whoever made it.
const SIZES = { text: [240, 96], sticky: [200, 200], shape: [200, 112], frame: [640, 440], flow: [200, 72], code: [360, 200] };
const DEFAULT_COLOR = { sticky: "yellow", shape: "blue", frame: "grey" };
const LAYOUTS = [["tidy", "Tidy Up"], ["grid", "Grid"], ["row", "Row"], ["column", "Column"], ["flow", "Flow (along arrows)"]];
// Export colours: the palette's light fill and ink.
const EXPORT_COLORS = { grey: ["#eeeeee", "#333"], red: ["#fde2e1", "#8a1c1c"], orange: ["#ffe8d1", "#7a3e00"], yellow: ["#fff3b0", "#3d3410"],
  green: ["#dff3df", "#1f5a24"], teal: ["#d6f2ef", "#0f4f4a"], blue: ["#dde9fd", "#1d3f7a"], purple: ["#ece2fb", "#4b2a7a"], pink: ["#fde1ee", "#7a1f4b"], lime: ["#eef5d0", "#46561a"] };
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

export async function renderCanvasBoard(app, note, shared) {
  const { placement, trashedNotice, renderNote, styleBlock, blockContent, connectorMarkers, edgePoint, styleConnector } = shared;
  let tool = "select";
  let shape = "rounded";
  let snapping = true;
  const selection = new Set();
  let selectedLink = null;
  let view = { x: 0, y: 0, zoom: 1 };
  let pointer = null; // the last pointer position on the board, in canvas units
  const status = el("span", { class: "muted", role: "status" });
  const world = el("div", { class: "canvas-world" });
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "canvas-svg");
  const guides = document.createElementNS(SVG_NS, "g");
  guides.setAttribute("class", "canvas-guides");
  const marquee = el("div", { class: "canvas-marquee", hidden: true });
  const empty = el("div", { class: "canvas-empty", hidden: true },
    el("strong", { text: "Double-click to write" }),
    el("span", { text: "Paste or drop images, links, tabs and notes · drag from a dot to connect · right-click for more" }));
  const wrap = el("div", { class: "canvas-wrap canvas-board", tabindex: "0", role: "application", "aria-label": "Canvas",
    "aria-description": "Double-click to add text. Right-click or press Shift-F10 for actions." }, world, marquee, empty);
  const title = el("input", { class: "note-title", value: note.title, "aria-label": "Title", style: { padding: "10px 16px 4px", fontSize: "18px" } });
  const zoomLabel = el("button", { type: "button", class: "ghost canvas-zoom", title: "Zoom to 100% (⌘0)", onclick: () => zoomTo(1) }, "100%");
  const imagePicker = el("input", { type: "file", accept: "image/*", multiple: true, hidden: true,
    onchange: () => { const files = [...imagePicker.files]; imagePicker.value = ""; addImages(files, pendingAt ?? centre()); pendingAt = null; } });
  let pendingAt = null; // where Insert → Image… was asked for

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
  const toolButtons = TOOLS.map(([id, label, key, short = label]) => el("button", { type: "button", class: "fmt canvas-tool", "data-tool": id, title: `${label} (${key})`, "aria-label": label,
    "aria-pressed": String(id === tool), onclick: () => setTool(id) }, el("span", { text: short })));
  // Which shape: only while placing shapes.
  const shapeSelect = el("select", { class: "fmt-select", "aria-label": "Shape", title: "Shape", hidden: tool !== "shape", onchange: () => { shape = shapeSelect.value; setTool("shape"); } },
    SHAPES.map(([value, text]) => el("option", { value, text })));
  const exportMenu = menuButton("Export", () => [
    { label: "SVG Image", run: () => exportAs("svg") },
    { label: "PNG Image", run: () => exportAs("png") },
    { label: "Print or PDF…", run: () => exportAs("print") },
  ], { title: "Save the canvas as a picture or PDF", label: "Export" });
  const insertMenu = menuButton("Insert", () => insertItems(centre()), { title: "Add an image, link, note, code or a diagram", label: "Insert" });
  const arrangeMenu = menuButton("Arrange", () => arrangeItems(), { title: "Lay out, restack, group and snap", label: "Arrange" });
  const iconButton = (name, title, run) => el("button", { type: "button", class: "ghost icon-only", title, "aria-label": title.replace(/ \(.*\)$/, ""), onclick: run }, icon(name));
  setPage(note.title || "Untitled Canvas", "canvas");
  app.replaceChildren(
    bar("", ...toolButtons, shapeSelect, el("i", { class: "sep" }),
      insertMenu, arrangeMenu, exportMenu, el("i", { class: "sep" }),
      el("button", { type: "button", class: "ghost", title: "Zoom out (⌘−)", "aria-label": "Zoom out", onclick: () => zoomTo(view.zoom / 1.25) }, "−"), zoomLabel,
      el("button", { type: "button", class: "ghost", title: "Zoom in (⌘+)", "aria-label": "Zoom in", onclick: () => zoomTo(view.zoom * 1.25) }, "+"),
      el("button", { type: "button", class: "ghost", title: "Fit everything (⇧1)", onclick: () => fit() }, "Fit"),
      status,
      iconButton("undo", "Undo (⌘Z)", () => history("notes.undo")),
      iconButton("redo", "Redo (⇧⌘Z)", () => history("notes.redo"))),
    trashedNotice(note, () => renderNote(app, note.id)) ?? "",
    title, organization.node, wrap, imagePicker);

  function setTool(id) {
    tool = id;
    for (const button of toolButtons) button.setAttribute("aria-pressed", String(button.dataset.tool === id));
    shapeSelect.hidden = id !== "shape";
    wrap.dataset.tool = id;
    status.textContent = { connect: "Drag from one block to another", pen: "Draw on the canvas", hand: "Drag to move around",
      text: "Click to place text", sticky: "Click to place a sticky note", shape: "Click to place a shape", frame: "Click to place a frame" }[id] ?? "";
  }

  // MARK: Edits
  async function apply(edits, label, { undoable = false } = {}) {
    if (!edits.length) return false;
    try {
      note = await call("notes.apply", { id: note.id, edits, author: "user" });
      organization.noteEdited();
      status.textContent = undoable ? "" : label ?? "";
      if (undoable && label) toast(label, "ok", "check", { undo: () => history("notes.undo") });
      draw(true);
      return true;
    } catch (error) { status.textContent = errorText(error); draw(true); return false; }
  }
  async function history(method) {
    try { note = await call(method, { id: note.id, author: "user" }); draw(true); status.textContent = ""; }
    catch (error) { status.textContent = errorText(error); }
  }
  const byId = () => new Map(note.blocks.map(block => [block.id, block]));
  const topZ = () => note.blocks.reduce((max, block) => Math.max(max, block.z), 0) + 1;
  const bottomZ = () => note.blocks.reduce((min, block) => Math.min(min, block.z), 0) - 1;
  const selectedBlocks = () => note.blocks.filter(block => selection.has(block.id));

  function newBlock(type, x, y, extra = {}) {
    const [width, height] = SIZES[type] ?? [240, 120];
    const content = { text: "", sticky: "", shape: "", frame: "Frame", flow: "Step", code: "" }[type] ?? "";
    const color = DEFAULT_COLOR[type];
    const style = type === "shape" ? { shape, color } : color ? { color } : null;
    return { id: crypto.randomUUID(), type, x: snap(x - width / 2), y: snap(y - height / 2), width, height, z: type === "frame" ? bottomZ() : topZ(), content,
      ...(style ? { style } : {}), ...extra };
  }
  /** Puts a new block in the frame it lands in, and adds it. */
  async function addBlocks(blocks, label) {
    const frames = note.blocks.filter(other => other.type === "frame");
    for (const block of blocks) if (block.type !== "frame" && !block.groupID) block.groupID = frameAt(block, frames)?.id ?? null;
    const done = await apply(blocks.map(block => ({ addBlock: { _0: block } })), label);
    if (done) select(blocks.map(block => block.id));
    return done;
  }
  async function add(type, at = centre(), { edit = true } = {}) {
    const block = newBlock(type, at.x, at.y);
    await addBlocks([block]);
    if (edit && type !== "frame") editBlock(block.id);
    return block;
  }
  const centre = () => ({ x: view.x + wrap.clientWidth / 2 / view.zoom, y: view.y + wrap.clientHeight / 2 / view.zoom });
  const textBlock = (content, at, extra = {}) => {
    const { width, height } = textSize(content);
    return { id: crypto.randomUUID(), type: "text", x: snap(at.x - width / 2), y: snap(at.y - height / 2), width, height, z: topZ(), content, ...extra };
  };

  // MARK: Images, links, notes and text, pasted or dropped
  async function addImages(files, at) {
    const blocks = [];
    status.textContent = files.length > 1 ? `Adding ${files.length} images…` : "Adding image…";
    for (const [index, file] of files.entries()) {
      if (file.size > 25_000_000) { status.textContent = "That image is larger than 25 MB."; continue; }
      try {
        const { data, width, height } = await encodeImage(file);
        const { id } = await call("notes.attachment.put", { data });
        const size = imageSize(width, height);
        blocks.push({ id: crypto.randomUUID(), type: "image", x: snap(at.x - size.width / 2 + index * 24), y: snap(at.y - size.height / 2 + index * 24),
          ...size, z: topZ() + index, content: id, style: { alt: String(file.name ?? "").replace(/\.[^.]+$/, "") } });
      } catch (error) { status.textContent = errorText(error); }
    }
    if (blocks.length) await addBlocks(blocks, blocks.length > 1 ? `Added ${blocks.length} images` : "Added an image");
  }
  async function bring(items, at) {
    if (!items.length) return;
    const images = items.filter(item => item.kind === "image").map(item => item.file);
    if (images.length) return addImages(images, at);
    if (items[0].kind === "unsupported") { status.textContent = "Only images can go on a canvas. Drop a picture, a link, a tab or a note."; return; }
    if (items[0].kind === "blocks") return pasteBlocks(items[0], at);
    const blocks = [];
    for (const [index, item] of items.slice(0, 50).entries()) {
      const spot = { x: at.x + index * 24, y: at.y + index * 24 };
      if (item.kind === "link") blocks.push(textBlock(linkMarkdown(item.url, item.title), spot));
      else if (item.kind === "text") blocks.push(textBlock(item.text, spot));
      else if (item.kind === "note") {
        const linked = await call("notes.get", { id: item.id }).catch(() => null);
        if (linked && linked.id !== note.id) blocks.push(textBlock(noteMarkdown(linked.title), spot));
      }
    }
    if (blocks.length) await addBlocks(blocks, blocks.length > 1 ? `Added ${blocks.length} items` : "");
  }
  async function pasteBlocks(copied, at) {
    const { edits, ids } = pasteEdits(copied, { at: at && { x: at.x - (bounds(copied.blocks).width / 2), y: at.y - (bounds(copied.blocks).height / 2) }, topZ: topZ() });
    if (await apply(edits, ids.length > 1 ? `Pasted ${ids.length}` : "")) select(ids);
  }
  function addLink(at = centre()) {
    const value = window.prompt("Link address (https://…)");
    if (!value?.trim()) return;
    const items = readTransfer({ types: ["text/plain"], getData: () => value.trim() });
    if (items[0]?.kind !== "link") { status.textContent = "Enter an address that starts with https://"; return; }
    bring(items, at);
  }
  async function addNote(at = centre()) {
    const notes = await call("notes.list", {}).catch(() => []);
    const list = (Array.isArray(notes) ? notes : notes.notes ?? []).filter(entry => entry.id !== note.id).slice(0, 400);
    const field = el("input", { type: "search", class: "canvas-note-search", placeholder: "Find a note", "aria-label": "Find a note", autocomplete: "off" });
    const results = el("div", { class: "canvas-note-results", role: "listbox", "aria-label": "Notes" });
    const sheet = el("div", { class: "canvas-note-picker", role: "dialog", "aria-label": "Put a note on the canvas" }, field, results);
    const close = () => { sheet.remove(); wrap.focus({ preventScroll: true }); };
    const paint = () => {
      const query = field.value.trim().toLowerCase();
      results.replaceChildren(...list.filter(entry => !query || (entry.title ?? "").toLowerCase().includes(query)).slice(0, 8).map(entry =>
        el("button", { type: "button", role: "option", class: "fmt-menu-item", onclick: () => { close(); bring([{ kind: "note", id: entry.id }], at); } },
          el("span"), el("span", { text: entry.title || "Untitled" }), el("span"))));
    };
    field.addEventListener("input", paint);
    sheet.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.key === "Escape") { event.preventDefault(); close(); }
      if (event.key === "Enter") { event.preventDefault(); results.querySelector("button")?.click(); }
      if (event.key === "ArrowDown") { event.preventDefault(); (results.contains(document.activeElement) ? document.activeElement.nextElementSibling : results.firstElementChild)?.focus(); }
      if (event.key === "ArrowUp") { event.preventDefault(); (document.activeElement.previousElementSibling ?? field).focus(); }
    });
    sheet.addEventListener("focusout", () => setTimeout(() => { if (sheet.isConnected && !sheet.contains(document.activeElement)) close(); }, 0));
    app.append(sheet);
    paint();
    field.focus();
  }
  function addEmbed(at = centre()) {
    const value = window.prompt("Paste an HTTPS or local preview URL");
    if (!value) return;
    const card = noteEmbed(value.trim());
    if (!card) { status.textContent = "Enter an HTTPS or local preview URL."; return; }
    apply([{ addBlock: { _0: { id: crypto.randomUUID(), type: "text", x: snap(at.x - 260), y: snap(at.y - 210), width: 520, height: 420, z: topZ(), content: "::embed " + card.dataset.noteEmbed } } }]);
  }
  async function diagram() {
    const spec = prompt("Describe the flow, one chain per line (for example Idea -> Plan -> Ship)");
    if (!spec) return;
    const edits = await call("notes.generateDiagram", { id: note.id, spec });
    apply(edits, `Added ${edits.filter(edit => edit.addBlock).length} nodes`);
  }
  /** Lays out the selection (two or more) or the whole board: the same edits canvas_arrange makes. */
  async function arrange(layout) {
    const ids = selection.size > 1 ? [...selection] : [];
    const frame = selection.size === 1 && selectedBlocks()[0]?.type === "frame" ? [...selection][0] : null;
    try {
      const edits = await call("notes.canvasArrange", { id: note.id, layout, ids, ...(frame ? { frame } : {}) });
      if (!edits.length) { status.textContent = "Already tidy"; return; }
      apply(edits, layout === "tidy" ? "Tidied up" : "Arranged", { undoable: true });
    } catch (error) { status.textContent = errorText(error); }
  }
  /** Bring to Front and the rest: the same edits canvas_order makes. */
  async function restack(to) {
    if (!selection.size) return;
    try { apply(await call("notes.canvasOrder", { id: note.id, ids: [...selection], to })); }
    catch (error) { status.textContent = errorText(error); }
  }

  // MARK: Mind maps and flowcharts: Tab adds a connected idea, Return a sibling.
  async function addConnected(kind, at = null) {
    const [id] = selection;
    const map = byId();
    const from = map.get(id);
    if (!from) return;
    const parentLink = note.connections.find(connection => connection.to === id);
    const parent = kind === "sibling" && parentLink ? map.get(parentLink.from) : from;
    const children = note.connections.filter(connection => connection.from === parent.id).map(connection => map.get(connection.to)).filter(Boolean);
    const spot = at ? { x: at.x - from.width / 2, y: at.y - from.height / 2 } : kind === "sibling" && !parentLink ? { x: from.x, y: from.y + from.height + 24 } : childPosition(parent, children);
    const type = ["sticky", "shape", "text"].includes(from.type) ? from.type : "flow";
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
    if (ids.length || !toggle) setLink(null);
    for (const id of ids) { if (toggle && selection.has(id)) selection.delete(id); else selection.add(id); }
    for (const node of world.querySelectorAll(".block")) node.classList.toggle("selected", selection.has(node.dataset.id));
    wrap.dataset.selected = String(selection.size);
  }
  function setLink(id) {
    selectedLink = id;
    for (const line of svg.querySelectorAll(".canvas-link")) line.classList.toggle("selected", line.dataset.link === id);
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
    const frame = { id: crypto.randomUUID(), type: "frame", x: snap(box.x - 24), y: snap(box.y - 48), width: snap(box.width + 48), height: snap(box.height + 72), z: bottomZ(), content: "Group", style: { color: "grey" } };
    apply([{ addBlock: { _0: frame } }, ...chosen.map(block => ({ setBlockGroup: { id: block.id, group: frame.id } }))], "Grouped in a frame");
    select([frame.id]);
  }
  function ungroupSelection() {
    const frames = note.blocks.filter(block => selection.has(block.id) && block.type === "frame");
    const loose = note.blocks.filter(block => selection.has(block.id) && block.groupID);
    if (!frames.length && !loose.length) return;
    const ids = new Set(frames.map(frame => frame.id));
    apply([...note.blocks.filter(block => ids.has(block.groupID)).map(block => ({ setBlockGroup: { id: block.id, group: null } })),
      ...loose.filter(block => !ids.has(block.groupID)).map(block => ({ setBlockGroup: { id: block.id, group: null } })),
      ...frames.map(frame => ({ removeBlock: { id: frame.id } }))], frames.length ? "Ungrouped" : "Taken out of the frame");
  }
  function removeSelection() {
    if (selectedLink) {
      const id = selectedLink;
      setLink(null);
      apply([{ disconnect: { id } }], "Connector deleted", { undoable: true });
      return;
    }
    if (!selection.size) return;
    // A deleted frame's contents stay, out of the frame (as canvas_delete does).
    const edits = [];
    for (const id of selection) for (const inside of note.blocks) if (inside.groupID === id && !selection.has(inside.id)) edits.push({ setBlockGroup: { id: inside.id, group: null } });
    const count = selection.size;
    edits.push(...[...selection].map(id => ({ removeBlock: { id } })));
    apply(edits, count === 1 ? "Deleted" : `Deleted ${count} items`, { undoable: true });
    selection.clear();
  }
  function duplicateSelection() {
    if (!selection.size) return;
    pasteBlocks(copyBlocks(note, [...selection]), null);
  }
  function nudge(dx, dy) {
    const blocks = moving();
    if (blocks.length) apply(blocks.map(block => ({ moveBlock: { id: block.id, x: block.x + dx, y: block.y + dy, width: block.width, height: block.height } })));
  }
  function setStyle(change) {
    const edits = selectedBlocks().map(block => ({ setBlockStyle: { id: block.id, style: clean({ ...(block.style ?? {}), ...change(block.style ?? {}, block) }) } }));
    apply(edits);
  }
  const clean = style => Object.fromEntries(Object.entries(style).filter(([, value]) => value !== null && value !== undefined && value !== false));
  function setLinkStyle(change) {
    const connection = note.connections.find(entry => entry.id === selectedLink);
    if (connection) apply([{ updateConnection: { _0: clean({ ...connection, ...change(connection) }) } }]);
  }

  // MARK: Clipboard (⌘C, ⌘X, ⌘V and the Edit menu)
  let clipboard = null;
  let pasteExpected = false;
  const editingText = () => document.activeElement?.closest?.("textarea, input, select, [contenteditable='true']");
  const boardFocused = () => wrap.isConnected && !editingText() && (wrap.contains(document.activeElement) || document.activeElement === document.body);
  document.addEventListener("copy", copyOrCut);
  document.addEventListener("cut", copyOrCut);
  function copyOrCut(event) {
    if (!boardFocused() || !selection.size) return;
    clipboard = copyBlocks(note, [...selection]);
    event.clipboardData.setData(CANVAS_MIME, JSON.stringify(clipboard));
    event.clipboardData.setData("text/plain", clipboard.blocks.filter(block => !["image", "drawing", "frame"].includes(block.type)).map(block => block.content).join("\n\n"));
    event.preventDefault();
    status.textContent = `Copied ${plural(clipboard.blocks.length, "item")}`;
  }
  document.addEventListener("paste", event => {
    if (!boardFocused()) return;
    pasteExpected = false;
    event.preventDefault();
    const items = readTransfer(event.clipboardData);
    bring(items.length ? items : clipboard ? [{ kind: "blocks", ...clipboard }] : [], pasteSpot());
  });
  const pasteSpot = () => pointer && inView(pointer) ? pointer : centre();
  const inView = point => point.x >= view.x && point.y >= view.y && point.x <= view.x + wrap.clientWidth / view.zoom && point.y <= view.y + wrap.clientHeight / view.zoom;

  // MARK: Drag and drop from the sidebar, Finder, a page or the Notebook
  wrap.addEventListener("dragover", event => {
    const types = [...event.dataTransfer.types];
    if (!types.some(type => ["Files", "text/uri-list", "text/x-moz-url", "text/plain", "text/lima-note", CANVAS_MIME].includes(type))) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    wrap.classList.add("dropping");
  });
  wrap.addEventListener("dragleave", event => { if (!wrap.contains(event.relatedTarget)) wrap.classList.remove("dropping"); });
  wrap.addEventListener("drop", event => {
    wrap.classList.remove("dropping");
    const items = readTransfer(event.dataTransfer);
    if (!items.length) return;
    event.preventDefault();
    wrap.focus({ preventScroll: true });
    bring(items, toCanvas(event));
  });

  // MARK: Menus (right-click, ⇧F10, the toolbar's Insert and Arrange)
  function insertItems(at) {
    return [
      { label: "Text", key: "T", run: () => add("text", at) },
      { label: "Sticky Note", key: "S", run: () => add("sticky", at) },
      { label: "Shape", key: "R", run: () => add("shape", at) },
      { label: "Frame", key: "F", run: () => add("frame", at) },
      "-",
      { label: "Image…", run: () => { pendingAt = at; imagePicker.click(); } },
      { label: "Link…", run: () => addLink(at) },
      { label: "Note…", run: () => addNote(at) },
      { label: "Code", run: () => addBlocks([{ ...newBlock("code", at.x, at.y), content: "" }]).then(() => editBlock([...selection][0])) },
      { label: "Web Page Preview…", run: () => addEmbed(at) },
      { label: "Diagram from Text…", run: diagram },
    ];
  }
  function arrangeItems() {
    const many = selection.size > 1;
    const scope = many ? "the selection" : selection.size === 1 && selectedBlocks()[0]?.type === "frame" ? "the frame" : "everything";
    return [
      { heading: `Lay out ${scope}` },
      ...LAYOUTS.filter(([id]) => id !== "tidy" || !many).map(([id, label]) => ({ label, run: () => arrange(id) })),
      "-",
      { label: "Bring to Front", key: "⌥⌘]", disabled: !selection.size, run: () => restack("front") },
      { label: "Bring Forward", key: "⌘]", disabled: !selection.size, run: () => restack("forward") },
      { label: "Send Backward", key: "⌘[", disabled: !selection.size, run: () => restack("backward") },
      { label: "Send to Back", key: "⌥⌘[", disabled: !selection.size, run: () => restack("back") },
      "-",
      { label: "Group in a Frame", key: "⌘G", disabled: !selection.size, run: groupSelection },
      { label: "Ungroup", key: "⇧⌘G", disabled: !selectedBlocks().some(block => block.type === "frame" || block.groupID), run: ungroupSelection },
      "-",
      // Hold ⌥ while dragging to move freely either way.
      { label: "Snap to Grid", checked: snapping, run: () => { snapping = !snapping; } },
    ];
  }
  const swatches = (current, run) => ({ label: "Colour", row: COLORS.map(color => ({ color, title: color[0].toUpperCase() + color.slice(1), pressed: current === color, run: () => run(color) })) });
  function blockItems() {
    const blocks = selectedBlocks();
    const one = blocks.length === 1 ? blocks[0] : null;
    const style = one?.style ?? {};
    const shapes = blocks.every(block => block.type === "shape");
    const texty = blocks.some(block => ["text", "sticky", "shape", "frame", "flow"].includes(block.type));
    return [
      one && !["image", "card", "drawing"].includes(one.type) ? { label: "Edit Text", key: "↩", run: () => editBlock(one.id) } : null,
      blocks.some(block => block.type !== "image" && block.type !== "drawing") ? swatches(one ? style.color : null, color => setStyle(() => ({ color }))) : null,
      shapes ? { label: "Shape", row: SHAPES.map(([value, label]) => ({ label: label[0], title: label, pressed: one && (style.shape ?? "rounded") === value, run: () => setStyle(() => ({ shape: value })) })) } : null,
      texty ? { label: "Text", row: [
        { label: "A−", title: "Smaller text", run: () => setStyle(current => ({ fontSize: Math.max(10, (current.fontSize ?? 14) - 2) })) },
        { label: "A+", title: "Bigger text", run: () => setStyle(current => ({ fontSize: Math.min(96, (current.fontSize ?? 14) + 4) })) },
        { label: "B", title: "Bold (⌘B)", pressed: !!style.bold, run: () => setStyle(current => ({ bold: !current.bold })) },
        { label: "⇤", title: "Align left", pressed: style.align === "left", run: () => setStyle(() => ({ align: "left" })) },
        { label: "↔", title: "Centre", pressed: style.align === "center", run: () => setStyle(() => ({ align: "center" })) },
        { label: "⇥", title: "Align right", pressed: style.align === "right", run: () => setStyle(() => ({ align: "right" })) },
      ] } : null,
      "-",
      one && one.type !== "frame" ? { label: "Add Connected Idea", key: "⇥", run: () => addConnected("child") } : null,
      "-",
      { label: "Bring to Front", key: "⌥⌘]", run: () => restack("front") },
      { label: "Bring Forward", key: "⌘]", run: () => restack("forward") },
      { label: "Send Backward", key: "⌘[", run: () => restack("backward") },
      { label: "Send to Back", key: "⌥⌘[", run: () => restack("back") },
      "-",
      blocks.some(block => block.type !== "frame") ? { label: "Group in a Frame", key: "⌘G", run: groupSelection } : null,
      blocks.some(block => block.type === "frame") ? { label: "Ungroup", key: "⇧⌘G", run: ungroupSelection }
        : blocks.some(block => block.groupID) ? { label: "Take Out of Frame", key: "⇧⌘G", run: ungroupSelection } : null,
      selection.size > 1 ? { label: "Arrange in a Grid", run: () => arrange("grid") } : null,
      selection.size > 1 ? { label: "Arrange in a Row", run: () => arrange("row") } : null,
      selection.size > 1 ? { label: "Arrange in a Column", run: () => arrange("column") } : null,
      one?.type === "frame" ? { label: "Arrange What's Inside", run: () => arrange("grid") } : null,
      "-",
      { label: "Copy", key: "⌘C", run: () => { clipboard = copyBlocks(note, [...selection]); status.textContent = `Copied ${plural(clipboard.blocks.length, "item")}`; } },
      { label: "Duplicate", key: "⌘D", run: duplicateSelection },
      { label: blocks.length > 1 ? `Delete ${blocks.length} Items` : "Delete", key: "⌫", run: removeSelection },
    ];
  }
  function linkItems() {
    const connection = note.connections.find(entry => entry.id === selectedLink);
    if (!connection) return [];
    const arrow = connection.arrow ?? "end";
    return [
      { label: connection.label ? "Edit Label" : "Add Label", key: "↩", run: () => editLabel(connection.id) },
      swatches(connection.color, color => setLinkStyle(() => ({ color }))),
      { label: "Dashed", checked: !!connection.dashed, run: () => setLinkStyle(current => ({ dashed: !current.dashed })) },
      { label: "Arrow at the End", checked: arrow === "end", run: () => setLinkStyle(() => ({ arrow: "end" })) },
      { label: "Arrows at Both Ends", checked: arrow === "both", run: () => setLinkStyle(() => ({ arrow: "both" })) },
      { label: "No Arrows", checked: arrow === "none", run: () => setLinkStyle(() => ({ arrow: "none" })) },
      "-",
      { label: "Delete Connector", key: "⌫", run: removeSelection },
    ];
  }
  function boardItems(at) {
    return [
      ...insertItems(at),
      "-",
      { label: "Paste", key: "⌘V", disabled: !clipboard, run: () => pasteBlocks(clipboard, at) },
      { label: "Select All", key: "⌘A", disabled: !note.blocks.length, run: () => select(note.blocks.map(block => block.id)) },
      "-",
      ...LAYOUTS.map(([id, label]) => ({ label: id === "tidy" ? label : `Arrange: ${label}`, disabled: !note.blocks.length, run: () => arrange(id) })),
      { label: "Fit Everything", key: "⇧1", run: fit },
    ];
  }
  function openMenu(at, clientPoint) {
    const items = selectedLink ? linkItems() : selection.size ? blockItems() : boardItems(at);
    showCanvasMenu(items, clientPoint, { label: selectedLink ? "Connector" : selection.size ? "Selection" : "Canvas", restore: wrap });
  }
  wrap.addEventListener("contextmenu", event => {
    if (event.target.closest("textarea, input, .note-embed iframe")) return;
    event.preventDefault();
    const at = toCanvas(event);
    const link = event.target.closest?.(".canvas-link-hit");
    const target = event.target.closest(".block");
    if (link) { select([]); setLink(link.dataset.link); }
    else if (target && !selection.has(target.dataset.id)) select([target.dataset.id]);
    else if (!target) select([]);
    openMenu(at, { x: event.clientX, y: event.clientY });
  });

  // MARK: Drawing
  const nodes = new Map(); // block id → { node, key }
  let frame = 0;
  function draw(changed = false) {
    // A block that has the focus may be redrawn: the board keeps the keys.
    if (document.activeElement?.parentNode === world && document.activeElement.classList.contains("block")) wrap.focus({ preventScroll: true });
    if (changed) {
      for (const [id, entry] of nodes) if (!note.blocks.some(block => block.id === id && JSON.stringify(block) === entry.key)) { entry.node.remove(); nodes.delete(id); }
      // What was deleted (here, by Undo or by an app) leaves the selection.
      const ids = new Set(note.blocks.map(block => block.id));
      for (const id of selection) if (!ids.has(id)) selection.delete(id);
      if (selectedLink && !note.connections.some(connection => connection.id === selectedLink)) selectedLink = null;
    }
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
    const lowest = Math.min(0, ...shown.map(block => block.z));
    for (const block of shown) { const entry = nodes.get(block.id); if (entry) entry.node.style.zIndex = block.type === "frame" ? "0" : String(1 + block.z - lowest); }
    drawConnectors();
    empty.hidden = note.blocks.length > 0;
    wrap.dataset.blocks = String(note.blocks.length);
    wrap.dataset.drawn = String(nodes.size);
    wrap.dataset.selected = String(selection.size);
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
      const [[x1, y1], [x2, y2]] = [edgePoint(a, b), edgePoint(b, a)];
      // A wide, invisible line under the drawn one, so a connector is easy to click.
      const hit = document.createElementNS(SVG_NS, "line");
      const line = document.createElementNS(SVG_NS, "line");
      for (const target of [hit, line]) for (const [name, value] of Object.entries({ x1, y1, x2, y2 })) target.setAttribute(name, value);
      hit.setAttribute("class", "canvas-link-hit");
      hit.dataset.link = connection.id;
      line.setAttribute("class", `canvas-link${connection.id === selectedLink ? " selected" : ""}`);
      line.dataset.link = connection.id;
      styleConnector(line, connection);
      svg.append(hit, line);
      if (connection.label) {
        const text = document.createElementNS(SVG_NS, "text");
        text.setAttribute("x", (x1 + x2) / 2); text.setAttribute("y", (y1 + y2) / 2 - 6);
        text.setAttribute("fill", "currentColor"); text.setAttribute("font-size", "12"); text.setAttribute("text-anchor", "middle");
        text.setAttribute("class", "canvas-link-label");
        text.dataset.link = connection.id;
        text.textContent = connection.label;
        svg.append(text);
      }
    }
    if (svg.parentNode !== world) world.prepend(svg);
  }
  function blockNode(block) {
    const node = el("div", { class: `block ${block.type}${selection.has(block.id) ? " selected" : ""}`, tabindex: "0", "data-id": block.id,
      role: "group", "aria-label": `${{ text: "Text", sticky: "Sticky note", shape: "Shape", frame: "Frame", image: "Image", drawing: "Drawing", code: "Code", flow: "Step", card: "Card" }[block.type] ?? "Block"}${block.type === "image" || block.type === "drawing" ? "" : `: ${String(block.content).slice(0, 60)}`}`,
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
    } else if (block.type === "code") {
      node.append(el("pre", { class: "canvas-code", text: block.content }));
    } else node.append(...blockContent(block));
    if (!block.content && ["text", "sticky", "shape", "code"].includes(block.type)) node.append(el("span", { class: "canvas-placeholder", text: block.type === "code" ? "Code" : "Double-click to write" }));
    node.append(el("div", { class: "resize", "aria-hidden": "true", title: "Drag to resize" }));
    // Drag from a dot on an edge to connect to another block, or to empty space for a new one.
    if (!["frame", "drawing"].includes(block.type)) for (const side of ["n", "e", "s", "w"]) node.append(el("div", { class: "connect-handle", "data-side": side, "aria-hidden": "true", title: "Drag to connect" }));
    node.addEventListener("lima-embed-remove", () => { selection.clear(); selection.add(block.id); removeSelection(); });
    node.addEventListener("dblclick", event => { if (!event.target.closest(".note-embed")) { event.stopPropagation(); editBlock(block.id); } });
    return node;
  }
  function editBlock(id) {
    const block = byId().get(id);
    // A block just added is drawn on the next frame; draw it now to write in it.
    if (block && !nodes.has(id)) { cancelAnimationFrame(frame); paint(); }
    const node = nodes.get(id)?.node;
    if (!block || !node || ["image", "card", "drawing"].includes(block.type)) return;
    closeCanvasMenu();
    const field = el("textarea", { class: "canvas-edit", "aria-label": block.type === "frame" ? "Frame title" : "Block text", spellcheck: block.type === "code" ? "false" : "true",
      placeholder: block.type === "code" ? "Code" : "Type here" });
    field.value = block.content;
    node.replaceChildren(field);
    node.classList.add("editing");
    field.focus();
    field.select();
    const done = commit => {
      field.removeEventListener("blur", blur);
      // An empty text block you never wrote in goes away, as in Freeform.
      if (commit && !field.value.trim() && !block.content && block.type === "text") { apply([{ removeBlock: { id } }]); }
      else if (commit && field.value !== block.content) apply([{ updateBlockContent: { id, content: field.value } }]);
      else { nodes.delete(id); node.remove(); draw(); }
      wrap.focus({ preventScroll: true });
    };
    const blur = () => done(true);
    field.addEventListener("blur", blur);
    field.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.key === "Escape") { event.preventDefault(); done(field.value !== block.content); }
      if (event.key === "Enter" && (event.metaKey || block.type === "frame" || block.type === "shape" || block.type === "flow")) { event.preventDefault(); done(true); }
      if (event.key === "Tab" && block.type !== "code") { event.preventDefault(); done(true); setTimeout(() => addConnected(event.shiftKey ? "sibling" : "child"), 0); }
    });
  }
  function editLabel(linkId) {
    const connection = note.connections.find(entry => entry.id === linkId);
    const map = byId();
    const a = connection && map.get(connection.from), b = connection && map.get(connection.to);
    if (!a || !b) return;
    closeCanvasMenu();
    const [[x1, y1], [x2, y2]] = [edgePoint(a, b), edgePoint(b, a)];
    const field = el("input", { type: "text", class: "canvas-label-edit", "aria-label": "Connector label", maxlength: "80", placeholder: "Label",
      style: { left: `${(x1 + x2) / 2 - 70}px`, top: `${(y1 + y2) / 2 - 16}px` } });
    field.value = connection.label ?? "";
    world.append(field);
    field.focus();
    field.select();
    let finished = false;
    const done = commit => {
      if (finished) return;
      finished = true;
      field.remove();
      const label = field.value.trim();
      if (commit && label !== (connection.label ?? "")) apply([{ updateConnection: { _0: clean({ ...connection, label: label || null }) } }]);
      wrap.focus({ preventScroll: true });
    };
    field.addEventListener("blur", () => done(true));
    field.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.key === "Enter") { event.preventDefault(); done(true); }
      if (event.key === "Escape") { event.preventDefault(); done(false); }
    });
  }

  // MARK: Pointer
  const toCanvas = event => {
    const rect = wrap.getBoundingClientRect();
    return { x: view.x + (event.clientX - rect.left) / view.zoom, y: view.y + (event.clientY - rect.top) / view.zoom };
  };
  let spaceDown = false;
  let pressedLink = null; // a link inside a block opens only when the block was already selected and didn't move
  wrap.addEventListener("pointermove", event => { pointer = toCanvas(event); }, { passive: true });
  wrap.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.target.closest("textarea, input, .note-embed button, .note-embed iframe")) return;
    closeCanvasMenu();
    wrap.focus({ preventScroll: true });
    const start = toCanvas(event);
    const target = event.target.closest(".block");
    const block = target && byId().get(target.dataset.id);
    pressedLink = event.target.closest("a") && block && selection.has(block.id) ? event.target.closest("a") : null;
    // Panning: the Pan tool, Space held, or ⌥-drag on the background.
    if (tool === "hand" || spaceDown || (!block && tool === "select" && event.altKey)) return pan(event);
    if (tool === "pen") return pen(event, start);
    if (["text", "sticky", "shape", "frame"].includes(tool)) { add(tool, start); setTool("select"); return; }
    if (tool === "connect") return connect(event, block);
    if (block && event.target.classList.contains("connect-handle")) { select([block.id]); return connect(event, block); }
    const link = event.target.closest(".canvas-link-hit, .canvas-link-label");
    if (link && !block) { select([]); setLink(link.dataset.link); return; }
    if (!block) {
      if (!event.shiftKey) select([]);
      return marqueeSelect(event, start);
    }
    if (event.target.classList.contains("resize")) return resize(event, block);
    if (!selection.has(block.id)) select([block.id], { toggle: event.shiftKey || event.metaKey });
    else if (event.shiftKey || event.metaKey) { select([block.id], { toggle: true }); return; }
    move(event, start, block);
  });
  // Links in blocks: a click selects the block; a click on a selected one (or ⌘-click) follows the link.
  wrap.addEventListener("click", event => {
    const anchor = event.target.closest?.("a");
    if (!anchor || !wrap.contains(anchor)) return;
    if (event.metaKey || anchor === pressedLink) {
      const href = anchor.getAttribute("href");
      if (/^https?:/.test(href ?? "")) { event.preventDefault(); event.stopPropagation(); bridge.openTab(href); }
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }, true);
  wrap.addEventListener("dblclick", event => {
    if (event.target.closest(".block, textarea, input")) return;
    const link = event.target.closest?.(".canvas-link-hit, .canvas-link-label");
    if (link) { editLabel(link.dataset.link); return; }
    if (tool !== "select") return;
    // Double-click empty space to write there, as in Freeform.
    add("text", toCanvas(event));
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
      if (Math.abs(dx) + Math.abs(dy) > 2) pressedLink = null;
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
      // A click (no drag) on one of several selected blocks selects just that one.
      if (Math.abs(delta.x) + Math.abs(delta.y) < 1) { if (selection.size > 1 && !event.shiftKey && !event.metaKey) select([block.id]); return; }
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
      // ⇧ keeps the proportions (pictures especially).
      if (e.shiftKey) { const ratio = block.width / block.height; size.height = size.width / ratio; }
      if (snapping && !e.altKey && !e.shiftKey) size = { width: snap(block.x + size.width) - block.x, height: snap(block.y + size.height) - block.y };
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
      // Anything the box touches, as in Freeform (a frame only when it's wholly inside).
      const touches = block => block.type === "frame"
        ? block.x >= box.x && block.y >= box.y && block.x + block.width <= box.x + box.width && block.y + block.height <= box.y + box.height
        : block.x < box.x + box.width && box.x < block.x + block.width && block.y < box.y + box.height && box.y < block.y + block.height;
      select(note.blocks.filter(touches).map(block => block.id), { toggle: event.shiftKey });
      status.textContent = selection.size > 1 ? `${selection.size} selected · right-click to arrange or group them` : "";
    };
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
    wrap.classList.add("connecting");
    wrap.setPointerCapture(event.pointerId);
    const startAt = toCanvas(event);
    const targetAt = at => note.blocks.find(block => block.id !== from.id && at.x >= block.x && at.x <= block.x + block.width && at.y >= block.y && at.y <= block.y + block.height && block.type !== "frame");
    let hover = null;
    const step = e => {
      const at = toCanvas(e);
      line.setAttribute("x2", at.x); line.setAttribute("y2", at.y);
      const over = targetAt(at)?.id ?? null;
      if (over !== hover) { nodes.get(hover)?.node.classList.remove("connect-target"); hover = over; nodes.get(hover)?.node.classList.add("connect-target"); }
    };
    const finish = () => { wrap.removeEventListener("pointermove", step); line.remove(); wrap.classList.remove("connecting"); nodes.get(hover)?.node.classList.remove("connect-target"); };
    const end = e => {
      finish();
      const at = toCanvas(e);
      const to = targetAt(at);
      if (to) { apply([{ connect: { _0: { id: crypto.randomUUID(), from: from.id, to: to.id } } }], "Connected"); return; }
      // Dropped on empty space, far enough away: a new connected block there.
      if (Math.hypot(at.x - startAt.x, at.y - startAt.y) > 40 && !note.blocks.some(block => block.type !== "frame" && at.x >= block.x && at.x <= block.x + block.width && at.y >= block.y && at.y <= block.y + block.height)) {
        select([from.id]);
        addConnected("child", at);
      }
    };
    wrap.addEventListener("pointermove", step);
    wrap.addEventListener("pointerup", end, { once: true });
    wrap.addEventListener("pointercancel", finish, { once: true });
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

  // MARK: Zoom and scroll: two fingers pan, a pinch (or ⌘-scroll) zooms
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
    if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
      event.preventDefault();
      const box = selection.size ? bounds(selectedBlocks()) : null;
      const rect = wrap.getBoundingClientRect();
      const at = box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : centre();
      openMenu(at, { x: rect.left + (at.x - view.x) * view.zoom, y: rect.top + (at.y - view.y) * view.zoom });
      return;
    }
    if (mod && key === "z") { event.preventDefault(); if (event.shiftKey || !organization.undo(true)) history(event.shiftKey ? "notes.redo" : "notes.undo"); return; }
    if (mod && key === "a") { event.preventDefault(); select(note.blocks.map(block => block.id)); return; }
    // ⌘C and ⌘X: the system clipboard gets the text (and Lima's copy of the
    // blocks); the board keeps its own copy so ⌘V works even if it doesn't.
    if (mod && (key === "c" || key === "x") && selection.size && !event.shiftKey) {
      event.preventDefault();
      clipboard = copyBlocks(note, [...selection]);
      try { document.execCommand("copy"); } catch {}
      if (key === "x") removeSelection(); else status.textContent = `Copied ${plural(clipboard.blocks.length, "item")}`;
      return;
    }
    if (mod && key === "v" && !event.shiftKey) {
      // The paste event carries what's on the system clipboard; if none comes, paste the board's own copy.
      pasteExpected = true;
      setTimeout(() => { if (pasteExpected && clipboard) bring([{ kind: "blocks", ...clipboard }], pasteSpot()); pasteExpected = false; }, 120);
      return;
    }
    if (mod && key === "d") { event.preventDefault(); duplicateSelection(); return; }
    if (mod && key === "b" && selection.size) { event.preventDefault(); setStyle(current => ({ bold: !current.bold })); return; }
    if (mod && key === "g") { event.preventDefault(); if (event.shiftKey) ungroupSelection(); else groupSelection(); return; }
    if (mod && (event.code === "BracketRight" || event.code === "BracketLeft") && selection.size) {
      event.preventDefault();
      const up = event.code === "BracketRight";
      restack(event.altKey ? (up ? "front" : "back") : (up ? "forward" : "backward"));
      return;
    }
    if (mod && (key === "=" || key === "+")) { event.preventDefault(); zoomTo(view.zoom * 1.25); return; }
    if (mod && key === "-") { event.preventDefault(); zoomTo(view.zoom / 1.25); return; }
    if (mod && key === "0") { event.preventDefault(); zoomTo(1); return; }
    if (event.shiftKey && event.key === "!") { event.preventDefault(); fit(); return; }
    if (event.key === "Backspace" || event.key === "Delete") { event.preventDefault(); removeSelection(); return; }
    if (event.key === "Escape") { select([]); setTool("select"); return; }
    if (event.key === "Tab" && selection.size === 1) { event.preventDefault(); addConnected(event.shiftKey ? "sibling" : "child"); return; }
    if (event.key === "Enter" && selectedLink) { event.preventDefault(); editLabel(selectedLink); return; }
    if (event.key === "Enter" && selection.size === 1) { event.preventDefault(); if (event.shiftKey) addConnected("sibling"); else editBlock([...selection][0]); return; }
    // Return with nothing selected writes a new text in the middle.
    if (event.key === "Enter" && !selection.size && !mod) { event.preventDefault(); add("text"); return; }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (arrows && selection.size) { event.preventDefault(); const step = event.shiftKey ? 10 : 1; nudge(arrows[0] * step, arrows[1] * step); return; }
    if (arrows && !selection.size) { event.preventDefault(); view.x += arrows[0] * 40 / view.zoom; view.y += arrows[1] * 40 / view.zoom; draw(); return; }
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
      if (!document.activeElement?.closest?.(".canvas-edit, .canvas-label-edit")) draw(true);
    }
  });
  window.addEventListener("pagehide", () => { unsubscribe(); closeCanvasMenu(); }, { once: true });
  setTool("select");
  requestAnimationFrame(() => { fit(); if (view.zoom > 1) zoomTo(1); });
  /* For tests: the board's state and a way to time drawing. */
  window.limaCanvas = { get view() { return { ...view }; }, fit, zoomTo, select: ids => select(ids), selection: () => [...selection], drawnCount: () => nodes.size,
    paintNow: () => { cancelAnimationFrame(frame); paint(); }, panBy: (dx, dy) => { view.x += dx; view.y += dy; cancelAnimationFrame(frame); paint(); }, addConnected, groupSelection, exportSVG: () => canvasSVG(note, EXPORT_COLORS).svg, setTool, add,
    toScreen: point => { const rect = wrap.getBoundingClientRect(); return { x: rect.left + (point.x - view.x) * view.zoom, y: rect.top + (point.y - view.y) * view.zoom }; },
    note: () => note, selectLink: id => { select([]); setLink(id); } };
}

/** An image file as PNG base64 for the attachment store, at most 2400 px. */
async function encodeImage(file) {
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    let scale = Math.min(1, 2400 / Math.max(image.width, image.height));
    const context = canvas.getContext("2d");
    for (let attempt = 0; attempt < 8; attempt++, scale *= 0.75) {
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/png").split(",")[1];
      // The bridge accepts a 4 MiB JSON frame, including base64 and metadata.
      if (data && data.length < 3_900_000) return { data, width: image.width, height: image.height };
    }
    throw new Error("This image is too large to add.");
  } finally { image.close(); }
}
