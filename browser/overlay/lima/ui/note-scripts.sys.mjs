/* Note scripts: the rules every part shares. The editor (note-scripts.js),
 * the sandbox's host (note-script-host.sys.mjs), the browser's fetcher and
 * scheduled runs (LimaNoteScripts.sys.mjs) and `browser/tests` use these.
 * Pure: no DOM, Gecko or network.
 *
 * A script is a fenced block in the note's Markdown:
 *
 *   ```lima-script
 *   function vat(x) { return x * 0.21 }
 *   ```
 *
 * It runs in QuickJS (WebAssembly) in a worker with nothing reachable but
 * the `lima` object below, and every `lima` call that reads or changes
 * anything needs a permission you granted to that note, on this Mac. See
 * docs/architecture/note-scripts.md for the threat model. */

export const SCRIPT_LANGUAGE = "lima-script";

/** The limits every run has. A run that passes one is stopped and its
 * worker thrown away. */
export const LIMITS = Object.freeze({
  timeMs: 2000,            // CPU time for one run (QuickJS's interrupt handler)
  memoryBytes: 16 << 20,   // QuickJS's heap (runtime.setMemoryLimit)
  stackBytes: 512 << 10,
  waitMs: 15000,           // a whole run, waiting for fetchJSON included
  fetchTimeoutMs: 10000,
  fetchBytes: 1 << 20,     // the largest JSON response
  fetchesPerRun: 20,
  consoleLines: 200,
  consoleChars: 2000,
  resultBytes: 512 << 10,  // what a run hands back (controls, changes)
  sourceChars: 100_000,
});

// MARK: Permissions

/** Permission ids: "tables.read", "tables.write", "clipboard.write" and
 * "fetch:<host>" (a host, with its port when it isn't the usual one). */
export const FIXED_PERMISSIONS = ["tables.read", "tables.write", "clipboard.write"];

const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?::\d{1,5})?$/;
const LOCAL = /^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/;

/** "fetch:api.github.com" for an address a script may fetch, or null.
 * HTTPS anywhere; plain HTTP only to this Mac (localhost). Never an address
 * with a user name or password in it. */
export function fetchPermission(url) {
  let parsed;
  try { parsed = new URL(String(url)); } catch { return null; }
  if (parsed.username || parsed.password) return null;
  const host = parsed.host.toLowerCase();
  if (!HOST.test(host)) return null;
  if (parsed.protocol === "https:") return `fetch:${host}`;
  if (parsed.protocol === "http:" && LOCAL.test(host)) return `fetch:${host}`;
  return null;
}

export function isPermission(id) {
  if (FIXED_PERMISSIONS.includes(id)) return true;
  return typeof id === "string" && id.startsWith("fetch:") && HOST.test(id.slice(6));
}

/** What a permission lets a script do, in plain words. */
export function permissionLabel(id) {
  switch (id) {
    case "tables.read": return "Read this note's tables";
    case "tables.write": return "Change this note's tables";
    case "clipboard.write": return "Copy to the clipboard";
    default: return isPermission(id) ? `Fetch from ${id.slice(6)}` : "Something Lima doesn't know";
  }
}

/** Each permission's one-line explanation, for the sheet that asks. */
export function permissionDetail(id) {
  switch (id) {
    case "tables.read": return "The script can see the text in every table in this note.";
    case "tables.write": return "The script can change cells and rows in this note's tables. ⌘Z undoes it.";
    case "clipboard.write": return "The script can replace what's on your clipboard.";
    default: return isPermission(id) ? `The script can read JSON from ${id.slice(6)}. Lima fetches it without your cookies or sign-ins.` : "";
  }
}

/** Grants, cleaned: known permissions only, each once, sorted. */
export function cleanGrants(grants) {
  return [...new Set((Array.isArray(grants) ? grants : []).filter(isPermission))].sort().slice(0, 50);
}

export const hasGrant = (grants, id) => Array.isArray(grants) && grants.includes(id);

/** The permissions a script's code asks for, read from the code itself:
 * the `lima` calls it makes and the addresses it fetches. A script that
 * builds an address at run time asks when it runs. */
