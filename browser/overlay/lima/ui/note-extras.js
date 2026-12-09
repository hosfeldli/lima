/* Editor plugins and panels for the Notes editor (note-editor.js): code
 * blocks with a language, highlighting and Copy; checklist progress;
 * folding sections; Focus mode; table formulas; links to missing notes;
 * moving blocks; the outline and version history panels. Each plugin only
 * decorates: nothing here changes how a note is stored. */
import { bridge, call, el, errorText, icon, relativeTime } from "./lib.js";
import { evaluateTable, formatValue } from "./rich-content.js";
import { CalcGraph } from "./calc-graph.sys.mjs";
import { lineDiff } from "./notebook.sys.mjs";
import { noteOutline } from "./note-format.sys.mjs";

// MARK: Code blocks

export const LANGUAGES = [["", "Plain text"], ["js", "JavaScript"], ["ts", "TypeScript"], ["py", "Python"], ["swift", "Swift"], ["sh", "Shell"],
  ["json", "JSON"], ["html", "HTML"], ["css", "CSS"], ["sql", "SQL"], ["go", "Go"], ["rust", "Rust"], ["java", "Java"], ["c", "C"],
  ["cpp", "C++"], ["rb", "Ruby"], ["yaml", "YAML"], ["md", "Markdown"]];
const ALIASES = { javascript: "js", typescript: "ts", python: "py", bash: "sh", zsh: "sh", shell: "sh", yml: "yaml", ruby: "rb", "c++": "cpp", markdown: "md", golang: "go", rs: "rust" };
export const languageOf = value => ALIASES[String(value ?? "").toLowerCase()] ?? String(value ?? "").toLowerCase();

const KEYWORDS = new Set(("abstract as async await break case catch class const continue def default defer del do elif else enum export extends " +
  "false final finally fn for from func function go guard if impl import in interface is lambda let loop match mod mut new nil none null " +
  "of override package pass private protected pub public raise return self static struct super switch this throw throws true try type " +
  "typeof use var void where while with yield select from where insert update delete into values create table and or not").split(" "));
const HASH_COMMENTS = new Set(["py", "sh", "rb", "yaml"]);

/** Highlighting tokens for `text`: [{ from, to, kind }]. Small and
 * forgiving rather than exact: comments, strings, numbers and keywords. */
export function codeTokens(text, language) {
  const lang = languageOf(language);
  if (!lang || text.length > 50_000 || lang === "md") return [];
  const comment = HASH_COMMENTS.has(lang) ? "#[^\\n]*" : lang === "html" ? "<!--[^]*?-->" : lang === "sql" ? "--[^\\n]*" : "\\/\\/[^\\n]*|\\/\\*[^]*?\\*\\/";
  const pattern = new RegExp(`(${comment})|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\b\\d+(?:\\.\\d+)?\\b)|(\\b[A-Za-z_]\\w*\\b)`, "g");
  const out = [];
  for (const match of text.matchAll(pattern)) {
    const kind = match[1] ? "comment" : match[2] ? "string" : match[3] ? "number" : KEYWORDS.has(lang === "sql" ? match[4].toLowerCase() : match[4]) ? "keyword" : null;
    if (kind) out.push({ from: match.index, to: match.index + match[0].length, kind });
    if (out.length > 5000) break;
  }
  return out;
}

