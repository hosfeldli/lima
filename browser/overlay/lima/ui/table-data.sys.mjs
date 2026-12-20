/* Typed tables in notes: column types, sorting, filtering, CSV, and the
 * database views (list, board, calendar) over a table's rows. A table stays
 * a Markdown table; its types and view live on the comment line above it
 * (note-nodes.sys.mjs `<!-- lima:table {…} -->`):
 *
 *   { "columns": { "Status": { "type": "choice", "options": ["Todo", "Done"] },
 *                  "Due": { "type": "date" }, "Hours": { "type": "number" },
 *                  "Done": { "type": "checkbox" } },
 *     "view": { "kind": "board", "by": "Status" },
 *     "filter": { "column": "Status", "op": "is not", "value": "Done" },
 *     "sort": { "column": "Due", "dir": "asc" } }
 *
 * Columns are named by their header, so the table reads the same to a person
 * and to an app. Sorting reorders the rows for real (one undoable change);
 * a filter only hides rows while it's on. Pure: `browser/tests` runs it. */

export const COLUMN_TYPES = ["text", "number", "date", "choice", "checkbox"];
export const VIEW_KINDS = ["table", "list", "board", "calendar"];
export const FILTER_OPS = ["is", "is not", "contains", "is empty", "is not empty", ">", "<", "before", "after", "checked", "unchecked"];

/** The meta JSON (or nothing) as a tidy object: unknown types, views and
 * operators are dropped, so a hand-edited line can't break the table. */
export function readMeta(json) {
  let raw = json;
  if (typeof json === "string") { try { raw = JSON.parse(json); } catch { raw = null; } }
  const meta = { columns: {}, view: { kind: "table" }, filter: null, sort: null };
  if (!raw || typeof raw !== "object") return meta;
  for (const [name, spec] of Object.entries(raw.columns ?? {})) {
    if (!spec || !COLUMN_TYPES.includes(spec.type)) continue;
    meta.columns[name] = { type: spec.type, ...(spec.type === "choice" ? { options: [...new Set((spec.options ?? []).map(String).filter(Boolean))].slice(0, 40) } : {}) };
  }
  if (VIEW_KINDS.includes(raw.view?.kind)) meta.view = { kind: raw.view.kind, ...(typeof raw.view.by === "string" ? { by: raw.view.by } : {}) };
  if (raw.filter && typeof raw.filter.column === "string" && FILTER_OPS.includes(raw.filter.op)) {
    meta.filter = { column: raw.filter.column, op: raw.filter.op, value: String(raw.filter.value ?? "") };
  }
  if (raw.sort && typeof raw.sort.column === "string") meta.sort = { column: raw.sort.column, dir: raw.sort.dir === "desc" ? "desc" : "asc" };
  return meta;
}

/** The meta as the JSON a table keeps, or null when it says nothing. */
export function writeMeta(meta) {
  const out = {};
  const columns = Object.fromEntries(Object.entries(meta?.columns ?? {}).filter(([, spec]) => spec?.type && spec.type !== "text"));
  if (Object.keys(columns).length) out.columns = columns;
  if (meta?.view?.kind && meta.view.kind !== "table") out.view = meta.view;
  if (meta?.filter) out.filter = meta.filter;
  if (meta?.sort) out.sort = meta.sort;
  return Object.keys(out).length ? JSON.stringify(out) : null;
}

/** Each column's type by header: [{ name, type, options }]. */
export function columnsOf(headers, meta) {
  return headers.map(header => {
    const name = String(header).trim();
    const spec = meta?.columns?.[name];
    return { name, type: spec?.type ?? "text", options: spec?.options ?? [] };
  });
}

/** A column's renamed header keeps its type, view, sort and filter. */
export function renameColumn(meta, from, to) {
  const next = structuredClone(meta);
  if (next.columns[from]) { next.columns[to] = next.columns[from]; delete next.columns[from]; }
  if (next.view?.by === from) next.view.by = to;
  if (next.filter?.column === from) next.filter.column = to;
  if (next.sort?.column === from) next.sort.column = to;
  return next;
}

// MARK: Values

const TRUE = /^\s*(?:\[[xX✓]\]|[xX✓✔]|yes|true|done|on)\s*$/i;
/** A checkbox cell is ticked. */
export const isChecked = text => TRUE.test(String(text ?? ""));
export const checkboxText = checked => checked ? "[x]" : "[ ]";

/** A number in a cell ("$1,200", "15%", "−3.5"), or NaN. */
export function numberOf(text) {
  const cleaned = String(text ?? "").trim().replace(/^[-−]/, "-").replace(/[$€£¥,\s]/g, "").replace(/%$/, "");
  return cleaned && /^-?\d*\.?\d+(?:e[-+]?\d+)?$/i.test(cleaned) ? Number(cleaned) : NaN;
}

