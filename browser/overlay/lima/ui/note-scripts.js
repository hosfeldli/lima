/* Note scripts in the editor: the script block (code with highlighting,
 * autocomplete for `lima`, line numbers, inline errors, a console and the
 * controls its render() describes), the sheet that asks for a permission,
 * the card that holds scripts that arrived from elsewhere until you look,
 * formula functions for the note's tables, triggers (open, a button, a
 * table changing) and the script library.
 *
 * Scripts run in the sandbox (note-script-host.sys.mjs → a worker with
 * QuickJS); this file only draws what they return, with Lima's own
 * components. Nothing a script returns is HTML. The rules (permissions,
 * fingerprints, controls) are in note-scripts.sys.mjs; the threat model is
 * docs/architecture/note-scripts.md. */
import { bridge, call, el, errorText, icon } from "./lib.js";
import { artifactFromBlock } from "./rich-content.js";
import { PENDING } from "./note-extras.js";
import { ScriptHost } from "./note-script-host.sys.mjs";
import { callKey, checkControls, cleanGrants, completions, editKeepsApproval, formulaFunctions, hasGrant, noteTables, permissionDetail,
  permissionLabel, requestedPermissions, scriptBlocks, scriptFence, scriptsHash, scriptStatus, STARTER_SCRIPT, tableLines, LIMA_API } from "./note-scripts.sys.mjs";

const LANGUAGE = "lima-script";

// MARK: The sandbox

/** A blob worker takes this page's Content Security Policy (connect-src
 * 'none'), so even the worker itself has no network. */
function pageWorker() {
  const source = globalThis.LimaNoteScriptSource;
  if (typeof source !== "string") throw new Error("the sandbox hasn't loaded");
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  const worker = new Worker(url, { name: "Lima note scripts" });
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return worker;
}

let sourcesLoading = null;
/** The sandbox's code (note-script-sources.js), loaded once, only for a
 * note with a script. */
export function loadScriptSources() {
  if (typeof globalThis.LimaNoteScriptSource === "string") return Promise.resolve();
  sourcesLoading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "resource://lima-ui/note-script-sources.js";
    script.onload = () => resolve();
    script.onerror = () => { sourcesLoading = null; reject(new Error("The script sandbox didn't load.")); };
    document.head.append(script);
  });
  return sourcesLoading;
}

let sharedHost = null;
/** The page's one sandbox. fetchJSON goes to the browser, which checks the
 * note's grant again and fetches without cookies (LimaNoteScripts). */
export function scriptHost() {
  sharedHost ??= new ScriptHost({ createWorker: pageWorker, fetchJSON: (url, context) => bridge.browser("noteScriptFetch", { noteId: context.noteId, url }) });
  return sharedHost;
}

// MARK: Sheets

function sheet(label, ...children) {
  const panel = el("div", { class: "note-sheet script-sheet", role: "dialog", "aria-modal": "true", "aria-label": label }, ...children);
  document.body.append(panel);
  return panel;
}

/** Asks for `permissions` (ids) in plain words. Resolves with the ones you
 * allowed ([] for Don't Allow). */
export function askPermissions(permissions, { title = "This note's script" } = {}) {
  return new Promise(resolve => {
    const boxes = permissions.map(id => ({ id, box: el("input", { type: "checkbox", checked: true, "aria-describedby": `perm-${id}` }) }));
    const finish = value => { panel.remove(); document.removeEventListener("keydown", key, true); resolve(value); };
    const key = event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish([]); } };
    const panel = sheet("Script permission",
      el("header", {}, el("strong", { text: `${title} asks to:` })),
      el("ul", { class: "script-permissions" }, boxes.map(({ id, box }) => el("li", {},
        el("label", { class: "script-permission" }, box, el("span", {}, el("strong", { text: permissionLabel(id) }),
          el("small", { class: "muted", id: `perm-${id}`, text: permissionDetail(id) })))))),
      el("p", { class: "muted", text: "Only this note gets it, on this Mac. Change it any time from the script's ⋯ menu → Permissions." }),
      el("div", { class: "row" }, el("span", { class: "spacer" }),
        el("button", { type: "button", class: "ghost", onclick: () => finish([]) }, "Don't Allow"),
        el("button", { type: "button", class: "primary", "data-allow": "", onclick: () => finish(boxes.filter(item => item.box.checked).map(item => item.id)) }, "Allow")));
    document.addEventListener("keydown", key, true);
    panel.querySelector("[data-allow]").focus();
  });
}

function nameSheet({ title, label, value = "", global = false }) {
  return new Promise(resolve => {
    const name = el("input", { type: "text", value, "aria-label": label, maxlength: 80, autocomplete: "off" });
    const scope = el("input", { type: "checkbox", checked: global });
    const finish = result => { panel.remove(); resolve(result); };
    const panel = el("form", { class: "note-sheet script-sheet", role: "dialog", "aria-label": title, onsubmit: event => {
      event.preventDefault();
      if (name.value.trim()) finish({ name: name.value.trim(), scope: scope.checked ? "global" : "note" });
    } },
    el("header", {}, el("strong", { text: title }), el("button", { type: "button", class: "ghost", onclick: () => finish(null) }, "Cancel")),
    el("label", { class: "value-form-field" }, el("span", { text: label }), name),
    el("label", { class: "row" }, scope, el("span", { text: "Its functions work in every note's tables (a global script)" })),
    el("div", { class: "row" }, el("span", { class: "spacer" }), el("button", { type: "submit", class: "primary" }, "Save")));
    panel.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(null); } });
    document.body.append(panel);
    name.focus();
  });
}

