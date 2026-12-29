// A note as it looks (Notebook/NoteReader.swift loads lima-module://lima/note.html).
// The note is read by the Mac's own parser (note-format.sys.mjs) and drawn with
// the Mac editor's own shapes (its schema's toDOM) and blocks (rich-content.js:
// charts, calculators, values; recipe-view.js, tex-mathml), all unchanged; the
// Mac's stylesheets come first and phone-note.css last. window.lima is
// phone-bridge.js, answered by NoteReader.swift.
//
// Only here:
// - what's changed on the page (a box ticked, a value set) goes to the app as
//   the smallest edit of the Markdown (phone-note-edits.js), never the page's own;
// - another device's edit redraws only the blocks it changed, where you are;
// - a tap on the text asks for the editor, there;
// - what's kept on your Mac (a picture's bytes, tabs, live data) says so.
// Nothing in a note runs: text is only ever text, a script is shown as code, and
// the page's policy lets in no script, frame or request from anywhere else.
import { el, icon, noteEmbed, hydrateEmbeds, installEmbedActions } from "./shared/lib.js";
import { artifactFromBlock, evaluateTable, formatValue, linkedValues, noteScope, valueChip, valuesInMarkdown, wireValues } from "./shared/rich-content.js";
import "./shared/recipe-view.js";
import { ARTIFACT_KINDS, openableHref, SCHEMA_SPEC } from "./shared/note-format.sys.mjs";
import { codeTokens, LANGUAGES, languageOf } from "./shared/note-extras.js";
import { drawMath, transclusionView } from "./shared/note-live.js";
import { dueLabel, dueState, taskDue } from "./shared/note-tasks.sys.mjs";
import { columnsOf, isChecked, readMeta } from "./shared/table-data.sys.mjs";
import { blocksOf, paragraphLines, swappedSource, tappedOffset, tickedSource } from "./phone-note-edits.js";

const root = document.documentElement;
const body = document.getElementById("note");
const { nodes: NODES, marks: MARKS } = SCHEMA_SPEC;
const options = { artifact: (kind, source) => !!artifactFromBlock(kind, source, el) };

// Light or dark, as the phone is: theme.css reads lima-theme, as on the Mac.
const dark = matchMedia("(prefers-color-scheme: dark)");
const applyTheme = () => root.setAttribute("lima-theme", dark.matches ? "dark" : "light");
applyTheme();
dark.addEventListener("change", applyTheme);

const tell = message => window.webkit?.messageHandlers?.limaNote?.postMessage(message);
addEventListener("error", event => tell({ error: String(event.message ?? event.error) }));
addEventListener("unhandledrejection", event => tell({ error: String(event.reason?.stack ?? event.reason?.message ?? event.reason) }));

/** The note on the page: its id, and its blocks as { json, source, at, node }. */
let noteId = null;
let blocks = [];

// MARK: Drawing

/** A schema toDOM answer as DOM: [tag, attributes?, …children], 0 for the content. */
function build(spec, fill) {
  if (typeof spec === "string") return document.createTextNode(spec);
  const [tag, second, ...rest] = spec;
  const attributes = second && typeof second === "object" && !Array.isArray(second) ? second : null;
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes ?? {})) if (value !== null && value !== undefined) node.setAttribute(name, value);
  for (const child of attributes ? rest : spec.slice(1)) {
    if (child === 0) fill(node); else node.append(build(child, fill));
  }
  return node;
}