export function codeView(PM) {
  return (node, view, getPos) => {
    let current = node;
    const select = el("select", { class: "code-language", "aria-label": "Language" });
    const fill = language => {
      const known = LANGUAGES.some(([value]) => value === language);
      select.replaceChildren(...LANGUAGES.map(([value, label]) => el("option", { value, text: label })),
        ...(known ? [] : [el("option", { value: language, text: language })]));
      select.value = language;
    };
    fill(languageOf(node.attrs.language));
    select.addEventListener("change", () => {
      const pos = getPos();
      if (typeof pos === "number") view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...current.attrs, language: select.value }));
    });
    const copy = el("button", { type: "button", class: "ghost code-copy", title: "Copy code", onclick: async () => {
      try { await navigator.clipboard.writeText(current.textContent); copy.textContent = "Copied"; } catch { copy.textContent = "Couldn't copy"; }
      setTimeout(() => { copy.textContent = "Copy"; }, 1200);
    } }, "Copy");
    const header = el("div", { class: "code-tools", contenteditable: "false" }, select, copy);
    const code = el("code", { spellcheck: "false" });
    // Line numbers in a gutter beside the code, never part of it (copying
    // the code copies the code alone).
    const gutter = el("div", { class: "code-lines", contenteditable: "false", "aria-hidden": "true" });
    let lines = 0;
    const number = text => {
      const count = Math.max(1, String(text).split("\n").length);
      if (count === lines) return;
      lines = count;
      gutter.textContent = Array.from({ length: count }, (_, i) => i + 1).join("\n");
    };
    number(node.textContent);
    const dom = el("div", { class: "code-host" }, header, el("div", { class: "code-body" }, gutter, el("pre", { spellcheck: "false" }, code)));
    return {
      dom, contentDOM: code,
      update(next) {
        if (next.type !== current.type) return false;
        if (languageOf(next.attrs.language) !== select.value) fill(languageOf(next.attrs.language));
        current = next;
        number(next.textContent);
        return true;
      },
      stopEvent: event => header.contains(event.target),
      ignoreMutation: mutation => header.contains(mutation.target) || gutter.contains(mutation.target),
    };
  };
}

function highlightPlugin(PM) {
  const build = doc => {
    const decorations = [];
    doc.descendants((node, pos) => {
      if (node.type.name !== "code_block") return node.isBlock;
      for (const token of codeTokens(node.textContent, node.attrs.language)) {
        decorations.push(PM.Decoration.inline(pos + 1 + token.from, pos + 1 + token.to, { class: `tok-${token.kind}` }));
      }
      return false;
    });
    return PM.DecorationSet.create(doc, decorations);
  };
  return new PM.Plugin({
    state: { init: (_, state) => build(state.doc), apply: (tr, set) => tr.docChanged ? build(tr.doc) : set },
    props: { decorations(state) { return this.getState(state); } },
  });
}

// MARK: Checklist progress

/** For a to-do (or list item) with to-dos under it: how many are done. */
export function taskCounts(item) {
  let done = 0, total = 0;
  item.descendants(child => {
    if (child.type.name === "list_item" && child.attrs.checked !== null) { total++; if (child.attrs.checked) done++; }
    return true;
  });
  return { done, total };
}

function progressPlugin(PM) {
  const build = doc => {
    const decorations = [];
    doc.descendants((node, pos) => {
      if (node.type.name !== "list_item") return node.isBlock;
      if (node.childCount > 1) {
        const { done, total } = taskCounts(node);
        if (total) {
          const end = pos + 1 + node.firstChild.nodeSize - 1;
          decorations.push(PM.Decoration.widget(end, () => {
            const badge = el("span", { class: `task-progress${done === total ? " complete" : ""}`, contenteditable: "false", "aria-label": `${done} of ${total} done` },
              el("i", { style: { "--progress": String(done / total) } }), `${done}/${total}`);
            return badge;
          }, { side: 1, key: `progress-${done}-${total}`, ignoreSelection: true }));
        }
      }
      return true;
    });
    return PM.DecorationSet.create(doc, decorations);
  };
  return new PM.Plugin({
    state: { init: (_, state) => build(state.doc), apply: (tr, set) => tr.docChanged ? build(tr.doc) : set },
    props: { decorations(state) { return this.getState(state); } },
  });
}

// MARK: Folding and Focus mode

/** Top-level blocks a folded heading hides: up to the next heading at its
 * level or above. `folded` holds the headings' positions. */
export function foldedRanges(doc, folded) {
  const hidden = [];
  let pos = 0;
  let hiding = null;
  doc.forEach(node => {
    const level = node.type.name === "heading" ? node.attrs.level : 0;
    if (hiding && level && level <= hiding) hiding = null;
    if (hiding) hidden.push({ from: pos, to: pos + node.nodeSize });
    else if (level && folded.has(pos)) hiding = level;
    pos += node.nodeSize;
  });
  return hidden;
}