// MARK: Controls

/** Draws checked controls (note-scripts.sys.mjs `checkControls`) with
 * Lima's own components. `act(kind, control, value)` runs the script. */
export function drawControls(controls, act) {
  return controls.map(control => {
    switch (control.type) {
      case "text": return el("p", { class: `script-text${control.tone ? ` ${control.tone}` : ""}`, text: control.text });
      case "button": return el("button", { type: "button", class: control.primary ? "primary" : "", "data-run": control.run,
        onclick: event => { event.preventDefault(); act("button", control); } }, control.label);
      case "slider": {
        const readout = el("output", { class: "note-value-readout", text: String(control.value) });
        const input = el("input", { type: "range", min: String(control.min), max: String(control.max), step: String(control.step), value: String(control.value),
          "aria-label": control.label, "data-id": control.id,
          oninput: () => { readout.textContent = input.value; },
          onchange: () => act("change", control, Number(input.value)) });
        return el("label", { class: "script-field" }, el("span", { text: control.label }), input, readout);
      }
      case "input": {
        const input = el("input", { type: control.number ? "number" : "text", value: control.value, placeholder: control.placeholder, "aria-label": control.label,
          "data-id": control.id, onchange: () => act("change", control, control.number ? Number(input.value) : input.value) });
        input.addEventListener("keydown", event => { event.stopPropagation(); if (event.key === "Enter") { event.preventDefault(); input.blur(); } });
        return el("label", { class: "script-field" }, el("span", { text: control.label }), input);
      }
      case "select": {
        const select = el("select", { "aria-label": control.label, "data-id": control.id, onchange: () => act("change", control, select.value) },
          control.options.map(option => el("option", { value: option.value, text: option.label, selected: option.value === control.value })));
        return el("label", { class: "script-field" }, el("span", { text: control.label }), select);
      }
      case "chart": {
        const figure = artifactFromBlock("chart", JSON.stringify({ title: control.label, type: control.kind, values: control.data }), el);
        return figure ?? el("p", { class: "muted", text: "This chart can't be drawn." });
      }
      case "table": return el("div", { class: "script-table" }, control.label ? el("strong", { text: control.label }) : null,
        el("table", {}, el("thead", {}, el("tr", {}, control.columns.map(column => el("th", { text: column })))),
          el("tbody", {}, control.rows.map(row => el("tr", {}, row.map(cell => el("td", { text: cell })))))));
      default: return null;
    }
  });
}

// MARK: The controller (one per open note)

/** Everything scripts need from one open note.
 *   noteId, title()       which note
 *   view()                the ProseMirror view (once it exists)
 *   PM, schema, parse     ProseMirror, and Markdown → a document
 *   markdown()            the note's Markdown now
 *   status(text)          the editor's status line */
