/* Typed tables in the Notes editor: column types (number, date, choice,
 * checkbox), sort, filter, CSV in and out, and the database views (list,
 * board, calendar) over the table's rows. The table stays a Markdown table;
 * its types and view live on the line above it (table-data.sys.mjs). Every
 * change made in a view is an ordinary edit of the table, so ⌘Z undoes it
 * and the note saves, syncs and reads the same everywhere.
 *
 * Actions sit where you point: a column's handle on its header (sort,
 * filter, type, insert, move, delete), a row's handle on its left edge,
 * the cell's own menu on a right-click (with its formula), and the table's
 * corner menu (views, CSV, delete). Every handle is drawn over the table,
 * so nothing moves when it shows. */
import { el, icon } from "./lib.js";
import { boardLanes, calendarMonth, calendarStart, checkboxText, COLUMN_TYPES, columnsOf, csvToTypedTable, dateOf, FILTER_OPS, guessType,
  freshColumnName, isChecked, moveIndex, numberOf, parseCSV, passesFilter, readMeta, renameColumn, sortOrder, toCSV, VIEW_KINDS, writeMeta } from "./table-data.sys.mjs";

const VIEW_LABELS = { table: "Table", list: "List", board: "Board", calendar: "Calendar" };
const TYPE_LABELS = { text: "Text", number: "Number", date: "Date", choice: "Choice", checkbox: "Checkbox" };

/** The table's cells as text: rows of strings, header first. */
export function tableRows(node) {
  const rows = [];
  node.forEach(row => { const cells = []; row.forEach(cell => cells.push(cell.textContent.trim())); rows.push(cells); });
  return rows;
}

/** Where a node is in the document (node views made by columnResizing
 * don't get a getPos). */
function positionOf(view, node) {
  let found = null;
  view.state.doc.descendants((child, pos) => {
    if (found !== null) return false;
    if (child === node) { found = pos; return false; }
    return child.isBlock && !child.isTextblock;
  });
  return found;
}

/** Edits to one table, each one undoable change. */
function tableEdits(PM, view, getNode) {
  const schema = view.state.schema;
  const where = () => { const node = getNode(); const pos = positionOf(view, node); return pos === null ? null : { node, pos }; };
  const cellPos = (table, pos, r, c) => {
    let at = pos + 1;
    for (let i = 0; i < r; i++) at += table.child(i).nodeSize;
    const row = table.child(r);
    at += 1;
    for (let j = 0; j < c; j++) at += row.child(j).nodeSize;
    return { at, cell: row.child(c) };
  };
  return {
    meta() { return readMeta(getNode().attrs.meta); },
    setMeta(meta) {
      const found = where();
      if (!found) return;
      view.dispatch(view.state.tr.setNodeMarkup(found.pos, null, { ...found.node.attrs, meta: writeMeta(meta) }));
    },
    setCell(r, c, text) {
      const found = where();
      if (!found || r >= found.node.childCount || c >= found.node.child(r).childCount) return;
      const { at, cell } = cellPos(found.node, found.pos, r, c);
      view.dispatch(view.state.tr.replaceWith(at + 1, at + cell.nodeSize - 1, text ? schema.text(text) : PM.Fragment.empty));
    },
    /** Rows (body only) in a new order: `order` holds their old indices. */
    reorder(order, meta) {
      const found = where();
      if (!found) return;
      const rows = [];
      found.node.forEach(row => rows.push(row));
      const next = [rows[0], ...order.map(index => rows[index + 1])];
      const tr = view.state.tr.replaceWith(found.pos + 1, found.pos + found.node.nodeSize - 1, next);
      if (meta) tr.setNodeMarkup(found.pos, null, { ...found.node.attrs, meta: writeMeta(meta) });
      view.dispatch(tr);
    },
    addRows(values) {
      const found = where();
      if (!found || !values.length) return;
      const width = found.node.firstChild.childCount;
      const rows = values.map(cells => schema.nodes.table_row.create(null, Array.from({ length: width }, (_, c) => {
        const text = String(cells[c] ?? "").replace(/\s*\n\s*/g, " ").trim();
        return schema.nodes.table_cell.create(null, text ? schema.text(text) : null);
      })));
      view.dispatch(view.state.tr.insert(found.pos + found.node.nodeSize - 1, rows));
    },
    /** Runs a table command (prosemirror-tables) at a cell: one change. */
    run(r, c, command) {
      if (!where()) return;
      this.focusCell(r, c);
      command(view.state, view.dispatch, view);
      view.focus();
    },
    /** A new column beside column `c` (`after` 0 or 1), its header named. */
    insertColumn(c, after) {
      const found = where();
      if (!found) return;
      const headers = [];
      found.node.firstChild.forEach(cell => headers.push(cell.textContent.trim()));
      const at = c + after;
      const tr = view.state.tr;
      // Last row first, so the earlier rows' positions hold.
      for (let r = found.node.childCount - 1; r >= 0; r--) {
        const row = found.node.child(r);
        const index = Math.min(at, row.childCount);
        let pos = found.pos + 1;
        for (let i = 0; i < r; i++) pos += found.node.child(i).nodeSize;
        pos += 1;
        for (let j = 0; j < index; j++) pos += row.child(j).nodeSize;
        const type = row.child(Math.min(c, row.childCount - 1)).type;
        tr.insert(pos, type.create(null, r === 0 ? schema.text(freshColumnName(headers, at + 1)) : null));
      }
      view.dispatch(tr);
    },
    moveColumn(from, to) {
      const found = where();
      if (!found) return;
      PM.moveTableColumn({ from, to, select: false, pos: found.pos + 1 })(view.state, view.dispatch);
    },
    duplicateRow(r) {
      const found = where();
      if (!found || r < 1 || r >= found.node.childCount) return;
      let pos = found.pos + 1;
      for (let i = 0; i <= r; i++) pos += found.node.child(i).nodeSize;
      view.dispatch(view.state.tr.insert(pos, found.node.child(r).copy(found.node.child(r).content)));
    },
    /** Puts the cursor in a cell (switching to the table view). */
    focusCell(r, c) {
      const found = where();
      if (!found) return;
      const { at } = cellPos(found.node, found.pos, r, c);
      view.dispatch(view.state.tr.setSelection(PM.TextSelection.near(view.state.doc.resolve(at + 1))).scrollIntoView());
      view.focus();
    },
  };
}