export function foldPlugin(PM) {
  const key = new PM.PluginKey("lima-fold");
  const plugin = new PM.Plugin({
    key,
    state: {
      init: () => ({ folded: new Set(), focus: false }),
      apply(tr, value) {
        const meta = tr.getMeta(key);
        let folded = value.folded;
        if (tr.docChanged && folded.size) {
          folded = new Set([...folded].map(pos => tr.mapping.mapResult(pos)).filter(result => !result.deleted).map(result => result.pos));
        }
        if (meta?.toggle !== undefined) {
          folded = new Set(folded);
          if (folded.has(meta.toggle)) folded.delete(meta.toggle); else folded.add(meta.toggle);
        }
        if (meta?.unfoldAll) folded = new Set();
        return { folded, focus: meta?.focus ?? value.focus };
      },
    },
    props: {
      decorations(state) {
        const { folded, focus } = key.getState(state);
        const decorations = [];
        let pos = 0;
        state.doc.forEach(node => {
          if (node.type.name === "heading") {
            const at = pos;
            const open = !folded.has(at);
            decorations.push(PM.Decoration.widget(at + 1, view => el("button", { type: "button", class: `fold-toggle${open ? "" : " folded"}`, contenteditable: "false",
              title: open ? "Fold this section" : "Show this section", "aria-label": open ? "Fold section" : "Unfold section", "aria-expanded": String(open),
              onmousedown: event => event.preventDefault(),
              onclick: () => view.dispatch(view.state.tr.setMeta(key, { toggle: at })) }, icon("chevron")), { side: -1, key: `fold-${at}-${open}`, ignoreSelection: true }));
            if (!open) decorations.push(PM.Decoration.node(at, at + node.nodeSize, { class: "folded-heading" }));
          }
          pos += node.nodeSize;
        });
        for (const range of foldedRanges(state.doc, folded)) decorations.push(PM.Decoration.node(range.from, range.to, { class: "folded-away" }));
        if (focus) {
          const { $from } = state.selection;
          if ($from.depth >= 1) decorations.push(PM.Decoration.node($from.before(1), $from.after(1), { class: "focus-current" }));
        }
        return PM.DecorationSet.create(state.doc, decorations);
      },
    },
  });
  return { plugin, key };
}

// MARK: Table formulas

/** Cells that start with = show their result, except while you edit them. */
function formulaPlugin(PM, scope) {
  // One calculation graph per table (by its place in the note), kept between
  // edits so changing a cell recalculates only the cells that use it.
  const graphs = new Map();
  return new PM.Plugin({
    props: {
      decorations(state) {
        const decorations = [];
        let tableIndex = -1;
        state.doc.descendants((table, tablePos) => {
          // Tables sit among blocks; nothing inside a paragraph can be one.
          if (table.type.name !== "table") return table.isBlock && !table.isTextblock;
          tableIndex++;
          let any = false;
          table.descendants(cell => { if (!any && /^\s*=/.test(cell.textContent) && cell.type.spec.tableRole) any = true; return !any; });
          if (!any) return false;
          const rows = [], cells = [];
          table.forEach((row, rowOffset, r) => {
            rows.push([]);
            row.forEach((cell, cellOffset, c) => {
              rows[r].push(cell.textContent);
              cells.push({ r, c, cell, pos: tablePos + 1 + rowOffset + 1 + cellOffset });
            });
          });
          let result;
          if (!graphs.has(tableIndex)) graphs.set(tableIndex, new CalcGraph());
          try { result = evaluateTable(rows, scope(), graphs.get(tableIndex)); } catch { return false; }
          const { from, to } = state.selection;
          for (const { r, c, cell, pos } of cells) {
            if (!/^\s*=/.test(cell.textContent)) continue;
            const value = result.values[r][c];
            const error = result.errors[r][c];
            const shown = Number.isFinite(value) ? formatValue(value) : "?";
            decorations.push(PM.Decoration.node(pos, pos + cell.nodeSize, { class: `formula-cell${error ? " formula-error" : ""}`,
              title: error ? `${error} in “${cell.textContent.trim()}”` : cell.textContent.trim(), "data-value": Number.isFinite(value) ? String(value) : "" }));
            const editing = from >= pos && to <= pos + cell.nodeSize;
            if (editing || !cell.content.size) continue;
            decorations.push(PM.Decoration.inline(pos + 1, pos + cell.nodeSize - 1, { class: "cell-formula-source" }));
            decorations.push(PM.Decoration.widget(pos + 1, () => el("span", { class: "cell-formula-value", contenteditable: "false" }, shown),
              { side: -1, key: `f-${shown}`, ignoreSelection: true }));
          }
          return false;
        });
        return PM.DecorationSet.create(state.doc, decorations);
      },
    },
  });
}