/** A date in a cell as "YYYY-MM-DD", or null. Takes ISO dates and
 * "12/31/2026"-style US dates. */
export function dateOf(text) {
  const value = String(text ?? "").trim();
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(value);
  if (match) return validDate(+match[1], +match[2], +match[3]);
  match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  if (match) return validDate(+match[3], +match[1], +match[2]);
  return null;
}
function validDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** What a column's cells most look like, for "Detect types". */
export function guessType(values) {
  const filled = values.map(value => String(value ?? "").trim()).filter(Boolean);
  if (!filled.length) return "text";
  if (filled.every(value => /^\[[ xX]\]$/.test(value))) return "checkbox";
  if (filled.every(value => dateOf(value))) return "date";
  if (filled.every(value => !Number.isNaN(numberOf(value)))) return "number";
  const distinct = new Set(filled);
  if (filled.length >= 3 && distinct.size <= Math.max(2, Math.ceil(filled.length / 2)) && distinct.size <= 12 && [...distinct].every(value => value.length <= 24)) return "choice";
  return "text";
}

// MARK: Sort and filter

/** Compares two cells of a column; empty cells sort last either way. */
export function compareCells(a, b, type) {
  const blank = value => !String(value ?? "").trim();
  if (blank(a) || blank(b)) return Number(blank(a)) - Number(blank(b));
  if (type === "number") {
    const x = numberOf(a), y = numberOf(b);
    if (!Number.isNaN(x) && !Number.isNaN(y)) return x - y;
  }
  if (type === "date") {
    const x = dateOf(a), y = dateOf(b);
    if (x && y) return x < y ? -1 : x > y ? 1 : 0;
  }
  if (type === "checkbox") return Number(isChecked(a)) - Number(isChecked(b));
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

/** The order of `rows` (indices) sorted by column `index`. Stable. */
export function sortOrder(rows, index, type, dir = "asc") {
  const sign = dir === "desc" ? -1 : 1;
  return rows.map((row, at) => at).sort((a, b) => {
    const blankA = !String(rows[a][index] ?? "").trim(), blankB = !String(rows[b][index] ?? "").trim();
    if (blankA !== blankB) return Number(blankA) - Number(blankB);
    return sign * compareCells(rows[a][index], rows[b][index], type) || a - b;
  });
}

/** The order of `length` items with the one at `from` moved to `to`
 * (indices), or null when either is out of range or they're the same. */
export function moveIndex(length, from, to) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from === to || from < 0 || to < 0 || from >= length || to >= length) return null;
  const order = Array.from({ length }, (_, index) => index);
  order.splice(to, 0, ...order.splice(from, 1));
  return order;
}

/** A column header that isn't taken yet: "Column 3", else "Column 3 (2)"… */
export function freshColumnName(headers, number) {
  const taken = new Set(headers.map(header => String(header).trim().toLowerCase()));
  let name = `Column ${number}`;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `Column ${number} (${n})`;
  return name;
}

/** Whether a row (its cells) passes the filter. */
export function passesFilter(row, columns, filter) {
  if (!filter) return true;
  const index = columns.findIndex(column => column.name === filter.column);
  if (index < 0) return true;
  const cell = String(row[index] ?? "").trim();
  const wanted = String(filter.value ?? "").trim();
  const type = columns[index].type;
  switch (filter.op) {
    case "is": return cell.toLowerCase() === wanted.toLowerCase();
    case "is not": return cell.toLowerCase() !== wanted.toLowerCase();
    case "contains": return cell.toLowerCase().includes(wanted.toLowerCase());
    case "is empty": return !cell;
    case "is not empty": return !!cell;
    case "checked": return isChecked(cell);
    case "unchecked": return !isChecked(cell);
    case ">": case "<": {
      const x = numberOf(cell), y = numberOf(wanted);
      if (Number.isNaN(x) || Number.isNaN(y)) return false;
      return filter.op === ">" ? x > y : x < y;
    }
    case "before": case "after": {
      const x = type === "date" || dateOf(cell) ? dateOf(cell) : null, y = dateOf(wanted);
      if (!x || !y) return false;
      return filter.op === "before" ? x < y : x > y;
    }
    default: return true;
  }
}

// MARK: Views

/** A board: one lane per option of the `by` column (then any other values,
 * then "No <by>"), each with the row indices in it. */
export function boardLanes(rows, columns, by) {
  const index = columns.findIndex(column => column.name === by);
  if (index < 0) return [];
  const names = [...columns[index].options];
  for (const row of rows) { const value = String(row[index] ?? "").trim(); if (value && !names.some(name => name.toLowerCase() === value.toLowerCase())) names.push(value); }
  const lanes = names.map(name => ({ name, value: name, rows: [] }));
  const empty = { name: `No ${by}`, value: "", rows: [] };
  rows.forEach((row, at) => {
    const value = String(row[index] ?? "").trim();
    (value ? lanes.find(lane => lane.name.toLowerCase() === value.toLowerCase()) : empty).rows.push(at);
  });
  return empty.rows.length ? [...lanes, empty] : lanes;
}