export function requestedPermissions(source) {
  const code = stripComments(String(source ?? ""));
  const found = new Set();
  if (/\blima\s*\.\s*tables\s*\.\s*(?:read|list)\b/.test(code)) found.add("tables.read");
  if (/\blima\s*\.\s*tables\s*\.\s*(?:write|setCell|addRow)\b/.test(code)) found.add("tables.write");
  if (/\blima\s*\.\s*clipboard\s*\.\s*write\b/.test(code)) found.add("clipboard.write");
  for (const match of code.matchAll(/\blima\s*\.\s*fetchJSON\s*\(\s*(["'`])([^"'`]+)\1/g)) {
    const permission = fetchPermission(match[2].replace(/\$\{[^}]*\}/g, "x"));
    if (permission) found.add(permission);
  }
  return [...found].sort();
}

/** Code without its comments (strings kept), so a commented-out call
 * doesn't ask for anything. */
function stripComments(code) {
  return code.replace(/("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\/[^\n]*|\/\*[^]*?\*\//g, (match, string) => string ?? " ");
}

// MARK: Script blocks in Markdown

/** The note's script blocks, in order: [{ index, source, line }] (`line` is
 * the fence's 0-based line). Follows note-format.sys.mjs's fence rule, and
 * NoteScripts.swift reads them the same way. */
export function scriptBlocks(markdown) {
  const lines = String(markdown ?? "").split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*```/.test(lines[i])) continue;
    const kind = lines[i].trim().slice(3).trim().toLowerCase();
    const start = i;
    const code = [];
    i++;
    while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++]);
    if (i >= lines.length) break; // A fence left open isn't a script.
    if (kind === SCRIPT_LANGUAGE) out.push({ index: out.length, source: code.join("\n"), line: start });
  }
  return out;
}

/** The text a script approval covers: every script in the note, in order. */
export const scriptsText = blocks => blocks.map(block => block.source).join("\n\u0000\n");

/** SHA-256 (hex) of the note's scripts, the fingerprint an approval keeps.
 * Any change to any script, from anywhere but your own typing here, makes
 * it differ, and the scripts pause until you look. */
export async function scriptsHash(blocksOrMarkdown, subtle = globalThis.crypto?.subtle) {
  const blocks = typeof blocksOrMarkdown === "string" ? scriptBlocks(blocksOrMarkdown) : blocksOrMarkdown;
  if (!blocks.length) return null;
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(scriptsText(blocks)));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Whether a note's scripts may run, and why not.
 *   state: { approved: hash | null, grants, paused } (this Mac's record)
 * → { run: bool, reason: "none" | "approved" | "paused" | "review" } */
export function scriptStatus(hash, state) {
  if (!hash) return { run: false, reason: "none" };
  if (state?.paused) return { run: false, reason: "paused" };
  if (state?.approved && state.approved === hash) return { run: true, reason: "approved" };
  return { run: false, reason: "review" };
}

/** After you type in a script here: whether your edit keeps the scripts
 * running. Only when they were running (or there were none) just before;
 * typing in a note that arrived paused doesn't approve someone else's code. */
export function editKeepsApproval(beforeHash, state) {
  if (state?.paused) return false;
  return !beforeHash || (!!state?.approved && state.approved === beforeHash);
}

// MARK: Functions in a script

/** Hooks Lima calls by name; they aren't formula functions. */
export const HOOKS = ["render", "onOpen", "onTableChange", "onSchedule"];

/** Names the table formula engine already has, which a script can't take. */
export const BUILT_IN_FUNCTIONS = new Set(["sum", "avg", "min", "max", "count", "round", "floor", "ceil", "abs", "sqrt", "pow", "if",
  "and", "or", "not", "today", "date", "days", "year", "month", "day", "log", "ln", "exp", "sin", "cos", "tan", "pmt", "fv", "pv"]);

/** Top-level functions a script declares: [{ name, params, line, async }].
 * Only functions written at the start of a line count, so a function inside
 * another isn't picked up. */
export function declaredFunctions(source) {
  const out = [];
  String(source ?? "").split("\n").forEach((text, line) => {
    const match = /^(async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/.exec(text);
    if (match) out.push({ name: match[2], params: match[3].split(",").map(param => param.trim()).filter(Boolean), line, async: !!match[1] });
  });
  return out;
}

const FORMULA_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;

/** Formula functions a set of scripts registers: Map name → { name, block,
 * params, scope }. A note's own scripts win over global library scripts;
 * hooks, built-in names and duplicates are left out (and reported). */
export function formulaFunctions(noteBlocks, globalScripts = []) {
  const map = new Map();
  const problems = [];
  const add = (fn, origin) => {
    if (HOOKS.includes(fn.name)) return;
    if (!FORMULA_NAME.test(fn.name)) return;
    if (BUILT_IN_FUNCTIONS.has(fn.name.toLowerCase())) { problems.push(`${fn.name} is a built-in formula; rename yours.`); return; }
    if (map.has(fn.name) && map.get(fn.name).scope === origin.scope) { problems.push(`${fn.name} is defined twice.`); return; }
    if (map.has(fn.name)) return; // the note's own wins over the library's
    map.set(fn.name, { name: fn.name, params: fn.params, async: fn.async, ...origin });
  };
  noteBlocks.forEach(block => declaredFunctions(block.source).forEach(fn => add(fn, { scope: "note", block: block.index, source: block.source })));
  globalScripts.forEach(entry => declaredFunctions(entry.source).forEach(fn => add(fn, { scope: "global", library: entry.id, source: entry.source })));
  return { functions: map, problems };
}

/** Formula calls in a cell (=vat(B2) + 1): the custom function names it uses. */
export function formulaCalls(formula, functions) {
  const names = new Set();
  for (const match of String(formula ?? "").matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) if (functions.has(match[1])) names.add(match[1]);
  return [...names];
}

/** The key a formula result is cached under: the function and its arguments. */
export const callKey = (name, args) => `${name}(${args.map(arg => Number.isFinite(arg) ? String(arg) : JSON.stringify(arg)).join(",")})`;

// MARK: Errors

/** "Line 3: x is not defined" from a QuickJS error, with the line in the
 * script (1-based) when the stack names it. */
export function errorLine(error) {
  const stack = String(error?.stack ?? "");
  const match = /(?:script|eval\.js|<input>):(\d+)(?::(\d+))?/.exec(stack) ?? /line (\d+)/i.exec(String(error?.message ?? ""));
  const line = match ? Number(match[1]) : null;
  const name = error?.name && error.name !== "Error" ? `${error.name}: ` : "";
  return { line: Number.isFinite(line) ? line : null, message: `${name}${String(error?.message ?? error ?? "Something went wrong").slice(0, 300)}` };
}

// MARK: Controls

export const CONTROL_TYPES = ["button", "slider", "input", "select", "chart", "table", "text"];
const ID = /^[A-Za-z_][\w-]{0,39}$/;
const text = (value, limit = 200) => typeof value === "string" ? value.slice(0, limit) : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
const finite = (value, fallback) => Number.isFinite(Number(value)) && value !== null && value !== "" ? Number(value) : fallback;

/** The controls a script's render() returned, checked and bounded. Lima
 * draws only these, with its own components; nothing a script returns is
 * ever treated as HTML. Unknown kinds and fields are dropped, with a reason. */
export function checkControls(value) {
  const list = Array.isArray(value) ? value : Array.isArray(value?.controls) ? value.controls : value && typeof value === "object" ? [value] : [];
  const controls = [];
  const problems = [];
  for (const raw of list.slice(0, 40)) {
    if (!raw || typeof raw !== "object" || !CONTROL_TYPES.includes(raw.type)) { problems.push(`Lima can't draw a control of type “${text(raw?.type, 40)}”.`); continue; }
    const label = text(raw.label, 120);
    const id = ID.test(raw.id ?? "") ? raw.id : null;
    switch (raw.type) {
      case "text": controls.push({ type: "text", text: text(raw.text ?? raw.label, 2000), tone: ["muted", "good", "bad"].includes(raw.tone) ? raw.tone : null }); break;
      case "button": {
        const run = ID.test(raw.run ?? "") ? raw.run : null;
        if (!run) { problems.push(`The button “${label || "?"}” needs run: the name of a function in the script.`); continue; }
        controls.push({ type: "button", label: label || run, run, primary: raw.primary === true });
        break;
      }
      case "slider": {
        if (!id) { problems.push("A slider needs an id."); continue; }
        const min = finite(raw.min, 0), max = Math.max(min, finite(raw.max, 100));
        const step = Math.max(1e-9, finite(raw.step, 1));
        controls.push({ type: "slider", id, label: label || id, min, max, step, value: Math.min(max, Math.max(min, finite(raw.value, min))), onChange: ID.test(raw.onChange ?? "") ? raw.onChange : null });
        break;
      }
      case "input": {
        if (!id) { problems.push("An input needs an id."); continue; }
        controls.push({ type: "input", id, label: label || id, value: text(raw.value, 2000), placeholder: text(raw.placeholder, 120),
          number: raw.kind === "number", onChange: ID.test(raw.onChange ?? "") ? raw.onChange : null });
        break;
      }
      case "select": {
        if (!id) { problems.push("A select needs an id."); continue; }
        const options = (Array.isArray(raw.options) ? raw.options : []).slice(0, 100).map(option => typeof option === "object" && option
          ? { value: text(option.value ?? option.label, 200), label: text(option.label ?? option.value, 200) } : { value: text(option, 200), label: text(option, 200) })
          .filter(option => option.value);
        if (!options.length) { problems.push(`The select “${label || id}” has no options.`); continue; }
        const value = options.some(option => option.value === text(raw.value, 200)) ? text(raw.value, 200) : options[0].value;
        controls.push({ type: "select", id, label: label || id, options, value, onChange: ID.test(raw.onChange ?? "") ? raw.onChange : null });
        break;
      }
      case "chart": {
        const data = (Array.isArray(raw.data) ? raw.data : []).slice(0, 200)
          .map(point => ({ label: text(point?.label, 60), value: finite(point?.value, NaN) })).filter(point => Number.isFinite(point.value));
        if (!data.length) { problems.push("A chart needs data: [{ label, value }]."); continue; }
        controls.push({ type: "chart", kind: raw.kind === "line" ? "line" : "bar", label, data });
        break;
      }
      case "table": {
        const columns = (Array.isArray(raw.columns) ? raw.columns : []).slice(0, 20).map(column => text(column, 80));
        const rows = (Array.isArray(raw.rows) ? raw.rows : []).slice(0, 500).map(row => Array.isArray(row)
          ? row.slice(0, 20).map(cell => text(cell, 500)) : columns.map(column => text(row?.[column], 500)));
        controls.push({ type: "table", label, columns, rows });
        break;
      }
    }
  }
  return { controls, problems };
}

// MARK: Tables

const cellText = cell => cell.trim().replace(/\\\|/g, "|");
const splitRow = line => {
  const inner = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let current = "";
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "\\" && inner[i + 1] === "|") { current += "\\|"; i++; continue; }
    if (inner[i] === "|") { cells.push(current); current = ""; continue; }
    current += inner[i];
  }
  cells.push(current);
  return cells.map(cellText);
};
const DELIMITER = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/;

/** The note's Markdown tables, in order: [{ index, name, headers, rows,
 * from, to }] (`from`/`to` are the lines of the header and the last row;
 * `name` is the heading above it, or "Table 2"). Code fences are skipped. */
export function noteTables(markdown) {
  const lines = String(markdown ?? "").split("\n");
  const tables = [];
  let heading = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) { i++; while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) i++; continue; }
    const head = /^#{1,6}\s+(.*)$/.exec(line);
    if (head) { heading = head[1].trim(); continue; }
    if (!/^\s*\|/.test(line) || !DELIMITER.test(lines[i + 1] ?? "") || !lines[i + 1].includes("-")) continue;
    const headers = splitRow(line);
    const rows = [];
    let j = i + 2;
    while (j < lines.length && /^\s*\|/.test(lines[j])) rows.push(splitRow(lines[j++]));
    const index = tables.length;
    const named = heading && !tables.some(table => table.name === heading) ? heading : `Table ${index + 1}`;
    tables.push({ index, name: named, headers, rows: rows.map(row => headers.map((_, c) => row[c] ?? "")), from: i, to: j - 1 });
    i = j - 1;
  }
  return tables;
}