// MARK: Links to missing notes

function missingLinksPlugin(PM, titles) {
  const key = new PM.PluginKey("lima-missing-links");
  const mark = (known, node, pos, out) => {
    if (node.type.name === "note_link" && !known.has(node.attrs.title.trim().toLowerCase())) {
      out.push(PM.Decoration.node(pos, pos + node.nodeSize, { class: "note-link-missing", title: `No note is called “${node.attrs.title}”. ⌘-click to create it or pick a close match.` }));
    }
  };
  const all = doc => {
    const known = titles();
    if (!known) return PM.DecorationSet.empty;
    const out = [];
    doc.descendants((node, pos) => { mark(known, node, pos, out); return node.isBlock || node.isTextblock; });
    return PM.DecorationSet.create(doc, out);
  };
  const plugin = new PM.Plugin({
    key,
    // Read in full when the note opens or the list of notes changes; after
    // that only the paragraphs an edit touched, so long notes type quickly.
    state: {
      init: (_, state) => all(state.doc),
      apply(tr, set) {
        if (tr.getMeta(key) !== undefined) return all(tr.doc);
        if (!tr.docChanged) return set;
        const known = titles();
        if (!known) return PM.DecorationSet.empty;
        set = set.map(tr.mapping, tr.doc);
        const size = tr.doc.content.size;
        const done = new Set();
        tr.mapping.maps.forEach((map, index) => {
          const after = tr.mapping.slice(index + 1);
          map.forEach((_from, _to, start, end) => {
            const from = Math.max(0, Math.min(after.map(start, -1), size)), to = Math.max(0, Math.min(after.map(end, 1), size));
            tr.doc.nodesBetween(from, to, (node, pos) => {
              if (!node.isTextblock) return true;
              if (done.has(pos)) return false;
              done.add(pos);
              set = set.remove(set.find(pos, pos + node.nodeSize));
              const out = [];
              node.forEach((child, offset) => mark(known, child, pos + 1 + offset, out));
              if (out.length) set = set.add(tr.doc, out);
              return false;
            });
          });
        });
        return set;
      },
    },
    props: { decorations: state => key.getState(state) },
  });
  return { plugin, refresh: view => view.dispatch(view.state.tr.setMeta(key, Date.now())) };
}

// MARK: Moving blocks

/** Moves the top-level block holding the cursor up (-1) or down (1), as
 * one undoable change. */
