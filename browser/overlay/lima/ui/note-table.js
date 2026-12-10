/* Typed tables in the Notes editor: column types (number, date, choice,
 * checkbox), sort, filter, CSV in and out, and the database views (list,
 * board, calendar) over the table's rows. The table stays a Markdown table;
 * its types and view live on the line above it (table-data.sys.mjs). Every
 * change made in a view is an ordinary edit of the table, so ⌘Z undoes it
 * and the note saves, syncs and reads the same everywhere. */
import { el, icon } from "./lib.js";
import { boardLanes, calendarMonth, calendarStart, checkboxText, COLUMN_TYPES, columnsOf, csvToTypedTable, dateOf, FILTER_OPS, guessType,
  isChecked, numberOf, parseCSV, passesFilter, readMeta, renameColumn, sortOrder, toCSV, VIEW_KINDS, writeMeta } from "./table-data.sys.mjs";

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

/** A small popover by `anchor` with `content`; closes on Escape or outside. */
function popover(anchor, content, { onClose } = {}) {
  const box = el("div", { class: "table-popover", role: "dialog" }, content);
  document.body.append(box);
  const rect = anchor.getBoundingClientRect();
  box.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - box.offsetWidth - 8))}px`;
  box.style.top = `${Math.min(rect.bottom + 4, innerHeight - box.offsetHeight - 8)}px`;
  const close = () => { box.remove(); document.removeEventListener("mousedown", outside, true); document.removeEventListener("keydown", key, true); onClose?.(); };
  const outside = event => { if (!box.contains(event.target) && event.target !== anchor) close(); };
  const key = event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } };
  document.addEventListener("mousedown", outside, true);
  document.addEventListener("keydown", key, true);
  box.querySelector("input, select, button")?.focus();
  return { box, close };
}

/** The table's node view: the table, its bar, and the other views. */
export function typedTableView(PM, { status }) {
  return class TypedTableView extends PM.TableView {
    constructor(node, cellMinWidth, view) {
      super(node, cellMinWidth);
      this.view = view;
      this.edits = tableEdits(PM, view, () => this.node);
      this.month = null;
      this.bar = el("div", { class: "table-bar", contenteditable: "false" });
      this.alt = el("div", { class: "table-alt", contenteditable: "false" });
      this.dom.classList.add("typed-table");
      this.dom.prepend(this.bar);
      this.dom.append(this.alt);
      this.paint();
    }

    update(node) {
      if (!super.update(node)) return false;
      this.paint();
      return true;
    }

    ignoreMutation(record) {
      return this.bar.contains(record.target) || this.alt.contains(record.target) || super.ignoreMutation(record);
    }

    stopEvent(event) { return this.bar.contains(event.target) || this.alt.contains(event.target); }

    get columns() {
      const rows = tableRows(this.node);
      return { rows, columns: columnsOf(rows[0] ?? [], readMeta(this.node.attrs.meta)) };
    }

    paint() {
      const meta = readMeta(this.node.attrs.meta);
      const kind = meta.view.kind;
      this.dom.dataset.view = kind;
      this.table.hidden = kind !== "table";
      this.paintBar(meta);
      if (kind === "table") { this.alt.replaceChildren(); this.alt.hidden = true; return; }
      this.alt.hidden = false;
      const { rows, columns } = this.columns;
      const body = rows.slice(1);
      const shown = body.map((row, index) => ({ row, index })).filter(({ row }) => passesFilter(row, columns, meta.filter));
      if (kind === "list") this.paintList(shown, columns);
      else if (kind === "board") this.paintBoard(shown, columns, meta);
      else this.paintCalendar(shown, columns, meta);
    }

    paintBar(meta) {
      const button = (label, title, onclick, pressed = null) => el("button", { type: "button", class: "ghost table-bar-button", title,
        ...(pressed === null ? {} : { "aria-pressed": String(pressed) }), onmousedown: event => event.preventDefault(), onclick }, label);
      const views = el("span", { class: "table-views", role: "group", "aria-label": "View" },
        VIEW_KINDS.map(kind => button(VIEW_LABELS[kind], `Show as a ${VIEW_LABELS[kind].toLowerCase()}`, () => this.setView(kind), meta.view.kind === kind)));
      const filterLabel = meta.filter ? `Filter: ${meta.filter.column} ${meta.filter.op} ${meta.filter.value}`.trim() : "Filter";
      this.bar.replaceChildren(views, el("i", { class: "table-bar-sep" }),
        button("Sort", "Sort the rows by a column", event => this.sortForm(event.currentTarget)),
        button(filterLabel, "Show only some rows", event => this.filterForm(event.currentTarget), !!meta.filter),
        button("Columns", "Column types: number, date, choice, checkbox", event => this.columnsForm(event.currentTarget)),
        button("CSV", "Export or add rows from a CSV file", event => this.csvMenu(event.currentTarget)));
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

    sortForm(anchor) {
      const { rows, columns } = this.columns;
      const column = el("select", { "aria-label": "Column" }, columns.map((entry, index) => el("option", { value: String(index), text: entry.name || `Column ${index + 1}` })));
      const dir = el("select", { "aria-label": "Order" }, el("option", { value: "asc", text: "Ascending" }), el("option", { value: "desc", text: "Descending" }));
      const meta = this.edits.meta();
      if (meta.sort) { const at = columns.findIndex(entry => entry.name === meta.sort.column); if (at >= 0) column.value = String(at); dir.value = meta.sort.dir; }
      const pop = popover(anchor, el("form", { class: "table-form", onsubmit: event => {
        event.preventDefault();
        const index = Number(column.value);
        const order = sortOrder(rows.slice(1), index, columns[index].type, dir.value);
        const next = this.edits.meta();
        next.sort = { column: columns[index].name, dir: dir.value };
        this.edits.reorder(order, next);
        pop.close();
      } }, el("p", { class: "value-form-title", text: "Sort rows" }), column, dir,
      el("div", { class: "value-form-actions" }, el("button", { type: "submit", class: "primary" }, "Sort"))));
    }

    filterForm(anchor) {
      const { columns } = this.columns;
      const meta = this.edits.meta();
      const column = el("select", { "aria-label": "Column" }, columns.map(entry => el("option", { value: entry.name, text: entry.name })));
      const op = el("select", { "aria-label": "Condition" }, FILTER_OPS.map(entry => el("option", { value: entry, text: entry })));
      const value = el("input", { type: "text", "aria-label": "Value", placeholder: "Value", autocomplete: "off" });
      if (meta.filter) { column.value = meta.filter.column; op.value = meta.filter.op; value.value = meta.filter.value; }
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

    csvMenu(anchor) {
      const file = el("input", { type: "file", accept: ".csv,.tsv,text/csv,text/tab-separated-values,text/plain", hidden: true });
      const pop = popover(anchor, el("div", { class: "table-form" },
        el("button", { type: "button", class: "fmt-menu-item", onclick: () => { this.exportCSV(); pop.close(); } }, icon("download"), "Export as CSV"),
        el("button", { type: "button", class: "fmt-menu-item", onclick: async () => {
          try { await navigator.clipboard.writeText(toCSV(tableRows(this.node))); status("Copied the table as CSV"); } catch { status("Couldn't copy the table."); }
          pop.close();
        } }, icon("copy"), "Copy as CSV"),
        el("button", { type: "button", class: "fmt-menu-item", onclick: () => file.click() }, icon("table"), "Add Rows from CSV…"), file));
      file.addEventListener("change", async () => {
        const chosen = file.files[0];
        pop.close();
        if (!chosen) return;
        if (chosen.size > 2_000_000) { status("That file is larger than 2 MB."); return; }
        const rows = parseCSV(await chosen.text());
        if (rows.length < 2) { status("That file has no rows to add."); return; }
        // Columns match by header; any the table doesn't have are left out.
        const headers = tableRows(this.node)[0] ?? [];
        const from = rows[0].map(header => header.trim().toLowerCase());
        const map = headers.map(header => from.indexOf(header.toLowerCase()));
        const matched = map.some(index => index >= 0);
        const body = rows.slice(1).map(row => matched ? map.map(index => index >= 0 ? row[index] : "") : row);
        this.edits.addRows(body);
        status(`Added ${body.length} ${body.length === 1 ? "row" : "rows"} from ${chosen.name}`);
      });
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
 * choice pill, a date, a right-aligned number; rows a filter hides; and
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
