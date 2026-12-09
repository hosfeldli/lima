/* Blocks in the Notes editor: the handle beside each block (drag to move,
 * ⌥-drag to copy, drop at another block's side to put them in columns, click
 * for a menu), ⌘D to duplicate, ⌥⇧↑ and ⌥⇧↓ to move, and block ids
 * (`^ab12cd`) that live embeds point at. Block ids stay at the end of their
 * block and stay unique, however a block is copied. */
import { el, icon } from "./lib.js";
import { newBlockId } from "./note-nodes.sys.mjs";
import { moveBlock } from "./note-extras.js";

/** The top-level block holding the selection: { node, pos, index } or null. */
function currentBlock(state) {
  const { selection } = state;
  if (selection.$from.depth === 0 && selection.node) {
    const index = selection.$from.index(0);
    return { node: selection.node, pos: selection.from, index };
  }
  if (selection.$from.depth < 1) return null;
  const index = selection.$from.index(0);
  return { node: state.doc.child(index), pos: selection.$from.before(1), index };
}

/** A copy of a block without its block ids (a copy gets its own when it needs one). */
function withoutAnchors(PM, node) {
  if (node.isLeaf) return node;
  const children = [];
  node.forEach(child => { if (child.type.name !== "block_anchor") children.push(withoutAnchors(PM, child)); });
  return node.type.create(node.attrs, PM.Fragment.fromArray(children), node.marks);
}

