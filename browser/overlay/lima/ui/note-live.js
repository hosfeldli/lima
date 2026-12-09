/* Live pieces of a note: math (TeX drawn as MathML, with a live preview
 * while you edit), live embeds of another note's block (edit it here and
 * the source note changes too, and the other way round), @-mentions of tabs,
 * folders and notes that show what each is now, and due dates on tasks
 * (Today lists them; one click sends a task to Reminders). */
import { bridge, call, debounce, el, errorText, icon, markdown, onEvent } from "./lib.js";
import { texToMathML } from "./tex-mathml.sys.mjs";
import { findAnchoredLine, replaceAnchoredBlock } from "./note-nodes.sys.mjs";
import { noteLinkTargets, resolveNoteLink } from "./notebook.sys.mjs";
import { dueLabel, dueState, isoDay, taskDue, tasksIn, withDue } from "./note-tasks.sys.mjs";

const interactive = event => !!event.target.closest?.("input, select, textarea, button, a, label");

/** MathML for TeX into `node`, with the error as its title. */
export function drawMath(node, tex, display) {
  const { mathml, error } = texToMathML(tex, { display });
  node.innerHTML = mathml;
  node.classList.toggle("math-error", !!error);
  node.title = error ?? (display ? "Display math: double-click to edit" : "Math: click to edit");
  return error;
}

// MARK: Math

function mathEditor(PM, view, getPos, node, display, { onDone }) {
  const input = el(display ? "textarea" : "input", { class: "math-input", spellcheck: "false", "aria-label": "TeX", value: display ? null : node.attrs.tex,
    placeholder: display ? "\\int_0^1 x^2\\,dx" : "x^2" });
  if (display) input.value = node.attrs.tex;
  const preview = el("div", { class: "math-preview", "aria-live": "polite" });
  const problem = el("p", { class: "value-form-error", role: "status" });
  const paint = () => { const error = drawMath(preview, input.value, display); problem.textContent = error ?? ""; };
  input.addEventListener("input", paint);
  const commit = () => {
    const pos = getPos();
    if (typeof pos !== "number") return onDone();
    const tex = input.value.trim();
    const current = view.state.doc.nodeAt(pos);
    if (!current) return onDone();
    const tr = view.state.tr;
    if (!tex) tr.delete(pos, pos + current.nodeSize);
    else if (tex !== current.attrs.tex) tr.setNodeMarkup(pos, null, { tex });
    onDone();
    if (tr.docChanged) view.dispatch(tr);
    view.focus();
  };
  input.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); input.value = node.attrs.tex; commit(); }
    if (event.key === "Enter" && (!display || event.metaKey || event.ctrlKey)) { event.preventDefault(); commit(); }
  });
  input.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== input) commit(); }, 0));
  paint();
  return el("div", { class: `math-edit${display ? " display" : ""}`, contenteditable: "false" }, input, preview, problem,
    el("p", { class: "math-hint muted", text: display ? "⌘Return to finish, Escape to cancel" : "Return to finish" }));
}

export function mathViews(PM) {
  const view = display => (node, editorView, getPos) => {
    let current = node;
    const shown = el(display ? "div" : "span", { class: `note-math${display ? " display" : ""}`, contenteditable: "false" });
    const dom = el(display ? "div" : "span", { class: `math-host${display ? " display" : ""}`, "data-math": node.attrs.tex }, shown);
    drawMath(shown, node.attrs.tex, display);
    let editing = null;
    const edit = () => {
      if (editing) return;
      editing = mathEditor(PM, editorView, getPos, current, display, { onDone: () => { editing?.remove(); editing = null; dom.classList.remove("editing"); } });
      dom.classList.add("editing");
      dom.append(editing);
      editing.querySelector(".math-input").focus();
      editing.querySelector(".math-input").select?.();
    };
    dom.addEventListener(display ? "dblclick" : "click", event => { if (!editing && !interactive(event)) { event.preventDefault(); edit(); } });
    dom.addEventListener("keydown", event => { if (event.key === "Enter" && !editing) { event.preventDefault(); edit(); } });
    return {
      dom,
      update(next) {
        if (next.type !== current.type) return false;
        if (next.attrs.tex !== current.attrs.tex) { drawMath(shown, next.attrs.tex, display); dom.dataset.math = next.attrs.tex; }
        current = next;
        return true;
      },
      selectNode() { dom.classList.add("selected"); if (!display) edit(); },
      deselectNode() { dom.classList.remove("selected"); },
      stopEvent: event => !!editing?.contains(event.target),
      ignoreMutation: () => true,
      edit,
    };
  };
  return { math_inline: view(false), math_block: view(true) };
}