const VIEWS = {
  text: json => {
    let node = document.createTextNode(json.text);
    for (const mark of [...(json.marks ?? [])].reverse()) {
      const inner = node;
      node = build(MARKS[mark.type].toDOM(mark), parent => parent.append(inner));
    }
    return node;
  },
  block_anchor: () => null,

  image({ attrs: { src, alt, width } }) {
    if (src.startsWith("data:image/")) {
      const image = el("img", { alt: alt || "Image", src });
      const node = el("span", { class: "note-image" }, image);
      if (width) node.style.width = width.endsWith("%") ? width : `${width}px`;
      return node;
    }
    // Pictures' bytes stay on the Mac that has them, and one on the web isn't loaded into a note (as on the Mac).
    const web = /^https?:/.test(src);
    const words = [el("strong", { text: alt || "Picture" }), el("small", { text: web ? new URL(src).hostname : "On your Mac" })];
    return el(web ? "a" : "span", { class: "phone-away", ...(web ? { href: src } : { role: "img", "aria-label": `${alt || "Picture"}, on your Mac` }) },
      icon("image"), el("span", {}, ...words));
  },

  value: (json, block) => {
    const chip = valueChip(json.attrs.source, el);
    chip.addEventListener("input", () => swap(block, json, chip.dataset.valueSource ?? ""));
    return chip;
  },

  math_inline: json => math(json.attrs.tex, false),
  math_block: json => el("div", { class: "math-host display" }, math(json.attrs.tex, true)),

  mention: ({ attrs: { kind, id, label } }) => el("a", { class: `note-mention ${kind}`, href: "#", onclick: event => {
    event.preventDefault();
    if (kind === "note") window.lima.openTab(`about:lima?note=${encodeURIComponent(id)}`);
    else tell({ say: `“${label}” is a ${kind} on your Mac` });
  } }, icon(kind === "tab" ? "tab" : kind === "folder" ? "folder" : "note"), el("span", { class: "mention-label", text: label || id })),

  transclusion: json => {
    // The Mac's live embed, for reading: a tap opens the note it comes from.
    const { dom } = transclusionView(null, { selfId: noteId })({ attrs: json.attrs }, null, () => null);
    dom.addEventListener("click", event => {
      if (event.target.closest("a, .transclusion-source")) return;
      event.stopPropagation();
      dom.querySelector(".transclusion-source").click();
    }, true);
    return dom;
  },

  embed: json => {
    const card = noteEmbed(json.attrs.url);
    if (!card) return broken("address", json.attrs.url);
    card.querySelector("[data-embed-action='tab']")?.replaceChildren("Open Page");
    const host = el("div", { class: "embed-host" }, card);
    hydrateEmbeds(host);
    return host;
  },

  artifact: (json, block) => {
    const { kind } = json.attrs;
    if (kind === "lima") {
      const title = artifactFromBlock(kind, json.attrs.source, el)?.querySelector("figcaption")?.textContent;
      return el("div", { class: "phone-away wide" }, icon("lima"), el("span", {}, el("strong", { text: title || "Lima data" }), el("small", { text: "Updates on your Mac" })));
    }
    const figure = artifactFromBlock(kind, json.attrs.source, el);
    if (!figure) return broken(kind, json.attrs.source);
    // The Mac's own map of the world, from the app.
    figure.querySelector(".offline-map-canvas image")?.setAttribute("href", "shared/marks/offline-map.svg");
    figure.addEventListener("input", () => swap(block, json, figure.dataset.artifactSource ?? ""));
    return figure;
  },

  code_block: json => {
    const { language } = json.attrs;
    const text = json.content?.[0]?.text ?? "";
    // A live block whose source can't be read.
    if (ARTIFACT_KINDS.includes(language)) return broken(language, text);
    const known = languageOf(language);
    const code = el("code");
    let last = 0;
    for (const token of codeTokens(text, language)) {
      if (token.from < last) continue;
      code.append(text.slice(last, token.from), el("span", { class: `tok-${token.kind}`, text: text.slice(token.from, token.to) }));
      last = token.to;
    }
    code.append(text.slice(last));
    const copy = el("button", { type: "button", class: "ghost", onclick: () => { window.lima.copy(text); tell({ say: "Copied" }); } }, "Copy");
    return el("div", { class: "phone-code" },
      el("header", {}, el("span", { text: known ? LANGUAGES.find(([value]) => value === known)?.[1] ?? language : "Code" }), copy),
      el("pre", {}, code));
  },

  table: (json, block) => {
    const table = build(NODES.table.toDOM(json), parent => fill(parent, json, block));
    const [first, ...rows] = table.rows;
    const columns = columnsOf([...(first?.cells ?? [])].map(cell => cell.textContent), readMeta(json.attrs?.meta));
    columns.forEach((column, index) => {
      if (column.type !== "checkbox") return;
      for (const row of rows) {
        const cell = row.cells[index];
        const checked = isChecked(cell?.textContent);
        cell?.replaceChildren(el("span", { class: "phone-cell-box", "data-checked": checked, role: "img", "aria-label": checked ? "Yes" : "No" }));
      }
    });
    return el("div", { class: "tableWrapper" }, table);
  },

  list_item: (json, block) => {
    if (json.attrs.checked === null) return build(["li", 0], parent => fill(parent, json, block));
    const box = el("input", { type: "checkbox", checked: json.attrs.checked });
    const text = el("div", { class: "task-text" });
    // A date at a to-do's end is a chip, as on the Mac.
    const [paragraph, ...lists] = json.content;
    const content = [...(paragraph.content ?? [])];
    const end = content.findLastIndex(item => item.type !== "block_anchor");
    const found = content[end]?.type === "text" && !content[end].marks ? taskDue(content[end].text) : { due: null };
    if (found.due) content[end] = { type: "text", text: found.text };
    const line = el("p", {}, content.map(item => draw(item, block)));
    box.setAttribute("aria-label", line.textContent.trim() || "To-do");
    if (found.due) line.append(el("span", { class: `task-due ${json.attrs.checked ? "done" : dueState(found.due)}` }, icon("calendar"), dueLabel(found.due, found.time)));
    text.append(line, ...lists.map(list => draw(list, block)));
    box.addEventListener("change", () => {
      json.attrs.checked = box.checked;
      commit(block, tickedSource(block.source, block.json, box.checked, options));
      const chip = line.querySelector(".task-due");
      if (chip) chip.className = `task-due ${box.checked ? "done" : dueState(found.due)}`;
    });
    return el("li", { class: "task" }, box, text);
  },
};