/** A cell as a script sees it: a number when it reads as one. */
export function cellValue(textValue) {
  const clean = String(textValue).replace(/[$€£,\s]/g, "");
  return /^-?\d+(?:\.\d+)?$/.test(clean) && clean !== "" ? Number(clean) : String(textValue);
}

/** A table as `lima.tables.read` returns it. */
export function tableForScript(table) {
  return {
    name: table.name, index: table.index, columns: [...table.headers],
    rows: table.rows.map(row => Object.fromEntries(table.headers.map((header, c) => [header || `Column ${c + 1}`, cellValue(row[c] ?? "")]))),
    cells: table.rows.map(row => [...row]),
  };
}

const escapeCell = value => String(value ?? "").replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
/** A table's Markdown lines from headers and rows. */
export function tableLines(headers, rows) {
  const width = Math.max(1, headers.length);
  const line = cells => `| ${Array.from({ length: width }, (_, c) => escapeCell(cells[c])).join(" | ")} |`;
  return [line(headers), `| ${Array.from({ length: width }, () => "---").join(" | ")} |`, ...rows.map(line)];
}

/** A script's table changes, checked: [{ table, rows }] where `rows` is
 * the whole body (strings), as many columns as the table has. */
export function checkTableChanges(changes, tables) {
  const out = [];
  for (const change of Array.isArray(changes) ? changes.slice(0, 20) : []) {
    const table = tables.find(item => item.index === change?.table);
    if (!table || !Array.isArray(change.rows)) continue;
    const rows = change.rows.slice(0, 1000).map(row => table.headers.map((header, c) =>
      String((Array.isArray(row) ? row[c] : row?.[header]) ?? "").slice(0, 2000)));
    out.push({ table: table.index, rows });
  }
  return out;
}