/** `$x^2$` then a space or punctuation becomes math; `$5 and $10` doesn't
 * (a digit after the closing $ means it was money). */
export function mathInputRules(PM, schema) {
  return [
    new PM.InputRule(/(^|[^$\\\w])\$([^\s$](?:[^$\n]{0,400}[^\s$\\])?)\$([^\d$\w])$/, (state, match, start, end) => {
      if (state.doc.resolve(start).parent.type.spec.code) return null;
      const from = start + match[1].length;
      return state.tr.replaceWith(from, end, [schema.nodes.math_inline.create({ tex: match[2] }), schema.text(match[3])]);
    }),
  ];
}

/** `$$` then Return on an empty line: display math. */
export function mathOnEnter(PM, schema) {
  return (state, dispatch, view) => {
    const { $from, empty } = state.selection;
    if (!empty || $from.parent.type !== schema.nodes.paragraph || $from.parent.textContent.trim() !== "$$" || $from.depth !== 1) return false;
    if (dispatch) {
      const tr = state.tr.replaceWith($from.before(), $from.after(), schema.nodes.math_block.create({ tex: "" }));
      dispatch(tr.setSelection(PM.NodeSelection.create(tr.doc, $from.before())));
      setTimeout(() => view?.nodeDOM($from.before())?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })), 0);
    }
    return true;
  };
}

// MARK: Live embeds

/** Every note, with the folder of titles more than one note has. */
let targetsCache = null;
function noteTargets() {
  targetsCache ??= Promise.all([call("notes.list"), bridge.browser("noteFolders").catch(() => ({ folders: [] }))])
    .then(([list, tree]) => noteLinkTargets(list, tree?.folders ?? [])).finally(() => setTimeout(() => { targetsCache = null; }, 3000));
  return targetsCache;
}

