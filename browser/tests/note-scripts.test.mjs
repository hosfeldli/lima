import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import {
  applyTableChanges, callKey, checkControls, cleanGrants, completions, declaredFunctions, editKeepsApproval, fetchPermission, formulaCalls,
  formulaFunctions, isPermission, LIMA_API, LIMITS, libraryEntry, noteTables, permissionLabel, requestedPermissions, scriptBlocks, scriptFence,
  scriptsHash, scriptStatus, tableForScript, tableLines,
} from "../overlay/lima/ui/note-scripts.sys.mjs";
import { inProcessWorker, ScriptHost } from "../overlay/lima/ui/note-script-host.sys.mjs";
import { evaluateTable } from "../overlay/lima/ui/rich-content.js";

// The vendored QuickJS and the engine are classic scripts (the worker loads
// them with importScripts); here they load into this context the same way.
const ui = new URL("../overlay/lima/ui/", import.meta.url);
vm.runInThisContext(readFileSync(new URL("vendor/quickjs.js", ui), "utf8"));
vm.runInThisContext(readFileSync(new URL("note-script-engine.js", ui), "utf8"));
const engine = globalThis.LimaScriptEngine.create(await globalThis.LimaQuickJS.loadQuickJS());
const run = (job, host) => engine.run({ limits: LIMITS, ...job }, host);

// MARK: Permissions

test("a script may fetch HTTPS from a named host, or HTTP only from this Mac", () => {
  assert.equal(fetchPermission("https://api.github.com/repos/x"), "fetch:api.github.com");
  assert.equal(fetchPermission("https://API.GitHub.com:8443/x"), "fetch:api.github.com:8443");
  assert.equal(fetchPermission("http://127.0.0.1:8123/data.json"), "fetch:127.0.0.1:8123");
  assert.equal(fetchPermission("http://localhost/x"), "fetch:localhost");
  assert.equal(fetchPermission("http://example.com/x"), null, "plain HTTP elsewhere");
  assert.equal(fetchPermission("https://user:pass@example.com/"), null, "credentials in the address");
  assert.equal(fetchPermission("file:///etc/passwd"), null);
  assert.equal(fetchPermission("javascript:alert(1)"), null);
  assert.equal(fetchPermission("not a url"), null);
});

test("permissions read in plain words, and only known ones are kept", () => {
  assert.equal(permissionLabel("tables.read"), "Read this note's tables");
  assert.equal(permissionLabel("tables.write"), "Change this note's tables");
  assert.equal(permissionLabel("clipboard.write"), "Copy to the clipboard");
  assert.equal(permissionLabel("fetch:api.github.com"), "Fetch from api.github.com");
  assert.ok(isPermission("fetch:api.github.com") && !isPermission("fetch:") && !isPermission("files.read") && !isPermission("fetch:a b"));
  assert.deepEqual(cleanGrants(["tables.read", "evil", "tables.read", "fetch:api.github.com"]), ["fetch:api.github.com", "tables.read"]);
});

test("a script's code says what it asks for; comments don't count", () => {
  const source = `// lima.clipboard.write("not this")
    const t = lima.tables.read("Prices");
    lima.tables.setCell(0, 0, "A", 1);
    const data = await lima.fetchJSON("https://api.github.com/repos/lima");
    const more = await lima.fetchJSON('https://example.org/' + id);
    /* lima.fetchJSON("https://evil.example/") */`;
  assert.deepEqual(requestedPermissions(source), ["fetch:api.github.com", "fetch:example.org", "tables.read", "tables.write"]);
  assert.deepEqual(requestedPermissions("function vat(x) { return x * 0.21 }"), []);
});

test("scripts run only as approved here: anything that arrives or changes elsewhere waits", () => {
  assert.deepEqual(scriptStatus(null, null), { run: false, reason: "none" });
  assert.deepEqual(scriptStatus("abc", null), { run: false, reason: "review" }, "a note from sync, sharing, MCP or an import");
  assert.deepEqual(scriptStatus("abc", { approved: "abc", grants: [] }), { run: true, reason: "approved" });
  assert.deepEqual(scriptStatus("abd", { approved: "abc", grants: [] }), { run: false, reason: "review" }, "changed by someone else");
  assert.deepEqual(scriptStatus("abc", { approved: "abc", paused: true }), { run: false, reason: "paused" });
  // Your own typing keeps scripts running only if they were running.
  assert.equal(editKeepsApproval(null, null), true, "a first script you write");
  assert.equal(editKeepsApproval("abc", { approved: "abc" }), true);
  assert.equal(editKeepsApproval("abc", null), false, "editing a note that arrived paused doesn't approve it");
  assert.equal(editKeepsApproval("abc", { approved: "abc", paused: true }), false);
});