/** ⌘D: the block again, right after it. */
export function duplicateBlock(PM) {
  return (state, dispatch) => {
    const block = currentBlock(state);
    if (!block) return false;
    if (dispatch) {
      const copy = withoutAnchors(PM, block.node);
      const at = block.pos + block.node.nodeSize;
      const offset = state.selection.from - block.pos;
      const tr = state.tr.insert(at, copy);
      tr.setSelection(PM.Selection.near(tr.doc.resolve(Math.min(at + Math.max(1, offset), tr.doc.content.size))));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

/** The textblock a block id goes on: the block itself, a list's first item,
 * or none (a table, code, math: embeds take a line of text). */
function anchorTarget(node, pos) {
  if (node.isTextblock) return { node, pos };
  if (/_list$/.test(node.type.name)) {
    const item = node.firstChild, paragraph = item?.firstChild;
    if (paragraph?.isTextblock) return { node: paragraph, pos: pos + 2 };
  }
  if (node.type.name === "blockquote") return { node, pos };
  return null;
}

/** The block id of the block at `pos`, adding one if it has none. Returns
 * the id, or null when that kind of block can't be embedded. */
export function ensureAnchor(PM, view, pos) {
  const node = view.state.doc.nodeAt(pos);
  const target = node && anchorTarget(node, pos);
  if (!target) return null;
  let existing = null;
  target.node.forEach(child => { if (child.type.name === "block_anchor") existing = child.attrs.id; });
  if (existing) return existing;
  const taken = new Set();
  view.state.doc.descendants(child => { if (child.type.name === "block_anchor") taken.add(child.attrs.id); });
  const id = newBlockId(taken);
  const end = target.pos + target.node.nodeSize - 1;
  view.dispatch(view.state.tr.insert(end, view.state.schema.nodes.block_anchor.create({ id })));
  return id;
}

/** Keeps each block id at the end of its block and unique in the note. */
function anchorPlugin(PM) {
  return new PM.Plugin({
    appendTransaction(transactions, _old, state) {
      if (!transactions.some(tr => tr.docChanged)) return null;
      const anchor = state.schema.nodes.block_anchor;
      const seen = new Set();
      const fixes = [];
      state.doc.descendants((node, pos) => {
        if (!node.isTextblock) return true;
        node.forEach((child, offset, index) => {
          if (child.type !== anchor) return;
          const at = pos + 1 + offset;
          if (seen.has(child.attrs.id)) fixes.push({ kind: "rename", at, node: child });
          else if (index !== node.childCount - 1) fixes.push({ kind: "move", at, end: pos + node.nodeSize - 1, node: child });
          seen.add(child.attrs.id);
        });
        return false;
      });
      if (!fixes.length) return null;
      const tr = state.tr;
      for (const fix of fixes.sort((a, b) => b.at - a.at)) {
        if (fix.kind === "rename") tr.setNodeMarkup(fix.at, null, { id: newBlockId(seen) });
        else { tr.insert(fix.end, fix.node); tr.delete(fix.at, fix.at + 1); }
      }
      return tr.setMeta("addToHistory", false);
    },
  });
}

/** Dropping a dragged block at another block's left or right edge puts the
 * two side by side in columns (a third joins columns already there). */
function besidePlugin(PM, indicator) {
  const EDGE = 0.22;
  const sideAt = (view, event) => {
    const dragged = view.dragging?.node;
    if (!(dragged instanceof PM.NodeSelection) || dragged.$from.depth !== 0 || dragged.node.type.name === "columns") return null;
    const found = view.posAtCoords({ left: event.clientX, top: event.clientY });
    if (!found) return null;
    const $pos = view.state.doc.resolve(found.inside >= 0 ? found.inside : found.pos);
    const index = $pos.depth >= 1 ? $pos.index(0) : found.inside >= 0 ? $pos.index(0) : -1;
    if (index < 0 || index >= view.state.doc.childCount) return null;
    let pos = 0;
    for (let i = 0; i < index; i++) pos += view.state.doc.child(i).nodeSize;
    if (pos === dragged.from) return null;
    const target = view.state.doc.child(index);
    if (target.type.name === "columns" && target.childCount >= 3) return null;
    const dom = view.nodeDOM(pos);
    if (!(dom instanceof Element)) return null;
    const rect = dom.getBoundingClientRect();
    const side = event.clientX < rect.left + rect.width * EDGE ? "left" : event.clientX > rect.right - rect.width * EDGE ? "right" : null;
    return side && { side, pos, target, rect, dragged };
  };
  const hide = () => { indicator.hidden = true; };
  return new PM.Plugin({
    props: {
      handleDOMEvents: {
        dragover(view, event) {
          const spot = sideAt(view, event);
          if (!spot) { hide(); return false; }
          const host = view.dom.parentElement.getBoundingClientRect();
          indicator.style.top = `${spot.rect.top - host.top}px`;
          indicator.style.height = `${spot.rect.height}px`;
          indicator.style.left = `${(spot.side === "left" ? spot.rect.left - 6 : spot.rect.right + 3) - host.left}px`;
          indicator.hidden = false;
          return false;
        },
        dragleave(_view, event) { if (!event.relatedTarget || !indicator.parentElement?.contains(event.relatedTarget)) hide(); return false; },
        drop() { hide(); return false; },
        dragend() { hide(); return false; },
      },
      handleDrop(view, event, _slice, move) {
        const spot = sideAt(view, event);
        hide();
        if (!spot) return false;
        const { schema } = view.state;
        const { side, target, dragged } = spot;
        let { pos } = spot;
        const tr = view.state.tr;
        // ⌥ copies (as any drop does); a copy gets its own block id.
        const moving = withoutAnchors(PM, dragged.node);
        const node = move ? dragged.node : moving;
        if (move) {
          tr.delete(dragged.from, dragged.to);
          pos = tr.mapping.map(pos);
        }
        const column = schema.nodes.column.create(null, node);
        let next;
        if (target.type.name === "columns") {
          const columns = [];
          target.forEach(child => columns.push(child));
          if (side === "left") columns.unshift(column); else columns.push(column);
          next = schema.nodes.columns.create(null, columns);
        } else {
          const other = schema.nodes.column.create(null, target);
          next = schema.nodes.columns.create(null, side === "left" ? [column, other] : [other, column]);
        }
        tr.replaceWith(pos, pos + target.nodeSize, next);
        tr.setSelection(PM.TextSelection.near(tr.doc.resolve(Math.min(pos + 2, tr.doc.content.size))));
        view.dispatch(tr.scrollIntoView());
        event.preventDefault();
        return true;
      },
    },
  });
}

/** The handle and its menu, the keys, and the plugins. */
export function blockTools(PM, { copyLink, status }) {
  const indicator = el("div", { class: "column-drop-indicator", "aria-hidden": "true", hidden: true });
  const duplicate = duplicateBlock(PM);
  const keys = {
    "Mod-d": duplicate,
    "Alt-Shift-ArrowUp": moveBlock(PM, -1), "Alt-Shift-ArrowDown": moveBlock(PM, 1),
  };

  function handle(view) {
    const button = el("button", { type: "button", class: "block-handle", draggable: "true", tabindex: "-1",
      title: "Drag to move, ⌥-drag to copy, drop at a block's side for columns. Click for more.", "aria-label": "Block actions", hidden: true }, "⋮⋮");
    const menu = el("div", { class: "fmt-menu block-menu", role: "menu", hidden: true });
    let pos = null;
    const place = event => {
      if (view.dom.hidden || !menu.hidden) return;
      const found = view.posAtCoords({ left: Math.max(event.clientX, view.dom.getBoundingClientRect().left + 8), top: event.clientY });
      if (!found) return;
      const $pos = view.state.doc.resolve(found.inside >= 0 ? found.inside : found.pos);
      const top = $pos.depth >= 1 ? $pos.before(1) : found.inside >= 0 && $pos.depth === 0 ? found.inside : null;
      if (top === null) return;
      const dom = view.nodeDOM(top);
      if (!(dom instanceof Element)) return;
      pos = top;
      const rect = dom.getBoundingClientRect();
      const host = view.dom.parentElement.getBoundingClientRect();
      button.style.top = `${rect.top - host.top + 2}px`;
      button.hidden = false;
    };
    view.dom.addEventListener("mousemove", place);
    view.dom.parentElement?.addEventListener("mouseleave", event => { if (!menu.contains(event.relatedTarget)) button.hidden = !menu.hidden ? false : true; });
    button.addEventListener("dragstart", event => {
      if (pos === null || !view.state.doc.nodeAt(pos)) return;
      const selection = PM.NodeSelection.create(view.state.doc, pos);
      view.dispatch(view.state.tr.setSelection(selection));
      const slice = selection.content();
      // copyMove: ⌥ while dropping copies instead (ProseMirror's own rule).
      event.dataTransfer.effectAllowed = "copyMove";
      event.dataTransfer.setData("text/plain", selection.node.textContent.slice(0, 200));
      const image = view.nodeDOM(pos);
      if (image instanceof Element) event.dataTransfer.setDragImage(image, 0, 0);
      view.dragging = { slice, move: true, node: selection };
      view.dom.classList.add("dragging-block");
    });
    button.addEventListener("dragend", () => view.dom.classList.remove("dragging-block"));

    const select = () => {
      if (pos === null || !view.state.doc.nodeAt(pos)) return false;
      view.dispatch(view.state.tr.setSelection(PM.NodeSelection.create(view.state.doc, pos)));
      return true;
    };
    const run = command => () => { if (select()) command(view.state, view.dispatch, view); close(); view.focus(); };
    const items = () => [
      ["Duplicate", "⌘D", run(duplicate)],
      ["Move Up", "⌥⇧↑", run(moveBlock(PM, -1))],
      ["Move Down", "⌥⇧↓", run(moveBlock(PM, 1))],
      ["Copy Embed Link", "", () => {
        const at = pos;
        close();
        const id = at === null ? null : ensureAnchor(PM, view, at);
        if (!id) { status("Only text can be embedded in another note: a paragraph, heading, quote or list."); return; }
        copyLink(id);
      }],
      ["Delete", "⌫", run((state, dispatch) => { dispatch(state.tr.deleteSelection()); return true; })],
    ];
    function open() {
      menu.replaceChildren(...items().map(([label, hint, action]) => el("button", { type: "button", class: "fmt-menu-item", role: "menuitem",
        onmousedown: event => event.preventDefault(), onclick: action }, el("span", { text: label }), hint ? el("kbd", { text: hint }) : null)));
      menu.style.top = button.style.top;
      menu.hidden = false;
      button.setAttribute("aria-expanded", "true");
      menu.querySelector("button")?.focus({ preventScroll: true });
    }
    function close() { menu.hidden = true; button.setAttribute("aria-expanded", "false"); }
    button.addEventListener("click", () => (menu.hidden ? open() : close()));
    menu.addEventListener("keydown", event => {
      if (event.key === "Escape") { close(); view.focus(); }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const all = [...menu.querySelectorAll("button")];
        all[(all.indexOf(document.activeElement) + (event.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
      }
    });
    document.addEventListener("mousedown", event => { if (!menu.hidden && !menu.contains(event.target) && event.target !== button) close(); });
    return el("div", { class: "block-handle-layer" }, button, menu, indicator);
  }

  return { keys, plugins: [anchorPlugin(PM), besidePlugin(PM, indicator)], handle, duplicate };
}