function math(tex, display) {
  const node = el("span", { class: `note-math${display ? " display" : ""}` });
  drawMath(node, tex, display);
  node.removeAttribute("title");
  return node;
}

/** A block the phone can't draw: what it is, with its source a tap away. */
const broken = (kind, source) => el("div", { class: "phone-away wide" }, icon("note"),
  el("span", {}, el("strong", { text: `This ${kind} can't be shown` }), el("details", {}, el("summary", {}, "Show its text"), el("pre", { text: source }))));

function draw(json, block) {
  if (VIEWS[json.type]) return VIEWS[json.type](json, block);
  return build(NODES[json.type].toDOM(json), parent => fill(parent, json, block));
}
const fill = (parent, json, block) => parent.append(...(json.content ?? []).map(child => draw(child, block)));

/** A top-level block. A paragraph keeps its lines, and the note's first line is its title. */
function drawBlock(block, index) {
  if (block.json.type !== "paragraph") return draw(block.json, block);
  const lines = paragraphLines(block);
  const whole = lines ?? [block.json.content ?? []];
  const run = parts => parts.flatMap((line, at) => [at ? el("br") : null, ...line.map(item => draw(item, block))]);
  if (index) return el("p", {}, run(whole));
  const title = el("h1", { class: "phone-title" }, run(whole.slice(0, 1)));
  return whole.length > 1 ? el("div", { class: "phone-first" }, title, el("p", {}, run(whole.slice(1)))) : title;
}

// MARK: Showing a note

/** Shows a note; what's on the page already stays, and so does your place. */
function show({ id, markdown, at = null }) {
  const same = id === noteId;
  noteId = id;
  const next = blocksOf(markdown, options);
  // The blocks before and after what changed are kept as they're drawn.
  const kept = (a, b) => a && b && a.source === b.source && a.json.type === b.json.type;
  let start = 0, end = 0;
  if (same) {
    while (kept(blocks[start], next[start])) start++;
    // The first is drawn as the title, so it's never a later one moved up, or the other way.
    while (end < Math.min(blocks.length, next.length) - Math.max(start, 1) && kept(blocks.at(-1 - end), next.at(-1 - end))) end++;
  }
  const top = same ? anchor() : null;
  const old = blocks;
  blocks = next.map((block, index) => index < start ? Object.assign(old[index], { at: block.at })
    : index >= next.length - end ? Object.assign(old[index - next.length + old.length], { at: block.at }) : block);
  if (!same || start + end < Math.max(old.length, next.length)) {
    for (const block of old.slice(start, old.length - end)) block.node.remove();
    const after = blocks[next.length - end]?.node ?? null;
    for (let index = start; index < next.length - end; index++) {
      const block = blocks[index];
      try { block.node = drawBlock(block, index); } catch (error) {
        tell({ error: String(error?.stack ?? error) });
        block.node = el("p", { text: block.source });
      }
      body.insertBefore(block.node, after);
    }
  }
  body.classList.toggle("long", blocks.length > 400);
  if (body.limaValuesWired) body.limaRecalc(); else wireValues(body);
  formulas();
  goal = at;
  if (at !== null) goTo(at);
  else if (!same) scrollTo(0, 0);
  else if (top?.node.isConnected) scrollBy(0, top.node.getBoundingClientRect().top - top.y);
}

/** The first block on screen and where it is, to stay by it. */
function anchor() {
  if (scrollY <= 0) return null;
  const block = blocks.find(({ node }) => node.getBoundingClientRect().bottom > 0);
  return block ? { node: block.node, y: block.node.getBoundingClientRect().top } : null;
}

/** The place asked for. A page may be drawn before it has the screen's size, so it
    goes there again as it gets it, until you touch it. */
let goal = null;
addEventListener("resize", () => { if (goal !== null) goTo(goal); });
addEventListener("touchstart", () => { goal = null; }, { passive: true, capture: true });

/** Scrolls so the block holding `at` is on screen (coming back from the editor). */
function goTo(at) {
  const block = blocks.findLast(block => block.at <= at) ?? blocks[0];
  if (!block) return;
  const { top, bottom } = block.node.getBoundingClientRect();
  if (top < 0) scrollBy(0, top - innerHeight / 3);
  // The last block that was on screen (place) is the last again.
  else if (bottom > innerHeight - 60) scrollBy(0, Math.min(top - 20, bottom - innerHeight + 60));
}