export function moveBlock(PM, direction) {
  return (state, dispatch) => {
    const { $from } = state.selection;
    if ($from.depth < 1) return false;
    const index = $from.index(0);
    const target = index + direction;
    if (target < 0 || target >= state.doc.childCount) return false;
    if (dispatch) {
      const node = state.doc.child(index);
      const start = $from.before(1);
      const offset = state.selection.from - start;
      const tr = state.tr.delete(start, start + node.nodeSize);
      let insertAt = 0;
      for (let i = 0; i < target; i++) insertAt += tr.doc.child(i).nodeSize;
      tr.insert(insertAt, node);
      tr.setSelection(PM.TextSelection.near(tr.doc.resolve(Math.min(insertAt + offset, tr.doc.content.size))));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

/** A handle beside the block under the pointer: drag it to move the block. */
function blockHandle(PM, view) {
  const handle = el("div", { class: "block-handle", draggable: "true", title: "Drag to move · ⇧⌘↑ or ⇧⌘↓", "aria-hidden": "true", hidden: true }, "⋮⋮");
  let pos = null;
  const place = event => {
    if (view.dom.hidden) return;
    const found = view.posAtCoords({ left: event.clientX + 40, top: event.clientY });
    if (!found) return;
    const $pos = view.state.doc.resolve(found.inside >= 0 ? found.inside : found.pos);
    if ($pos.depth < 1 && found.inside < 0) return;
    const top = $pos.depth >= 1 ? $pos.before(1) : found.inside;
    const dom = view.nodeDOM(top);
    if (!(dom instanceof Element)) return;
    pos = top;
    const rect = dom.getBoundingClientRect();
    const host = view.dom.getBoundingClientRect();
    handle.style.top = `${rect.top - host.top + view.dom.offsetTop + 2}px`;
    handle.hidden = false;
  };
  view.dom.addEventListener("mousemove", place);
  view.dom.parentElement?.addEventListener("mouseleave", () => { handle.hidden = true; });
  handle.addEventListener("dragstart", event => {
    if (pos === null) return;
    const node = view.state.doc.nodeAt(pos);
    if (!node) return;
    const selection = PM.NodeSelection.create(view.state.doc, pos);
    view.dispatch(view.state.tr.setSelection(selection));
    const slice = selection.content();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", node.textContent.slice(0, 200));
    event.dataTransfer.setDragImage(view.nodeDOM(pos), 0, 0);
    view.dragging = { slice, move: true, node: selection };
  });
  return handle;
}

// MARK: The set

/** Everything above, for the editor: plugins, node views, and the handle. */
export function editorExtras(PM, { scope, titles }) {
  const fold = foldPlugin(PM);
  const missing = missingLinksPlugin(PM, titles);
  return {
    plugins: [highlightPlugin(PM), progressPlugin(PM), fold.plugin, formulaPlugin(PM, scope), missing.plugin],
    nodeViews: { code_block: codeView(PM) },
    fold,
    refreshLinks: missing.refresh,
    handle: view => blockHandle(PM, view),
  };
}

// MARK: Panels

/** A small sheet over the note (version history, outline). */
function sheet(title, ...children) {
  const close = el("button", { type: "button", class: "ghost", "aria-label": "Close" }, "Done");
  const node = el("div", { class: "note-sheet", role: "dialog", "aria-label": title }, el("header", {}, el("strong", { text: title }), close), ...children);
  const done = () => { node.remove(); document.removeEventListener("keydown", key, true); };
  const key = event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); done(); } };
  close.addEventListener("click", done);
  document.addEventListener("keydown", key, true);
  document.body.append(node);
  return { node, done };
}

/** The outline: every heading, a filter, and folding. */
export function outlinePanel(view, PM, fold, goToBlock) {
  const input = el("input", { type: "search", placeholder: "Find a heading", "aria-label": "Find a heading", autocomplete: "off" });
  const list = el("ul", { class: "outline-list" });
  const panel = sheet("Outline", input, list,
    el("div", { class: "row" },
      el("button", { type: "button", class: "ghost", onclick: () => { foldAll(true); paint(); } }, "Fold All"),
      el("button", { type: "button", class: "ghost", onclick: () => { view.dispatch(view.state.tr.setMeta(fold.key, { unfoldAll: true })); paint(); } }, "Unfold All")));
  const positions = () => { const out = []; let pos = 0; view.state.doc.forEach(node => { out.push(pos); pos += node.nodeSize; }); return out; };
  function foldAll() {
    const starts = positions();
    // One toggle per transaction: apply them in turn.
    for (const entry of noteOutline(view.state.doc)) {
      const at = starts[entry.index];
      if (!fold.key.getState(view.state).folded.has(at)) view.dispatch(view.state.tr.setMeta(fold.key, { toggle: at }));
    }
  }
  function paint() {
    const query = input.value.trim().toLowerCase();
    const entries = noteOutline(view.state.doc);
    const starts = positions();
    const { folded } = fold.key.getState(view.state);
    const top = Math.min(...entries.map(entry => entry.level));
    const shown = entries.filter(entry => !query || entry.text.toLowerCase().includes(query));
    list.replaceChildren(...shown.map(entry => el("li", { style: { paddingInlineStart: `${(entry.level - top) * 14}px` } },
      el("button", { type: "button", class: `ghost fold-mini${folded.has(starts[entry.index]) ? " folded" : ""}`, "aria-label": "Fold or unfold",
        onclick: () => { view.dispatch(view.state.tr.setMeta(fold.key, { toggle: starts[entry.index] })); paint(); } }, icon("chevron")),
      el("button", { type: "button", class: "outline-entry", onclick: () => { panel.done(); goToBlock(entry.index); } }, entry.text))));
    if (!shown.length) list.append(el("li", { class: "muted", text: entries.length ? "No headings match." : "Headings you add appear here." }));
  }
  input.addEventListener("input", paint);
  input.addEventListener("keydown", event => {
    if (event.key === "Enter") list.querySelector(".outline-entry")?.click();
  });
  paint();
  input.focus();
}