export function transclusionView(PM, { selfId }) {
  return (node, view, getPos) => {
    let current = node;
    const title = el("button", { type: "button", class: "transclusion-source", title: "Open the note this comes from" }, icon("note"), el("span", { text: node.attrs.note }));
    const badge = el("span", { class: "transclusion-badge", text: node.attrs.block ? "Live" : "Embedded note" });
    const body = el("div", { class: "transclusion-body" });
    const state = el("p", { class: "transclusion-state muted", role: "status" });
    const dom = el("div", { class: "note-transclusion", contenteditable: "false", role: "group", "aria-label": `Embedded from ${node.attrs.note}` },
      el("header", {}, title, badge), body, state);
    let source = null; // { id, markdown, revision }
    let editing = null;
    let saving = Promise.resolve();

    async function load() {
      try {
        const targets = await noteTargets();
        const target = resolveNoteLink(current.attrs.note, targets);
        if (!target) { show(null, `No note is called “${current.attrs.note}”.`); return; }
        if (target.id === selfId && !current.attrs.block) { show(null, "A note can't embed itself."); return; }
        const saved = await call("notes.get", { id: target.id });
        if (saved.secured) { show(null, "That note is locked."); return; }
        source = { id: saved.id, markdown: saved.markdown ?? "", revision: saved.revision, title: saved.title };
        title.lastChild.textContent = saved.title;
        paint();
      } catch (error) { show(null, errorText(error)); }
    }
    function show(content, message) {
      body.replaceChildren(...(content ? [content] : []));
      state.textContent = message ?? "";
      dom.classList.toggle("missing", !!message && !content);
    }
    function paint() {
      if (!source || editing) return;
      if (!current.attrs.block) {
        // A whole note: its first lines, read-only.
        const lines = source.markdown.split("\n");
        const shown = lines.slice(0, 24).join("\n");
        show(markdown(shown), lines.length > 24 ? "Open the note to read the rest." : "");
        return;
      }
      const found = findAnchoredLine(source.markdown, current.attrs.block);
      if (!found) { show(null, `That block isn't in “${source.title}” any more.`); return; }
      const rendered = markdown(found.prefix.includes("[") ? `${found.prefix}${found.words}` : found.words || " ");
      rendered.classList.add("transclusion-text");
      rendered.tabIndex = 0;
      rendered.title = "Click to edit here and in the note it comes from";
      rendered.addEventListener("click", event => { if (!event.target.closest("a, input")) edit(found); });
      rendered.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); edit(found); } });
      show(rendered, "");
    }
    /** Edits the source block's words; they save to the source note. */
    function edit(found) {
      const input = el("textarea", { class: "transclusion-input", rows: "1", spellcheck: "true", "aria-label": `Edit in ${source.title}` });
      input.value = found.words;
      const fit = () => { input.style.height = "auto"; input.style.height = `${input.scrollHeight}px`; };
      editing = input;
      body.replaceChildren(input);
      state.textContent = `Editing in “${source.title}” too`;
      fit();
      input.focus();
      const write = debounce(() => save(input.value), 500);
      input.addEventListener("input", () => { fit(); write(); });
      input.addEventListener("keydown", event => {
        event.stopPropagation();
        if (event.key === "Escape" || (event.key === "Enter" && !event.shiftKey)) { event.preventDefault(); input.blur(); }
      });
      input.addEventListener("blur", () => {
        write.flush();
        saving.then(() => { editing = null; paint(); });
      });
    }
    function save(words) {
      saving = saving.then(async () => {
        for (let attempt = 0; attempt < 2; attempt++) {
          const next = replaceAnchoredBlock(source.markdown, current.attrs.block, words);
          if (next === null) { state.textContent = "That block isn't in the note any more."; return; }
          if (next === source.markdown) return;
          try {
            const saved = await call("notes.apply", { id: source.id, edits: [{ setMarkdown: { _0: next } }], baseRevision: source.revision, author: "user" });
            source = { ...source, markdown: saved.markdown, revision: saved.revision };
            state.textContent = `Saved in “${source.title}”`;
            return;
          } catch (error) {
            // Changed there since: read it again and put this edit on top.
            if (!/changed \(expected revision/.test(errorText(error)) || attempt) { state.textContent = `Couldn't save: ${errorText(error)}`; return; }
            const latest = await call("notes.get", { id: source.id });
            source = { ...source, markdown: latest.markdown, revision: latest.revision };
          }
        }
      });
      return saving;
    }
    title.addEventListener("click", () => { if (source) bridge.openTab(`about:lima?note=${encodeURIComponent(source.id)}`); });
    // The source changed elsewhere (its own tab, an app): show it.
    const off = onEvent(message => {
      if (message.event !== "notes.changed" || !source || message.data?.id !== source.id || message.data.revision <= source.revision || message.data.secured) return;
      source = { ...source, markdown: message.data.markdown ?? source.markdown, revision: message.data.revision, title: message.data.title ?? source.title };
      if (!editing) paint();
    });
    load();
    return {
      dom,
      update(next) {
        if (next.type !== current.type) return false;
        const changed = next.attrs.note !== current.attrs.note || next.attrs.block !== current.attrs.block;
        current = next;
        if (changed) { title.lastChild.textContent = next.attrs.note; badge.textContent = next.attrs.block ? "Live" : "Embedded note"; load(); }
        return true;
      },
      stopEvent: event => dom.contains(event.target) && event.type !== "dragstart" && !(event.type === "mousedown" && event.target === dom),
      ignoreMutation: () => true,
      destroy: off,
    };
  };
}

// MARK: Mentions