/** Cells that start with = show their result, as in the Mac's editor. */
function formulas() {
  for (const table of body.querySelectorAll(".tableWrapper > table")) {
    const cells = [...table.rows].map(row => [...row.cells]);
    for (const cell of cells.flat()) if (cell.limaFormula === undefined) cell.limaFormula = /^\s*=/.test(cell.textContent) ? cell.textContent.trim() : null;
    if (!cells.flat().some(cell => cell.limaFormula)) continue;
    let result;
    try { result = evaluateTable(cells.map(row => row.map(cell => cell.limaFormula ?? cell.textContent)), noteScope(body)); } catch { continue; }
    cells.forEach((row, r) => row.forEach((cell, c) => {
      if (!cell.limaFormula) return;
      const value = result.values[r][c];
      cell.textContent = Number.isFinite(value) ? formatValue(value) : "?";
      cell.classList.add("formula-cell");
      cell.classList.toggle("formula-error", !Number.isFinite(value));
      if (Number.isFinite(value)) cell.dataset.value = String(value); else delete cell.dataset.value;
    }));
  }
}
let formulasSoon = 0;
for (const type of ["input", "change", "lima-recalc"]) body.addEventListener(type, () => { clearTimeout(formulasSoon); formulasSoon = setTimeout(formulas, 60); });

// A value from another note on this phone, as notes.js finds it.
linkedValues.resolve = async (title, name) => {
  const wanted = title.trim().toLowerCase();
  const match = (await window.lima.request("notes.list")).find(note => (note.title ?? "").trim().toLowerCase() === wanted);
  return match ? valuesInMarkdown((await window.lima.request("notes.get", { id: match.id })).markdown ?? "")[name] ?? NaN : NaN;
};

// MARK: Changing the note

/** A block's new source, sent as an edit; the page already shows it. */
function commit(block, source) {
  const before = block.source;
  if (source === before) return;
  block.source = source;
  for (const other of blocks) if (other.at > block.at) other.at += source.length - before.length;
  tell({ edit: { id: noteId, at: block.at, before, after: source } });
}

/** A value or a live block rewrote its own source, as in the Mac's editor. */
function swap(block, json, source) {
  const before = json.attrs.source;
  if (!source || source === before) return;
  json.attrs.source = source;
  commit(block, swappedSource(block.source, block.json, before, source, options));
}

// MARK: Taps

// Theirs, not the editor's.
const CONTROL = "a, button, input, select, textarea, label, summary, details, .note-value, .rich-artifact, .note-embed, .phone-away, .phone-code header, .note-image, .cooking-mode";
let selecting = false;
document.addEventListener("touchstart", () => { selecting = !(getSelection()?.isCollapsed ?? true); }, { passive: true });
document.addEventListener("click", event => {
  const link = event.target.closest?.("a[href]");
  if (link && !link.closest(".note-embed")) {
    const href = link.getAttribute("href");
    if (href.startsWith("lima-attachment:")) { event.preventDefault(); tell({ say: "This file is on your Mac" }); return; }
    if (href !== "#" && openableHref(href)) { event.preventDefault(); window.lima.openTab(href); return; }
    if (href !== "#") event.preventDefault();
    return;
  }
  // A tap that puts away a selection only does that.
  if (selecting || !(getSelection()?.isCollapsed ?? true) || event.target.closest?.(CONTROL)) return;
  tell({ write: offsetAt(event.clientX, event.clientY) });
});

/** Where in the Markdown a point on the page is. */
function offsetAt(x, y) {
  const block = blocks.find(({ node }) => node.getBoundingClientRect().bottom >= y) ?? blocks.at(-1);
  if (!block) return 0;
  if (block.node.getBoundingClientRect().bottom < y) return block.at + block.source.length;
  const caret = document.caretRangeFromPoint?.(x, y);
  if (!caret || !block.node.contains(caret.startContainer)) return block.at + (block.node.getBoundingClientRect().top > y ? 0 : block.source.length);
  const range = document.createRange();
  range.selectNodeContents(block.node);
  range.setEnd(caret.startContainer, caret.startOffset);
  const before = range.toString();
  return block.at + tappedOffset(block.source, before, block.node.textContent.slice(before.length));
}

installEmbedActions();

// The app's calls.
window.limaNote = Object.freeze({
  show,
  /** Where Edit starts: the end of the last block on screen. */
  place() {
    const block = blocks.findLast(({ node }) => node.getBoundingClientRect().bottom <= innerHeight - 60) ?? blocks[0];
    return block ? block.at + block.source.length : 0;
  },
  /** Takes the note off the page (a locked note closing). */
  clear() { noteId = goal = null; blocks = []; body.replaceChildren(); },
});
tell({ ready: true });