test("script blocks are found as the note format reads fences, and fingerprinted", async () => {
  const markdown = "# Prices\n\n```lima-script\nfunction vat(x) { return x * 0.21 }\n```\n\n```js\nnot = a script\n```\n\n```LIMA-SCRIPT\nfunction render() { return [] }\n```\n\n```lima-script\nopen fence";
  const blocks = scriptBlocks(markdown);
  assert.deepEqual(blocks.map(block => [block.index, block.line, block.source]), [[0, 2, "function vat(x) { return x * 0.21 }"], [1, 10, "function render() { return [] }"]]);
  const hash = await scriptsHash(markdown);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, await scriptsHash(blocks));
  assert.notEqual(hash, await scriptsHash(markdown.replace("0.21", "0.22")));
  assert.equal(await scriptsHash("no scripts"), null);
  // NoteScriptsTests.swift checks the runtime computes the same fingerprint.
  assert.equal(await scriptsHash("```lima-script\nfunction vat(x) { return x * 0.21 }\n```\n\n```lima-script\nfunction render() { return [] }\n```"),
    "9cb324fef5af516b2bb5af868cc1ad0be915b741713e7fd2a37173efa381af42");
  assert.equal(scriptFence("let a = 1\n"), "```lima-script\nlet a = 1\n```");
});

// MARK: The lima API

test("the sandbox exposes exactly the documented lima API and no way out", async () => {
  const result = await run({ source: `function f() {
      return { lima: Object.keys(lima).sort(), tables: Object.keys(lima.tables).sort(), clipboard: Object.keys(lima.clipboard),
        console: Object.keys(console).sort(), frozen: Object.isFrozen(lima),
        globals: [typeof fetch, typeof XMLHttpRequest, typeof WebSocket, typeof importScripts, typeof require, typeof process, typeof __lima, typeof __limaFetch, typeof std, typeof os] };
    }`, calls: [{ name: "f" }] });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  const value = result.value;
  assert.deepEqual(value.lima, ["clipboard", "fetchJSON", "note", "state", "tables"]);
  assert.deepEqual(value.tables, ["addRow", "list", "read", "setCell", "write"]);
  assert.deepEqual(value.clipboard, ["write"]);
  assert.ok(value.frozen);
  assert.deepEqual(value.globals, Array(10).fill("undefined"));
  // Every member is documented (autocomplete and docs read LIMA_API).
  const documented = new Set(LIMA_API.map(entry => entry.name));
  for (const name of [...value.lima.map(key => `lima.${key}`).filter(key => key !== "lima.tables" && key !== "lima.clipboard"),
    ...value.tables.map(key => `lima.tables.${key}`), "lima.clipboard.write"]) assert.ok(documented.has(name), `${name} isn't in LIMA_API`);
});

test("autocomplete completes the lima API a level at a time", () => {
  assert.deepEqual(completions("const t = lima.ta").items.map(item => item.insert), ["lima.tables"]);
  const tables = completions("lima.tables.").items;
  assert.deepEqual(tables.map(item => item.insert), ["lima.tables.list", "lima.tables.read", "lima.tables.write", "lima.tables.setCell", "lima.tables.addRow"]);
  assert.ok(tables.every(item => item.leaf && item.detail));
  assert.equal(completions("  await lima.fe").items[0].insert, "lima.fetchJSON");
  assert.equal(completions("  await lima.fe").from, 8);
  assert.deepEqual(completions("const x = 1").items, []);
});