/** Batches status questions for mentions on screen into one request. */
const mentionStatus = (() => {
  let pending = new Map();
  let timer = 0;
  const cache = new Map();
  const flush = async () => {
    timer = 0;
    const batch = pending;
    pending = new Map();
    const items = [...batch.keys()].map(key => { const [kind, ...id] = key.split(":"); return { kind, id: id.join(":") }; });
    const browserItems = items.filter(item => item.kind !== "note");
    let found = [];
    if (browserItems.length) found = await bridge.browser("noteMentions", { action: "status", items: browserItems }).catch(() => []);
    for (const item of items.filter(entry => entry.kind === "note")) {
      try {
        const note = await call("notes.get", { id: item.id });
        const tasks = tasksIn(note.markdown ?? "");
        found.push({ kind: "note", id: item.id, title: note.title, exists: !note.trashedAt, trashed: !!note.trashedAt,
          open: tasks.filter(task => !task.done).length, modifiedAt: note.modifiedAt });
      } catch { found.push({ kind: "note", id: item.id, exists: false }); }
    }
    for (const entry of found ?? []) {
      const key = `${entry.kind}:${entry.id}`;
      cache.set(key, entry);
      for (const resolve of batch.get(key) ?? []) resolve(entry);
      batch.delete(key);
    }
    for (const [key, waiting] of batch) {
      const [kind, ...id] = key.split(":");
      for (const resolve of waiting) resolve({ kind, id: id.join(":"), exists: false });
    }
  };
  return {
    get(kind, id, fresh = false) {
      const key = `${kind}:${id}`;
      if (!fresh && cache.has(key)) return Promise.resolve(cache.get(key));
      return new Promise(resolve => {
        if (!pending.has(key)) pending.set(key, []);
        pending.get(key).push(resolve);
        timer ||= setTimeout(flush, 30);
      });
    },
    forget() { cache.clear(); },
  };
})();

/** What a mention says about its thing now. */
export function mentionDetail(entry) {
  if (!entry?.exists) return entry?.kind === "tab" ? "Closed" : entry?.kind === "folder" ? "Folder gone" : "Note gone";
  if (entry.kind === "tab") return [entry.selected ? "Showing" : entry.loaded ? "Open" : "Open, asleep", entry.audible ? "playing" : "", entry.folder ? `in ${entry.folder}` : ""].filter(Boolean).join(" · ");
  if (entry.kind === "folder") return `${entry.tabs} ${entry.tabs === 1 ? "tab" : "tabs"}${entry.collapsed ? " · closed" : ""}`;
  return entry.open ? `${entry.open} open ${entry.open === 1 ? "task" : "tasks"}` : "Note";
}

export function mentionView() {
  return (node, view) => {
    let current = node;
    const label = el("span", { class: "mention-label", text: node.attrs.label || node.attrs.id });
    const dot = el("span", { class: "mention-dot", "aria-hidden": "true" });
    const dom = el("a", { class: `note-mention ${node.attrs.kind}`, href: "#", contenteditable: "false", "data-mention": `${node.attrs.kind}:${node.attrs.id}` },
      icon(node.attrs.kind === "tab" ? "tab" : node.attrs.kind === "folder" ? "folder" : "note"), label, dot);
    const paint = entry => {
      const detail = mentionDetail(entry);
      dom.dataset.state = !entry?.exists ? "gone" : entry.kind === "tab" ? (entry.selected ? "showing" : entry.loaded ? "open" : "asleep") : "here";
      if (entry?.exists && entry.title) label.textContent = entry.title;
      dom.title = `${entry?.title || current.attrs.label} · ${detail}${entry?.url ? `\n${entry.url}` : ""}\nClick to open`;
      dom.setAttribute("aria-label", `${current.attrs.kind} ${label.textContent}, ${detail}`);
    };
    const refresh = fresh => mentionStatus.get(current.attrs.kind, current.attrs.id, fresh).then(paint);
    refresh(false);
    dom.addEventListener("click", async event => {
      event.preventDefault();
      if (current.attrs.kind === "note") { bridge.openTab(`about:lima?note=${encodeURIComponent(current.attrs.id)}`); return; }
      const opened = await bridge.browser("noteMentions", { action: "open", kind: current.attrs.kind, id: current.attrs.id }).catch(() => false);
      if (!opened) { dom.dataset.state = "gone"; dom.title = `${current.attrs.label} is gone. It may have been closed.`; }
    });
    dom.limaRefresh = () => refresh(true);
    return {
      dom,
      update(next) {
        if (next.type !== current.type || next.attrs.kind !== current.attrs.kind) return false;
        const moved = next.attrs.id !== current.attrs.id;
        current = next;
        if (moved) refresh(true);
        return true;
      },
      stopEvent: event => event.type === "click" || event.type === "mousedown",
      ignoreMutation: () => true,
    };
  };
}