export function noteScripts({ noteId, title, view, PM, schema, parse, markdown, status }) {
  const host = scriptHost();
  let state = { approved: null, grants: [], paused: false };
  let loaded = false;
  let hash = null;
  let library = [];
  const blocks = new Set(); // the script blocks' views
  const blockAt = index => [...blocks].find(block => block.index() === index);
  const errors = new Map(); // index → { line, message }
  const controlState = new Map(); // index → { id: value }
  const asked = new Set(); // permissions a run asked for and you haven't answered
  const card = el("div", { class: "notice script-review", role: "region", "aria-label": "Scripts in this note", hidden: true });
  const listeners = new Set();
  let suppressTableTrigger = 0;

  /** The scripts in the document now (the editor's own reading). */
  const docBlocks = (doc = view()?.state.doc) => {
    const out = [];
    doc?.descendants(node => {
      if (node.type.name === "code_block" && String(node.attrs.language).toLowerCase() === LANGUAGE) {
        out.push({ index: out.length, source: node.textContent.replace(/\n$/, "") });
        return false;
      }
      return node.isBlock;
    });
    return out;
  };
  const blockPositions = () => {
    const out = [];
    view()?.state.doc.descendants((node, pos) => {
      if (node.type.name === "code_block" && String(node.attrs.language).toLowerCase() === LANGUAGE) { out.push(pos); return false; }
      return node.isBlock;
    });
    return out;
  };
  const current = () => scriptStatus(hash, state);
  const changed = () => { paintCard(); for (const block of blocks) block.paint(); for (const fn of listeners) fn(); };

  async function refreshHash() {
    hash = await scriptsHash(docBlocks());
    return hash;
  }

  async function load() {
    try { state = { approved: null, grants: [], paused: false, ...(await call("notes.scripts.state", { id: noteId })) }; } catch {}
    try { library = await call("notes.scripts.library.list"); } catch { library = []; }
    loaded = true;
    await refreshHash();
    if (hash) await loadScriptSources().catch(error => status(errorText(error)));
    formulas.refresh();
    formulas.clear();
    changed();
  }

  async function approve(nextHash, grants = state.grants) {
    state = { ...state, approved: nextHash, grants: cleanGrants(grants), paused: false };
    try { state = { ...state, ...(await call("notes.scripts.approve", { id: noteId, hash: nextHash, grants: state.grants })) }; }
    catch (error) { status(errorText(error)); }
  }

  async function grant(permissions) {
    const grants = cleanGrants([...state.grants, ...permissions]);
    state = { ...state, grants };
    try { state = { ...state, ...(await call("notes.scripts.grant", { id: noteId, grants })) }; } catch (error) { status(errorText(error)); }
    for (const permission of permissions) asked.delete(permission);
    changed();
  }

  async function revoke(permission) {
    const grants = state.grants.filter(item => item !== permission);
    state = { ...state, grants };
    try { state = { ...state, ...(await call("notes.scripts.grant", { id: noteId, grants })) }; } catch (error) { status(errorText(error)); }
    changed();
  }

  async function setPaused(paused) {
    state = { ...state, paused };
    try { state = { ...state, ...(await call("notes.scripts.pause", { id: noteId, paused })) }; } catch (error) { status(errorText(error)); }
    formulas.clear();
    changed();
    if (!paused) runAll("open");
  }

  // MARK: The review card

  function paintCard() {
    const now = current();
    const list = docBlocks();
    if (!loaded || !list.length || now.run) { card.hidden = true; card.replaceChildren(); return; }
    const requested = [...new Set(list.flatMap(block => requestedPermissions(block.source)))];
    const boxes = requested.map(id => ({ id, box: el("input", { type: "checkbox", checked: hasGrant(state.grants, id) || now.reason === "review" }) }));
    card.hidden = false;
    card.dataset.reason = now.reason;
    card.replaceChildren(
      el("div", { class: "script-review-head" }, icon(now.reason === "paused" ? "pause" : "lock"),
        el("strong", { text: now.reason === "paused" ? "Scripts in this note are paused." : `${list.length === 1 ? "A script" : `${list.length} scripts`} in this note ${list.length === 1 ? "hasn't" : "haven't"} run on this Mac yet.` })),
      el("p", { class: "muted", text: now.reason === "paused" ? "You paused them. Nothing in them runs until you resume."
        : "The note came from somewhere else (sharing, sync, an app or an import), or its code changed outside this editor. Read the code and what it asks for, then decide." }),
      el("details", { class: "script-review-code" }, el("summary", { text: "The code" }),
        list.map(block => el("pre", { class: "script-review-source" }, el("code", { text: block.source })))),
      requested.length ? el("fieldset", { class: "script-review-asks" }, el("legend", { text: "It asks to" }),
        boxes.map(({ id, box }) => el("label", { class: "row" }, box, el("span", { text: permissionLabel(id) })))) : el("p", { class: "muted", text: "It asks for no permissions: it can only compute." }),
      el("div", { class: "row" },
        el("button", { type: "button", class: "primary", "data-run-scripts": "", onclick: async () => {
          await refreshHash();
          const chosen = boxes.filter(item => item.box.checked).map(item => item.id);
          await approve(hash, now.reason === "paused" ? state.grants : chosen);
          formulas.clear();
          changed();
          runAll("open");
        } }, now.reason === "paused" ? "Resume Scripts" : "Run Scripts"),
        el("button", { type: "button", class: "ghost", onclick: () => { card.hidden = true; } }, "Keep Paused")));
  }

  // MARK: Running

  function job(index, calls, trigger) {
    const source = docBlocks()[index]?.source ?? "";
    const needsTables = state.grants.includes("tables.read") || state.grants.includes("tables.write");
    return {
      source, calls, grants: state.grants, trigger,
      tables: needsTables ? noteTables(markdown()).map(table => ({ index: table.index, name: table.name, headers: table.headers, rows: table.rows })) : [],
      note: { title: title(), trigger },
      state: controlState.get(index) ?? {},
    };
  }

  /** Runs calls in script `index`. Asks for what it needs when `interactive`
   * (you pressed something), then runs once more. */
  async function runBlock(index, calls, { trigger = "run", interactive = false } = {}) {
    if (!current().run) { changed(); return null; }
    await loadScriptSources();
    let result = await host.run(job(index, calls, trigger), { noteId });
    if (result.needs?.length && interactive) {
      const allowed = await askPermissions(result.needs);
      if (allowed.length) {
        await grant(allowed);
        if (allowed.length === result.needs.length) result = await host.run(job(index, calls, trigger), { noteId });
      }
    }
    for (const permission of result.needs ?? []) if (!hasGrant(state.grants, permission)) asked.add(permission);
    finish(index, result);
    return result;
  }

  function finish(index, result) {
    const block = blockAt(index);
    if (result.error) errors.set(index, result.error); else errors.delete(index);
    if (result.state && typeof result.state === "object") controlState.set(index, result.state);
    block?.log(result.console ?? []);
    if (result.changes?.tables?.length) applyTables(result.changes.tables);
    if (typeof result.changes?.clipboard === "string") { bridge.copy(result.changes.clipboard); status("The script copied to the clipboard."); }
    // A render() call's controls, wherever it was among the calls.
    const rendered = (result.results ?? []).find(item => item?.render);
    block?.paint();
    return rendered;
  }

  /** A script's table changes as one undoable edit. */
  function applyTables(changes) {
    const editor = view();
    if (!editor) return;
    const positions = [];
    editor.state.doc.descendants((node, pos) => { if (node.type.name === "table") { positions.push({ node, pos }); return false; } return node.isBlock; });
    const tables = noteTables(markdown());
    const tr = editor.state.tr;
    for (const change of [...changes].sort((a, b) => b.table - a.table)) {
      const target = positions[change.table];
      const table = tables[change.table];
      if (!target || !table) continue;
      const parsed = parse(tableLines(table.headers, change.rows).join("\n"));
      const fresh = parsed.firstChild;
      if (fresh?.type.name !== "table") continue;
      tr.replaceWith(target.pos, target.pos + target.node.nodeSize, schema.nodes.table.create(target.node.attrs, fresh.content));
    }
    if (tr.docChanged) {
      suppressTableTrigger++;
      editor.dispatch(tr.setMeta("lima-script", true));
      setTimeout(() => { suppressTableTrigger--; }, 800);
      status("The script changed this note's tables. ⌘Z undoes it.");
    }
  }

  /** render() for block `index`, after running `before` (a button's
   * function, onChange…). Draws the controls. */
  async function render(index, { before = [], trigger = "run", interactive = false } = {}) {
    const calls = [...before.map(name => ({ name, withState: true })), { name: "render", optional: true, withState: true }];
    const result = await runBlock(index, calls, { trigger, interactive });
    if (!result) return null;
    const answer = result.results?.at(-1);
    const block = blockAt(index);
    if (answer?.ok && !answer.missing) {
      const { controls, problems } = checkControls(answer.value);
      block?.controls(controls, problems);
    } else if (answer?.missing) block?.controls([], []);
    return result;
  }

  function runAll(trigger) {
    if (!current().run) return;
    docBlocks().forEach(block => {
      const hooks = trigger === "open" ? ["onOpen"] : [];
      const has = name => new RegExp(`^(?:async\\s+)?function\\s*\\*?\\s*${name}\\s*\\(`, "m").test(block.source);
      render(block.index, { before: hooks.filter(has), trigger });
    });
  }

  // MARK: Formulas

  const formulas = (() => {
    let functions = new Map();
    const cache = new Map(); // source → Map(callKey → { value | error | pending })
    let version = 0;
    let queued = new Map(); // source → [{ name, args, key }]
    let flushing = false;
    const redraw = () => { version++; const editor = view(); if (editor) editor.dispatch(editor.state.tr.setMeta("lima-formulas", version)); };
    async function flush() {
      flushing = false;
      const batches = queued;
      queued = new Map();
      await loadScriptSources().catch(() => {});
      for (const [source, items] of batches) {
        const entries = cache.get(source);
        const result = await host.run({ source, calls: items.map(item => ({ name: item.name, args: item.args })), grants: state.grants, trigger: "formula",
          tables: [], note: { title: title(), trigger: "formula" }, state: {} }, { noteId });
        for (const permission of result.needs ?? []) if (!hasGrant(state.grants, permission)) asked.add(permission);
        items.forEach((item, i) => {
          const answer = result.results?.[i];
          let value = answer?.ok ? answer.value : null;
          if (typeof value === "boolean") value = value ? 1 : 0;
          if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) value = Number(value);
          entries?.set(item.key, answer?.ok
            ? Number.isFinite(value) ? { value } : { error: `${item.name} gave ${JSON.stringify(value)?.slice(0, 40) ?? "nothing"}, not a number` }
            : { error: answer?.error?.message ?? result.error?.message ?? "The script failed" });
        });
      }
      redraw();
      if (asked.size) changed();
    }
    return {
      refresh() {
        const { functions: found } = formulaFunctions(docBlocks(), library.filter(entry => entry.scope === "global"));
        functions = found;
        const live = new Set([...found.values()].map(fn => fn.source));
        for (const source of cache.keys()) if (!live.has(source)) cache.delete(source);
      },
      /** For evaluateTable: { has, call, version }. */
      registry() {
        return {
          version,
          has: name => functions.has(name),
          call(name, args) {
            const fn = functions.get(name);
            if (!fn) throw new Error(`No function named “${name}”`);
            if (fn.scope === "note" && !current().run) throw new Error("This note's scripts are paused");
            if (!cache.has(fn.source)) cache.set(fn.source, new Map());
            const entries = cache.get(fn.source);
            const key = callKey(name, args);
            const hit = entries.get(key);
            if (hit?.value !== undefined) return hit.value;
            if (hit?.error) throw new Error(hit.error);
            if (!hit) {
              entries.set(key, { pending: true });
              if (!queued.has(fn.source)) queued.set(fn.source, []);
              queued.get(fn.source).push({ name, args, key });
              if (!flushing) { flushing = true; queueMicrotask(flush); }
            }
            throw new Error(PENDING);
          },
        };
      },
      names: () => [...functions.keys()],
      clear() { cache.clear(); redraw(); },
    };
  })();

  // MARK: Edits

  /** After each transaction: your own typing in a script keeps it running
   * (if it was); a table changing runs onTableChange. */
  async function edited(tr, before) {
    if (!tr.docChanged) return;
    const was = docBlocks(before.doc);
    const now = docBlocks(tr.doc);
    const scriptsChanged = was.length !== now.length || was.some((block, i) => block.source !== now[i]?.source);
    if (scriptsChanged) {
      const beforeHash = await scriptsHash(was);
      const nextHash = await scriptsHash(now);
      hash = nextHash;
      if (!tr.getMeta("lima-load") && nextHash && editKeepsApproval(beforeHash, state)) await approve(nextHash);
      formulas.refresh();
      formulas.clear();
      changed();
      return;
    }
    if (tr.getMeta("lima-script") || suppressTableTrigger) return;
    let tablesChanged = false;
    tr.mapping.maps.forEach(map => map.forEach((from, to) => {
      before.doc.nodesBetween(from, Math.min(to, before.doc.content.size), node => { if (node.type.name === "table") tablesChanged = true; return !tablesChanged; });
    }));
    if (tablesChanged) tableChangedSoon();
  }
  let tableTimer = 0;
  function tableChangedSoon() {
    clearTimeout(tableTimer);
    tableTimer = setTimeout(() => {
      if (!current().run) return;
      for (const block of docBlocks()) {
        if (/^(?:async\s+)?function\s+onTableChange\s*\(/m.test(block.source)) render(block.index, { before: ["onTableChange"], trigger: "tableChange" });
      }
    }, 700);
  }

  // MARK: The script block

  function scriptView(node, editorView, getPos) {
    let currentNode = node;
    const indexOf = () => { const pos = getPos(); return typeof pos === "number" ? blockPositions().indexOf(pos) : -1; };
    const chip = el("span", { class: "script-chip", role: "status" });
    const runButton = el("button", { type: "button", class: "ghost script-run", title: "Run (⌘Return)", "aria-label": "Run script",
      onclick: () => render(indexOf(), { trigger: "run", interactive: true }) }, icon("play"), "Run");
    const allow = el("button", { type: "button", class: "ghost script-allow", hidden: true, onclick: async () => {
      const wanted = [...asked];
      const allowed = await askPermissions(wanted);
      if (allowed.length) { await grant(allowed); formulas.clear(); render(indexOf(), { trigger: "run" }); }
    } }, "Allow…");
    const consoleToggle = el("button", { type: "button", class: "ghost", "aria-expanded": "false", onclick: () => setConsole(consolePane.hidden) }, "Console");
    const more = el("button", { type: "button", class: "ghost icon-only", "aria-label": "Script menu", "aria-haspopup": "menu", onclick: () => openMenu() }, "⋯");
    const header = el("div", { class: "script-tools", contenteditable: "false" }, icon("code"), el("strong", { text: "Script" }), chip,
      el("span", { class: "spacer" }), allow, runButton, consoleToggle, more);
    const gutter = el("div", { class: "code-lines", contenteditable: "false", "aria-hidden": "true" });
    const code = el("code", { spellcheck: "false", "data-language": LANGUAGE });
    const problem = el("p", { class: "script-error", role: "alert", contenteditable: "false", hidden: true });
    const output = el("div", { class: "script-output", contenteditable: "false", "aria-live": "polite" });
    const consoleLines = el("ol", { class: "script-console-lines" });
    const consolePane = el("div", { class: "script-console", contenteditable: "false", hidden: true },
      el("div", { class: "row" }, el("strong", { text: "Console" }), el("span", { class: "spacer" }),
        el("button", { type: "button", class: "ghost", onclick: () => consoleLines.replaceChildren() }, "Clear")), consoleLines);
    const dom = el("div", { class: "code-host script-host" }, header,
      el("div", { class: "code-body" }, gutter, el("pre", { spellcheck: "false" }, code)), problem, output, consolePane);
    let lines = 0;
    const number = textValue => {
      const count = Math.max(1, String(textValue).split("\n").length);
      if (count !== lines) { lines = count; gutter.textContent = Array.from({ length: count }, (_, i) => i + 1).join("\n"); }
    };
    number(node.textContent);
    function setConsole(open) { consolePane.hidden = !open; consoleToggle.setAttribute("aria-expanded", String(open)); }

    const block = {
      index: indexOf,
      paint() {
        const index = indexOf();
        const now = current();
        chip.textContent = !loaded ? "" : now.run ? (state.grants.length ? `Allowed: ${state.grants.map(permissionLabel).join(", ")}` : "No permissions") : now.reason === "paused" ? "Paused" : "Not run yet: review above";
        chip.dataset.state = now.run ? "on" : "off";
        runButton.disabled = !now.run;
        allow.hidden = !now.run || !asked.size;
        allow.title = [...asked].map(permissionLabel).join(", ");
        const error = errors.get(index);
        problem.hidden = !error;
        problem.textContent = error ? `${error.line ? `Line ${error.line}: ` : ""}${error.message}` : "";
        dom.classList.toggle("has-error", !!error);
        markErrorLine(error?.line ?? null);
      },
      log(entries) {
        if (!entries.length) return;
        consoleLines.append(...entries.map(entry => el("li", { class: `script-log ${entry.level}`, text: entry.text })));
        while (consoleLines.childElementCount > 500) consoleLines.firstElementChild.remove();
        consoleLines.lastElementChild?.scrollIntoView?.({ block: "nearest" });
      },
      controls(controls, problems) {
        output.replaceChildren(...drawControls(controls, (kind, control, value) => {
          const index = indexOf();
          if (kind === "button") { render(index, { before: [control.run], trigger: "button", interactive: true }); return; }
          controlState.set(index, { ...(controlState.get(index) ?? {}), [control.id]: value });
          render(index, { before: control.onChange ? [control.onChange] : [], trigger: "change", interactive: true });
        }), ...problems.map(text => el("p", { class: "script-error", text })));
        output.hidden = !output.childElementCount;
      },
    };
    let marked = null;
    function markErrorLine(line) {
      if (marked === line) return;
      marked = line;
      const rows = gutter.textContent.split("\n");
      gutter.replaceChildren(...rows.map((label, i) => i + 1 === line ? el("span", { class: "script-error-line", title: problem.textContent }, `${label}\n`) : `${label}\n`));
    }

    function openMenu() {
      document.querySelector(".script-menu")?.remove();
      const index = indexOf();
      const item = (label, fn) => el("button", { type: "button", class: "fmt-menu-item", role: "menuitem", onclick: () => { menu.remove(); fn(); } }, label);
      const menu = el("div", { class: "fmt-menu script-menu", role: "menu", contenteditable: "false" },
        item("Permissions…", () => permissionsSheet()),
        item(state.paused ? "Resume Scripts in This Note" : "Pause Scripts in This Note", () => setPaused(!state.paused)),
        item("Earlier Versions…", () => versionsSheet(index)),
        item("Save to Script Library…", () => saveToLibrary(index)),
        item("Insert Function Reference", () => insertReference()));
      header.append(menu);
      const close = event => { if (!menu.contains(event.target)) { menu.remove(); document.removeEventListener("mousedown", close, true); } };
      document.addEventListener("mousedown", close, true);
      menu.querySelector("button").focus();
    }
    function insertReference() {
      const pos = getPos();
      if (typeof pos !== "number") return;
      const text = `\n// ${LIMA_API.map(entry => entry.signature).join("\n// ")}`;
      editorView.dispatch(editorView.state.tr.insertText(text, pos + 1 + currentNode.content.size));
    }

    // Typing in the controls mustn't reach the editor; ⌘Return runs.
    dom.addEventListener("keydown", event => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && code.contains(event.target.nodeType === 1 ? event.target : event.target.parentNode)) {
        event.preventDefault();
        render(indexOf(), { trigger: "run", interactive: true });
      }
    });

    const self = {
      dom, contentDOM: code,
      update(next) {
        if (next.type !== currentNode.type || String(next.attrs.language).toLowerCase() !== LANGUAGE) return false;
        currentNode = next;
        number(next.textContent);
        return true;
      },
      stopEvent: event => !code.contains(event.target),
      ignoreMutation: mutation => !code.contains(mutation.target) || mutation.type === "attributes" && mutation.target === code,
      destroy() { blocks.delete(block); },
    };
    // Each block view knows its place once the editor has laid it out.
    blocks.add(block);
    queueMicrotask(() => block.paint());
    return self;
  }

  // MARK: Permissions, versions, library

  function permissionsSheet() {
    const list = el("ul", { class: "script-permissions" });
    const finish = () => { panel.remove(); document.removeEventListener("keydown", key, true); };
    const key = event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(); } };
    const paint = () => list.replaceChildren(...(state.grants.length ? state.grants.map(id => el("li", { class: "row" },
      el("span", { class: "grow" }, el("strong", { text: permissionLabel(id) }), el("small", { class: "muted", text: ` ${permissionDetail(id)}` })),
      el("button", { type: "button", class: "ghost", "data-revoke": id, onclick: async () => { await revoke(id); formulas.clear(); paint(); } }, "Revoke")))
      : [el("li", { class: "muted", text: "Nothing yet. Scripts here can only compute; they ask when they need more." })]));
    const panel = sheet("Script permissions",
      el("header", {}, el("strong", { text: "What this note's scripts may do" }), el("button", { type: "button", class: "ghost", onclick: finish }, "Done")),
      list,
      el("p", { class: "muted", text: "Permissions stay on this Mac with this note. A copy of the note elsewhere (shared, synced or exported) starts with none." }));
    paint();
    document.addEventListener("keydown", key, true);
  }

  async function versionsSheet(index) {
    const list = el("ul", { class: "version-list" });
    const shown = el("pre", { class: "script-review-source" }, el("code", {}));
    const restore = el("button", { type: "button", class: "primary", disabled: true }, "Restore This Version");
    const close = el("button", { type: "button", class: "ghost" }, "Done");
    const panel = sheet("Earlier versions of this script", el("header", {}, el("strong", { text: "Earlier versions of this script" }), close),
      el("div", { class: "version-columns" }, list, shown), el("div", { class: "row" }, el("span", { class: "spacer" }), restore));
    close.addEventListener("click", () => panel.remove());
    let chosen = null;
    const now = docBlocks()[index]?.source ?? "";
    const seen = new Set([now]);
    try {
      const versions = (await call("notes.history", { id: noteId })).slice(0, 40);
      for (const version of versions) {
        const full = await call("notes.version", { id: noteId, revision: version.revision }).catch(() => null);
        const source = full ? scriptBlocks(full.markdown)[index]?.source : null;
        if (source === undefined || source === null || seen.has(source)) continue;
        seen.add(source);
        const button = el("button", { type: "button", class: "version-entry", "aria-pressed": "false" },
          el("strong", { text: new Date(version.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) }),
          el("span", { class: "muted", text: `${source.split("\n").length} lines${version.replacedBy?.startsWith("agent:") ? " · before an app's edit" : ""}` }));
        button.addEventListener("click", () => {
          for (const other of list.querySelectorAll("button")) other.setAttribute("aria-pressed", String(other === button));
          chosen = source;
          shown.firstChild.textContent = source;
          restore.disabled = false;
        });
        list.append(el("li", {}, button));
      }
    } catch (error) { list.append(el("li", { class: "error", text: errorText(error) })); }
    if (!list.childElementCount) list.append(el("li", { class: "muted", text: "No earlier versions of this script. They appear as you edit the note." }));
    restore.addEventListener("click", () => {
      const pos = blockPositions()[index];
      const editor = view();
      if (chosen === null || pos === undefined || !editor) return;
      const target = editor.state.doc.nodeAt(pos);
      editor.dispatch(editor.state.tr.replaceWith(pos + 1, pos + 1 + target.content.size, chosen ? schema.text(chosen) : []));
      status("Restored that version of the script. ⌘Z undoes it.");
      panel.remove();
    });
  }

  async function saveToLibrary(index) {
    const source = docBlocks()[index]?.source ?? "";
    const named = await nameSheet({ title: "Save to Script Library", label: "Name", value: title() ? `${title()} script` : "" });
    if (!named) return;
    try {
      await call("notes.scripts.library.save", { entry: { name: named.name, source, scope: named.scope } });
      library = await call("notes.scripts.library.list");
      formulas.refresh();
      status(`Saved “${named.name}” to your Script Library. Insert it from / in any note.`);
    } catch (error) { status(errorText(error)); }
  }

  // MARK: Autocomplete for `lima`

  const completer = el("div", { class: "value-picker script-complete", role: "listbox", "aria-label": "Lima API", hidden: true });
  let completing = null; // { from, to, items, index }
  function closeCompleter() { completer.hidden = true; completing = null; }
  function paintCompleter() {
    completer.replaceChildren(...completing.items.map((item, i) => el("div", { class: "value-picker-item", role: "option", "aria-selected": String(i === completing.index),
      onmousedown: event => { event.preventDefault(); completing.index = i; accept(); } },
    el("code", { text: item.label }), item.detail ? el("small", { class: "muted", text: item.detail }) : null)));
  }
  function accept() {
    const editor = view();
    if (!completing || !editor) return false;
    const item = completing.items[completing.index];
    editor.dispatch(editor.state.tr.insertText(item.insert, completing.from, completing.to));
    closeCompleter();
    return true;
  }
  const completionPlugin = new PM.Plugin({
    view: () => ({
      update(editor) {
        const { selection } = editor.state;
        const parent = selection.$from.parent;
        if (!selection.empty || parent.type.name !== "code_block" || String(parent.attrs.language).toLowerCase() !== LANGUAGE) { closeCompleter(); return; }
        const before = parent.textBetween(0, selection.$from.parentOffset, "\n").split("\n").at(-1);
        const found = completions(before);
        if (!found.items.length || !/[.\w]$/.test(before)) { closeCompleter(); return; }
        const typedFrom = selection.from - (before.length - found.from);
        completing = { from: typedFrom, to: selection.from, items: found.items.slice(0, 12), index: Math.min(completing?.index ?? 0, found.items.length - 1) };
        const at = editor.coordsAtPos(selection.from);
        completer.style.left = `${Math.round(at.left)}px`;
        completer.style.top = `${Math.round(at.bottom + 4)}px`;
        completer.hidden = false;
        paintCompleter();
      },
      destroy: closeCompleter,
    }),
    props: {
      handleKeyDown(_editor, event) {
        if (!completing || completer.hidden) return false;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          completing.index = (completing.index + (event.key === "ArrowDown" ? 1 : -1) + completing.items.length) % completing.items.length;
          paintCompleter();
          return true;
        }
        if (event.key === "Tab" || (event.key === "Enter" && !event.metaKey && !event.shiftKey)) return accept();
        if (event.key === "Escape") { closeCompleter(); return true; }
        return false;
      },
    },
  });
  document.body.append(completer);

  // MARK: Library in the slash menu

  function slashItems(insert) {
    return [
      { label: "Script", detail: "code that runs in a sandbox, with controls", run: () => insert(scriptFence(STARTER_SCRIPT)) },
      ...library.map(entry => ({ label: `${entry.name} (script)`, detail: entry.scope === "global" ? "from your Script Library · global" : "from your Script Library",
        run: () => insert(scriptFence(entry.source)) })),
    ];
  }

  return {
    card, completionPlugin, scriptView, edited, load, render, runAll, slashItems,
    functions: () => formulas.registry(),
    reloaded: async () => { await refreshHash(); formulas.refresh(); changed(); },
    destroy() { completer.remove(); clearTimeout(tableTimer); },
    // For Lima's own tests (note_scripts.py).
    test: {
      host, status: () => ({ ...current(), hash, state: { ...state } }), asked: () => [...asked], errors: () => Object.fromEntries(errors),
      controlState: index => controlState.get(index) ?? {}, formulaNames: () => formulas.names(), grant, revoke, setPaused,
      /** What a worker started like the sandbox's (a blob, under this
       * page's CSP) gets when it tries the network itself. */
      probeNetwork(url) {
        const source = `fetch(${JSON.stringify(url)}).then(() => postMessage("fetched"), error => postMessage("blocked: " + error));
          try { const x = new XMLHttpRequest(); x.open("GET", ${JSON.stringify(url)}, false); x.send(); postMessage("xhr " + x.status); } catch (error) { postMessage("xhr blocked"); }`;
        const blob = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
        return new Promise(resolve => {
          const answers = [];
          const done = () => { try { worker?.terminate(); } catch {} resolve(answers); };
          let worker = null;
          try {
            worker = new Worker(blob);
            worker.onmessage = event => { answers.push(String(event.data)); if (answers.length >= 2) done(); };
            worker.onerror = event => { answers.push(`error ${event.message}`); event.preventDefault(); };
          } catch (error) { answers.push(`no worker: ${error}`); }
          setTimeout(done, 4000);
        });
      },
      /** Runs functions in script `index` then render(), as a button does. */
      run: (index, names, { interactive = false } = {}) => render(index, { before: names, trigger: "button", interactive }),
      onChange: fn => listeners.add(fn),
    },
  };
}