/** A small popover by `anchor` (an element, or a point { x, y }) with
 * `content`; closes on Escape or a click outside. */
function popover(anchor, content, { onClose, className = "" } = {}) {
  const box = el("div", { class: `table-popover ${className}`.trim(), role: "dialog" }, content);
  document.body.append(box);
  const rect = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, bottom: anchor.y };
  box.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - box.offsetWidth - 8))}px`;
  box.style.top = `${Math.max(8, Math.min(rect.bottom + 4, innerHeight - box.offsetHeight - 8))}px`;
  const close = () => { box.remove(); document.removeEventListener("mousedown", outside, true); document.removeEventListener("keydown", key, true); onClose?.(); };
  const outside = event => { if (!box.contains(event.target) && event.target !== anchor && !anchor.contains?.(event.target)) close(); };
  const key = event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } };
  document.addEventListener("mousedown", outside, true);
  document.addEventListener("keydown", key, true);
  box.querySelector("input, select, button:not([disabled])")?.focus();
  return { box, close };
}

/** A menu of actions in a popover: items are { label, icon, action, run,
 * disabled, checked, danger }, "-" for a line, or { heading }. ↑ and ↓
 * move between items; Escape closes; the editor keeps its selection. */
function actionMenu(anchor, items, { onClose } = {}) {
  let pop;
  const list = el("div", { class: "table-menu", role: "menu" }, items.filter(Boolean).map(item => {
    if (item === "-") return el("i", { class: "fmt-menu-sep", role: "separator" });
    if (item.heading) return el("p", { class: "table-menu-heading", text: item.heading });
    const checkable = item.checked !== undefined;
    return el("button", { type: "button", class: `fmt-menu-item${item.danger ? " danger" : ""}`, role: checkable ? "menuitemradio" : "menuitem",
      "data-action": item.action, disabled: item.disabled ? "" : null, ...(checkable ? { "aria-checked": String(!!item.checked) } : {}),
      onmousedown: event => event.preventDefault(),
      onclick: () => { pop.close(); item.run(); } },
    item.icon ? icon(item.icon) : el("span", { class: "fmt-menu-blank" }), el("span", { text: item.label }),
    checkable && item.checked ? icon("check", "icon table-menu-check") : null);
  }));
  list.addEventListener("keydown", event => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const buttons = [...list.querySelectorAll("button:not([disabled])")];
    buttons[(buttons.indexOf(document.activeElement) + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
  });
  pop = popover(anchor, list, { onClose, className: "table-menu-popover" });
  return pop;
}

const SORT_LABELS = { asc: "Sort A → Z", desc: "Sort Z → A" };
const NUMBER_SORT_LABELS = { asc: "Sort 1 → 9", desc: "Sort 9 → 1" };
const DATE_SORT_LABELS = { asc: "Sort Oldest First", desc: "Sort Newest First" };

/** The table's node view: the table with its handles (a column's, a row's
 * and the table's corner menu, drawn over it so they take no room), and the
 * other views. */
export function typedTableView(PM, { status }) {
  return class TypedTableView extends PM.TableView {
    constructor(node, cellMinWidth, view) {
      super(node, cellMinWidth);
      this.view = view;
      this.edits = tableEdits(PM, view, () => this.node);
      this.month = null;
      this.target = { r: 0, c: 0 };
      this.open = null;
      const handle = (className, label, onclick) => el("button", { type: "button", class: `table-handle ${className}`, title: label, "aria-label": label,
        "aria-haspopup": "menu", "aria-expanded": "false", onmousedown: event => event.preventDefault(), onclick }, icon("more"));
      this.columnHandle = handle("table-column-handle", "Column actions", event => this.columnMenu(event.currentTarget, this.target.c));
      this.rowHandle = handle("table-row-handle", "Row actions", event => this.rowMenu(event.currentTarget, this.target.r));
      this.corner = el("button", { type: "button", class: "table-corner", title: "Table: views, filter, CSV", "aria-label": "Table actions",
        "aria-haspopup": "menu", "aria-expanded": "false", onmousedown: event => event.preventDefault(), onclick: event => this.tableMenu(event.currentTarget) });
      this.file = el("input", { type: "file", accept: ".csv,.tsv,text/csv,text/tab-separated-values,text/plain", hidden: true });
      this.file.addEventListener("change", () => this.addFromCSV());
      this.handles = el("div", { class: "table-handles", contenteditable: "false" }, this.columnHandle, this.rowHandle, this.corner, this.file);
      this.alt = el("div", { class: "table-alt", contenteditable: "false" });
      this.dom.classList.add("typed-table");
      this.dom.append(this.handles, this.alt);
      // The handles follow the cell you point at, and the cell you type in.
      this.table.addEventListener("mouseover", event => {
        const cell = event.target.closest?.("td, th");
        if (cell && this.table.contains(cell)) this.point(cell);
      });
      this.table.addEventListener("contextmenu", event => {
        const cell = event.target.closest?.("td, th");
        if (!cell || !this.table.contains(cell)) return;
        event.preventDefault();
        this.point(cell);
        this.cellMenu({ x: event.clientX, y: event.clientY }, this.target.r, this.target.c);
      });
      // From the keyboard: ⇧F10 or ⌃Return opens the menu of the cell you're in.
      this.table.addEventListener("keydown", event => {
        if (!(event.key === "F10" && event.shiftKey) && !(event.key === "Enter" && event.ctrlKey && !event.metaKey)) return;
        event.preventDefault();
        event.stopPropagation();
        this.followSelection();
        const cell = this.table.tBodies[0]?.rows[this.target.r]?.cells[this.target.c];
        const rect = cell?.getBoundingClientRect();
        this.cellMenu(rect ? { x: rect.left, y: rect.bottom } : { x: 0, y: 0 }, this.target.r, this.target.c);
      });
      this.paint();
    }

    update(node) {
      if (!super.update(node)) return false;
      this.paint();
      return true;
    }

    destroy() { this.open?.close(); }

    // The wrapper's own attributes (the view, a pointed cell, an open menu)
    // are the node view's, not the document's: redrawing for them would
    // close the menu and lose the handles.
    ignoreMutation(record) {
      if (record.type === "attributes" && record.target === this.dom) return true;
      return this.handles.contains(record.target) || this.alt.contains(record.target) || super.ignoreMutation(record);
    }

    stopEvent(event) { return this.handles.contains(event.target) || this.alt.contains(event.target); }

    get columns() {
      const rows = tableRows(this.node);
      return { rows, columns: columnsOf(rows[0] ?? [], readMeta(this.node.attrs.meta)) };
    }

    /** Moves the column and row handles to `cell`, onto the table's top and left edges. */
    point(cell) {
      const row = cell.parentElement;
      if (!row) return;
      this.target = { r: row.sectionRowIndex, c: cell.cellIndex };
      const box = this.dom.getBoundingClientRect(), table = this.table.getBoundingClientRect();
      const at = cell.getBoundingClientRect(), line = row.getBoundingClientRect();
      const x = this.dom.scrollLeft - box.left, y = this.dom.scrollTop - box.top;
      this.columnHandle.style.left = `${at.left + at.width / 2 + x}px`;
      this.columnHandle.style.top = `${table.top + y}px`;
      this.rowHandle.style.left = `${table.left + x}px`;
      this.rowHandle.style.top = `${line.top + line.height / 2 + y}px`;
      this.dom.dataset.pointed = "true";
    }

    /** The cell holding the cursor, when it's in this table. */
    followSelection() {
      const pos = positionOf(this.view, this.node);
      if (pos === null) return;
      const { $from } = this.view.state.selection;
      if ($from.pos <= pos || $from.pos >= pos + this.node.nodeSize) return;
      let depth = $from.depth;
      while (depth > 0 && $from.node(depth) !== this.node) depth--;
      if ($from.node(depth) !== this.node || $from.depth < depth + 2) return;
      const cell = this.table.tBodies[0]?.rows[$from.index(depth)]?.cells[$from.index(depth + 1)];
      if (cell) this.point(cell);
    }

    paint() {
      const meta = readMeta(this.node.attrs.meta);
      const kind = meta.view.kind;
      this.dom.dataset.view = kind;
      this.table.hidden = kind !== "table";
      this.corner.replaceChildren(icon(kind === "table" ? "table" : kind === "calendar" ? "calendar" : "list"),
        kind === "table" ? null : el("span", { text: VIEW_LABELS[kind] }), meta.filter ? el("i", { class: "table-corner-dot", title: "Filtered" }) : null);
      if (kind === "table") {
        this.alt.replaceChildren(); this.alt.hidden = true;
        if (this.view.hasFocus()) requestAnimationFrame(() => this.followSelection());
        return;
      }
      this.alt.hidden = false;
      const { rows, columns } = this.columns;
      const body = rows.slice(1);
      const shown = body.map((row, index) => ({ row, index })).filter(({ row }) => passesFilter(row, columns, meta.filter));
      if (kind === "list") this.paintList(shown, columns);
      else if (kind === "board") this.paintBoard(shown, columns, meta);
      else this.paintCalendar(shown, columns, meta);
    }

    /** Opens a menu from `anchor`, keeping its handle shown while it's open. */
    menu(anchor, items) {
      this.open?.close();
      const button = anchor instanceof Element ? anchor : null;
      button?.setAttribute("aria-expanded", "true");
      this.dom.classList.add("menu-open");
      this.open = actionMenu(anchor, items, { onClose: () => {
        button?.setAttribute("aria-expanded", "false");
        this.dom.classList.remove("menu-open");
        this.open = null;
        // Closed with Escape: back to the cell you were in.
        if (!document.activeElement || document.activeElement === document.body) this.view.focus();
      } });
    }

    columnItems(c) {
      const { columns } = this.columns;
      const column = columns[c];
      if (!column) return [];
      const meta = this.edits.meta();
      const width = columns.length;
      const sorted = meta.sort?.column === column.name ? meta.sort.dir : null;
      const labels = column.type === "number" ? NUMBER_SORT_LABELS : column.type === "date" ? DATE_SORT_LABELS : SORT_LABELS;
      return [
        { label: labels.asc, action: "sort-asc", checked: sorted === "asc", run: () => this.sortBy(c, "asc") },
        { label: labels.desc, action: "sort-desc", checked: sorted === "desc", run: () => this.sortBy(c, "desc") },
        { label: meta.filter?.column === column.name ? "Change Filter…" : "Filter by This Column…", action: "filter", icon: "sliders",
          run: () => this.filterForm(this.columnHandle, column.name) },
        meta.filter ? { label: "Show All Rows", action: "clear-filter", run: () => this.clearFilter() } : null,
        "-", { heading: "Type" },
        ...COLUMN_TYPES.map(type => ({ label: TYPE_LABELS[type], action: `type-${type}`, checked: column.type === type, disabled: !column.name,
          run: () => this.setType(c, type) })),
        "-",
        { label: "Insert Column Left", action: "column-left", icon: "plus", run: () => this.edits.insertColumn(c, 0) },
        { label: "Insert Column Right", action: "column-right", icon: "plus", run: () => this.edits.insertColumn(c, 1) },
        { label: "Move Left", action: "column-move-left", disabled: c === 0, run: () => this.edits.moveColumn(c, c - 1) },
        { label: "Move Right", action: "column-move-right", disabled: c >= width - 1, run: () => this.edits.moveColumn(c, c + 1) },
        "-",
        { label: "Delete Column", action: "column-delete", icon: "trash", danger: true, disabled: width < 2, run: () => this.edits.run(0, c, PM.deleteColumn) },
      ];
    }

    rowItems(r) {
      const count = this.node.childCount;
      const header = r === 0;
      return [
        { label: "Insert Row Above", action: "row-above", icon: "plus", disabled: header, run: () => this.edits.run(r, 0, PM.addRowBefore) },
        { label: "Insert Row Below", action: "row-below", icon: "plus", run: () => this.edits.run(r, 0, PM.addRowAfter) },
        { label: "Move Up", action: "row-up", disabled: r <= 1, run: () => this.moveRow(r, -1) },
        { label: "Move Down", action: "row-down", disabled: header || r >= count - 1, run: () => this.moveRow(r, 1) },
        { label: "Duplicate Row", action: "row-duplicate", icon: "copy", disabled: header, run: () => this.edits.duplicateRow(r) },
        "-",
        { label: "Delete Row", action: "row-delete", icon: "trash", danger: true, disabled: header || count < 3, run: () => this.edits.run(r, 0, PM.deleteRow) },
      ];
    }

    columnMenu(anchor, c) { this.menu(anchor, this.columnItems(c)); }

    rowMenu(anchor, r) { this.menu(anchor, this.rowItems(r)); }

    /** Right-click in a cell: its formula, then its row's and column's actions. */
    cellMenu(point, r, c) {
      const formula = this.view.dom.limaTableFormula;
      this.menu(point, [
        formula ? { label: "Formula for This Cell…", action: "formula", icon: "calc", disabled: r === 0, run: () => { this.edits.focusCell(r, c); formula(); } } : null,
        formula ? "-" : null,
        ...this.rowItems(r), "-", ...this.columnItems(c),
      ]);
    }

    tableMenu(anchor) {
      const meta = this.edits.meta();
      this.menu(anchor, [
        { heading: "View" },
        ...VIEW_KINDS.map(kind => ({ label: VIEW_LABELS[kind], action: `view-${kind}`, checked: meta.view.kind === kind, run: () => this.setView(kind) })),
        "-",
        { label: meta.filter ? `Filter: ${meta.filter.column} ${meta.filter.op} ${meta.filter.value}`.trim() : "Filter…", action: "filter", icon: "sliders",
          run: () => this.filterForm(anchor) },
        meta.filter ? { label: "Show All Rows", action: "clear-filter", run: () => this.clearFilter() } : null,
        { label: "Column Types…", action: "columns", icon: "type", run: () => this.columnsForm(anchor) },
        "-",
        { label: "Export as CSV", action: "csv-export", icon: "download", run: () => this.exportCSV() },
        { label: "Copy as CSV", action: "csv-copy", icon: "copy", run: () => this.copyCSV() },
        { label: "Add Rows from CSV…", action: "csv-add", icon: "table", run: () => this.file.click() },
        "-",
        { label: "Delete Table", action: "table-delete", icon: "trash", danger: true, run: () => this.edits.run(0, 0, PM.deleteTable) },
      ]);
    }

    sortBy(c, dir) {
      const { rows, columns } = this.columns;
      const order = sortOrder(rows.slice(1), c, columns[c].type, dir);
      const next = this.edits.meta();
      next.sort = columns[c].name ? { column: columns[c].name, dir } : null;
      this.edits.reorder(order, next);
    }

    /** Moves a body row up or down; the table no longer claims a sort. */
    moveRow(r, delta) {
      const order = moveIndex(this.node.childCount - 1, r - 1, r - 1 + delta);
      if (!order) return;
      const next = this.edits.meta();
      next.sort = null;
      this.edits.reorder(order, next);
    }

    setType(c, type) {
      const { rows, columns } = this.columns;
      const name = columns[c]?.name;
      if (!name) { status("Name the column first, in its header."); return; }
      const next = this.edits.meta();
      if (type === "text") delete next.columns[name];
      else next.columns[name] = type === "choice"
        ? { type, options: columns[c].options.length ? columns[c].options : [...new Set(rows.slice(1).map(row => row[c]).filter(Boolean))] } : { type };
      this.edits.setMeta(next);
    }

    clearFilter() {
      const next = this.edits.meta();
      next.filter = null;
      this.edits.setMeta(next);
    }

    setView(kind) {
      const meta = this.edits.meta();
      const { columns } = this.columns;
      if (kind === "board" || kind === "calendar") {
        const wanted = kind === "board" ? "choice" : "date";
        let by = meta.view.kind === kind && meta.view.by ? meta.view.by : columns.find(column => column.type === wanted)?.name;
        if (!by) {
          // No such column yet: the first that reads like one becomes one.
          const { rows } = this.columns;
          const guess = columns.find((column, index) => guessType(rows.slice(1).map(row => row[index])) === wanted);
          if (!guess) { status(kind === "board" ? "A board groups rows by a Choice column. Set one under Columns." : "A calendar places rows by a Date column. Set one under Columns."); return; }
          by = guess.name;
          meta.columns[by] = wanted === "choice" ? { type: "choice", options: [...new Set(rows.slice(1).map(row => row[columns.indexOf(guess)]).filter(Boolean))] } : { type: "date" };
        }
        meta.view = { kind, by };
      } else meta.view = { kind };
      this.edits.setMeta(meta);
    }

    filterForm(anchor, preset = null) {
      const { columns } = this.columns;
      const meta = this.edits.meta();
      const column = el("select", { "aria-label": "Column" }, columns.map(entry => el("option", { value: entry.name, text: entry.name })));
      const op = el("select", { "aria-label": "Condition" }, FILTER_OPS.map(entry => el("option", { value: entry, text: entry })));
      const value = el("input", { type: "text", "aria-label": "Value", placeholder: "Value", autocomplete: "off" });
      if (meta.filter) { column.value = meta.filter.column; op.value = meta.filter.op; value.value = meta.filter.value; }
      if (preset && preset !== meta.filter?.column) { column.value = preset; op.value = FILTER_OPS[0]; value.value = ""; }
      const pop = popover(anchor, el("form", { class: "table-form", onsubmit: event => {
        event.preventDefault();
        const next = this.edits.meta();
        next.filter = { column: column.value, op: op.value, value: value.value.trim() };
        this.edits.setMeta(next);
        pop.close();
      } }, el("p", { class: "value-form-title", text: "Show rows where" }), column, op, value,
      el("div", { class: "value-form-actions" },
        el("button", { type: "button", class: "ghost", onclick: () => { const next = this.edits.meta(); next.filter = null; this.edits.setMeta(next); pop.close(); } }, "Show All"),
        el("button", { type: "submit", class: "primary" }, "Filter"))));
    }

    columnsForm(anchor) {
      const { rows, columns } = this.columns;
      const fields = columns.map((column, index) => {
        const type = el("select", { "aria-label": `${column.name} type` }, COLUMN_TYPES.map(entry => el("option", { value: entry, text: TYPE_LABELS[entry] })));
        type.value = column.type;
        const options = el("input", { type: "text", placeholder: "Choices, separated by commas", "aria-label": `${column.name} choices`, value: column.options.join(", "),
          hidden: column.type !== "choice" });
        type.addEventListener("change", () => {
          options.hidden = type.value !== "choice";
          if (type.value === "choice" && !options.value.trim()) options.value = [...new Set(rows.slice(1).map(row => row[index]).filter(Boolean))].join(", ");
        });
        return { column, type, options, node: el("label", { class: "table-column-field" }, el("span", { text: column.name || `Column ${index + 1}` }), type, options) };
      });
      const pop = popover(anchor, el("form", { class: "table-form", onsubmit: event => {
        event.preventDefault();
        const next = this.edits.meta();
        next.columns = {};
        for (const field of fields) {
          if (field.type.value === "text" || !field.column.name) continue;
          next.columns[field.column.name] = field.type.value === "choice"
            ? { type: "choice", options: field.options.value.split(",").map(entry => entry.trim()).filter(Boolean) } : { type: field.type.value };
        }
        this.edits.setMeta(next);
        pop.close();
      } }, el("p", { class: "value-form-title", text: "Column types" }), fields.map(field => field.node),
      el("div", { class: "value-form-actions" },
        el("button", { type: "button", class: "ghost", onclick: () => {
          fields.forEach((field, index) => { field.type.value = guessType(rows.slice(1).map(row => row[index])); field.type.dispatchEvent(new Event("change")); });
        } }, "Detect"),
        el("button", { type: "submit", class: "primary" }, "Done"))));
    }

    async copyCSV() {
      try { await navigator.clipboard.writeText(toCSV(tableRows(this.node))); status("Copied the table as CSV"); } catch { status("Couldn't copy the table."); }
    }

    /** Add Rows from CSV: columns match by header; any the table doesn't have are left out. */
    async addFromCSV() {
      const chosen = this.file.files[0];
      this.file.value = "";
      if (!chosen) return;
      if (chosen.size > 2_000_000) { status("That file is larger than 2 MB."); return; }
      const rows = parseCSV(await chosen.text());
      if (rows.length < 2) { status("That file has no rows to add."); return; }
      const headers = tableRows(this.node)[0] ?? [];
      const from = rows[0].map(header => header.trim().toLowerCase());
      const map = headers.map(header => from.indexOf(header.toLowerCase()));
      const matched = map.some(index => index >= 0);
      const body = rows.slice(1).map(row => matched ? map.map(index => index >= 0 ? row[index] : "") : row);
      this.edits.addRows(body);
      status(`Added ${body.length} ${body.length === 1 ? "row" : "rows"} from ${chosen.name}`);
    }

    exportCSV() {
      const rows = tableRows(this.node);
      const blob = new Blob([toCSV(rows)], { type: "text/csv" });
      const url = URL.createObjectURL(blob);
      const name = (document.querySelector(".page-title")?.value?.trim() || "Table").replace(/[\\/:*?"<>|]/g, "-");
      const link = el("a", { href: url, download: `${name}.csv` });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      status(`Exported ${name}.csv`);
    }

    /** A row's typed value as a control that writes back to the table. */
    field(row, rowIndex, column, columnIndex) {
      const value = row[columnIndex] ?? "";
      const r = rowIndex + 1;
      if (column.type === "checkbox") {
        const box = el("input", { type: "checkbox", "aria-label": column.name });
        box.checked = isChecked(value);
        box.addEventListener("change", () => this.edits.setCell(r, columnIndex, checkboxText(box.checked)));
        return box;
      }
      if (column.type === "choice") {
        const select = el("select", { class: "table-choice", "aria-label": column.name },
          el("option", { value: "", text: "—" }), [...new Set([...column.options, ...(value ? [value] : [])])].map(option => el("option", { value: option, text: option })));
        select.value = value;
        select.addEventListener("change", () => this.edits.setCell(r, columnIndex, select.value));
        return select;
      }
      if (column.type === "date") {
        const input = el("input", { type: "date", class: "table-date", "aria-label": column.name, value: dateOf(value) ?? "" });
        input.addEventListener("change", () => this.edits.setCell(r, columnIndex, input.value));
        return input;
      }
      const text = el("span", { class: `table-value${column.type === "number" ? " number" : ""}${column.type === "number" && value && Number.isNaN(numberOf(value)) ? " invalid" : ""}`, text: value || "—" });
      return text;
    }

    card(row, index, columns, { skip = -1, draggable = false } = {}) {
      const title = row[0] || "Untitled";
      const fields = columns.map((column, c) => c === 0 || c === skip || (!row[c] && column.type === "text") ? null
        : el("span", { class: "table-card-field" }, el("span", { class: "table-card-label", text: column.name }), this.field(row, index, column, c)));
      return el("article", { class: "table-card", draggable: draggable ? "true" : null, "data-row": String(index) },
        el("button", { type: "button", class: "table-card-title", title: "Edit in the table", onclick: () => {
          const meta = this.edits.meta();
          meta.view = { kind: "table" };
          this.edits.setMeta(meta);
          this.edits.focusCell(index + 1, 0);
        } }, title), fields);
    }

    paintList(shown, columns) {
      this.alt.replaceChildren(el("div", { class: "table-list" },
        shown.length ? shown.map(({ row, index }) => this.card(row, index, columns)) : el("p", { class: "muted", text: "No rows to show." }),
        el("button", { type: "button", class: "ghost table-add", onclick: () => this.edits.addRows([["New"]]) }, "+ New")));
    }

    paintBoard(shown, columns, meta) {
      const by = columns.findIndex(column => column.name === meta.view.by);
      if (by < 0) { this.alt.replaceChildren(el("p", { class: "muted", text: `There's no column called ${meta.view.by}. Choose another view or rename it back.` })); return; }
      const rows = shown.map(entry => entry.row);
      const lanes = boardLanes(rows, columns, meta.view.by);
      const board = el("div", { class: "table-board", style: { "--lanes": String(lanes.length) } }, lanes.map(lane => {
        const list = el("div", { class: "table-lane-cards" }, lane.rows.map(at => this.card(shown[at].row, shown[at].index, columns, { skip: by, draggable: true })));
        const node = el("section", { class: "table-lane", "data-value": lane.value, "aria-label": lane.name },
          el("header", {}, el("strong", { text: lane.name }), el("span", { class: "muted", text: String(lane.rows.length) })), list,
          el("button", { type: "button", class: "ghost table-add", onclick: () => this.edits.addRows([columns.map((_, c) => c === 0 ? "New" : c === by ? lane.value : "")]) }, "+ New"));
        node.addEventListener("dragover", event => { if (event.dataTransfer.types.includes("application/x-lima-row")) { event.preventDefault(); node.classList.add("drop"); } });
        node.addEventListener("dragleave", () => node.classList.remove("drop"));
        node.addEventListener("drop", event => {
          node.classList.remove("drop");
          const row = Number(event.dataTransfer.getData("application/x-lima-row"));
          if (!Number.isInteger(row)) return;
          event.preventDefault();
          this.edits.setCell(row + 1, by, lane.value);
        });
        return node;
      }));
      board.addEventListener("dragstart", event => {
        const card = event.target.closest?.(".table-card");
        if (!card) return;
        event.dataTransfer.setData("application/x-lima-row", card.dataset.row);
        event.dataTransfer.effectAllowed = "move";
        event.stopPropagation();
      });
      this.alt.replaceChildren(board);
    }

    paintCalendar(shown, columns, meta) {
      const by = columns.findIndex(column => column.name === meta.view.by);
      if (by < 0) { this.alt.replaceChildren(el("p", { class: "muted", text: `There's no column called ${meta.view.by}. Choose another view or rename it back.` })); return; }
      const rows = shown.map(entry => entry.row);
      this.month ??= calendarStart(rows, columns, meta.view.by);
      const month = calendarMonth(rows, columns, meta.view.by, this.month.year, this.month.month);
      const step = delta => { const date = new Date(this.month.year, this.month.month - 1 + delta, 1); this.month = { year: date.getFullYear(), month: date.getMonth() + 1 }; this.paint(); };
      const title = new Date(month.year, month.month - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
      const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
      const grid = el("div", { class: "table-calendar-grid", role: "grid", "aria-label": title },
        days.map(day => el("div", { class: "table-calendar-day-name", role: "columnheader", text: day })),
        month.weeks.flat().map(day => {
          const cell = el("div", { class: `table-calendar-day${day.inMonth ? "" : " outside"}`, role: "gridcell", "data-date": day.date },
            el("span", { class: "table-calendar-date", text: String(day.day) }),
            day.rows.map(at => el("button", { type: "button", class: "table-calendar-item", draggable: "true", "data-row": String(shown[at].index),
              title: shown[at].row[0], onclick: () => this.edits.focusCell(shown[at].index + 1, 0) }, shown[at].row[0] || "Untitled")));
          cell.addEventListener("dragover", event => { if (event.dataTransfer.types.includes("application/x-lima-row")) { event.preventDefault(); cell.classList.add("drop"); } });
          cell.addEventListener("dragleave", () => cell.classList.remove("drop"));
          cell.addEventListener("drop", event => {
            cell.classList.remove("drop");
            const row = Number(event.dataTransfer.getData("application/x-lima-row"));
            if (!Number.isInteger(row)) return;
            event.preventDefault();
            this.edits.setCell(row + 1, by, day.date);
          });
          return cell;
        }));
      grid.addEventListener("dragstart", event => {
        const item = event.target.closest?.(".table-calendar-item");
        if (!item) return;
        event.dataTransfer.setData("application/x-lima-row", item.dataset.row);
        event.stopPropagation();
      });
      const undated = month.undated.map(at => shown[at]);
      this.alt.replaceChildren(el("div", { class: "table-calendar" },
        el("header", {}, el("button", { type: "button", class: "ghost", "aria-label": "Previous month", onclick: () => step(-1) }, "‹"),
          el("strong", { text: title }), el("button", { type: "button", class: "ghost", "aria-label": "Next month", onclick: () => step(1) }, "›")),
        grid,
        undated.length ? el("p", { class: "muted table-calendar-undated" }, `No ${meta.view.by}: `, undated.map(({ row }) => row[0] || "Untitled").join(", ")) : null));
    }
  };
}

