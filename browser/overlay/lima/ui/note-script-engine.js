/* The note-script engine: runs one script in QuickJS (compiled to
 * WebAssembly, vendor/quickjs.js) with the `lima` API and nothing else.
 * A classic script, so the sandbox worker (note-script-worker.js) loads it
 * with importScripts and `browser/tests` loads it in Node; it defines
 * `LimaScriptEngine` and touches no DOM, network or Lima API itself.
 *
 * Each run gets a fresh QuickJS runtime and context, so runs share nothing.
 * The runtime has a memory cap and a stack cap, and an interrupt handler
 * stops the script when its CPU time for the run is spent. What the script
 * reaches:
 *   lima.tables.*, lima.clipboard.write  only with the note's permission
 *   lima.fetchJSON(url)                  asks the host, which fetches only
 *                                        hosts the note was allowed
 *   lima.note, lima.state, console.*     plain data
 * A run never throws: it answers { ok, value, results, console, changes,
 * needs, state, error, violation }. A `violation` ("time" or "memory") tells
 * the host to throw this worker away. */
(function (root) {
  "use strict";

  const DEFAULT_LIMITS = { timeMs: 2000, memoryBytes: 16 << 20, stackBytes: 512 << 10, waitMs: 15000, fetchesPerRun: 20,
    consoleLines: 200, consoleChars: 2000, resultBytes: 512 << 10 };

  const PRELUDE = `(() => {
    "use strict";
    const host = globalThis.__lima, fetchHost = globalThis.__limaFetch;
    delete globalThis.__lima; delete globalThis.__limaFetch;
    const stringify = JSON.stringify, parse = JSON.parse, freeze = Object.freeze, toText = String;
    const ask = (op, ...args) => { const answer = host(op, stringify(args)); return answer === undefined ? undefined : parse(answer); };
    const show = value => { if (typeof value === "string") return value; try { const text = stringify(value); return text === undefined ? toText(value) : text; } catch { return toText(value); } };
    const log = level => (...values) => { host("console", stringify([level, values.map(show).join(" ")])); };
    const tables = freeze({
      list: () => ask("tables.list"),
      read: table => ask("tables.read", table ?? 0),
      write: (table, rows) => ask("tables.write", table, rows),
      setCell: (table, row, column, value) => ask("tables.setCell", table, row, column, value),
      addRow: (table, row) => ask("tables.addRow", table, row),
    });
    const state = parse(host("state", "[]") ?? "{}");
    const note = freeze(parse(host("note", "[]") ?? "{}"));
    globalThis.lima = freeze({ tables, clipboard: freeze({ write: text => ask("clipboard.write", toText(text)) }),
      fetchJSON: url => fetchHost(toText(url)), note, state });
    globalThis.console = freeze({ log: log("log"), info: log("info"), warn: log("warn"), error: log("error"), debug: log("log") });
    globalThis.__limaExport = value => { const text = stringify(value === undefined ? null : value); return text === undefined ? "null" : text; };
  })();`;

  const permissionWords = {
    "tables.read": "read this note's tables",
    "tables.write": "change this note's tables",
    "clipboard.write": "copy to the clipboard",
  };

  /** fetch:host for a URL a script may fetch (note-scripts.sys.mjs
   * `fetchPermission`, repeated here so the worker needs no module). */
  function fetchPermission(url) {
    let parsed;
    try { parsed = new URL(String(url)); } catch { return null; }
    if (parsed.username || parsed.password) return null;
    const host = parsed.host.toLowerCase();
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?::\d{1,5})?$/.test(host)) return null;
    if (parsed.protocol === "https:") return `fetch:${host}`;
    if (parsed.protocol === "http:" && /^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/.test(host)) return `fetch:${host}`;
    return null;
  }

  function errorInfo(value) {
    const error = value && typeof value === "object" ? value : { message: String(value) };
    const stack = String(error.stack ?? "");
    const match = /\(script:(\d+)(?::\d+)?\)|script:(\d+)/.exec(stack);
    const line = match ? Number(match[1] ?? match[2]) : null;
    const name = error.name && error.name !== "Error" ? `${error.name}: ` : "";
    return { message: `${name}${String(error.message ?? "Something went wrong").slice(0, 300)}`, line, stack: stack.slice(0, 1000) };
  }

  class Engine {
    constructor(QuickJS) {
      this.QuickJS = QuickJS;
    }

    /** job: { source, calls: [{ name, args, optional }], grants, tables,
     * note, state, limits }. host: { fetchJSON(url) → Promise<value> }. */
    async run(job, host = {}) {
      const limits = { ...DEFAULT_LIMITS, ...(job.limits ?? {}) };
      const grants = new Set(Array.isArray(job.grants) ? job.grants : []);
      const tables = (Array.isArray(job.tables) ? job.tables : []).map(table => ({ index: table.index, name: String(table.name ?? ""),
        headers: (table.headers ?? []).map(String), rows: (table.rows ?? []).map(row => row.map(cell => String(cell ?? ""))) }));
      const out = { ok: false, value: null, results: [], console: [], changes: { tables: [], clipboard: null }, needs: [], state: null,
        error: null, violation: null, cpuMs: 0, fetches: 0 };
      const need = permission => { if (!out.needs.includes(permission)) out.needs.push(permission); };
      const changed = new Set();
      let consoleChars = 0;
      const pending = new Set();
      let disposed = false;
      const started = Date.now();

      const runtime = this.QuickJS.newRuntime();
      runtime.setMemoryLimit(limits.memoryBytes);
      runtime.setMaxStackSize(limits.stackBytes);
      let deadline = Infinity;
      runtime.setInterruptHandler(() => Date.now() > deadline);
      const ctx = runtime.newContext();
      const handles = [];
      const deferreds = [];
      const keep = handle => { handles.push(handle); return handle; };

      // CPU time: each slice of work in QuickJS gets what's left of the budget.
      const slice = work => {
        const begin = Date.now();
        deadline = begin + Math.max(0, limits.timeMs - out.cpuMs);
        try { return work(); } finally { out.cpuMs += Date.now() - begin; deadline = Infinity; }
      };
      const classify = info => {
        if (/interrupted/i.test(info.message) && out.cpuMs >= limits.timeMs - 5) {
          out.violation = "time";
          return { message: `The script ran longer than ${limits.timeMs / 1000} seconds, so Lima stopped it.`, line: info.line };
        }
        if (/out of memory/i.test(info.message)) {
          out.violation = "memory";
          return { message: `The script used more than ${Math.round(limits.memoryBytes / (1 << 20))} MB, so Lima stopped it.`, line: info.line };
        }
        if (/stack overflow/i.test(info.message)) return { message: "The script called itself too deeply (stack overflow).", line: info.line };
        return info;
      };
      const failure = handle => {
        let dumped;
        try { dumped = ctx.dump(handle); } catch { dumped = null; }
        handle.dispose();
        // An error QuickJS can't even describe comes from a heap that's full.
        return classify(errorInfo(dumped ?? { message: "out of memory" }));
      };
      const thrown = message => ({ error: ctx.newError(message) });

      const find = ref => {
        if (typeof ref === "number") return tables.find(table => table.index === ref) ?? null;
        const name = String(ref ?? "").trim().toLowerCase();
        return tables.find(table => table.name.toLowerCase() === name) ?? null;
      };
      const asScript = table => ({ name: table.name, index: table.index, columns: [...table.headers],
        rows: table.rows.map(row => Object.fromEntries(table.headers.map((header, c) => [header || `Column ${c + 1}`, value(row[c])]))),
        cells: table.rows.map(row => [...row]) });
      const value = text => { const clean = String(text ?? "").replace(/[$€£,\s]/g, ""); return /^-?\d+(?:\.\d+)?$/.test(clean) ? Number(clean) : String(text ?? ""); };
      const columnIndex = (table, column) => typeof column === "number" ? column
        : table.headers.findIndex(header => header.toLowerCase() === String(column ?? "").toLowerCase());
      const rowCells = (table, row) => table.headers.map((header, c) => {
        const cell = Array.isArray(row) ? row[c] : row && typeof row === "object" ? row[header] : c === 0 ? row : "";
        return cell === null || cell === undefined ? "" : typeof cell === "object" ? JSON.stringify(cell) : String(cell);
      });

      const OPS = {
        console([level, textValue]) {
          if (out.console.length >= limits.consoleLines) return undefined;
          const line = String(textValue ?? "").slice(0, limits.consoleChars);
          consoleChars += line.length;
          out.console.push({ level: ["log", "info", "warn", "error"].includes(level) ? level : "log", text: line });
          if (out.console.length === limits.consoleLines) out.console.push({ level: "warn", text: `Only the first ${limits.consoleLines} lines are shown.` });
          return undefined;
        },
        state: () => JSON.stringify(job.state && typeof job.state === "object" ? job.state : {}),
        note: () => JSON.stringify({ title: String(job.note?.title ?? ""), trigger: String(job.note?.trigger ?? "run") }),
        "tables.list"() {
          if (!grants.has("tables.read")) return deny("tables.read");
          return JSON.stringify(tables.map(table => ({ name: table.name, index: table.index, columns: [...table.headers] })));
        },
        "tables.read"([ref]) {
          if (!grants.has("tables.read")) return deny("tables.read");
          const table = find(ref);
          if (!table) throw new Error(`This note has no table ${JSON.stringify(ref)}.`);
          return JSON.stringify(asScript(table));
        },
        "tables.write"([ref, rows]) {
          if (!grants.has("tables.write")) return deny("tables.write");
          const table = find(ref);
          if (!table) throw new Error(`This note has no table ${JSON.stringify(ref)}.`);
          if (!Array.isArray(rows)) throw new Error("lima.tables.write needs an array of rows.");
          if (rows.length > 1000) throw new Error("A table can have at most 1,000 rows.");
          table.rows = rows.map(row => rowCells(table, row));
          changed.add(table.index);
          return undefined;
        },
        "tables.setCell"([ref, row, column, cell]) {
          if (!grants.has("tables.write")) return deny("tables.write");
          const table = find(ref);
          if (!table) throw new Error(`This note has no table ${JSON.stringify(ref)}.`);
          const c = columnIndex(table, column);
          if (!Number.isInteger(row) || row < 0 || row >= table.rows.length) throw new Error(`Row ${row} isn't in “${table.name}” (rows count from 0).`);
          if (!(c >= 0 && c < table.headers.length)) throw new Error(`“${table.name}” has no column ${JSON.stringify(column)}.`);
          table.rows[row][c] = cell === null || cell === undefined ? "" : String(cell);
          changed.add(table.index);
          return undefined;
        },
        "tables.addRow"([ref, row]) {
          if (!grants.has("tables.write")) return deny("tables.write");
          const table = find(ref);
          if (!table) throw new Error(`This note has no table ${JSON.stringify(ref)}.`);
          if (table.rows.length >= 1000) throw new Error("A table can have at most 1,000 rows.");
          table.rows.push(rowCells(table, row));
          changed.add(table.index);
          return undefined;
        },
        "clipboard.write"([textValue]) {
          if (!grants.has("clipboard.write")) return deny("clipboard.write");
          out.changes.clipboard = String(textValue ?? "").slice(0, 100_000);
          return undefined;
        },
      };
      function deny(permission) {
        need(permission);
        throw new Error(`This script needs permission to ${permissionWords[permission]}. Lima asks you when you run it.`);
      }

      try {
        // The two doors out of the sandbox, and the prelude that hides them
        // behind `lima` and `console`.
        const hostFn = keep(ctx.newFunction("__lima", (opHandle, argsHandle) => {
          const op = ctx.getString(opHandle);
          if (!Object.hasOwn(OPS, op)) return thrown("Unknown operation");
          let args;
          try { args = JSON.parse(ctx.getString(argsHandle)); } catch { return thrown("Lima couldn't read those arguments."); }
          try {
            const answer = OPS[op](Array.isArray(args) ? args : []);
            return answer === undefined ? undefined : ctx.newString(answer);
          } catch (error) { return thrown(String(error?.message ?? error)); }
        }));
        ctx.setProp(ctx.global, "__lima", hostFn);
        const fetchFn = keep(ctx.newFunction("__limaFetch", urlHandle => {
          const url = ctx.getString(urlHandle);
          const deferred = ctx.newPromise();
          deferreds.push(deferred);
          const settle = (ok, payload) => {
            if (disposed) return;
            const handle = ok ? payload : ctx.newError(payload);
            (ok ? deferred.resolve : deferred.reject)(handle);
            handle.dispose();
          };
          const permission = fetchPermission(url);
          if (!permission) { settle(false, "lima.fetchJSON takes an https:// address (or http://localhost)."); return deferred.handle; }
          if (!grants.has(permission)) { need(permission); settle(false, `This script needs permission to fetch from ${permission.slice(6)}. Lima asks you when you run it.`); return deferred.handle; }
          if (out.fetches >= limits.fetchesPerRun) { settle(false, `A run can fetch at most ${limits.fetchesPerRun} times.`); return deferred.handle; }
          if (typeof host.fetchJSON !== "function") { settle(false, "Fetching isn't available here."); return deferred.handle; }
          out.fetches++;
          const work = Promise.resolve().then(() => host.fetchJSON(url)).then(data => {
            if (disposed) return;
            const text = JSON.stringify(data ?? null);
            const parsed = ctx.evalCode(`(${text})`, "data");
            if (parsed.error) { parsed.error.dispose(); settle(false, "The response wasn't JSON."); return; }
            settle(true, parsed.value);
          }, error => settle(false, String(error?.message ?? error ?? "The fetch failed.").slice(0, 300)));
          pending.add(work);
          work.finally(() => pending.delete(work));
          return deferred.handle;
        }));
        ctx.setProp(ctx.global, "__limaFetch", fetchFn);
        const prelude = ctx.evalCode(PRELUDE, "lima");
        if (prelude.error) { out.error = failure(prelude.error); return out; }
        prelude.value.dispose();

        const source = String(job.source ?? "");
        const loaded = slice(() => ctx.evalCode(source, "script", { type: "global" }));
        if (loaded.error) { out.error = failure(loaded.error); return out; }
        const loadedValue = loaded.value;

        // Each call (render, a button's function, formula functions…).
        const calls = Array.isArray(job.calls) ? job.calls.slice(0, 500) : [];
        const promises = [];
        for (const [i, call] of calls.entries()) {
          const fn = ctx.getProp(ctx.global, String(call.name ?? ""));
          if (ctx.typeof(fn) !== "function") {
            fn.dispose();
            out.results[i] = call.optional ? { ok: true, value: null, missing: true } : { ok: false, error: { message: `The script has no function named ${call.name}.`, line: null } };
            continue;
          }
          // withState: the function gets lima.state itself (render(state)),
          // so what a button's function changed shows straight away.
          const argHandles = call.withState ? [(() => {
            const limaHandle = ctx.getProp(ctx.global, "lima");
            const stateHandle = ctx.getProp(limaHandle, "state");
            limaHandle.dispose();
            return stateHandle;
          })()] : (Array.isArray(call.args) ? call.args : []).slice(0, 20).map(arg => {
            const parsed = ctx.evalCode(`(${JSON.stringify(arg ?? null)})`, "args");
            return parsed.error ? (parsed.error.dispose(), ctx.undefined) : parsed.value;
          });
          const result = slice(() => ctx.callFunction(fn, ctx.undefined, ...argHandles));
          fn.dispose();
          for (const handle of argHandles) if (handle !== ctx.undefined) handle.dispose();
          if (result.error) { out.results[i] = { ok: false, error: failure(result.error) }; if (out.violation) break; continue; }
          promises.push({ i, handle: result.value });
        }
        if (!out.violation) loadedValue.dispose();
        // Promises (an async function, fetchJSON) settle as the host answers.
        let waiting = promises;
        while (!out.violation && waiting.length) {
          const jobs = slice(() => runtime.executePendingJobs(-1));
          if (jobs.error) { const info = failure(jobs.error); if (out.violation) { out.error = info; break; } }
          const still = [];
          for (const entry of waiting) {
            const state = ctx.getPromiseState(entry.handle);
            if (state.type === "pending") { still.push(entry); continue; }
            if (state.type === "rejected") { out.results[entry.i] = { ok: false, error: failure(state.error) }; }
            else {
              const exported = exportValue(state.value);
              out.results[entry.i] = exported.error ? { ok: false, error: exported.error } : { ok: true, value: exported.value };
              if (!state.notAPromise) state.value.dispose();
            }
            entry.handle.dispose();
          }
          waiting = still;
          if (!waiting.length || out.violation) break;
          if (!pending.size) {
            for (const entry of waiting) out.results[entry.i] = { ok: false, error: { message: "The script is waiting for something that never comes.", line: null } };
            break;
          }
          const left = limits.waitMs - (Date.now() - started);
          if (left <= 0) {
            for (const entry of waiting) out.results[entry.i] = { ok: false, error: { message: `The script waited longer than ${limits.waitMs / 1000} seconds.`, line: null } };
            break;
          }
          let timer;
          await Promise.race([Promise.race([...pending]), new Promise(resolve => { timer = setTimeout(resolve, left); })]);
          clearTimeout(timer);
        }
        if (!out.violation) {
          // What the controls hold after the run (a button may change them).
          const stateHandle = ctx.getProp(ctx.global, "lima");
          const inner = ctx.getProp(stateHandle, "state");
          stateHandle.dispose();
          const exported = exportValue(inner);
          inner.dispose();
          out.state = exported.error ? null : exported.value;
        }
        const firstError = out.results.find(result => result && !result.ok);
        if (out.violation) out.error = out.error ?? out.results.find(result => result?.error)?.error ?? { message: "The script was stopped.", line: null };
        else if (firstError) out.error = firstError.error;
        out.ok = !out.violation && !firstError;
        out.value = out.results[0]?.ok ? out.results[0].value : null;
        out.changes.tables = [...changed].map(index => ({ table: index, rows: tables.find(table => table.index === index).rows }));
        return out;
      } catch (error) {
        const info = classify(errorInfo(error));
        out.error = out.error ?? info;
        return out;
      } finally {
        disposed = true;
        // After a violation QuickJS's heap may be in any state; the host
        // throws this worker away, so a failed dispose doesn't matter.
        try {
          for (const deferred of deferreds) if (deferred.alive) deferred.dispose();
          for (const handle of handles) if (handle.alive) handle.dispose();
          ctx.dispose();
          runtime.dispose();
        } catch {}
      }

      function exportValue(handle) {
        const exporter = ctx.getProp(ctx.global, "__limaExport");
        const result = slice(() => ctx.callFunction(exporter, ctx.undefined, handle));
        exporter.dispose();
        if (result.error) return { error: failure(result.error) };
        const textValue = ctx.getString(result.value);
        result.value.dispose();
        if (textValue.length > limits.resultBytes) return { error: { message: "The script returned more than Lima shows (512 KB).", line: null } };
        try { return { value: JSON.parse(textValue) }; } catch { return { value: null }; }
      }
    }
  }

  root.LimaScriptEngine = {
    DEFAULT_LIMITS,
    fetchPermission,
    errorInfo,
    /** An engine from a loaded QuickJS WebAssembly module. */
    create: QuickJS => new Engine(QuickJS),
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