/** The Markdown with a script's table changes made (scheduled runs, which
 * change the saved note; in the editor they're one undoable change). */
export function applyTableChanges(markdown, changes) {
  const tables = noteTables(markdown);
  const lines = String(markdown ?? "").split("\n");
  const checked = checkTableChanges(changes, tables).sort((a, b) => b.table - a.table);
  for (const change of checked) {
    const table = tables[change.table];
    lines.splice(table.from, table.to - table.from + 1, ...tableLines(table.headers, change.rows));
  }
  return lines.join("\n");
}

// MARK: The lima API (autocomplete, docs and the sandbox share this list)

export const LIMA_API = [
  { name: "lima.tables.list", signature: "lima.tables.list()", detail: "This note's tables: [{ name, index, columns }]", permission: "tables.read" },
  { name: "lima.tables.read", signature: "lima.tables.read(nameOrIndex)", detail: "A table: { name, columns, rows: [{ Column: value }], cells }", permission: "tables.read" },
  { name: "lima.tables.write", signature: "lima.tables.write(nameOrIndex, rows)", detail: "Replaces a table's rows (objects by column, or arrays)", permission: "tables.write" },
  { name: "lima.tables.setCell", signature: "lima.tables.setCell(nameOrIndex, row, column, value)", detail: "Changes one cell (row from 0, column by name or number)", permission: "tables.write" },
  { name: "lima.tables.addRow", signature: "lima.tables.addRow(nameOrIndex, row)", detail: "Adds a row at the end", permission: "tables.write" },
  { name: "lima.clipboard.write", signature: "lima.clipboard.write(text)", detail: "Copies text", permission: "clipboard.write" },
  { name: "lima.fetchJSON", signature: "await lima.fetchJSON(url)", detail: "JSON from a host you allowed, without cookies (1 MB, 10 s)", permission: "fetch:<host>" },
  { name: "lima.note", signature: "lima.note", detail: "{ title, trigger }: this note and what started the run", permission: null },
  { name: "lima.state", signature: "lima.state", detail: "The controls' values ({ id: value }), and what render() saw last", permission: null },
  { name: "console.log", signature: "console.log(...values)", detail: "Writes to the console below the script", permission: null },
];