/** Cells drawn by their column's type in the table view: a checkbox, a
 * choice pill, a date, a right-aligned number; the sorted and filtered
 * columns' marks on their headers; rows a filter hides; and
 * column types that follow a renamed header. */
export function typedCellsPlugin(PM) {
  const key = new PM.PluginKey("lima-typed-cells");
  const build = state => {
    const decorations = [];
    state.doc.descendants((table, tablePos) => {
      if (table.type.name !== "table") return table.isBlock && !table.isTextblock;
      if (!table.attrs.meta) return false;
      const meta = readMeta(table.attrs.meta);
      const rows = tableRows(table);
      const columns = columnsOf(rows[0] ?? [], meta);
      const { from, to } = state.selection;
      let rowPos = tablePos + 1;
      table.forEach((row, _offset, r) => {
        if (r > 0 && meta.filter && !passesFilter(rows[r], columns, meta.filter)) decorations.push(PM.Decoration.node(rowPos, rowPos + row.nodeSize, { class: "row-filtered" }));
        let cellPos = rowPos + 1;
        row.forEach((cell, _o, c) => {
          const type = columns[c]?.type ?? "text";
          // The header shows a column's sort and filter as a small mark.
          if (r === 0 && columns[c]?.name && (meta.sort?.column === columns[c].name || meta.filter?.column === columns[c].name)) {
            decorations.push(PM.Decoration.node(cellPos, cellPos + cell.nodeSize, {
              ...(meta.sort?.column === columns[c].name ? { "data-sort": meta.sort.dir } : {}),
              ...(meta.filter?.column === columns[c].name ? { "data-filtered": "true" } : {}) }));
          }
          if (type !== "text") decorations.push(PM.Decoration.node(cellPos, cellPos + cell.nodeSize, { "data-type": type,
            class: `typed-cell ${type}${type === "number" && r > 0 && cell.textContent.trim() && Number.isNaN(numberOf(cell.textContent)) ? " invalid" : ""}` }));
          const editing = from >= cellPos && to <= cellPos + cell.nodeSize;
          if (r > 0 && (type === "checkbox" || type === "choice") && !editing) {
            const text = cell.textContent.trim();
            const at = cellPos;
            if (cell.content.size) decorations.push(PM.Decoration.inline(cellPos + 1, cellPos + cell.nodeSize - 1, { class: "cell-raw" }));
            decorations.push(PM.Decoration.widget(cellPos + 1, view => {
              if (type === "checkbox") {
                const box = el("input", { type: "checkbox", class: "cell-checkbox", "aria-label": columns[c].name, contenteditable: "false" });
                box.checked = isChecked(text);
                box.addEventListener("mousedown", event => event.stopPropagation());
                box.addEventListener("change", () => {
                  const current = view.state.doc.nodeAt(at);
                  if (!current) return;
                  view.dispatch(view.state.tr.replaceWith(at + 1, at + current.nodeSize - 1, view.state.schema.text(checkboxText(box.checked))));
                });
                return box;
              }
              return el("span", { class: `cell-choice${text ? "" : " empty"}`, contenteditable: "false", "data-choice": text,
                style: { "--choice-hue": String((columns[c].options.indexOf(text) * 67 + 210) % 360) } }, text || "—");
            }, { side: -1, key: `${type}-${text}-${columns[c].options.join("|")}`, ignoreSelection: true, stopEvent: () => true }));
          }
          cellPos += cell.nodeSize;
        });
        rowPos += row.nodeSize;
      });
      return false;
    });
    return PM.DecorationSet.create(state.doc, decorations);
  };
  return new PM.Plugin({
    key,
    props: { decorations: build },
    // A header renamed in place keeps its column's type, view, sort and filter.
    appendTransaction(transactions, oldState, state) {
      if (!transactions.some(tr => tr.docChanged)) return null;
      let tr = null;
      oldState.doc.descendants((table, pos) => {
        if (table.type.name !== "table") return table.isBlock && !table.isTextblock;
        if (!table.attrs.meta) return false;
        let mapped = pos;
        for (const transaction of transactions) mapped = transaction.mapping.map(mapped, 1);
        const now = state.doc.nodeAt(mapped);
        if (!now || now.type.name !== "table" || now.attrs.meta !== table.attrs.meta) return false;
        const before = tableRows(table)[0] ?? [], after = tableRows(now)[0] ?? [];
        if (before.length !== after.length) return false;
        let meta = readMeta(table.attrs.meta);
        let changed = false;
        before.forEach((name, index) => {
          if (name !== after[index] && (meta.columns[name] || meta.view.by === name || meta.filter?.column === name || meta.sort?.column === name) && !after.includes(name)) {
            meta = renameColumn(meta, name, after[index]);
            changed = true;
          }
        });
        if (changed) (tr ??= state.tr).setNodeMarkup(mapped, null, { ...now.attrs, meta: writeMeta(meta) });
        return false;
      });
      return tr;
    },
  });
}

/** A CSV file as a typed table's Markdown (Insert → Table from a CSV file). */
export const csvTable = text => csvToTypedTable(text)?.markdown ?? null;