/** Keeps mentions on screen current: when the page shows again, and every
 * 20 seconds while it's visible. */
export function refreshMentions(root) {
  const run = () => { if (document.visibilityState !== "visible") return; for (const node of root.querySelectorAll(".note-mention")) node.limaRefresh?.(); };
  const timer = setInterval(run, 20_000);
  document.addEventListener("visibilitychange", run);
  addEventListener("focus", run);
  return () => { clearInterval(timer); document.removeEventListener("visibilitychange", run); removeEventListener("focus", run); };
}

/** What `@` offers to mention: tabs, folders and notes. */
export async function mentionChoices(selfId) {
  const [browser, notes] = await Promise.all([bridge.browser("noteMentions", { action: "targets" }).catch(() => ({ tabs: [], folders: [] })), noteTargets().catch(() => [])]);
  return [
    ...(browser?.tabs ?? []).map(tab => ({ kind: "tab", id: tab.id, label: tab.title, detail: tab.selected ? "Tab · showing" : "Tab" })),
    ...(browser?.folders ?? []).map(folder => ({ kind: "folder", id: folder.id, label: folder.title, detail: `Folder · ${folder.tabs} ${folder.tabs === 1 ? "tab" : "tabs"}` })),
    ...notes.filter(entry => entry.id !== selfId).map(entry => ({ kind: "note", id: entry.id, label: entry.title, detail: entry.folder ? `Note · ${entry.folder}` : "Note", modifiedAt: entry.modifiedAt })),
  ];
}

// MARK: Due dates

/** A chip at the end of each to-do with a date: Today, Tomorrow, Overdue…
 * The date's text shows while the cursor is in it. Click the chip to change
 * the date or send the task to Reminders. */
export function dueDatesPlugin(PM, { onChip }) {
  const key = new PM.PluginKey("lima-due-dates");
  const build = state => {
    const decorations = [];
    const now = new Date();
    state.doc.descendants((node, pos) => {
      if (node.type.name !== "list_item") return node.isBlock && !node.isTextblock;
      if (node.attrs.checked === null || !node.firstChild?.isTextblock) return true;
      const paragraph = node.firstChild;
      const text = paragraph.textContent;
      const found = taskDue(text);
      if (!found.due) return true;
      const start = pos + 2;
      // The date text: from where it starts in the paragraph's text to its end.
      let offset = 0, from = null, to = null;
      const wordsLength = found.text.length;
      paragraph.forEach((child, childOffset) => {
        if (!child.isText) { offset += 0; return; }
        const length = child.text.length;
        if (from === null && offset + length > wordsLength) from = start + childOffset + (wordsLength - offset);
        offset += length;
        to = start + childOffset + length;
      });
      const { from: selFrom, to: selTo } = state.selection;
      const editing = from !== null && selFrom >= from && selTo <= to;
      if (from !== null && to !== null && !editing) decorations.push(PM.Decoration.inline(from, to, { class: "task-due-source" }));
      const stateName = node.attrs.checked ? "done" : dueState(found.due, now);
      decorations.push(PM.Decoration.widget(start + paragraph.content.size, view => {
        const chip = el("button", { type: "button", class: `task-due ${stateName}`, contenteditable: "false", title: "Change the date or send to Reminders",
          onmousedown: event => event.preventDefault(), onclick: () => onChip(view, pos, chip) }, icon("calendar"), dueLabel(found.due, found.time, now));
        return chip;
      }, { side: 1, key: `due-${found.due}-${found.time}-${stateName}`, ignoreSelection: true, stopEvent: () => true }));
      return true;
    });
    return PM.DecorationSet.create(state.doc, decorations);
  };
  return new PM.Plugin({
    key,
    // Moving the cursor only matters when a date's text could show.
    state: { init: (_, state) => build(state), apply: (tr, set, _old, state) => (tr.docChanged || (tr.selectionSet && set !== PM.DecorationSet.empty && set.find().length) ? build(state) : set) },
    props: { decorations: state => key.getState(state) },
  });
}