/** Completions for the text before the cursor ("lima.ta" → tables…). */
export function completions(before) {
  const match = /((?:lima|console)(?:\.[A-Za-z]*)*)$/.exec(String(before ?? ""));
  if (!match) return { from: 0, items: [] };
  const typed = match[1];
  const items = LIMA_API.filter(entry => entry.name.startsWith(typed) && entry.name !== typed)
    .map(entry => {
      // Complete to the next dot: "lima.ta" → "lima.tables", then "lima.tables.read".
      const rest = entry.name.slice(typed.length);
      const dot = rest.indexOf(".", rest.startsWith(".") ? 1 : 0);
      const insert = typed + (dot > 0 ? rest.slice(0, dot) : rest);
      return { insert, label: dot > 0 ? insert : entry.signature, detail: dot > 0 ? "" : entry.detail, leaf: dot <= 0 };
    })
    .filter((item, index, all) => all.findIndex(other => other.insert === item.insert) === index);
  return { from: String(before).length - typed.length, items };
}

// MARK: Script library

/** A saved script, checked: { id, name, source, scope: "note" | "global" }. */
export function libraryEntry(entry) {
  const name = String(entry?.name ?? "").trim().slice(0, 80);
  const source = String(entry?.source ?? "");
  if (!name) return { error: "Give the script a name." };
  if (!source.trim()) return { error: "The script is empty." };
  if (source.length > LIMITS.sourceChars) return { error: "The script is longer than 100,000 characters." };
  const id = /^[A-Za-z0-9-]{1,64}$/.test(entry?.id ?? "") ? entry.id : null;
  return { entry: { id, name, source, scope: entry?.scope === "global" ? "global" : "note" } };
}

/** A new script block's Markdown. */
export const scriptFence = source => ["```" + SCRIPT_LANGUAGE, String(source ?? "").replace(/\n?$/, ""), "```"].join("\n");

export const STARTER_SCRIPT = `// Runs in a sandbox: it reaches only what you allow below.
function vat(x) { return x * 0.21 }

function render(state) {
  return [
    { type: "slider", id: "amount", label: "Amount", min: 0, max: 1000, value: state.amount ?? 100 },
    { type: "text", text: "VAT: " + vat(state.amount ?? 100).toFixed(2) },
  ];
}`;
