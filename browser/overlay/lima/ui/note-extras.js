/* Editor plugins for the Notes editor (note-editor.js): code blocks with a
 * language, highlighting, line numbers and Copy; checklist progress;
 * folding sections; Focus mode; table formulas; links to missing notes;
 * moving blocks. Each plugin only decorates: nothing here changes how a
 * note is stored. The block handle is in note-blocks.js, and the outline
 * pane and version history in note-panels.js. */
import { bridge, el, icon } from "./lib.js";
import { evaluateTable, formatValue } from "./rich-content.js";
import { CalcGraph } from "./calc-graph.sys.mjs";

// MARK: Code blocks

export const LANGUAGES = [["", "Plain text"], ["js", "JavaScript"], ["ts", "TypeScript"], ["py", "Python"], ["swift", "Swift"], ["sh", "Shell"],
  ["json", "JSON"], ["html", "HTML"], ["css", "CSS"], ["sql", "SQL"], ["go", "Go"], ["rust", "Rust"], ["java", "Java"], ["c", "C"],
  ["cpp", "C++"], ["rb", "Ruby"], ["yaml", "YAML"], ["md", "Markdown"], ["lima-script", "Lima Script"]];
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
  // A note script is JavaScript, with Lima's own API marked.
  if (languageOf(language) === "lima-script") return scriptTokens(text);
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

/** A note script's tokens: JavaScript's, plus `lima.…` calls. */
function scriptTokens(text) {
  const tokens = codeTokens(text, "js");
  if (text.length > 50_000) return tokens;
  const covered = (from, to) => tokens.some(token => token.from < to && from < token.to);
  for (const match of text.matchAll(/\blima(?:\.[A-Za-z]+)+/g)) {
    if (!covered(match.index + 4, match.index + match[0].length)) tokens.push({ from: match.index, to: match.index + match[0].length, kind: "api" });
  }
  return tokens.filter(token => token.kind === "api" || !tokens.some(api => api.kind === "api" && api.from <= token.from && token.to <= api.to)).sort((a, b) => a.from - b.from);
}

/** Node views for code blocks: a note script (```lima-script) gets its own
 * (note-scripts.js), passed in as `scriptView`. */
export function codeView(PM, scriptView = null) {
  const plain = plainCodeView(PM);
  return (node, view, getPos) => scriptView && languageOf(node.attrs.language) === "lima-script" ? scriptView(node, view, getPos) : plain(node, view, getPos);
}

function plainCodeView(PM) {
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
        if (next.type !== current.type || languageOf(next.attrs.language) === "lima-script") return false;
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

/** The error a script function throws while its result is on its way. */
export const PENDING = "Working…";

/** Cells that start with = show their result, except while you edit them. */
function formulaPlugin(PM, scope, functions) {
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
          try { result = evaluateTable(rows, scope(), graphs.get(tableIndex), functions?.() ?? null); } catch { return false; }
          const { from, to } = state.selection;
          for (const { r, c, cell, pos } of cells) {
            if (!/^\s*=/.test(cell.textContent)) continue;
            const value = result.values[r][c];
            const error = result.errors[r][c];
            // A note script's function still working shows a placeholder.
            const working = error === PENDING;
            const shown = Number.isFinite(value) ? formatValue(value) : working ? "…" : "?";
            decorations.push(PM.Decoration.node(pos, pos + cell.nodeSize, { class: `formula-cell${working ? " formula-pending" : error ? " formula-error" : ""}`,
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

// MARK: The set

/** Everything above, for the editor: plugins, node views, and the handle. */
export function editorExtras(PM, { scope, titles, functions = null, scriptView = null }) {
  const fold = foldPlugin(PM);
  const missing = missingLinksPlugin(PM, titles);
  return {
    plugins: [highlightPlugin(PM), progressPlugin(PM), fold.plugin, formulaPlugin(PM, scope, functions), missing.plugin],
    nodeViews: { code_block: codeView(PM, scriptView) },
    fold,
    refreshLinks: missing.refresh,
  };
}

// MARK: Links

/** Asks to open links in a note as a temporary group in the sidebar. */
export async function openLinksAsGroup(urls, title) {
  if (!urls.length) return "This note has no web links.";
  if (urls.length > 12 && !confirm(`Open ${urls.length} links as a group?`)) return "";
  const result = await bridge.browser("notebook", { action: "openLinks", urls, title });
  return `Opened ${result?.opened ?? urls.length} ${urls.length === 1 ? "link" : "links"} as a group`;
}