/** A calendar month: weeks (Monday first) of days, each with the rows whose
 * date column falls on it. `month` is 1–12. Rows without a date are listed
 * apart as `undated`. */
export function calendarMonth(rows, columns, by, year, month) {
  const index = columns.findIndex(column => column.name === by);
  const byDay = new Map();
  const undated = [];
  rows.forEach((row, at) => {
    const date = index >= 0 ? dateOf(row[index]) : null;
    if (!date) { undated.push(at); return; }
    if (!byDay.has(date)) byDay.set(date, []);
    byDay.get(date).push(at);
  });
  const first = new Date(Date.UTC(year, month - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const weeks = [];
  for (let cell = -lead; cell < days; cell += 7) {
    const week = [];
    for (let offset = 0; offset < 7; offset++) {
      const date = new Date(Date.UTC(year, month - 1, cell + offset + 1));
      const key = date.toISOString().slice(0, 10);
      week.push({ date: key, day: date.getUTCDate(), inMonth: date.getUTCMonth() === month - 1, rows: byDay.get(key) ?? [] });
    }
    weeks.push(week);
  }
  return { year, month, weeks, undated };
}

/** The month a calendar opens on: the first dated row's, or today's. */
export function calendarStart(rows, columns, by, today = new Date()) {
  const index = columns.findIndex(column => column.name === by);
  const dates = rows.map(row => dateOf(row[index])).filter(Boolean).sort();
  const now = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}`;
  const pick = dates.find(date => date.slice(0, 7) >= now) ?? dates.at(-1);
  return pick ? { year: +pick.slice(0, 4), month: +pick.slice(5, 7) } : { year: today.getFullYear(), month: today.getMonth() + 1 };
}

// MARK: CSV

/** CSV (or tab- or semicolon-separated) text as rows of cells. Quotes,
 * doubled quotes and line breaks inside quotes follow RFC 4180. */
export function parseCSV(text) {
  const source = String(text ?? "").replace(/^﻿/, "").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (!source) return [];
  const firstLine = source.split("\n", 1)[0];
  const count = char => (firstLine.match(new RegExp(`\\${char}`, "g")) ?? []).length;
  const delimiter = firstLine.includes("\t") ? "\t" : count(";") > count(",") ? ";" : ",";
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && !cell.trim()) { quoted = true; cell = ""; }
    else if (char === delimiter) { row.push(cell); cell = ""; }
    else if (char === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += char;
  }
  row.push(cell);
  rows.push(row);
  const width = Math.max(...rows.map(entry => entry.length));
  return rows.map(entry => [...entry, ...Array(width - entry.length).fill("")]);
}

/** Rows of cells as CSV: fields with commas, quotes or line breaks quoted. */
export function toCSV(rows) {
  const field = value => {
    const text = String(value ?? "");
    // A leading = + - @ would run as a formula in a spreadsheet.
    const safe = /^[=+\-@]/.test(text) && Number.isNaN(Number(text)) ? `'${text}` : text;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return rows.map(row => row.map(field).join(",")).join("\r\n") + "\r\n";
}

/** CSV rows as a typed Markdown table: { markdown, meta } with each
 * column's type guessed from its cells. Null when it isn't a table. */
export function csvToTypedTable(text) {
  const rows = parseCSV(text);
  if (rows.length < 2 || rows[0].length < 1 || rows.length > 5000 || rows[0].length > 60) return null;
  const tidy = value => String(value ?? "").trim().replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|");
  const headers = rows[0].map((header, index) => tidy(header) || `Column ${index + 1}`);
  const meta = { columns: {}, view: { kind: "table" }, filter: null, sort: null };
  headers.forEach((header, index) => {
    const values = rows.slice(1).map(row => row[index]);
    const type = guessType(values);
    if (type !== "text") meta.columns[header] = type === "choice" ? { type, options: [...new Set(values.map(value => String(value).trim()).filter(Boolean))] } : { type };
  });
  const rules = headers.map(header => meta.columns[header]?.type === "number" ? "---:" : "---");
  const lines = [`| ${headers.join(" | ")} |`, `| ${rules.join(" | ")} |`, ...rows.slice(1).map(row => `| ${headers.map((_, index) => tidy(row[index])).join(" | ")} |`)];
  const json = writeMeta(meta);
  return { markdown: (json ? `<!-- lima:table ${json} -->\n` : "") + lines.join("\n"), meta };
}