/** Version history: earlier versions, compared with now, and Restore. */
export async function versionsPanel(note, current, restore) {
  const list = el("ul", { class: "version-list" });
  const diff = el("div", { class: "version-diff", "aria-live": "polite" });
  const restoreButton = el("button", { type: "button", class: "primary", disabled: true }, "Restore This Version");
  const status = el("p", { class: "muted", role: "status" });
  const panel = sheet("Version History", el("div", { class: "version-columns" }, list, diff), el("div", { class: "row" }, status, el("span", { class: "spacer" }), restoreButton));
  let versions = [];
  try { versions = await call("notes.history", { id: note.id }); } catch (error) { status.textContent = errorText(error); return; }
  if (!versions.length) { list.append(el("li", { class: "muted", text: "Earlier versions appear here as you edit: one before each burst of writing, and one before an app or a restore changes the note." })); return; }
  let chosen = null;
  const pick = async (version, button) => {
    for (const other of list.querySelectorAll("button")) other.setAttribute("aria-pressed", String(other === button));
    try {
      chosen = await call("notes.version", { id: note.id, revision: version.revision });
      const lines = lineDiff(chosen.markdown, current());
      const changes = lines.filter(line => line.kind !== "same").length;
      diff.replaceChildren(el("p", { class: "muted", text: changes ? `${changes} ${changes === 1 ? "line differs" : "lines differ"} from now. Red is only in this version; green is only in the note now.` : "Same as the note now." }),
        el("pre", { class: "diff" }, lines.map(line => el("span", { class: `diff-${line.kind}`, text: `${line.kind === "added" ? "+ " : line.kind === "removed" ? "− " : "  "}${line.text}\n` }))));
      restoreButton.disabled = !changes;
    } catch (error) { diff.replaceChildren(el("p", { class: "error", text: errorText(error) })); }
  };
  list.append(...versions.map(version => {
    const button = el("button", { type: "button", class: "version-entry", "aria-pressed": "false" },
      el("strong", { text: new Date(version.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) }),
      el("span", { class: "muted", text: `${relativeTime(version.at)} · ${version.words} words${version.replacedBy.startsWith("agent:") ? " · before an app's edit" : version.replacedBy === "restore" ? " · before a restore" : ""}` }));
    button.addEventListener("click", () => pick(version, button));
    return el("li", {}, button);
  }));
  restoreButton.addEventListener("click", async () => {
    if (!chosen) return;
    restoreButton.disabled = true;
    try { await restore(chosen); panel.done(); }
    catch (error) { status.textContent = errorText(error); restoreButton.disabled = false; }
  });
  list.querySelector("button")?.click();
}

/** Asks to open links in a note as a temporary group in the sidebar. */
export async function openLinksAsGroup(urls, title) {
  if (!urls.length) return "This note has no web links.";
  if (urls.length > 12 && !confirm(`Open ${urls.length} links as a group?`)) return "";
  const result = await bridge.browser("notebook", { action: "openLinks", urls, title });
  return `Opened ${result?.opened ?? urls.length} ${urls.length === 1 ? "link" : "links"} as a group`;
}