/** Sets (or removes) the due date of the to-do at `pos`. */
export function setTaskDue(PM, view, pos, due, time = null) {
  const item = view.state.doc.nodeAt(pos);
  const paragraph = item?.firstChild;
  if (!paragraph?.isTextblock) return;
  const start = pos + 2;
  // Text only: the date lives in the paragraph's last text run(s).
  const words = paragraph.textContent;
  const next = withDue(words, due, time);
  // Replace just the trailing text that differs, keeping marks and nodes before it.
  let common = 0;
  while (common < words.length && common < next.length && words[common] === next[common]) common++;
  let textOffset = 0, from = null;
  paragraph.forEach((child, childOffset) => {
    if (from !== null || !child.isText) { if (!child.isText && from === null) textOffset += 0; return; }
    if (textOffset + child.text.length >= common) from = start + childOffset + (common - textOffset);
    textOffset += child.text.length;
  });
  if (from === null) from = start + paragraph.content.size;
  // The end of the text (before a block id, which stays last).
  let end = start;
  paragraph.forEach((child, childOffset) => { if (child.isText) end = start + childOffset + child.nodeSize; });
  const tr = view.state.tr;
  const tail = next.slice(common);
  if (end > from) tr.delete(from, end);
  if (tail) tr.insertText(tail, from);
  view.dispatch(tr);
}

/** The due date popover: a date, a time, Remove, and Send to Reminders. */
export function duePopover(PM, view, pos, anchor, { remind }) {
  const item = view.state.doc.nodeAt(pos);
  const found = taskDue(item?.firstChild?.textContent ?? "");
  const date = el("input", { type: "date", "aria-label": "Due date", value: found.due ?? isoDay(new Date()) });
  const time = el("input", { type: "time", "aria-label": "Time (optional)", value: found.time ?? "" });
  const status = el("p", { class: "muted", role: "status" });
  const box = el("form", { class: "table-popover due-popover", onsubmit: event => {
    event.preventDefault();
    if (date.value) setTaskDue(PM, view, pos, date.value, time.value || null);
    close();
  } },
  el("p", { class: "value-form-title", text: "Due" }), el("div", { class: "row" }, date, time),
  el("div", { class: "value-form-actions" },
    el("button", { type: "button", class: "ghost", onclick: () => { setTaskDue(PM, view, pos, null); close(); } }, "Remove Date"),
    el("button", { type: "button", class: "ghost", onclick: async () => {
      status.textContent = "Sending…";
      try {
        const result = await remind(pos);
        status.replaceChildren(result.added ? `Added to ${result.list} in Reminders.` : result.message ?? "Reminders didn't take it.");
        if (!result.added && /System Settings/.test(result.message ?? "")) {
          status.append(" ", el("button", { type: "button", class: "ghost", onclick: () => call("notes.tasks.remindersSettings").catch(() => {}) }, "Open Privacy Settings"));
        }
      } catch (error) { status.textContent = errorText(error); }
    } }, icon("bell"), "Send to Reminders"),
    el("button", { type: "submit", class: "primary" }, "Set")), status);
  document.body.append(box);
  const rect = anchor.getBoundingClientRect();
  box.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - box.offsetWidth - 8))}px`;
  box.style.top = `${Math.min(rect.bottom + 4, innerHeight - box.offsetHeight - 8)}px`;
  const outside = event => { if (!box.contains(event.target)) close(); };
  const key = event => { if (event.key === "Escape") { event.preventDefault(); close(); view.focus(); } };
  function close() { box.remove(); document.removeEventListener("mousedown", outside, true); document.removeEventListener("keydown", key, true); }
  setTimeout(() => document.addEventListener("mousedown", outside, true), 0);
  document.addEventListener("keydown", key, true);
  date.focus();
  return { close, box };
}