// MARK: Settings → Notes → Scripts

/** The Script Library (rename, edit, make global, delete) and the notes
 * whose scripts have permissions on this Mac (revoke, pause, forget). */
export function scriptSettings() {
  const libraryList = el("ul", { class: "script-library", "aria-label": "Script Library" });
  const notesList = el("ul", { class: "script-library", "aria-label": "Notes with script permissions" });
  const statusLine = el("p", { class: "muted", role: "status" });
  async function paint() {
    let entries = [], notes = [];
    try { [entries, notes] = await Promise.all([call("notes.scripts.library.list"), call("notes.scripts.list")]); } catch (error) { statusLine.textContent = errorText(error); return; }
    libraryList.replaceChildren(...(entries.length ? entries.map(entry => {
      const name = el("input", { type: "text", value: entry.name, "aria-label": "Script name", maxlength: 80 });
      const global = el("input", { type: "checkbox", checked: entry.scope === "global" });
      const source = el("textarea", { spellcheck: "false", "aria-label": `${entry.name} code`, hidden: true });
      source.value = entry.source;
      const save = async patch => {
        try { await call("notes.scripts.library.save", { entry: { id: entry.id, ...patch } }); statusLine.textContent = "Saved."; }
        catch (error) { statusLine.textContent = errorText(error); }
      };
      name.addEventListener("change", () => save({ name: name.value }));
      global.addEventListener("change", () => save({ scope: global.checked ? "global" : "note" }));
      source.addEventListener("change", () => save({ source: source.value }));
      return el("li", { class: "script-library-entry", "data-id": entry.id },
        el("div", { class: "grow" }, name, source),
        el("label", { class: "row", title: "Its functions work in every note's tables" }, global, "Global"),
        el("button", { type: "button", class: "ghost", onclick: () => { source.hidden = !source.hidden; } }, "Edit"),
        el("button", { type: "button", class: "ghost", "data-delete": entry.id, onclick: async () => {
          await call("notes.scripts.library.delete", { id: entry.id }).catch(error => { statusLine.textContent = errorText(error); });
          paint();
        } }, "Delete"));
    }) : [el("li", { class: "muted", text: "No saved scripts. In a script's ⋯ menu, choose Save to Script Library; insert one from / in any note." })]));
    notesList.replaceChildren(...(notes.length ? notes.map(item => el("li", {},
      el("span", { class: "grow" }, el("strong", { text: item.title || "Untitled" }),
        el("small", { class: "muted", text: ` ${item.paused ? "Paused" : item.status === "review" ? "Waiting for review" : "Runs"}${item.grants.length ? ` · ${item.grants.map(permissionLabel).join(", ")}` : ""}` })),
      el("button", { type: "button", class: "ghost", onclick: () => bridge.openTab(`about:lima?note=${encodeURIComponent(item.id)}`) }, "Open"),
      el("button", { type: "button", class: "ghost", onclick: async () => { await call("notes.scripts.forget", { id: item.id }).catch(() => {}); paint(); } }, "Revoke All")))
      : [el("li", { class: "muted", text: "No note's scripts have permissions on this Mac." })]));
  }
  paint();
  return el("section", { class: "card script-settings" }, el("h2", { text: "Scripts" }),
    el("p", { class: "muted", text: "Scripts in notes run in a sandbox with no network and no access to anything until you allow it, note by note. Scripts that arrive from elsewhere wait for you to review them." }),
    el("h3", { text: "Script Library" }), libraryList,
    el("h3", { text: "Notes with script permissions" }), notesList, statusLine);
}