test("each lima call needs its permission; with it, reads and changes go through", async () => {
  const tables = [{ index: 0, name: "Prices", headers: ["Item", "Price"], rows: [["Tea", "4"], ["Cake", "6"]] }];
  const source = `function total() {
    const t = lima.tables.read("Prices");
    return t.rows.reduce((sum, row) => sum + row.Price, 0);
  }
  function bump() { lima.tables.setCell("Prices", 0, "Price", 5); lima.tables.addRow(0, { Item: "Pie", Price: 7 }); }
  function copy() { lima.clipboard.write("hello"); }`;
  const denied = await run({ source, calls: [{ name: "total" }], tables });
  assert.equal(denied.ok, false);
  assert.deepEqual(denied.needs, ["tables.read"]);
  assert.match(denied.error.message, /permission to read this note's tables/);
  const read = await run({ source, calls: [{ name: "total" }], tables, grants: ["tables.read"] });
  assert.equal(read.value, 10);
  const wrote = await run({ source, calls: [{ name: "bump" }], tables, grants: ["tables.write"] });
  assert.deepEqual(wrote.changes.tables, [{ table: 0, rows: [["Tea", "5"], ["Cake", "6"], ["Pie", "7"]] }]);
  const noCopy = await run({ source, calls: [{ name: "copy" }] });
  assert.deepEqual([noCopy.needs, noCopy.changes.clipboard], [["clipboard.write"], null]);
  const copied = await run({ source, calls: [{ name: "copy" }], grants: ["clipboard.write"] });
  assert.equal(copied.changes.clipboard, "hello");
});

test("no network without a grant; with one, the host fetches and hands over JSON", async () => {
  const asked = [];
  const host = { fetchJSON: async url => { asked.push(url); return { stars: 21 }; } };
  const source = `async function stars() { const repo = await lima.fetchJSON("https://api.github.com/repos/lima"); return repo.stars * 2; }`;
  const denied = await run({ source, calls: [{ name: "stars" }] }, host);
  assert.equal(denied.ok, false);
  assert.deepEqual(denied.needs, ["fetch:api.github.com"]);
  assert.deepEqual(asked, [], "the host was never asked");
  const other = await run({ source, calls: [{ name: "stars" }], grants: ["fetch:example.com"] }, host);
  assert.deepEqual([other.ok, asked.length], [false, 0], "a grant for another host doesn't count");
  const allowed = await run({ source, calls: [{ name: "stars" }], grants: ["fetch:api.github.com"] }, host);
  assert.deepEqual([allowed.ok, allowed.value, asked], [true, 42, ["https://api.github.com/repos/lima"]]);
  const bad = await run({ source: `async function f() { return await lima.fetchJSON("http://example.com/x") }`, calls: [{ name: "f" }], grants: ["fetch:example.com"] }, host);
  assert.match(bad.error.message, /https:/);
});

test("a run that takes too long is stopped by the interrupt handler", async () => {
  const started = Date.now();
  const result = await run({ source: "function spin() { for (;;) {} }", calls: [{ name: "spin" }], limits: { ...LIMITS, timeMs: 300 } });
  assert.equal(result.violation, "time");
  assert.match(result.error.message, /longer than 0.3 seconds/);
  assert.ok(Date.now() - started < 3000);
});

test("a run that allocates past the memory cap is stopped", async () => {
  for (const source of ["const big = new Uint8Array(64 * 1024 * 1024);", "const s = 'x'.repeat(64 * 1024 * 1024);"]) {
    const result = await run({ source, calls: [] });
    assert.equal(result.violation, "memory", source);
    assert.match(result.error.message, /more than 16 MB/);
  }
});

test("errors name their line; console output is kept and bounded", async () => {
  const syntax = await run({ source: "function f() {\n  return 1 +;\n}", calls: [{ name: "f" }] });
  assert.equal(syntax.error.line, 2);
  assert.match(syntax.error.message, /SyntaxError/);
  const thrown = await run({ source: "function f() {\n  const a = 1;\n  return a.b.c;\n}", calls: [{ name: "f" }] });
  assert.deepEqual([thrown.error.line, /TypeError/.test(thrown.error.message)], [3, true]);
  const logged = await run({ source: "function f() { console.log('total', { a: 1 }); console.warn('careful'); for (let i = 0; i < 500; i++) console.log(i); }", calls: [{ name: "f" }] });
  assert.deepEqual(logged.console.slice(0, 2), [{ level: "log", text: "total {\"a\":1}" }, { level: "warn", text: "careful" }]);
  assert.equal(logged.console.length, LIMITS.consoleLines + 1);
});

test("runs share nothing: each starts fresh", async () => {
  await run({ source: "globalThis.leak = 42; Object.prototype.polluted = 1;", calls: [] });
  const next = await run({ source: "function f() { return [typeof leak, ({}).polluted ?? null] }", calls: [{ name: "f" }] });
  assert.deepEqual(next.value, ["undefined", null]);
});

test("the host throws away a worker that broke a limit and the next run works", async () => {
  const workers = [];
  const host = new ScriptHost({ createWorker: () => { const worker = inProcessWorker(engine); workers.push(worker); return worker; }, limits: { timeMs: 200 } });
  const stuck = await host.run({ source: "function f() { for (;;) {} }", calls: [{ name: "f" }] });
  assert.equal(stuck.violation, "time");
  assert.equal(host.restarts, 1);
  assert.ok(workers[0].terminated);
  const fine = await host.run({ source: "function vat(x) { return x * 0.21 }", calls: [{ name: "vat", args: [100] }] });
  assert.deepEqual([fine.ok, fine.value, workers.length], [true, 21, 2]);
});

test("the host answers fetchJSON through its fetcher with the note it's for", async () => {
  const seen = [];
  const host = new ScriptHost({ createWorker: () => inProcessWorker(engine), fetchJSON: async (url, context) => { seen.push([url, context.noteId]); return [1, 2, 3]; } });
  const result = await host.run({ source: "async function f() { return (await lima.fetchJSON('https://data.example/x')).length }", calls: [{ name: "f" }], grants: ["fetch:data.example"] }, { noteId: "n1" });
  assert.deepEqual([result.value, seen], [3, [["https://data.example/x", "n1"]]]);
});

// MARK: Formula functions

test("top-level functions register as formula functions; hooks and built-ins don't", () => {
  const source = "function vat(x) { return x * 0.21 }\nasync function price(sym) {}\nfunction render() {}\nfunction sum(a) {}\n  function inner() {}";
  assert.deepEqual(declaredFunctions(source).map(fn => fn.name), ["vat", "price", "render", "sum"]);
  const { functions, problems } = formulaFunctions([{ index: 0, source }], [{ id: "g1", source: "function vat(x) { return 0 }\nfunction tip(x) { return x * 0.15 }" }]);
  assert.deepEqual([...functions.keys()], ["vat", "price", "tip"]);
  assert.equal(functions.get("vat").scope, "note", "the note's own wins over the library's");
  assert.equal(functions.get("tip").scope, "global");
  assert.deepEqual(problems, ["sum is a built-in formula; rename yours."]);
  assert.deepEqual(formulaCalls("=vat(B2) + tip(C2) + round(1)", functions), ["vat", "tip"]);
  assert.equal(callKey("vat", [100, "x"]), 'vat(100,"x")');
});

test("=vat(B2) works in a table, with a placeholder until the script answers", async () => {
  const { functions } = formulaFunctions([{ index: 0, source: "function vat(x) { return x * 0.21 }" }]);
  const cache = new Map();
  let version = 0;
  const pending = [];
  const registry = () => ({
    version,
    has: name => functions.has(name),
    call(name, args) {
      const key = callKey(name, args);
      if (cache.has(key)) return cache.get(key);
      pending.push({ name, args, key });
      throw new Error("Working…");
    },
  });
  const rows = [["Item", "Net", "VAT"], ["Tea", "100", "=vat(B2)"], ["Total", "", "=C2 + 1"]];
  const first = evaluateTable(rows, {}, undefined, registry());
  assert.deepEqual([first.values[1][2], first.errors[1][2]], [null, "Working…"]);
  // The sandbox answers; the cells that used it recalculate.
  const answer = await run({ source: functions.get("vat").source, calls: pending.map(item => ({ name: item.name, args: item.args })) });
  pending.forEach((item, i) => cache.set(item.key, answer.results[i].value));
  version++;
  const second = evaluateTable(rows, {}, undefined, registry());
  assert.equal(second.values[1][2], 21);
  assert.equal(second.values[2][2], 22);
});

// MARK: Controls and tables

test("controls are checked, bounded and never HTML", () => {
  const { controls, problems } = checkControls([
    { type: "button", label: "Refresh", run: "refresh", primary: true },
    { type: "slider", id: "amount", label: "Amount", min: 0, max: 10, value: 50 },
    { type: "input", id: "name", value: "<img src=x onerror=alert(1)>" },
    { type: "select", id: "unit", options: ["kg", { value: "lb", label: "Pounds" }], value: "lb" },
    { type: "chart", kind: "line", data: [{ label: "Jan", value: 3 }, { label: "Feb", value: "x" }] },
    { type: "table", columns: ["A"], rows: [{ A: 1 }, [2]] },
    { type: "text", text: "Hello", tone: "good" },
    { type: "html", html: "<script>" },
    { type: "button", label: "No function" },
  ]);
  assert.deepEqual(controls.map(control => control.type), ["button", "slider", "input", "select", "chart", "table", "text"]);
  assert.equal(controls[1].value, 10, "clamped to max");
  assert.equal(controls[2].value, "<img src=x onerror=alert(1)>", "kept as text; drawn with textContent");
  assert.deepEqual(controls[3].options.map(option => option.label), ["kg", "Pounds"]);
  assert.deepEqual(controls[4].data, [{ label: "Jan", value: 3 }]);
  assert.deepEqual(controls[5].rows, [["1"], ["2"]]);
  assert.equal(problems.length, 2);
  assert.deepEqual(checkControls({ controls: [{ type: "text", text: "x" }] }).controls, [{ type: "text", text: "x", tone: null }]);
});

test("render(state) returns controls; a button's function changes lima.state first", async () => {
  const source = `function render(state) {
      return [{ type: "text", text: "Count: " + (state.count ?? 0) }, { type: "button", label: "Add", run: "add" }];
    }
    function add() { lima.state.count = (lima.state.count ?? 0) + 1; }`;
  const result = await run({ source, calls: [{ name: "add", withState: true }, { name: "render", optional: true, withState: true }], state: { count: 2 } });
  assert.equal(result.ok, true);
  assert.deepEqual(result.state, { count: 3 });
  assert.equal(checkControls(result.results[1].value).controls[0].text, "Count: 3");
  const none = await run({ source: "function vat(x) { return x }", calls: [{ name: "render", optional: true }] });
  assert.deepEqual(none.results[0], { ok: true, value: null, missing: true });
});

test("tables read from Markdown, change, and write back in place", () => {
  const markdown = "# Prices\n\n<!-- lima:table {\"columns\":{\"Price\":{\"type\":\"number\"}}} -->\n| Item | Price |\n| --- | --- |\n| Tea | $4 |\n| A \\| B | 6 |\n\n```\n| not | a |\n| --- | --- |\n```\n\n| X |\n|---|\n| 1 |\n";
  const tables = noteTables(markdown);
  assert.deepEqual(tables.map(table => [table.name, table.headers, table.rows]), [["Prices", ["Item", "Price"], [["Tea", "$4"], ["A | B", "6"]]], ["Table 2", ["X"], [["1"]]]]);
  assert.deepEqual(tableForScript(tables[0]).rows, [{ Item: "Tea", Price: 4 }, { Item: "A | B", Price: 6 }]);
  const next = applyTableChanges(markdown, [{ table: 0, rows: [["Tea", "5"], ["Pie|Tart", "7"]] }, { table: 9, rows: [] }]);
  assert.ok(next.includes("<!-- lima:table"), "the typed table's line stays");
  assert.ok(next.includes("| Item | Price |\n| --- | --- |\n| Tea | 5 |\n| Pie\\|Tart | 7 |\n\n```"));
  assert.ok(next.endsWith("| X |\n|---|\n| 1 |\n"), "the other table is untouched");
  assert.deepEqual(tableLines(["A"], [["1"]]), ["| A |", "| --- |", "| 1 |"]);
});

test("library entries are checked", () => {
  assert.equal(libraryEntry({ name: " ", source: "x" }).error, "Give the script a name.");
  assert.equal(libraryEntry({ name: "VAT", source: "" }).error, "The script is empty.");
  assert.deepEqual(libraryEntry({ name: "VAT", source: "function vat(x){}", scope: "global" }).entry, { id: null, name: "VAT", source: "function vat(x){}", scope: "global" });
});
