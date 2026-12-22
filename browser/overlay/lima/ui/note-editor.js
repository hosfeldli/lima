/* The Notes editor: ProseMirror over the stored Markdown
 * (note-format.sys.mjs). It's the default; Settings → Notes → Advanced →
 * "Use the classic editor" keeps the old one for this release (notes.js).
 * ProseMirror (vendor/prosemirror.js) loads as a note starts to open, in
 * parallel with reading the note. */
import { bridge, call, debounce, el, errorText, hydrateEmbeds, icon, noteEmbed, onEvent, prefs, setPage } from "./lib.js";
import { confetti } from "./mascot.js";
import { artifactFromBlock, CALCULATOR_TEMPLATE, evaluateFormula, evaluateTable, formatValue, noteFacts, noteScope, parseValueSource, sharedCalculation, valueChip, wireValues } from "./rich-content.js";
import { countWords, embedURL, noteOutline, openableHref, parseNote, pastedMarkdown, SCHEMA_SPEC, serializeBlock, serializeNote } from "./note-format.sys.mjs";
import { csvToTable, fillTemplate, noteLinkChoices, noteLinks, noteLinkTargets, rankItems, rememberItem, TEMPLATES } from "./notebook.sys.mjs";
import { editorExtras, moveBlock, openLinksAsGroup } from "./note-extras.js";
import { changedRange, keepUntouched, NoteCRDT, toBase64 } from "./note-crdt.sys.mjs";
import { noteFindPlugin } from "./note-find.js";
import { blockTools, ensureAnchor } from "./note-blocks.js";
import { csvTable, typedCellsPlugin, typedTableView } from "./note-table.js";
import { dueDatesPlugin, duePopover, mathInputRules, mathOnEnter, mathViews, mentionChoices, mentionView, refreshMentions, transclusionView } from "./note-live.js";
import { askTemplate, noteOpened, openSwitcher, revisionsPanel, sidePane, statusText, switcherKey } from "./note-panels.js";
import { blockAnchors, newBlockId } from "./note-nodes.sys.mjs";
import { taskDue, tasksIn } from "./note-tasks.sys.mjs";
import { fuzzyMatch } from "./fuzzy.sys.mjs";
import { noteScripts } from "./note-scripts.js";

export const EDITOR_PREF = "notesEditor";
/** "classic" is the only value that keeps the old editor; anything else,
 * including no value, is the new one. */
export const structuredEditorOn = () => prefs.get(EDITOR_PREF, "structured") !== "classic";

let loading = null;
/** The vendored ProseMirror, loaded once per page. */
export function loadProseMirror() {
  if (globalThis.LimaProseMirror) return Promise.resolve(globalThis.LimaProseMirror);
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "resource://lima-ui/vendor/prosemirror.js";
    script.onload = () => globalThis.LimaProseMirror ? resolve(globalThis.LimaProseMirror) : reject(new Error("The editor didn't load."));
    script.onerror = () => { loading = null; reject(new Error("The editor didn't load.")); };
    document.head.append(script);
  });
  return loading;
}

const schemas = new WeakMap();
function schemaFor(PM) {
  if (!schemas.has(PM)) schemas.set(PM, new PM.Schema(SCHEMA_SPEC));
  return schemas.get(PM);
}

/** A note's Markdown as a document, plus what keeps untouched blocks exact. */
function openDocument(PM, markdown) {
  const schema = schemaFor(PM);
  const parsed = parseNote(markdown, { artifact: (kind, source) => !!artifactFromBlock(kind, source, el) });
  const nodes = parsed.blocks.map(block => schema.nodeFromJSON(block.json));
  const doc = schema.node("doc", null, nodes.length ? nodes : [schema.nodes.paragraph.create()]);
  doc.check();
  return { parsed, nodes, doc };
}

const isEmptyDoc = doc => doc.childCount === 1 && doc.firstChild.type.name === "paragraph" && !doc.firstChild.content.size;
const interactive = event => !!event.target.closest?.("input, select, textarea, button, a, label, summary, form, output, iframe, [contenteditable='true'], .calc-editor");

// MARK: Node views (the live blocks keep their own DOM and behaviour)

/* PDF attachments show their pages inline, in Gecko's own PDF viewer
 * (pdf.js) inside a frame, so you can look without downloading. The frame
 * loads when it scrolls into view; Download still saves a copy. */
export const PDF_ATTACHMENT = /^lima-attachment:([0-9a-f-]{36})\.pdf$/i;
function pdfPreviewPlugin(PM, { attachments, download }) {
  const cards = new Map();
  const card = (href, label) => {
    const key = `${href}\u0000${label}`;
    if (cards.has(key)) return cards.get(key);
    const frame = el("iframe", { class: "pdf-preview-frame", title: `${label} (PDF)`, tabindex: "0" });
    const status = el("span", { class: "pdf-preview-status muted", role: "status", text: "Loading…" });
    const figure = el("figure", { class: "pdf-preview", contenteditable: "false", "data-href": href },
      el("figcaption", { class: "pdf-preview-bar" }, icon("file"), el("span", { class: "pdf-preview-name", text: label }), status,
        el("button", { type: "button", class: "ghost pdf-preview-download", title: "Download PDF", onmousedown: event => event.preventDefault(),
          onclick: () => download(href, label) }, "Download")),
      frame);
    let started = false;
    const load = () => {
      if (started) return;
      started = true;
      attachments(href.slice("lima-attachment:".length)).then(url => {
        frame.src = `${url}#view=FitH`;
        status.textContent = "";
      }).catch(() => { status.textContent = "This PDF is unavailable."; figure.dataset.missing = "true"; });
    };
    if (typeof IntersectionObserver === "function") {
      const watch = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { watch.disconnect(); load(); } }, { rootMargin: "200px" });
      requestAnimationFrame(() => watch.observe(figure));
    } else load();
    cards.set(key, figure);
    return figure;
  };
  // One paragraph's preview cards, after the PDF links in it.
  const scan = (node, pos, decorations) => {
    const seen = new Set();
    node.forEach(child => {
      const link = child.marks.find(mark => mark.type.name === "link" && PDF_ATTACHMENT.test(mark.attrs.href ?? ""));
      if (!link || seen.has(link.attrs.href)) return;
      seen.add(link.attrs.href);
      const label = child.text || "PDF";
      decorations.push(PM.Decoration.widget(pos + node.nodeSize, () => card(link.attrs.href, label),
        { side: 1, key: `pdf-${link.attrs.href}-${label}`, ignoreSelection: true, stopEvent: () => true }));
    });
  };
  const all = doc => {
    const decorations = [];
    doc.descendants((node, pos) => {
      if (!node.isTextblock) return true;
      scan(node, pos, decorations);
      return false;
    });
    return PM.DecorationSet.create(doc, decorations);
  };
  const key = new PM.PluginKey("limaPdfPreview");
  return new PM.Plugin({
    key,
    // The whole note is read once; after that only the paragraphs an edit
    // touched are read again, so typing in a long note stays quick.
    state: {
      init: (_, state) => all(state.doc),
      apply(tr, set) {
        if (!tr.docChanged) return set;
        set = set.map(tr.mapping, tr.doc);
        const ranges = [];
        tr.mapping.maps.forEach((map, index) => {
          const after = tr.mapping.slice(index + 1);
          map.forEach((_from, _to, start, end) => ranges.push([after.map(start, -1), after.map(end, 1)]));
        });
        const size = tr.doc.content.size;
        const done = new Set();
        for (const [from, to] of ranges) {
          tr.doc.nodesBetween(Math.max(0, Math.min(from, size)), Math.max(0, Math.min(to, size)), (node, pos) => {
            if (!node.isTextblock) return true;
            if (done.has(pos)) return false;
            done.add(pos);
            // This paragraph's own cards sit at its end (not the one before's).
            set = set.remove(set.find(pos + 1, pos + node.nodeSize));
            const added = [];
            scan(node, pos, added);
            if (added.length) set = set.add(tr.doc, added);
            return false;
          });
        }
        return set;
      },
    },
    props: { decorations: state => key.getState(state) },
  });
}

function nodeViews(PM, schema, { attachments, recalc, onBlockError }) {
  const at = getPos => { const pos = getPos(); return typeof pos === "number" ? pos : null; };
  return {
    value(node, view, getPos) {
      let current = node;
      const dom = valueChip(node.attrs.source, el);
      // A slider, switch or choice rewrites its own source; keep the note in step.
      dom.addEventListener("input", () => {
        const source = dom.dataset.valueSource ?? "";
        const pos = at(getPos);
        if (pos === null || source === current.attrs.source) return;
        view.dispatch(view.state.tr.setNodeMarkup(pos, null, { source }));
      });
      return {
        dom,
        update(next) {
          if (next.type !== current.type || next.attrs.source !== (dom.dataset.valueSource ?? "")) return false;
          current = next;
          return true;
        },
        stopEvent: event => event.target !== dom && interactive(event),
        ignoreMutation: () => true,
      };
    },

    artifact(node, view, getPos) {
      let current = node;
      let shown = null;
      const dom = el("div", { class: "artifact-host", contenteditable: "false", role: "group", "aria-roledescription": "block",
        "aria-label": `${node.attrs.kind[0].toUpperCase()}${node.attrs.kind.slice(1)}` });
      const build = item => {
        const figure = artifactFromBlock(item.attrs.kind, item.attrs.source, el);
        shown = item.attrs.source;
        if (figure) { figure.limaLive = true; dom.replaceChildren(figure); return; }
        dom.replaceChildren(el("div", { class: "artifact-broken", role: "note" },
          el("strong", { text: `This ${item.attrs.kind} block can't be shown.` }),
          " Its source is kept as written. Open the Markdown source (⌘/) to fix it."));
        onBlockError?.(item);
      };
      build(node);
      // Its own controls (Edit, Save answers, a recipe's servings) and
      // Duplicate change the DOM; the note follows in one transaction.
      dom.addEventListener("input", () => {
        const pos = at(getPos);
        const [own, ...copies] = dom.querySelectorAll(":scope > figure[data-artifact]");
        if (pos === null || !own) return;
        const tr = view.state.tr;
        const source = own.dataset.artifactSource ?? "";
        if (source !== current.attrs.source) { shown = source; tr.setNodeMarkup(pos, null, { ...current.attrs, source }); }
        if (copies.length) {
          tr.insert(pos + current.nodeSize, [...copies].map(copy => schema.nodes.artifact.create({ kind: copy.dataset.artifact, source: copy.dataset.artifactSource ?? "" })));
          for (const copy of copies) copy.remove();
        }
        if (tr.docChanged) view.dispatch(tr);
      });
      return {
        dom,
        update(next) {
          if (next.type !== current.type) return false;
          const rebuild = next.attrs.kind !== current.attrs.kind || next.attrs.source !== shown;
          current = next;
          if (rebuild) { build(next); recalc(); }
          return true;
        },
        stopEvent: interactive,
        ignoreMutation: () => true,
      };
    },

    embed(node, view, getPos) {
      const dom = el("div", { class: "embed-host", contenteditable: "false", role: "group", "aria-label": "Embedded page" });
      const card = noteEmbed(node.attrs.url);
      dom.append(card ?? el("p", { class: "artifact-broken", text: `This address can't be shown as a preview: ${node.attrs.url}` }));
      hydrateEmbeds(dom);
      dom.addEventListener("lima-embed-remove", event => {
        event.stopPropagation();
        const pos = at(getPos);
        if (pos !== null) view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize));
      });
      return { dom, update: next => next.type === node.type && next.attrs.url === node.attrs.url, stopEvent: interactive, ignoreMutation: () => true };
    },

    image(node, view, getPos) {
      const { src, alt, width } = node.attrs;
      let image;
      if (src.startsWith("lima-attachment:")) {
        image = el("img", { alt, "data-src": src });
        attachments(src.slice("lima-attachment:".length)).then(url => { image.src = url; }).catch(() => { image.title = "This image is unavailable"; });
      } else if (src.startsWith("data:image/")) image = el("img", { alt, src });
      // Addresses on the web aren't loaded into notes; the address stays.
      else {
        const dom = el("span", { class: "note-image-remote", title: src, text: `[image: ${alt}]` });
        return { dom, update: next => next.type === node.type && next.attrs.src === src && next.attrs.alt === alt };
      }
      if (!alt) image.setAttribute("alt", "Image");
      // Drag the corner handle to size it; the width is saved as a share of
      // the page (the format's ![alt|50%](…)), so it fits any window.
      const handle = el("span", { class: "note-image-handle", "aria-hidden": "true", title: "Drag to resize" });
      const dom = el("span", { class: "note-image", draggable: "false" }, image, handle);
      if (width) { image.dataset.width = width; dom.style.width = width.endsWith("%") ? width : `${width}px`; }
      // A picture that's gone (a restored backup without it, say) says so
      // and offers to replace or remove it.
      if (src.startsWith("lima-attachment:")) {
        image.addEventListener("error", () => missing());
        attachments(src.slice("lima-attachment:".length)).catch(() => missing());
      }
      function missing() {
        if (dom.classList.contains("missing")) return;
        dom.classList.add("missing");
        const file = el("input", { type: "file", accept: "image/*", hidden: true });
        const replace = el("button", { type: "button", class: "ghost", onclick: () => file.click() }, "Replace…");
        const remove = el("button", { type: "button", class: "ghost", onclick: () => {
          const pos = at(getPos);
          if (pos !== null) view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize));
        } }, "Remove");
        file.addEventListener("change", async () => {
          const chosen = file.files[0];
          if (!chosen) return;
          try {
            const data = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
              reader.onerror = () => reject(reader.error);
              reader.readAsDataURL(chosen);
            });
            const { id } = await call("notes.attachment.put", { data });
            const pos = at(getPos);
            if (pos !== null) view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...node.attrs, src: `lima-attachment:${id}` }));
          } catch (error) { notice.textContent = `Couldn't replace it: ${errorText(error)}`; }
        });
        const notice = el("span", { class: "note-image-missing-text", text: `This picture is missing${alt ? ` (${alt})` : ""}.` });
        dom.replaceChildren(el("span", { class: "note-image-missing", contenteditable: "false" }, icon("image"), notice, replace, remove, file));
      }
      handle.addEventListener("pointerdown", event => {
        event.preventDefault();
        event.stopPropagation();
        const page = view.dom.getBoundingClientRect().width || 1;
        const start = { x: event.clientX, width: dom.getBoundingClientRect().width };
        let percent = null;
        handle.setPointerCapture(event.pointerId);
        dom.classList.add("resizing");
        const move = moved => {
          percent = Math.round(Math.max(10, Math.min(100, ((start.width + moved.clientX - start.x) / page) * 100)));
          dom.style.width = `${percent}%`;
        };
        const end = () => {
          handle.removeEventListener("pointermove", move);
          dom.classList.remove("resizing");
          const pos = at(getPos);
          if (percent === null || pos === null) return;
          const next = percent >= 100 ? null : `${percent}%`;
          if (next !== node.attrs.width) view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...node.attrs, width: next }));
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", end, { once: true });
        handle.addEventListener("pointercancel", end, { once: true });
      });
      return {
        dom,
        update: next => next.type === node.type && next.attrs.src === src && next.attrs.alt === alt && next.attrs.width === width,
        selectNode: () => dom.classList.add("selected-image"),
        deselectNode: () => dom.classList.remove("selected-image"),
        stopEvent: event => event.target === handle || !!event.target.closest?.(".note-image-missing button, .note-image-missing input"),
        ignoreMutation: () => true,
      };
    },

    list_item(node, view, getPos) {
      if (node.attrs.checked === null) {
        const dom = document.createElement("li");
        return { dom, contentDOM: dom, update: next => next.type === node.type && next.attrs.checked === null };
      }
      let current = node;
      const box = el("input", { type: "checkbox", contenteditable: "false", "aria-label": "Done" });
      box.checked = !!node.attrs.checked;
      const contentDOM = el("div", { class: "task-text" });
      const dom = el("li", { class: "task" }, box, contentDOM);
      box.addEventListener("change", () => {
        const pos = at(getPos);
        if (pos === null) return;
        view.dispatch(view.state.tr.setNodeMarkup(pos, null, { checked: box.checked }));
        // A milestone (a to-do with #milestone) ticked off: a celebration where you ticked it.
        if (box.checked && /#milestone\b|🏁/i.test(dom.textContent)) {
          const rect = box.getBoundingClientRect();
          confetti(rect.left + rect.width / 2, rect.top + rect.height / 2);
        }
      });
      return {
        dom, contentDOM,
        update(next) {
          if (next.type !== current.type || next.attrs.checked === null) return false;
          current = next;
          box.checked = !!next.attrs.checked;
          return true;
        },
        stopEvent: event => event.target === box,
        ignoreMutation: mutation => mutation.target === box || (mutation.type === "attributes" && mutation.target === dom),
      };
    },
  };
}

// MARK: Commands

function commands(PM, schema) {
  const { nodes, marks } = schema;
  const inItem = $pos => {
    for (let depth = $pos.depth; depth > 0; depth--) if ($pos.node(depth).type === nodes.list_item) return depth;
    return 0;
  };
  /** A to-do: the list item becomes one, or the line becomes a checklist. */
  const task = (checked = false, toggle = true) => (state, dispatch) => {
    const { $from } = state.selection;
    const depth = inItem($from);
    if (depth) {
      const item = $from.node(depth);
      if (dispatch) dispatch(state.tr.setNodeMarkup($from.before(depth), null, { checked: toggle && item.attrs.checked !== null ? null : checked }));
      return true;
    }
    const range = $from.blockRange();
    const wrapping = range && PM.findWrapping(range, nodes.bullet_list);
    if (!wrapping) return false;
    if (dispatch) {
      const tr = state.tr.wrap(range, wrapping);
      tr.setNodeMarkup(range.start + 1, null, { checked });
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
  /** A bulleted or numbered list, or back to text, or the other kind. */
  const list = type => (state, dispatch) => {
    const { $from } = state.selection;
    const depth = inItem($from);
    if (depth && $from.node(depth - 1).type === type) return PM.liftListItem(nodes.list_item)(state, dispatch);
    if (depth) {
      if (dispatch) dispatch(state.tr.setNodeMarkup($from.before(depth - 1), type));
      return true;
    }
    return PM.wrapInList(type)(state, dispatch);
  };
  const hardBreak = (state, dispatch) => {
    if (state.selection.$from.parent.type.spec.code) return false;
    if (dispatch) dispatch(state.tr.replaceSelectionWith(nodes.hard_break.create()).scrollIntoView());
    return true;
  };
  // Backspace at the start of a heading, quote or code block makes it text.
  const resetBlock = (state, dispatch) => {
    const { $from, empty } = state.selection;
    if (!empty || $from.parentOffset || ![nodes.heading, nodes.blockquote, nodes.code_block].includes($from.parent.type)) return false;
    return PM.setBlockType(nodes.paragraph)(state, dispatch);
  };
  // ``` then Return: a code block (with ```js, a JavaScript one).
  const fenceOnEnter = (state, dispatch) => {
    const { $from, empty } = state.selection;
    const fence = $from.parent.type === nodes.paragraph && empty && $from.parentOffset === $from.parent.content.size && /^```([\w+-]{0,40})$/.exec($from.parent.textContent);
    if (!fence) return false;
    if (dispatch) {
      const start = $from.start();
      const tr = state.tr.delete(start, $from.pos);
      dispatch(tr.setBlockType(start, start, nodes.code_block, { language: fence[1].toLowerCase() }).scrollIntoView());
    }
    return true;
  };
  const splitItem = (state, dispatch) => {
    const depth = inItem(state.selection.$from);
    const checked = depth ? state.selection.$from.node(depth).attrs.checked : null;
    return PM.splitListItem(nodes.list_item, checked === null ? undefined : { checked: false })(state, dispatch);
  };
  const tickTask = (state, dispatch) => {
    const { $from } = state.selection;
    const depth = inItem($from);
    if (!depth || $from.node(depth).attrs.checked === null) return false;
    if (dispatch) dispatch(state.tr.setNodeMarkup($from.before(depth), null, { checked: !$from.node(depth).attrs.checked }));
    return true;
  };
  return { task, list, hardBreak, resetBlock, fenceOnEnter, splitItem, tickTask, mark: name => PM.toggleMark(marks[name]) };
}

function inputRules(PM, schema, run) {
  const { nodes, marks } = schema;
  const markRule = (pattern, type) => new PM.InputRule(pattern, (state, match, start, end) => {
    const inner = match[1];
    const textStart = start + match[0].indexOf(inner);
    const textEnd = textStart + inner.length;
    const tr = state.tr;
    if (textEnd < end) tr.delete(textEnd, end);
    if (textStart > start) tr.delete(start, textStart);
    return tr.addMark(start, start + inner.length, type.create()).removeStoredMark(type);
  });
  return PM.inputRules({ rules: [
    PM.textblockTypeInputRule(/^(#{1,6})\s$/, nodes.heading, match => ({ level: match[1].length })),
    PM.wrappingInputRule(/^\s*([-+*])\s$/, nodes.bullet_list),
    PM.wrappingInputRule(/^(\d+)\.\s$/, nodes.ordered_list),
    new PM.InputRule(/^\[( |x|X)?\]\s$/, (state, match, start, end) => {
      let tr = state.tr.delete(start, end);
      let applied = null;
      run.task(/x/i.test(match[1] ?? ""), false)(state.apply(tr), next => { applied = next; });
      if (!applied) return null;
      for (const step of applied.steps) tr.step(step);
      return tr;
    }),
    PM.textblockTypeInputRule(/^\s*>\s$/, nodes.blockquote),
    PM.textblockTypeInputRule(/^```([\w+-]{0,40})\s$/, nodes.code_block, match => ({ language: match[1].toLowerCase() })),
    new PM.InputRule(/^(?:---|\*\*\*)\s$/, (state, _match, start, end) => {
      const $start = state.doc.resolve(start);
      if ($start.parent.type !== nodes.paragraph || $start.depth !== 1) return null;
      const tr = state.tr.replaceWith($start.before(), $start.after(), [nodes.horizontal_rule.create(), nodes.paragraph.create()]);
      return tr.setSelection(PM.TextSelection.create(tr.doc, $start.before() + 2)).scrollIntoView();
    }),
    markRule(/\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, marks.strong),
    markRule(/(?<![*\w])\*([^*\s](?:[^*]*[^*\s])?)\*$/, marks.em),
    markRule(/~~([^~\s](?:[^~]*[^~\s])?)~~$/, marks.strike),
    markRule(/`([^`]+)`$/, marks.code),
    // ![[Title#^id]] alone on a line: that block of the other note, live.
    new PM.InputRule(/^!\[\[([^[\]\n#|]{1,200})(?:#\^([A-Za-z0-9][A-Za-z0-9-]{1,39}))?\]\]$/, (state, match, start, end) => {
      const $start = state.doc.resolve(start);
      if ($start.parent.type !== nodes.paragraph || $start.parentOffset !== 0 || $start.parent.content.size !== end - start || !match[1].trim()) return null;
      const tr = state.tr.replaceWith($start.before(), $start.after(), [nodes.transclusion.create({ note: match[1].trim(), block: match[2] ?? null }), nodes.paragraph.create()]);
      return tr.setSelection(PM.TextSelection.near(tr.doc.resolve($start.before() + tr.doc.nodeAt($start.before()).nodeSize + 1)));
    }),
    // [[Title]] typed out in full becomes a link to that note.
    new PM.InputRule(/\[\[([^[\]\n]{1,200})\]\]$/, (state, match, start, end) => {
      if (state.doc.resolve(start).parent.type.spec.code || !match[1].trim()) return null;
      return state.tr.replaceWith(start, end, nodes.note_link.create({ title: match[1].trim() }));
    }),
    // $x^2$ and a space: inline math (note-live.js).
    ...mathInputRules(PM, schema),
  ] });
}

/** Typing a new word starts a new undo step, so Undo takes back a word. */
function startsWord(PM, state, tr) {
  if (!tr.docChanged || tr.steps.length !== 1 || tr.getMeta("uiEvent") || !(tr.steps[0] instanceof PM.ReplaceStep)) return false;
  const { from, slice } = tr.steps[0];
  const inserted = slice.content.childCount === 1 && slice.content.firstChild.isText ? slice.content.firstChild.text : null;
  if (!inserted || !/^\S/.test(inserted)) return false;
  const before = state.doc.textBetween(Math.max(0, from - 1), from, "\n", "\n");
  return !before || /\s/.test(before);
}

// MARK: The page

export async function renderStructured(app, note, shared) {
  const { placement, trashedNotice, relatedSection, backlinksSection, attachments, dateLine, KINDS, valueProblem, encodeImage, downloadExport, shareNote, renderNote } = shared;
  let wordCounter = null;
  const PM = await loadProseMirror();
  const schema = schemaFor(PM);
  const run = commands(PM, schema);
  let opened = openDocument(PM, note.markdown);

  let dirty = false;
  let editGeneration = 0;
  let editedTitle = false;
  let saving = Promise.resolve();
  let conflicted = false;
  let sourceMode = false;
  const status = el("span", { class: "page-status", role: "status" });
  const recover = el("button", { class: "ghost", hidden: true, onclick: saveCopy }, "Save a copy");
  const title = el("input", { class: "page-title", value: note.title === "Untitled" ? "" : note.title, placeholder: "Untitled", "aria-label": "Title" });
  const source = el("textarea", { class: "page-source", hidden: true, spellcheck: "false", "aria-label": "Markdown source" });

  const recalc = debounce(() => viewRef?.dom.limaRecalc?.(), 150);
  // The editor's own view, once it exists (plugins can ask before then).
  let viewRef = null;
  // Things that follow each change once they exist (the pane, Focus Mode).
  const afterHooks = [];
  // Note titles, for links to notes that don't exist.
  let knownTitles = null;
  // Note scripts (note-scripts.js): script blocks, their permissions,
  // formula functions for tables and the review card.
  const scripts = noteScripts({ noteId: note.id, PM, schema, title: () => title.value.trim() || note.title, view: () => viewRef,
    parse: markdown => openDocument(PM, markdown).doc, markdown: () => viewRef ? serializeNote(viewRef.state.doc) : note.markdown,
    status: text => { status.textContent = text; } });
  const extras = editorExtras(PM, { scope: () => viewRef ? noteScope(viewRef.dom) : {}, titles: () => knownTitles,
    functions: () => scripts.functions(), scriptView: scripts.scriptView });
  const loadTitles = () => Promise.all([call("notes.list"), bridge.browser("noteFolders").catch(() => ({ folders: [] }))]).then(([list, tree]) => {
    // Titles, and "Folder/Title" for titles several notes share.
    knownTitles = new Set(noteLinkTargets(list, tree?.folders ?? []).flatMap(entry => [entry.title.toLowerCase(), entry.link.toLowerCase()]));
    if (viewRef) extras.refreshLinks(viewRef);
  }).catch(() => {});
  loadTitles();
  const loadTitlesSoon = debounce(loadTitles, 400);
  const find = noteFindPlugin(PM);
  let typed = null;
  let timing = null;
  let keyStamp = null;
  // Round 8: block handles, typed tables, math, embeds, mentions, due dates.
  const blocks = blockTools(PM, {
    copyLink: id => {
      const link = `![[${title.value.trim() || note.title}#^${id}]]`;
      navigator.clipboard.writeText(link).then(() => { status.textContent = `Copied ${link}. Paste it on its own line in another note.`; },
        () => { status.textContent = link; });
    },
    status: text => { status.textContent = text; },
  });
  const TypedTableView = typedTableView(PM, { status: text => { status.textContent = text; } });
  const plugins = () => [
    // First, so Tab and Return take a completion in a script before any keymap.
    scripts.completionPlugin,
    inputRules(PM, schema, run),
    new PM.Plugin({ props: { handleTextInput(_view, from, _to, text) { typed = { from, text }; return false; } } }),
    PM.keymap({
      "Mod-z": PM.undo, "Shift-Mod-z": PM.redo, "Mod-y": PM.redo,
      "Mod-b": run.mark("strong"), "Mod-i": run.mark("em"), "Mod-e": run.mark("code"), "Shift-Mod-x": run.mark("strike"),
      "Shift-Enter": run.hardBreak, "Enter": PM.chainCommands(mathOnEnter(PM, schema), run.fenceOnEnter, run.splitItem), "Mod-Enter": run.tickTask,
      ...blocks.keys,
      "Tab": PM.chainCommands(PM.goToNextCell(1), PM.sinkListItem(schema.nodes.list_item)),
      "Shift-Tab": PM.chainCommands(PM.goToNextCell(-1), PM.liftListItem(schema.nodes.list_item)),
      "Backspace": PM.chainCommands(PM.undoInputRule, run.resetBlock),
      "Mod-Alt-0": PM.setBlockType(schema.nodes.paragraph),
      "Mod-Alt-1": PM.setBlockType(schema.nodes.heading, { level: 1 }), "Mod-Alt-2": PM.setBlockType(schema.nodes.heading, { level: 2 }),
      "Mod-Alt-3": PM.setBlockType(schema.nodes.heading, { level: 3 }),
      "Shift-Mod-8": run.list(schema.nodes.bullet_list), "Shift-Mod-7": run.list(schema.nodes.ordered_list), "Shift-Mod-9": run.task(),
      // ⇧⌘↑ and ⇧⌘↓ move the block you're in.
      "Shift-Mod-ArrowUp": moveBlock(PM, -1), "Shift-Mod-ArrowDown": moveBlock(PM, 1),
    }),
    PM.keymap(PM.baseKeymap),
    PM.history({ depth: 500, newGroupDelay: 1000 }),
    PM.dropCursor(), PM.gapCursor(), PM.columnResizing({ cellMinWidth: 48, View: TypedTableView }), PM.tableEditing(),
    find.plugin,
    pdfPreviewPlugin(PM, { attachments, download: (href, label) => downloadAttachment(href, label) }),
    ...extras.plugins,
    ...blocks.plugins,
    typedCellsPlugin(PM),
    dueDatesPlugin(PM, { onChip: (editorView, pos, chip) => duePopover(PM, editorView, pos, chip, { remind: remindTask }) }),
    new PM.Plugin({ props: { attributes: state => ({ class: isEmptyDoc(state.doc) ? "page-body pm-note empty" : "page-body pm-note" }) } }),
  ];
  const stateFor = doc => PM.EditorState.create({ doc, plugins: plugins() });

  const view = new PM.EditorView(null, {
    state: stateFor(opened.doc),
    nodeViews: { ...nodeViews(PM, schema, { attachments, recalc: () => recalc(), onBlockError: null }), ...extras.nodeViews,
      ...mathViews(PM), transclusion: transclusionView(PM, { selfId: note.id }), mention: mentionView() },
    attributes: { spellcheck: "true", lang: document.documentElement.lang || navigator.language || "en", role: "textbox", "aria-multiline": "true",
      "aria-label": "Note", "aria-describedby": "note-word-count", "data-placeholder": "Start writing…" },
    dispatchTransaction(tr) {
      const before = view.state;
      if (startsWord(PM, before, tr)) PM.closeHistory(tr);
      view.updateState(before.apply(tr));
      const trigger = typed;
      typed = null;
      if (tr.docChanged) { edited(tr, before); scripts.edited(tr, before); }
      afterTransaction(tr, trigger);
      if (timing && keyStamp !== null && tr.docChanged) {
        void view.dom.offsetHeight;
        timing.push(performance.now() - keyStamp);
        keyStamp = null;
      }
    },
    handleKeyDown: (_view, event) => menuKey(event),
    handlePaste(_view, event) {
      const files = imageFiles(event.clipboardData);
      if (!files.length) return false;
      event.preventDefault();
      addImageFiles(files);
      return true;
    },
    handleDrop(_view, event) {
      const files = imageFiles(event.dataTransfer);
      if (!files.length) return false;
      event.preventDefault();
      addImageFiles(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos);
      return true;
    },
    transformPastedHTML: cleanPastedHTML,
    // Plain text that reads as Markdown (headings, lists, a table…) becomes
    // those blocks; anything else stays as typed. ⇧⌘V (plain) always pastes
    // text, and so does a paste into code.
    clipboardTextParser(text, $context, plain) {
      if (plain || $context.parent.type.spec.code) return null;
      // Cells copied from a spreadsheet (tab-separated) become a table.
      const sheet = text.includes("\t") && !$context.node($context.depth)?.type.spec.tableRole ? csvToTable(text) : null;
      const parsed = pastedMarkdown(sheet ?? text, { artifact: (kind, source) => !!artifactFromBlock(kind, source, el) });
      if (!parsed) return null;
      const content = PM.Fragment.fromArray(parsed.blocks.map(block => schema.nodeFromJSON(block.json)));
      return PM.Slice.maxOpen(content);
    },
    clipboardTextSerializer: slice => {
      // Cells copied from a table go out tab-separated, for spreadsheets.
      if (view.state.selection instanceof PM.CellSelection) {
        const rows = [];
        slice.content.descendants(node => {
          if (node.type === schema.nodes.table_row) { rows.push([]); return true; }
          if (node.type.spec.tableRole === "cell" || node.type.spec.tableRole === "header_cell") { rows.at(-1)?.push(node.textContent.replace(/\t|\n/g, " ")); return false; }
          return true;
        });
        if (rows.length) return rows.map(row => row.join("\t")).join("\n");
      }
      const blocks = [];
      slice.content.forEach(child => blocks.push(serializeBlock(child)));
      return blocks.filter(Boolean).join("\n\n") || slice.content.textBetween(0, slice.content.size, "\n\n");
    },
    handleClickOn(_view, _pos, node, _nodePos, event) {
      const link = event.target.closest?.("a[href]");
      if (!link || link.classList.contains("note-link") || !(event.metaKey || !view.hasFocus())) return false;
      const href = link.getAttribute("href");
      if (!openableHref(href)) return false;
      event.preventDefault();
      if (href.startsWith("lima-attachment:")) downloadAttachment(href, link.textContent);
      else bridge.openTab(href);
      return true;
    },
  });
  viewRef = view;
  wireValues(view.dom);

  // MARK: The CRDT under the editor (note-crdt.sys.mjs)

  /* The editor keeps its own ProseMirror state; this records each change
   * into the note's Yjs document a moment after you stop typing and
   * journals it, sealed, as pending (notes.crdt.*), so an edit that reached
   * the journal survives a crash before its save. A save that lands commits
   * what it carried. One owner, LimaNotebookSync in the browser, keeps the
   * journal's saved state in step with the stored note (seeding it, and
   * recording changes made elsewhere), so no change is ever recorded twice;
   * the editor asks it to (noteHistory) and reads the result. A save that
   * crossed another one merges both. Locked notes keep no journal. Anything
   * unexpected turns the journal off for this note until it's opened again,
   * and the editor saves exactly as before. */
  const crdtLog = (() => {
    let crdt = null;
    // Pending updates this editor sent since its last save.
    let sent = [];
    let ready = Promise.resolve();
    const adopt = () => bridge.browser("noteHistory", { action: "adopt", id: note.id });
    const record = () => {
      if (!crdt || sourceMode) return null;
      const update = crdt.record(view.state.doc);
      if (!update) return null;
      const encoded = toBase64(update);
      sent.push(encoded);
      return call("notes.crdt.append", { id: note.id, update: encoded, pending: true }).catch(() => { crdt = null; });
    };
    const recordSoon = debounce(() => (globalThis.requestIdleCallback ?? (fn => setTimeout(fn, 1)))(record, { timeout: 400 }), 150);
    /** The journal's saved state, read into a fresh CRDT. */
    const load = async () => {
      // Never holds up a save: past a few seconds the journal sits this one out.
      await Promise.race([adopt(), new Promise((_, reject) => setTimeout(() => reject(new Error("The journal didn't answer.")), 4000))]);
      const journal = await call("notes.crdt.get", { id: note.id });
      const made = new NoteCRDT(PM, schema);
      made.apply(journal?.updates ?? []);
      return { journal, made };
    };
    if (!note.secured) {
      ready = load().then(({ journal, made }) => {
        if (!made.toDoc().eq(opened.doc)) throw new Error("The journal doesn't match the note.");
        crdt = made;
        // Edits that never reached a save (Lima quit or crashed mid-edit).
        if (journal?.pending?.length) {
          const kept = new NoteCRDT(PM, schema);
          kept.apply([crdt.state(), ...journal.pending]);
          const doc = kept.toDoc();
          if (doc.eq(opened.doc)) call("notes.crdt.discard", { id: note.id }).catch(() => {});
          else setTimeout(() => offerUnsaved(doc, journal.pending), 0);
        }
        // Edits you made while it loaded.
        if (!view.state.doc.eq(opened.doc)) record();
      }).catch(() => { crdt = null; });
    }
    return {
      changed() { if (crdt) recordSoon(); },
      /** Whether edits can merge through the history (false: the journal sat this note out). */
      get available() { return !!crdt; },
      /** Before a save: every change is in the journal; returns what it carries. */
      async carried() {
        await ready;
        await record();
        return sent.slice();
      },
      /** A save landed: what it carried is saved. */
      saved(carried, revision) {
        if (!crdt) return;
        sent = sent.filter(update => !carried.includes(update));
        call("notes.crdt.commit", { id: note.id, updates: carried, revision }).catch(() => {});
      },
      /** The note was replaced from elsewhere while you weren't editing. */
      reloaded() {
        if (!crdt) return;
        const mine = crdt;
        ready = load().then(({ made }) => {
          if (crdt !== mine) return;
          if (!made.toDoc().eq(view.state.doc)) throw new Error("The journal doesn't match the note.");
          crdt = made;
          sent = [];
        }).catch(() => { crdt = null; });
      },
      /** You kept edits a crash left pending: they join yours. */
      keep(pending) {
        if (!crdt) return null;
        crdt.apply(pending);
        sent.push(...pending);
        return crdt.toDoc();
      },
      /** Merges the latest saved note into yours. False when it can't. */
      async merge() {
        await ready;
        if (!crdt || sourceMode) return false;
        await record();
        const [latest, { journal }] = await Promise.all([call("notes.get", { id: note.id }), load()]);
        if (!crdt || latest.secured || journal?.revision !== latest.revision) return false;
        // What you typed while those were read joins the CRDT now (record's
        // first step is synchronous), so the replacement below keeps it.
        record();
        // Yours (the CRDT holds them) plus everything saved since.
        crdt.apply(journal.updates);
        const theirs = openDocument(PM, latest.markdown);
        const target = keepUntouched(crdt.toDoc(), theirs.nodes);
        const range = changedRange(view.state.doc, target);
        if (range) view.dispatch(view.state.tr.replaceWith(range.from, range.to, range.nodes).setMeta("addToHistory", false));
        note = latest;
        opened = { ...theirs, merged: true };
        return true;
      },
    };
  })();

  /** What the journal held beyond the last save, offered back once. */
  function offerUnsaved(doc, pending) {
    recoveredNotice.hidden = false;
    recoveredNotice.replaceChildren("This note has edits that weren't saved before Lima closed. ",
      el("button", { type: "button", onclick: () => {
        // Into the CRDT as they were made (with anything typed since), so
        // they're saved once and never recorded twice.
        const target = crdtLog.keep(pending) ?? doc;
        const range = changedRange(view.state.doc, target);
        if (range) view.dispatch(view.state.tr.replaceWith(range.from, range.to, range.nodes));
        recoveredNotice.hidden = true;
        recalc();
      } }, "Keep Them"),
      el("button", { type: "button", class: "ghost", onclick: () => {
        call("notes.crdt.discard", { id: note.id }).catch(() => {});
        recoveredNotice.hidden = true;
      } }, "Discard"));
  }

  /** Site styling goes; a cell or quote keeps its words, lines as breaks. */
  function cleanPastedHTML(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    for (const node of doc.querySelectorAll("style, script, meta, link, template, noscript")) node.remove();
    for (const holder of doc.querySelectorAll("td, th, blockquote")) {
      const blocks = holder.querySelectorAll(":scope > :is(p, div, h1, h2, h3, h4, h5, h6, ul, ol, pre, section)");
      blocks.forEach((block, index) => {
        const words = doc.createDocumentFragment();
        if (index) words.append(doc.createElement("br"));
        words.append(...block.childNodes);
        block.replaceWith(words);
      });
    }
    return doc.body.innerHTML;
  }

  // MARK: Saving

  // Edits that couldn't be saved (a conflict, a failed save, the tab
  // closing mid-save) are kept, encrypted, and offered when the note opens
  // again. Locked notes never leave one.
  let draftKept = false;
  const keepDraft = current => {
    if (note.secured) return;
    draftKept = true;
    call("notes.draft.put", { id: note.id, revision: note.revision, markdown: current.markdown, title: current.title }).catch(() => {});
  };
  const dropDraft = () => {
    if (!draftKept) return;
    draftKept = false;
    call("notes.draft.clear", { id: note.id }).catch(() => {});
  };
  const draft = () => ({
    markdown: sourceMode ? source.value : serializeNote(opened.merged ? keepUntouched(view.state.doc, opened.nodes) : view.state.doc, opened.parsed, opened.nodes),
    title: title.value.trim() || "Untitled", editedTitle,
  });
  const idle = () => new Promise(resolve => (globalThis.requestIdleCallback ?? (fn => setTimeout(fn, 1)))(resolve, { timeout: 250 }));
  // Writing the note waits for a quiet moment, so it never delays typing.
  const save = debounce((immediate = false) => {
    unsavedSince = 0;
    const generation = editGeneration;
    saving = saving.then(async () => {
      if (!immediate) await idle();
      if (!dirty || conflicted) return;
      const carried = await crdtLog.carried();
      const current = draft();
      const edits = [];
      if (current.markdown.trim() !== note.markdown.trim()) edits.push({ setMarkdown: { _0: current.markdown } });
      if (current.editedTitle && (note.automaticTitle || current.title !== note.title)) edits.push({ setTitle: { _0: current.title } });
      if (!edits.length) {
        dirty = generation !== editGeneration;
        status.textContent = "";
        return;
      }
      status.textContent = "Saving…";
      try {
        note = await call("notes.apply", { id: note.id, edits, baseRevision: note.revision, author: "user" });
        crdtLog.saved(carried, note.revision);
        dirty = generation !== editGeneration;
        if (!dirty) dropDraft();
        if (!dirty) editedTitle = false;
        if (!editedTitle && document.activeElement !== title) title.value = note.title === "Untitled" ? "" : note.title;
        status.textContent = dirty ? "Saving…" : "Saved";
        setPage(note.title, "note");
      } catch (error) {
        const crossed = /changed \(expected revision/.test(errorText(error));
        // Changed elsewhere since you opened it: both sets of edits merge
        // (note-crdt.sys.mjs) and the merged note saves.
        if (crossed && await crdtLog.merge().catch(() => false)) {
          status.textContent = "Merged with changes made elsewhere";
          setTimeout(() => save(true), 0);
          return;
        }
        keepDraft(current);
        conflicted = crossed;
        recover.hidden = !conflicted;
        status.textContent = conflicted
          ? "This note changed elsewhere. Your edits are here. Save a copy to keep them."
          : `Couldn’t save. ${errorText(error)}`;
        // The runtime restarting or a full disk: try again shortly, so the
        // words reach disk without waiting for your next keystroke.
        if (!conflicted) setTimeout(() => { if (dirty && !conflicted) save(true); }, 2000);
      }
    });
    return saving;
  }, 300);

  // While you keep typing, a save still goes at least once a second, so
  // your other Macs see the words as they come.
  let unsavedSince = 0;
  function markDirty() {
    organization.noteEdited();
    dirty = true;
    editGeneration++;
    if (conflicted) return;
    const now = Date.now();
    unsavedSince ||= now;
    if (now - unsavedSince >= 1000) { unsavedSince = 0; save.flush(); } else save();
  }

  async function saveCopy() {
    const current = draft();
    try {
      const copied = await bridge.browser("createNote", { kind: "classic", title: current.title + " (copy)" });
      await call("notes.apply", { id: copied.id, edits: [{ setMarkdown: { _0: current.markdown } }], author: "user" });
      status.textContent = "Copy saved";
      bridge.openTab(`about:lima?note=${encodeURIComponent(copied.id)}`);
    } catch (error) { status.textContent = errorText(error); }
  }

  function edited(tr, before) {
    crdtLog.changed();
    if (!tr.getMeta("lima-load")) markDirty();
    recalc();
    if (find.key.getState(view.state).stale) refind();
    if (tr.getMeta("uiEvent") === "paste") uploadPastedImages(tr.mapping.map(before.selection.from, -1), view.state.selection.to);
  }

  // MARK: Images

  const imageFile = el("input", { type: "file", accept: "image/*", hidden: true, onchange: () => {
    const files = [...imageFile.files];
    imageFile.value = "";
    addImageFiles(files);
  } });
  const imageFiles = transfer => Array.from(transfer?.items ?? []).filter(item =>
    item.kind === "file" && item.type.startsWith("image/")).map(item => item.getAsFile()).filter(Boolean);
  async function addImageFiles(files, pos) {
    for (const file of files) {
      if (file.size > 25_000_000) { status.textContent = "That image is larger than 25 MB."; continue; }
      status.textContent = "Adding image…";
      try {
        const { id } = await call("notes.attachment.put", { data: await encodeImage(file) });
        if (!view.dom.isConnected) return;
        if (typeof pos === "number" && pos <= view.state.doc.content.size) {
          view.dispatch(view.state.tr.setSelection(PM.TextSelection.near(view.state.doc.resolve(pos))));
          pos = undefined;
        }
        insertImage(id, file.name.replace(/\.[^.]+$/, ""));
        status.textContent = "";
      } catch (error) { status.textContent = errorText(error); }
    }
  }
  async function imageFromAddress() {
    const value = window.prompt("Image address (HTTPS) or a file path on this Mac");
    if (!value?.trim()) return;
    status.textContent = "Adding image…";
    try {
      const { id } = await call("notes.image.add", { source: value.trim() });
      insertImage(id, "");
      status.textContent = "";
    } catch (error) { status.textContent = errorText(error); }
  }
  function insertImage(id, alt) {
    insertBlock(schema.nodes.paragraph.create(null, schema.nodes.image.create({ src: `lima-attachment:${id}`, alt: alt.replace(/[\]|\n]/g, " ").trim() })));
  }
  /* Pictures pasted from a page are saved with the note, like a picture
   * added from its address; if that fails the address stays. */
  async function uploadPastedImages(from, to) {
    const remote = new Set();
    view.state.doc.nodesBetween(Math.max(0, from), Math.min(to, view.state.doc.content.size), node => {
      if (node.type === schema.nodes.image && /^https?:\/\//.test(node.attrs.src)) remote.add(node.attrs.src);
    });
    for (const address of remote) {
      try {
        const { id } = await call("notes.image.add", { source: address });
        const tr = view.state.tr;
        view.state.doc.descendants((node, pos) => {
          if (node.type === schema.nodes.image && node.attrs.src === address) tr.setNodeMarkup(pos, null, { ...node.attrs, src: `lima-attachment:${id}` });
        });
        if (tr.docChanged) view.dispatch(tr.setMeta("addToHistory", false));
      } catch (error) { status.textContent = `Couldn’t keep a pasted picture: ${errorText(error)}`; }
    }
  }
  async function downloadAttachment(href, label) {
    try {
      const url = await attachments(href.slice("lima-attachment:".length));
      const link = el("a", { href: url, download: `${label.replace(/[\\/:*?"<>|]/g, "-").replace(/\.pdf$/i, "")}.pdf` });
      document.body.append(link);
      link.click();
      link.remove();
    } catch (error) { status.textContent = `This attachment is unavailable. ${errorText(error)}`; }
  }

  // Click an image to size it: S, M, L or full width.
  const sizeSteps = [["25%", "S"], ["50%", "M"], ["75%", "L"], ["100%", "Full"]];
  const sizeBar = el("div", { class: "image-size", role: "toolbar", "aria-label": "Image size", hidden: true },
    sizeSteps.map(([width, label]) => el("button", { type: "button", class: "fmt", "data-width": width, title: width === "100%" ? "Full width" : `${width} wide`,
      onmousedown: event => event.preventDefault(),
      onclick: () => {
        const { selection } = view.state;
        if (!(selection instanceof PM.NodeSelection) || selection.node.type !== schema.nodes.image) return;
        view.dispatch(view.state.tr.setNodeMarkup(selection.from, null, { ...selection.node.attrs, width: width === "100%" ? null : width })
          .setSelection(PM.NodeSelection.create(view.state.doc, selection.from)));
      } }, label)));
  function placeSizeBar() {
    const { selection } = view.state;
    const image = selection instanceof PM.NodeSelection && selection.node.type === schema.nodes.image ? view.nodeDOM(selection.from) : null;
    sizeBar.hidden = !image;
    if (!image) return;
    const rect = image.getBoundingClientRect();
    sizeBar.style.top = `${Math.max(8, rect.top + 8)}px`;
    sizeBar.style.left = `${rect.left + 8}px`;
    for (const button of sizeBar.children) button.setAttribute("aria-pressed", String(button.dataset.width === (selection.node.attrs.width ?? "100%")));
  }
  addEventListener("scroll", () => { sizeBar.hidden = true; }, { passive: true, capture: true });

  // MARK: Blocks

  /** Puts a block after the current one (or in place of an empty line) and
   * leaves the cursor on a line after it. */
  function insertBlock(node, { focus = true } = {}) {
    const { state } = view;
    const { $from } = state.selection;
    const tr = state.tr;
    let at = null;
    if ($from.parent.type === schema.nodes.paragraph && !$from.parent.content.size && $from.depth >= 1 &&
        $from.node($from.depth - 1).canReplaceWith($from.index($from.depth - 1), $from.indexAfter($from.depth - 1), node.type)) {
      at = $from.before();
      tr.replaceWith(at, $from.after(), node);
    } else {
      for (let depth = $from.depth; depth > 0; depth--) {
        const index = $from.indexAfter(depth - 1);
        if ($from.node(depth - 1).canReplaceWith(index, index, node.type)) { at = $from.after(depth); break; }
      }
      if (at === null) at = state.doc.content.size;
      tr.insert(at, node);
    }
    const end = at + node.nodeSize;
    const next = tr.doc.resolve(end).nodeAfter;
    if (!next || !next.isTextblock) tr.insert(end, schema.nodes.paragraph.create());
    tr.setSelection(PM.TextSelection.near(tr.doc.resolve(end + 1)));
    view.dispatch(tr.scrollIntoView());
    if (focus) view.focus();
    return at;
  }
  function insertTable() {
    if (PM.isInTable(view.state)) return;
    const cell = (type, words) => schema.nodes[type].create(null, words ? schema.text(words) : null);
    insertBlock(schema.nodes.table.create(null, [
      schema.nodes.table_row.create(null, [cell("table_header", "Column 1"), cell("table_header", "Column 2")]),
      schema.nodes.table_row.create(null, [cell("table_cell"), cell("table_cell")]),
    ]));
  }
  function insertArtifact(kind, spec, edit = false) {
    const at = insertBlock(schema.nodes.artifact.create({ kind, source: JSON.stringify(spec) }));
    recalc();
    if (edit) view.nodeDOM(at)?.querySelector(".artifact-edit")?.click();
    return at;
  }
  const insertCalculator = () => insertArtifact("calculator", JSON.parse(CALCULATOR_TEMPLATE));
  // Lima data a note can show (each one a read capability in Lima's registry).
  const LIMA_DATA = [
    { source: "tabs", label: "Open tabs (Lima data)", detail: "updates when you press Refresh", icon: "tab" },
    { source: "folder", label: "Tabs in a folder…", detail: "Lima data", icon: "folder", ask: "Which tab folder?" },
    { source: "history", label: "History for a site…", detail: "the last 7 days", icon: "history", ask: "Which site? (such as github.com)", spec: { days: 7 } },
    { source: "notes", label: "Notes matching…", detail: "a saved search", icon: "search", ask: "Notes matching which words?" },
    { source: "rewind", label: "Tabs you closed today", detail: "Browsing Rewind", icon: "history", spec: { days: 1 } },
  ];
  const insertChart = () => insertArtifact("chart", { title: "Chart", values: [{ label: "A", value: 3 }, { label: "B", formula: "tasks" }] });
  function insertEmbed() {
    const value = window.prompt("Paste an HTTPS or local preview URL");
    if (!value) return;
    const url = embedURL(value.trim());
    if (!url) { status.textContent = "Enter an HTTPS or local preview URL."; return; }
    insertBlock(schema.nodes.embed.create({ url }));
  }
  function insertLink() {
    const input = window.prompt("Link address", "https://");
    if (!input) return;
    let url;
    try { url = new URL(input.trim()); } catch { status.textContent = "Enter a valid link address."; return; }
    if (!["https:", "http:"].includes(url.protocol) && !url.href.startsWith("about:lima")) {
      status.textContent = "Enter an HTTPS, HTTP, or Lima link.";
      return;
    }
    const mark = schema.marks.link.create({ href: url.href });
    const { state } = view;
    view.dispatch(state.selection.empty
      ? state.tr.insert(state.selection.from, schema.text(url.href, [mark]))
      : state.tr.removeMark(state.selection.from, state.selection.to).addMark(state.selection.from, state.selection.to, mark));
    view.focus();
  }
  function insertValue(sourceText, from = null) {
    const { state } = view;
    const tr = state.tr;
    const chip = schema.nodes.value.create({ source: sourceText });
    // Replace the @ that opened the picker with the block.
    if (from !== null && state.doc.textBetween(from, Math.min(from + 1, state.doc.content.size)) === "@") tr.replaceWith(from, from + 1, [chip, schema.text(" ")]);
    else tr.replaceSelectionWith(chip).insertText(" ");
    view.dispatch(tr.scrollIntoView());
    view.focus();
    recalc();
  }
  function insertNoteLink(noteTitle, from = null) {
    const link = schema.nodes.note_link.create({ title: noteTitle.trim() });
    const tr = view.state.tr;
    if (from !== null) tr.replaceWith(from, view.state.selection.from, [link, schema.text(" ")]);
    else tr.replaceSelectionWith(link).insertText(" ");
    view.dispatch(tr.scrollIntoView());
    view.focus();
  }
  function setColumns(count) {
    const { $from } = view.state.selection;
    if ($from.depth < 1) return;
    const top = $from.node(1);
    const pos = $from.before(1);
    const { columns, column, paragraph } = schema.nodes;
    let next;
    if (top.type === columns) {
      const parts = [];
      top.forEach(child => parts.push(child.content));
      if (count === 1) next = parts.reduce((all, part) => all.append(part));
      else {
        // Fewer columns: the extra content joins the last one kept.
        while (parts.length > count) { const extra = parts.pop(); parts[parts.length - 1] = parts.at(-1).append(extra); }
        while (parts.length < count) parts.push(PM.Fragment.from(paragraph.create()));
        next = columns.create(null, parts.map(part => column.create(null, part)));
      }
    } else if (count > 1) next = columns.create(null, [column.create(null, top), ...Array.from({ length: count - 1 }, () => column.create(null, paragraph.create()))]);
    if (!next) return;
    const tr = view.state.tr.replaceWith(pos, pos + top.nodeSize, next);
    view.dispatch(tr.setSelection(PM.TextSelection.near(tr.doc.resolve(pos + 2))).scrollIntoView());
    view.focus();
  }
  const columnCount = () => {
    const { $from } = view.state.selection;
    return $from.depth >= 1 && $from.node(1).type === schema.nodes.columns ? $from.node(1).childCount : 1;
  };

  // MARK: Toolbar

  const exec = command => () => { command(view.state, view.dispatch, view); view.focus(); };
  const tool = (iconOrText, label, fn) => el("button", { class: "fmt", title: label, "aria-label": label,
    onmousedown: event => event.preventDefault(), onclick: () => fn() },
  typeof iconOrText === "string" && iconOrText.length < 3 ? el("span", { text: iconOrText }) : iconOrText);
  const styles = [["p", "Text"], ["h1", "Heading"], ["h2", "Subheading"], ["h3", "Small heading"]];
  const styleSelect = el("select", { class: "fmt-select fmt-style", title: "Text style", "aria-label": "Text style",
    onchange: () => {
      const level = Number(styleSelect.value.slice(1));
      exec(level ? PM.setBlockType(schema.nodes.heading, { level }) : PM.setBlockType(schema.nodes.paragraph))();
    } }, styles.map(([value, text]) => el("option", { value, text })));
  const menus = [];
  const menu = (iconOrText, label, items) => {
    const list = el("div", { class: "fmt-menu", role: "menu", hidden: true });
    const button = el("button", { class: "fmt fmt-menu-button", title: label, "aria-label": label, "aria-haspopup": "menu", "aria-expanded": "false",
      onmousedown: event => event.preventDefault(), onclick: () => toggle(list.hidden) },
    typeof iconOrText === "string" ? el("span", { text: iconOrText }) : iconOrText, icon("chevron", "icon fmt-caret"));
    const toggle = open => {
      if (open) for (const other of menus) if (other !== entry) other.close();
      if (list.hidden === !open) return;
      if (open) fill();
      list.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
      if (open) list.querySelector("button")?.focus({ preventScroll: true });
    };
    const fill = () => list.replaceChildren(...items().map(item => item === "-" ? el("i", { class: "fmt-menu-sep", role: "separator" })
      : el("button", { class: "fmt-menu-item", role: "menuitem", disabled: item.disabled ? "" : null,
        style: item.indent ? { paddingInlineStart: `${8 + item.indent * 12}px` } : null,
        onmousedown: event => event.preventDefault(),
        onclick: () => { toggle(false); if (!item.keepFocus) view.focus(); item.run(); } },
      item.icon ? icon(item.icon) : el("span", { class: "fmt-menu-blank" }), el("span", { text: item.label }), item.hint ? el("kbd", { text: item.hint }) : null)));
    const entry = { close: () => toggle(false) };
    menus.push(entry);
    list.addEventListener("keydown", event => {
      if (event.key === "Escape") { toggle(false); button.focus(); }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const buttons = [...list.querySelectorAll("button:not([disabled])")];
        buttons[(buttons.indexOf(document.activeElement) + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
      }
    });
    return el("span", { class: "fmt-menu-wrap" }, button, list);
  };
  const closeMenus = event => { if (!event.target.closest?.(".fmt-menu-wrap")) for (const entry of menus) entry.close(); };
  document.addEventListener("mousedown", closeMenus);

  let archived = false;
  const archivedNotice = el("div", { class: "notice", hidden: true }, "This note is archived. ", el("button", { onclick: () => setArchived(false) }, "Restore"));
  const organization = placement(note.id, status, current => {
    archived = current.archived;
    archivedNotice.hidden = !archived;
  });
  const setArchived = value => organization.change(() => bridge.browser(value ? "archiveNote" : "unarchiveNote", { noteId: note.id }));
  const exportNote = format => downloadExport(title.value, format, { markdown: () => draft().markdown, body: view.dom });

  const insertMenu = menu(icon("plus"), "Insert", () => [
    { label: "Table", icon: "table", run: insertTable },
    { label: "Image from a file…", icon: "image", run: () => imageFile.click(), keepFocus: true },
    { label: "Image from an address…", icon: "globe", run: imageFromAddress },
    { label: "Calculator", icon: "calc", run: insertCalculator },
    { label: "Chart", icon: "calc", run: insertChart },
    { label: "Value or formula (@)", icon: "hash", run: () => { view.dispatch(view.state.tr.insertText("@")); openValues(view.state.selection.from - 1); } },
    { label: "Link to a note…", icon: "note", run: () => noteLinkForm(null) },
    { label: "Values & formulas help", icon: "calc", run: () => bridge.openTab("about:lima?view=notes-help") },
    { label: "Embed a page…", icon: "link", run: insertEmbed },
    { label: "Table of contents", icon: "outline", run: insertContents },
    { label: "Table from a CSV file…", icon: "table", run: () => csvFile.click(), keepFocus: true },
    { label: "Board", icon: "table", run: () => insertDatabase("board") },
    { label: "Calendar", icon: "calendar", run: () => insertDatabase("calendar") },
    { label: "Math", icon: "calc", run: () => insertMath(true), keepFocus: true },
    { label: "Embed a block from a note…", icon: "note", run: embedForm, keepFocus: true },
    { label: "Due date for this to-do…", icon: "calendar", run: dueForCursor, keepFocus: true },
    "-",
    ...LIMA_DATA.map(item => ({ label: item.label, icon: item.icon, run: () => insertLimaData(item.source) })),
    "-",
    ...TEMPLATES.map(template => ({ label: `${template.name} template`, icon: template.interactive ? "calc" : "note", run: () => insertTemplate(template) })),
  ]);
  const moreMenu = menu(icon("more"), "More", () => [
    { label: "Strikethrough", hint: "⇧⌘X", run: exec(run.mark("strike")) },
    { label: "Inline code", hint: "⌘E", run: exec(run.mark("code")) },
    { label: "Numbered list", run: exec(run.list(schema.nodes.ordered_list)) },
    { label: "Quote", run: exec(PM.setBlockType(schema.nodes.blockquote)) },
    { label: "Code block", run: exec(PM.setBlockType(schema.nodes.code_block)) },
    "-",
    ...[1, 2, 3].map(count => ({ label: count === 1 ? "One column" : `${count} columns`, disabled: columnCount() === count, run: () => setColumns(count) })),
    "-",
    { label: "Undo", hint: "⌘Z", run: exec(PM.undo) },
    { label: "Redo", hint: "⇧⌘Z", run: exec(PM.redo) },
    { label: "Find in note", hint: "⌘F", run: () => openPill(false), keepFocus: true },
    { label: "Find and replace", hint: "⌥⌘F", run: () => openPill(true), keepFocus: true },
    { label: sourceMode ? "Back to the page" : "Markdown source", hint: "⌘/", run: toggleSource, keepFocus: true },
    { label: focusOn ? "Leave Focus Mode" : "Focus Mode", hint: "⇧⌘F", run: () => setFocus(!focusOn) },
    { label: "Go to Note…", hint: "⌘O", icon: "search", run: () => openSwitcher({ currentId: note.id }), keepFocus: true },
    { label: "Outline and Backlinks", hint: "⌃⌘O", icon: "outline", run: () => pane.toggle(), keepFocus: true },
    { label: "Version History…", icon: "history", disabled: !!note.secured, keepFocus: true,
      run: () => revisionsPanel(() => note, { restoreVersion, restoreParagraph, flush: async () => { await save.flush(true); await saving; } }) },
    "-",
    { label: "Pin to Sidebar", icon: "pin", run: () => notebook("pin") },
    { label: pinned ? "Unpin from Top of Notebook" : "Pin to Top of Notebook", icon: "pin", run: () => setPinned(!pinned) },
    { label: inSpotlight ? "Remove from Spotlight" : "Show in Spotlight", icon: "search", disabled: !!note.secured, run: () => setSpotlight(!inSpotlight) },
    { label: "Open Links as a Group", icon: "tab", run: async () => { status.textContent = await openLinksAsGroup(noteLinks(draft().markdown), title.value.trim() || "Note links").catch(errorText); } },
    { label: "Save as Template", icon: "note", run: saveAsTemplate },
    { label: "Merge into Another Note…", icon: "note", disabled: !!note.secured, run: mergeInto, keepFocus: true },
    note.secured ? { label: "Lock Now", icon: "lock", run: () => relockNote() } : { label: "Lock Note…", icon: "lock", run: () => lockNote() },
    ...(note.secured ? [{ label: "Remove Lock", icon: "lock", run: () => unlockForGood() }] : []),
    { label: "Share…", icon: "send", run: () => shareNote(draft(), status, { note, body: view.dom, notebook, removeLock: note.secured ? () => unlockForGood() : null }) },
    "-",
    { label: "Export as Markdown", icon: "download", run: () => exportNote("md") },
    { label: "Export as PDF", icon: "download", run: () => notebook("pdf", { title: title.value.trim() || "Untitled" }) },
    { label: "Export as HTML", icon: "download", run: () => exportNote("html") },
    { label: "Export as Plain Text", icon: "download", run: () => exportNote("txt") },
    { label: "Print…", icon: "download", run: () => print() },
    "-",
    { label: archived ? "Restore from archive" : "Archive note", icon: "archive", run: () => setArchived(!archived) },
  ]);
  /** Asks the browser to do something with this note's tab (pin it, export it as a PDF). */
  async function notebook(action, details = {}) {
    try {
      if (action === "pdf") status.textContent = "Exporting…";
      const result = await bridge.browser("notebook", { action, ...details });
      status.textContent = action === "pdf" ? `Exported ${result?.name ?? "PDF"} to Downloads` : action === "pin" ? "Pinned to the sidebar" : "";
    } catch (error) { status.textContent = errorText(error); }
  }
  // The note's headings (folding, the one you're in marked) and what links
  // here, in a pane beside the note.
  const pane = sidePane(view, PM, { fold: extras.fold, goToBlock, noteId: note.id });
  const outlineMenu = tool(icon("outline"), "Outline and backlinks", () => pane.toggle());
  outlineMenu.title = "Outline and backlinks (⌃⌘O)";
  function goToBlock(index) {
    let pos = 0;
    for (let i = 0; i < index; i++) pos += view.state.doc.child(i).nodeSize;
    const tr = view.state.tr.setSelection(PM.TextSelection.create(view.state.doc, pos + 1 + view.state.doc.child(index).content.size));
    view.dispatch(tr);
    view.nodeDOM(pos)?.scrollIntoView?.({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    view.focus();
  }
  const boldButton = tool("B", "Bold (⌘B)", exec(run.mark("strong")));
  const italicButton = tool("I", "Italic (⌘I)", exec(run.mark("em")));
  const toolbar = el("div", { class: "page-tools", role: "toolbar", "aria-label": "Formatting" },
    styleSelect, el("i", { class: "sep" }),
    boldButton, italicButton, tool(icon("link"), "Link (⌘K)", insertLink),
    el("i", { class: "sep" }),
    tool(icon("list"), "Bulleted list", exec(run.list(schema.nodes.bullet_list))), tool(icon("checkbox"), "To-do", exec(run.task())),
    el("i", { class: "sep" }),
    insertMenu, outlineMenu, moreMenu, imageFile,
    el("span", { class: "spacer" }), status, recover);

  let toolbarFrame = 0;
  const marksActive = () => {
    const { from, $from, to, empty } = view.state.selection;
    const has = type => empty ? !!type.isInSet(view.state.storedMarks || $from.marks()) : view.state.doc.rangeHasMark(from, to, type);
    boldButton.setAttribute("aria-pressed", String(has(schema.marks.strong)));
    italicButton.setAttribute("aria-pressed", String(has(schema.marks.em)));
  };
  function paintToolbar() {
    toolbarFrame = 0;
    const { $from } = view.state.selection;
    marksActive();
    const level = $from.parent.type === schema.nodes.heading ? $from.parent.attrs.level : 0;
    if (document.activeElement !== styleSelect) styleSelect.value = level && level <= 3 ? `h${level}` : "p";
    placeSizeBar();
  }

  // MARK: Slash menu, @ values and forms

  const picker = el("div", { class: "value-picker", id: "note-picker", role: "listbox", "aria-label": "Insert", hidden: true });
  let menuState = null; // { kind: "slash" | "values", from, items, index }
  const SLASH_FIRST = () => [
    { label: "Heading", detail: "large title", run: exec(PM.setBlockType(schema.nodes.heading, { level: 1 })) },
    { label: "Checklist", detail: "to-do items", run: exec(run.task(false, false)) },
    { label: "Table", run: insertTable },
    { label: "Image", detail: "from a file", run: () => imageFile.click() },
    { label: "Code", detail: "a code block", run: exec(PM.setBlockType(schema.nodes.code_block)) },
    { label: "Quote", run: exec(PM.setBlockType(schema.nodes.blockquote)) },
    { label: "Link to Note", detail: "another note by name", run: () => noteLinkForm(null) },
    { label: "Calculator", detail: "inputs and computed rows", run: insertCalculator },
    { label: "Chart", detail: "bars from values or formulas", run: insertChart },
  ];
  const SLASH_MORE = () => [
    { label: "Subheading", detail: "section title", run: exec(PM.setBlockType(schema.nodes.heading, { level: 2 })) },
    { label: "Small heading", run: exec(PM.setBlockType(schema.nodes.heading, { level: 3 })) },
    { label: "Text", detail: "plain paragraph", run: exec(PM.setBlockType(schema.nodes.paragraph)) },
    { label: "Bulleted list", run: exec(run.list(schema.nodes.bullet_list)) },
    { label: "Numbered list", run: exec(run.list(schema.nodes.ordered_list)) },
    { label: "Divider", detail: "a line across", run: () => insertBlock(schema.nodes.horizontal_rule.create()) },
    { label: "Two columns", run: () => setColumns(2) },
    { label: "Three columns", run: () => setColumns(3) },
    ...Object.entries(KINDS).map(([kind, spec]) => ({ label: `${spec.label}…`, detail: spec.detail, form: kind })),
    { label: "Progress", detail: "how much of the checklist is done", run: () => insertValue("done / tasks as progress") },
    { label: "Show when…", detail: "a section that appears on a condition", run: () => insertArtifact("when", { when: Object.keys(noteScope(view.dom))[0] ?? "yes", markdown: "Shown when the condition holds." }, true) },
    { label: "Image from an address…", run: imageFromAddress },
    { label: "Embed a page…", run: insertEmbed },
    { label: "Table of contents", detail: "the note's headings, kept current", run: insertContents },
    { label: "Pie chart", detail: "shares of a whole", run: () => insertArtifact("chart", { title: "Chart", type: "pie", values: [{ label: "A", value: 3 }, { label: "B", value: 2 }] }) },
    { label: "Line chart", detail: "values over time", run: () => insertArtifact("chart", { title: "Chart", type: "line", values: [{ label: "Jan", value: 3 }, { label: "Feb", value: 5 }, { label: "Mar", value: 4 }] }) },
    { label: "Table from CSV…", detail: "a CSV or TSV file", run: () => csvFile.click() },
    { label: "Math", detail: "TeX, shown as an equation", run: () => insertMath(true) },
    { label: "Inline math", detail: "an equation in the line", run: () => insertMath(false) },
    { label: "Embed a block…", detail: "live from another note", run: () => embedForm() },
    { label: "Mention…", detail: "a tab, folder or note", run: () => { view.dispatch(view.state.tr.insertText("@")); openMentions(view.state.selection.from - 1); } },
    { label: "Due date…", detail: "when a to-do is due", run: () => dueForCursor() },
    { label: "Board", detail: "a table shown as cards by status", run: () => insertDatabase("board") },
    { label: "Calendar", detail: "a table shown on a month", run: () => insertDatabase("calendar") },
    ...LIMA_DATA.map(item => ({ label: item.label, detail: item.detail, run: () => insertLimaData(item.source) })),
    ...TEMPLATES.map(template => ({ label: `${template.name} template`, detail: template.interactive ? "interactive" : "", run: () => insertTemplate(template) })),
    ...scripts.slashItems(markdown => {
      view.dispatch(view.state.tr.replaceSelection(new PM.Slice(openDocument(PM, markdown).doc.content, 0, 0)).scrollIntoView());
    }),
  ];
  // Other words each item answers to when you type after the /.
  const SLASH_ALIASES = { Heading: "h1 title", Subheading: "h2", "Small heading": "h3", Checklist: "todo task checkbox",
    "Bulleted list": "ul bullet", "Numbered list": "ol ordered", Divider: "hr rule line separator", Code: "pre snippet fence",
    Quote: "blockquote", "Link to Note": "[[ wiki note", Image: "picture photo img", Calculator: "calc math", Chart: "graph bar",
    "Table of contents": "toc contents index", "Open tabs (Lima data)": "live data tabs", "History for a site…": "live data visits",
    "Notes matching…": "live saved search", "Tabs you closed today": "live rewind closed", "Tabs in a folder…": "live data folder", "Pie chart": "graph donut", "Line chart": "graph trend", "Table from CSV…": "import spreadsheet tsv",
    Math: "equation tex latex formula $$", "Inline math": "equation tex latex $", "Embed a block…": "transclude transclusion synced live ![[", "Mention…": "@ tab folder note",
    "Due date…": "deadline remind reminder date", Board: "kanban database view status", Calendar: "database view dates month",
    Script: "code javascript js function formula program automate sandbox library" };
  const SLASH_RECENT = "notesSlashRecent";
  const recentSlash = () => { try { const list = JSON.parse(prefs.get(SLASH_RECENT, "[]")); return Array.isArray(list) ? list : []; } catch { return []; } };
  function closePicker() {
    picker.hidden = true;
    menuState = null;
    delete picker.dataset.mode;
    view.dom.removeAttribute("aria-activedescendant");
    view.dom.setAttribute("aria-expanded", "false");
  }
  function placePicker(pos) {
    const rect = view.coordsAtPos(Math.min(pos, view.state.doc.content.size));
    picker.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - 280))}px`;
    picker.style.top = `${Math.min(rect.bottom + 6, innerHeight - 320)}px`;
    picker.hidden = false;
    view.dom.setAttribute("aria-expanded", "true");
  }
  function paintPicker() {
    picker.replaceChildren(...menuState.items.map((item, index) => item === "-" ? el("i", { class: "fmt-menu-sep", role: "separator" })
      : el("button", { type: "button", role: "option", id: `note-picker-${index}`, tabindex: "-1", class: "value-picker-item",
        "aria-selected": String(index === menuState.index),
        onmousedown: event => event.preventDefault(), onclick: () => choose(index),
        onmousemove: () => { if (menuState && menuState.index !== index) select(index); } },
      el("span", { class: "value-picker-label", text: item.label }), item.detail ? el("span", { class: "value-picker-detail", text: item.detail }) : null)));
    select(menuState.index);
  }
  /** Moves the highlight without rebuilding the list. */
  function select(index) {
    menuState.index = index;
    for (const option of picker.querySelectorAll("[role='option']")) option.setAttribute("aria-selected", String(option.id === `note-picker-${index}`));
    const current = picker.querySelector(`#note-picker-${index}`);
    if (current) {
      view.dom.setAttribute("aria-activedescendant", current.id);
      current.scrollIntoView({ block: "nearest" });
    }
  }
  /** Items whose name starts with the query first, then a word in the name
   * or an alias, then anywhere in the name or detail. */
  function rank(items, query) {
    return rankItems(items, query, { aliases: SLASH_ALIASES, recent: recentSlash() });
  }
  function filterSlash() {
    const { state } = view;
    const to = state.selection.from;
    if (!menuState || to <= menuState.from || !state.selection.empty) return closePicker();
    const typed = state.doc.textBetween(menuState.from, to, "\n", "￼");
    const query = typed.slice(1).toLowerCase();
    if (!typed.startsWith("/") || query.length > 24 || /\n|\s\s/.test(query)) return closePicker();
    // The items you used lately come first, then the usual order.
    const recent = recentSlash();
    const all = [...SLASH_FIRST(), ...SLASH_MORE()];
    const lately = recent.map(label => all.find(item => item.label === label)).filter(Boolean).slice(0, 3);
    const items = query ? rank(all, query.trim())
      : [...(lately.length ? [...lately, "-"] : []), ...SLASH_FIRST().filter(item => !lately.includes(item)), "-", ...SLASH_MORE().filter(item => !lately.some(entry => entry.label === item.label))];
    if (!items.length) return closePicker();
    menuState.items = items;
    menuState.index = 0;
    picker.dataset.mode = "slash";
    paintPicker();
    placePicker(menuState.from);
  }
  // [[ suggests notes by title as you type; Return links the one chosen.
  let noteTargets = null;
  async function targets() {
    noteTargets ??= Promise.all([call("notes.list"), bridge.browser("noteFolders").catch(() => ({ folders: [] }))])
      .then(([list, tree]) => noteLinkTargets(list, tree?.folders ?? [])).catch(() => []);
    return noteTargets;
  }
  async function filterLinks() {
    const state = menuState;
    const { selection, doc } = view.state;
    if (!state || selection.from < state.from + 2 || !selection.empty) return closePicker();
    const typed = doc.textBetween(state.from, selection.from, "\n", "￼");
    if (!typed.startsWith("[[") || typed.includes("]") || typed.length > 120 || typed.includes("\n")) return closePicker();
    const query = typed.slice(2).trim().toLowerCase();
    const all = await targets();
    if (menuState !== state) return;
    // A title several notes share shows its folder, and links to that one.
    const items = noteLinkChoices(all, query, { exclude: note.id });
    if (query && !all.some(entry => entry.title.toLowerCase() === query || entry.link.toLowerCase() === query)) items.push({ label: `Link to “${typed.slice(2).trim()}”`, detail: "a note by this name", link: typed.slice(2).trim() });
    if (!items.length) return closePicker();
    state.items = items;
    state.index = Math.min(state.index, items.length - 1);
    picker.dataset.mode = "links";
    paintPicker();
    placePicker(state.from);
  }
  /* @ mentions a tab, folder or note (a live link that shows what it is
   * now), or adds a value: type to narrow the list. */
  let mentionTargets = null;
  function openMentions(from) {
    mentionTargets = mentionChoices(note.id).catch(() => []);
    menuState = { kind: "mentions", from, items: [], index: 0 };
    filterMentions();
  }
  async function filterMentions() {
    const state = menuState;
    const { selection, doc } = view.state;
    if (!state || selection.from <= state.from || !selection.empty) return closePicker();
    const typed = doc.textBetween(state.from, selection.from, "\n", "￼");
    const query = typed.slice(1);
    if (!typed.startsWith("@") || query.length > 60 || /\n|\s\s/.test(query)) return closePicker();
    const all = await mentionTargets;
    if (menuState !== state) return;
    const scope = noteScope(view.dom);
    const facts = noteFacts(view.dom);
    const values = Object.entries(scope).map(([name, value]) => ({ label: name, detail: `${Object.hasOwn(facts, name) ? "note · " : ""}${Math.round(value * 100) / 100}`, use: name }));
    const kinds = Object.entries(KINDS).map(([kind, spec]) => ({ label: `${spec.label}…`, detail: spec.detail, form: kind }));
    const mentions = all.map(entry => ({ label: entry.label || "Untitled", detail: entry.detail, mention: { kind: entry.kind, id: entry.id, label: entry.label || "Untitled" } }));
    let items;
    if (!query.trim()) {
      const pick = kind => mentions.filter(item => item.mention.kind === kind);
      items = [...pick("tab").slice(0, 4), ...pick("folder").slice(0, 3), ...pick("note").slice(0, 4), "-", ...values.slice(0, 6), ...kinds];
    } else {
      const score = item => fuzzyMatch(query, item.label)?.score ?? null;
      const ranked = [...mentions, ...values, ...kinds].map(item => ({ item, score: score(item) })).filter(entry => entry.score !== null)
        .sort((a, b) => b.score - a.score).slice(0, 12).map(entry => entry.item);
      items = ranked.length ? ranked : kinds;
    }
    if (items.at(-1) === "-") items.pop();
    state.items = items;
    state.index = Math.min(state.index, Math.max(0, items.length - 1));
    if (items[state.index] === "-") state.index = 0;
    picker.dataset.mode = "mentions";
    paintPicker();
    placePicker(state.from);
  }
  function insertMention(mention, from) {
    const node = schema.nodes.mention.create(mention);
    const tr = view.state.tr;
    if (from !== null && view.state.doc.textBetween(from, Math.min(from + 1, view.state.doc.content.size)) === "@") tr.replaceWith(from, view.state.selection.from, [node, schema.text(" ")]);
    else tr.replaceSelectionWith(node).insertText(" ");
    view.dispatch(tr.scrollIntoView());
    view.focus();
  }
  function openValues(from) {
    // The note's own values first, then facts (checklist, table columns).
    const scope = noteScope(view.dom);
    const facts = noteFacts(view.dom);
    const entries = Object.entries(scope).sort(([a], [b]) => Number(Object.hasOwn(facts, a)) - Number(Object.hasOwn(facts, b)));
    menuState = { kind: "values", from, index: 0, items: [
      ...entries.slice(0, 10).map(([name, value]) => ({ label: name, detail: `${Object.hasOwn(facts, name) ? "note · " : ""}${Math.round(value * 100) / 100}`, use: name })),
      ...Object.entries(KINDS).map(([kind, spec]) => ({ label: `${spec.label}…`, detail: spec.detail, form: kind })),
    ] };
    delete picker.dataset.mode;
    paintPicker();
    placePicker(from);
  }
  function choose(index) {
    const item = menuState?.items[index];
    if (!item || item === "-") return closePicker();
    const { kind, from } = menuState;
    if (kind === "slash") {
      // Remove the "/…" that opened the menu, then insert the block there.
      view.dispatch(view.state.tr.delete(from, view.state.selection.from));
      closePicker();
      prefs.set(SLASH_RECENT, JSON.stringify(rememberItem(recentSlash(), item.label)));
      if (item.form) return valueForm(item.form, null);
      return item.run();
    }
    if (kind === "links") { closePicker(); return insertNoteLink(item.link, from); }
    if (item.mention) { closePicker(); return insertMention(item.mention, from); }
    // A value chosen after @ and some letters: the letters go, the value goes in their place.
    if (kind === "mentions" && view.state.selection.from > from + 1) view.dispatch(view.state.tr.delete(from + 1, view.state.selection.from));
    if (item.use) { closePicker(); return insertValue(item.use, from); }
    valueForm(item.form, from);
  }
  function menuKey(event) {
    // Keys that finish an IME composition (Japanese, Chinese) belong to it.
    if (event.isComposing || view.composing || event.keyCode === 229) return false;
    if (picker.hidden || !menuState || picker.dataset.mode === "form") return false;
    const selectable = menuState.items.map((item, index) => item === "-" ? -1 : index).filter(index => index >= 0);
    if (!selectable.length) return false;
    const at = selectable.indexOf(menuState.index);
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 5, PageUp: -5 }[event.key];
    if (step && !event.metaKey && !event.altKey) {
      const next = Math.abs(step) === 1 ? (at + step + selectable.length) % selectable.length : Math.max(0, Math.min(selectable.length - 1, at + step));
      select(selectable[next]);
      return true;
    }
    if (event.key === "Home" || event.key === "End") { select(selectable[event.key === "Home" ? 0 : selectable.length - 1]); return true; }
    if ((event.key === "Enter" && !event.shiftKey) || (event.key === "Tab" && !event.shiftKey)) { choose(menuState.index); return true; }
    if (event.key === "Escape") { closePicker(); return true; }
    return false;
  }
  function afterTransaction(tr, trigger) {
    if (tr.docChanged || tr.selectionSet) { toolbarFrame ||= requestAnimationFrame(paintToolbar); wordCounter?.(); for (const hook of afterHooks) hook(tr); }
    const { $from } = view.state.selection;
    const code = $from.parent.type.spec.code;
    if (trigger?.text === "/" && !menuState && $from.parent.type === schema.nodes.paragraph && $from.parent.textContent === "/") {
      menuState = { kind: "slash", from: trigger.from, items: [], index: 0 };
      filterSlash();
    } else if (trigger?.text === "@" && !code && !menuState) openMentions(trigger.from);
    else if (menuState?.kind === "mentions" && picker.dataset.mode !== "form") filterMentions();
    else if (trigger?.text === "[" && !code && !menuState && trigger.from > 0 &&
        view.state.doc.textBetween(trigger.from - 1, trigger.from, "\n", "￼") === "[") {
      menuState = { kind: "links", from: trigger.from - 1, items: [], index: 0 };
      filterLinks();
    } else if (menuState?.kind === "slash" && picker.dataset.mode !== "form") filterSlash();
    else if (menuState?.kind === "links" && picker.dataset.mode !== "form") filterLinks();
    else if (menuState && picker.dataset.mode !== "form" && (tr.docChanged || $from.pos <= menuState.from)) closePicker();
  }
  view.dom.setAttribute("aria-controls", "note-picker");
  view.dom.setAttribute("aria-expanded", "false");
  view.dom.addEventListener("blur", () => setTimeout(() => { if (!picker.contains(document.activeElement)) closePicker(); }, 150));

  /* A kind's small form; Insert turns it into the block's Markdown ({{…}})
   * and checks it first, saying in words what's missing. */
  function valueForm(kind, from) {
    const spec = KINDS[kind];
    const names = Object.keys(noteScope(view.dom));
    const inputs = {};
    const error = el("p", { class: "value-form-error", role: "alert", hidden: true });
    const back = () => { closePicker(); view.focus(); };
    const insert = () => {
      const values = Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.type === "checkbox" ? input.checked : input.value.trim()]));
      const text = spec.source(values);
      const problem = valueProblem(kind, values, parseValueSource(text), names);
      if (problem) { error.textContent = problem; error.hidden = false; return; }
      back();
      insertValue(text, from);
    };
    const form = el("form", { class: "value-form", onsubmit: event => { event.preventDefault(); insert(); } },
      el("p", { class: "value-form-title", text: spec.label }),
      spec.fields.map(([key, label, placeholder, type]) => {
        inputs[key] = el("input", type === "checkbox" ? { type: "checkbox" } : type === "date" ? { type: "date", value: new Date().toISOString().slice(0, 10) }
          : { type: "text", placeholder, autocomplete: "off", spellcheck: "false" });
        return el("label", { class: `value-form-field${type === "checkbox" ? " inline" : ""}` }, el("span", { text: label }), inputs[key]);
      }),
      kind === "formula" ? formulaBuilder(inputs.formula, names) : null,
      error,
      el("div", { class: "value-form-actions" },
        el("button", { type: "button", class: "ghost", onclick: back }, "Cancel"),
        el("button", { type: "submit", class: "primary" }, "Insert")));
    form.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); back(); } event.stopPropagation(); });
    menuState = { kind: "form", from, items: [], index: 0 };
    picker.replaceChildren(form);
    picker.dataset.mode = "form";
    placePicker(from ?? view.state.selection.from);
    Object.values(inputs)[0]?.focus();
  }
  /* The formula builder: the note's values, operators and functions as
   * buttons that type into the formula, and its result as you build it. */
  function formulaBuilder(field, names) {
    const preview = el("p", { class: "value-form-hint formula-preview", role: "status" });
    const put = text => {
      const start = field.selectionStart ?? field.value.length, end = field.selectionEnd ?? start;
      const before = field.value.slice(0, start), after = field.value.slice(end);
      const spaced = /^[a-z_]/i.test(text) && /[\w)]$/.test(before) ? ` ${text}` : text;
      field.value = before + spaced + after;
      const caret = (before + spaced).length - (text.endsWith("()") ? 1 : 0);
      field.focus();
      field.setSelectionRange(caret, caret);
      show();
    };
    const chip = (label, text = label, title = null) => el("button", { type: "button", class: "formula-chip", title, onmousedown: event => event.preventDefault(), onclick: () => put(text) }, label);
    const show = () => {
      const source = field.value.trim();
      if (!source) { preview.textContent = "Build a formula from the buttons, or type it."; return; }
      try { preview.textContent = `= ${formatValue(evaluateFormula(source, noteScope(view.dom)))}`; preview.removeAttribute("data-error"); }
      catch (error) {
        const shared = sharedCalculation(source, noteScope(view.dom));
        if (shared) { preview.textContent = `= ${formatValue(shared.value, shared.date ? "date" : shared.unit ?? "")}`; preview.removeAttribute("data-error"); }
        else { preview.textContent = error.message; preview.dataset.error = "true"; }
      }
    };
    field.addEventListener("input", show);
    show();
    return el("div", { class: "formula-builder" },
      names.length ? el("div", { class: "formula-chips", "aria-label": "Values in this note" }, names.slice(0, 16).map(name => chip(name))) : null,
      el("div", { class: "formula-chips", "aria-label": "Operators" }, [["+", " + "], ["−", " - "], ["×", " * "], ["÷", " / "], ["(", "("], [")", ")"], ["%", "%"], ["^", "^"]].map(([label, text]) => chip(label, text))),
      el("div", { class: "formula-chips", "aria-label": "Functions" }, [["sum", "Add up"], ["avg", "Average"], ["round", "Round"], ["min", "Smallest"], ["max", "Largest"], ["if", "If (test, then, else)"], ["pct", "Percent of a whole"]]
        .map(([name, title]) => chip(`${name}()`, `${name}()`, title))),
      preview);
  }

  /* The table formula builder: the cell's row by column name, whole
   * columns, the cell above, operators and functions as buttons, and the
   * result as you build it. Insert writes "=…" into the cell. */
  function tableFormulaForm() {
    const { $from } = view.state.selection;
    let cellDepth = -1;
    for (let depth = $from.depth; depth > 0; depth--) if ($from.node(depth).type.spec.tableRole === "cell" || $from.node(depth).type.spec.tableRole === "header_cell") { cellDepth = depth; break; }
    if (cellDepth < 2) return;
    const tableDepth = cellDepth - 2;
    const table = $from.node(tableDepth);
    const rowIndex = $from.index(tableDepth), colIndex = $from.index(cellDepth - 1);
    const cellPos = $from.before(cellDepth);
    const rows = [];
    table.forEach(row => { const cells = []; row.forEach(cell => cells.push(cell.textContent)); rows.push(cells); });
    const letter = index => String.fromCharCode(65 + index);
    const here = `${letter(colIndex)}${rowIndex + 1}`;
    const headers = rows[0] ?? [];
    const field = el("input", { type: "text", placeholder: "qty * price", autocomplete: "off", spellcheck: "false", "aria-label": `Formula for ${here}`,
      value: (rows[rowIndex]?.[colIndex] ?? "").trim().replace(/^=/, "") });
    const preview = el("p", { class: "value-form-hint formula-preview", role: "status" });
    const put = text => {
      const start = field.selectionStart ?? field.value.length, end = field.selectionEnd ?? start;
      const before = field.value.slice(0, start), after = field.value.slice(end);
      const spaced = /^[a-z_A-Z]/.test(text) && /[\w)]$/.test(before) ? ` ${text}` : text;
      field.value = before + spaced + after;
      const caret = (before + spaced).length - (text.endsWith("()") ? 1 : 0);
      field.focus();
      field.setSelectionRange(caret, caret);
      show();
    };
    const chip = (label, text, title = null) => el("button", { type: "button", class: "formula-chip", title, onmousedown: event => event.preventDefault(), onclick: () => put(text) }, label);
    const name = header => header.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30);
    const numeric = column => rows.slice(1).some((row, r) => r + 1 !== rowIndex && /^-?[$€£]?\d/.test(String(row[column] ?? "").trim()) || String(row[column] ?? "").trim().startsWith("="));
    const columns = headers.map((header, column) => ({ header: header.trim(), name: name(header), column })).filter(entry => entry.column !== colIndex && /^[a-z_]/.test(entry.name));
    const lastRow = rows.length;
    const range = column => {
      // The column's cells above this one (a total row), or the whole column.
      const end = rowIndex > 1 ? rowIndex : lastRow;
      return `${letter(column)}2:${letter(column)}${end}`;
    };
    const show = () => {
      const source = field.value.trim();
      if (!source) { preview.textContent = "Pick from the buttons, or type a formula."; preview.removeAttribute("data-error"); return; }
      const trial = rows.map(row => [...row]);
      trial[rowIndex][colIndex] = `=${source}`;
      const result = evaluateTable(trial, noteScope(view.dom));
      const value = result.values[rowIndex][colIndex], problem = result.errors[rowIndex][colIndex];
      if (problem) { preview.textContent = problem; preview.dataset.error = "true"; }
      else { preview.textContent = `${here} = ${Number.isFinite(value) ? formatValue(value) : "?"}`; preview.removeAttribute("data-error"); }
    };
    field.addEventListener("input", show);
    const back = () => { closePicker(); view.focus(); };
    const insert = () => {
      const source = field.value.trim().replace(/^=/, "");
      back();
      const cell = view.state.doc.nodeAt(cellPos);
      if (!cell) return;
      const content = source ? schema.text(`=${source}`) : PM.Fragment.empty;
      view.dispatch(view.state.tr.replaceWith(cellPos + 1, cellPos + cell.nodeSize - 1, content));
    };
    const rowChips = columns.filter(entry => numeric(entry.column));
    const form = el("form", { class: "value-form table-formula-form", onsubmit: event => { event.preventDefault(); insert(); } },
      el("p", { class: "value-form-title", text: `Formula for ${here}` }),
      el("label", { class: "value-form-field" }, el("span", { text: "=" }), field),
      el("div", { class: "formula-builder" },
        rowChips.length && rowIndex > 0 ? el("div", { class: "formula-chips", "aria-label": "This row" },
          el("span", { class: "formula-chips-label", text: "This row" }), rowChips.map(entry => chip(entry.header || entry.name, entry.name, `${entry.header} in this row (${letter(entry.column)}${rowIndex + 1})`))) : null,
        rowChips.length ? el("div", { class: "formula-chips", "aria-label": "Columns" },
          el("span", { class: "formula-chips-label", text: "Column" }), rowChips.flatMap(entry => [
            chip(`Sum of ${entry.header || entry.name}`, `sum(${range(entry.column)})`, `sum(${range(entry.column)})`),
            chip(`Average`, `avg(${range(entry.column)})`, `Average of ${entry.header}: avg(${range(entry.column)})`)])) : null,
        rowIndex > 1 ? el("div", { class: "formula-chips", "aria-label": "Cells" },
          el("span", { class: "formula-chips-label", text: "Cell" }), chip("Above", `${letter(colIndex)}${rowIndex}`, `The cell above (${letter(colIndex)}${rowIndex})`),
          colIndex > 0 ? chip("Left", `${letter(colIndex - 1)}${rowIndex + 1}`, `The cell to the left (${letter(colIndex - 1)}${rowIndex + 1})`) : null) : null,
        el("div", { class: "formula-chips", "aria-label": "Operators" }, [["+", " + "], ["−", " - "], ["×", " * "], ["÷", " / "], ["(", "("], [")", ")"], ["%", "%"]].map(([label, text]) => chip(label, text))),
        el("div", { class: "formula-chips", "aria-label": "Functions" }, [["round", "Round"], ["min", "Smallest"], ["max", "Largest"], ["if", "If (test, then, else)"], ["pct", "Percent of a whole"]]
          .map(([fn, title]) => chip(`${fn}()`, `${fn}()`, title))),
        preview),
      el("div", { class: "value-form-actions" },
        el("button", { type: "button", class: "ghost", onclick: back }, "Cancel"),
        el("button", { type: "submit", class: "primary" }, "Insert")));
    form.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); back(); } event.stopPropagation(); });
    menuState = { kind: "form", from: cellPos, items: [], index: 0 };
    picker.replaceChildren(form);
    picker.dataset.mode = "form";
    placePicker(cellPos + 1);
    show();
    field.focus();
  }
  view.dom.limaTableFormula = tableFormulaForm;

  /** Link to Note: pick a note by name (or name one that doesn't exist yet). */
  async function noteLinkForm(from) {
    const at = view.state.selection.from;
    const input = el("input", { type: "search", placeholder: "Note name", autocomplete: "off", "aria-label": "Note name" });
    const list = el("div", { class: "note-link-choices" });
    let notes = [];
    const pick = name => { closePicker(); view.focus(); if (name.trim()) insertNoteLink(name, from); };
    const paint = () => {
      const query = input.value.trim().toLowerCase();
      list.replaceChildren(...noteLinkChoices(notes, query).map(entry =>
        el("button", { type: "button", class: "value-picker-item", "data-link": entry.link, onclick: () => pick(entry.link) }, el("span", { class: "value-picker-label", text: entry.label }),
          entry.detail ? el("span", { class: "value-picker-detail", text: entry.detail }) : null)));
    };
    const form = el("form", { class: "value-form", onsubmit: event => { event.preventDefault(); pick(list.querySelector("button")?.dataset.link ?? input.value); } },
      el("p", { class: "value-form-title", text: "Link to Note" }), input, list,
      el("div", { class: "value-form-actions" }, el("button", { type: "button", class: "ghost", onclick: () => { closePicker(); view.focus(); } }, "Cancel")));
    form.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); closePicker(); view.focus(); } event.stopPropagation(); });
    input.addEventListener("input", paint);
    menuState = { kind: "form", from, items: [], index: 0 };
    picker.replaceChildren(form);
    picker.dataset.mode = "form";
    placePicker(at);
    input.focus();
    try {
      notes = (await targets()).filter(entry => entry.id !== note.id);
      paint();
    } catch (error) { list.replaceChildren(el("p", { class: "value-form-error", text: errorText(error) })); }
  }

  // MARK: Round 8: math, live embeds, databases and due dates

  function insertMath(display) {
    if (display) {
      const at = insertBlock(schema.nodes.math_block.create({ tex: "" }));
      requestAnimationFrame(() => view.nodeDOM(at)?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
      return;
    }
    const { from } = view.state.selection;
    const tr = view.state.tr.replaceSelectionWith(schema.nodes.math_inline.create({ tex: "" }));
    view.dispatch(tr.setSelection(PM.NodeSelection.create(tr.doc, from)));
  }

  /** A table already shown as a board or a calendar, to fill in. */
  function insertDatabase(kind) {
    const today = new Date();
    const day = offset => new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset).toISOString().slice(0, 10);
    const meta = { columns: { Status: { type: "choice", options: ["To do", "Doing", "Done"] }, Due: { type: "date" }, Done: { type: "checkbox" } },
      view: { kind, by: kind === "board" ? "Status" : "Due" } };
    handle.insertMarkdown(`<!-- lima:table ${JSON.stringify(meta)} -->\n| Task | Status | Due | Done |\n| --- | --- | --- | --- |\n| First task | To do | ${day(1)} | [ ] |\n| Second task | Doing | ${day(3)} | [ ] |`);
  }

  /** The to-do at the cursor gets a due date (a line becomes a to-do first). */
  function dueForCursor() {
    const findItem = () => {
      const { $from } = view.state.selection;
      for (let depth = $from.depth; depth > 0; depth--) {
        const node = $from.node(depth);
        if (node.type === schema.nodes.list_item && node.attrs.checked !== null) return $from.before(depth);
      }
      return null;
    };
    if (findItem() === null) run.task(false, false)(view.state, view.dispatch);
    const pos = findItem();
    if (pos === null) { status.textContent = "Put the cursor in a to-do to give it a due date."; return; }
    const coords = view.coordsAtPos(view.state.selection.from);
    duePopover(PM, view, pos, { getBoundingClientRect: () => ({ left: coords.left, bottom: coords.bottom, top: coords.top }) }, { remind: remindTask });
  }

  /** Sends the to-do at `pos` to Reminders, with its due date. */
  async function remindTask(pos) {
    const item = view.state.doc.nodeAt(pos);
    const words = taskDue(item?.firstChild?.textContent ?? "");
    await save.flush(true);
    await saving;
    const found = tasksIn(note.markdown).find(task => task.text === words.text.trim() && task.due === words.due);
    if (!found) throw new Error("Save the note first, then try again.");
    return call("notes.tasks.remind", { id: note.id, line: found.line });
  }

  /** Embed a block: pick a note, then a line of it. A line without a block
   * id gets one in that note, so both stay in step from then on. */
  async function embedForm() {
    const at = view.state.selection.from;
    const input = el("input", { type: "search", placeholder: "Note name", autocomplete: "off", "aria-label": "Note to embed from" });
    const list = el("div", { class: "note-link-choices" });
    const title = el("p", { class: "value-form-title", text: "Embed a block" });
    let notes = [];
    const back = () => { closePicker(); view.focus(); };
    const insert = (noteTitle, block) => {
      back();
      view.dispatch(view.state.tr.setSelection(PM.TextSelection.near(view.state.doc.resolve(Math.min(at, view.state.doc.content.size)))));
      insertBlock(schema.nodes.transclusion.create({ note: noteTitle, block }));
    };
    async function chooseBlock(entry) {
      title.textContent = `Embed from “${entry.label}”`;
      input.hidden = true;
      list.replaceChildren(el("p", { class: "muted", text: "Loading…" }));
      try {
        const source = await call("notes.get", { id: entry.id });
        if (source.secured) { list.replaceChildren(el("p", { class: "value-form-error", text: "That note is locked." })); return; }
        const anchors = new Map(blockAnchors(source.markdown).map(anchor => [anchor.line, anchor.id]));
        const lines = [];
        let fence = false;
        source.markdown.split("\n").forEach((line, index) => {
          if (/^\s*```/.test(line)) { fence = !fence; return; }
          // $$ … $$ on one line is all math; a lone $$ opens or closes math.
          if (/^\s*\$\$/.test(line)) { if (!/^\s*\$\$.*\S.*\$\$\s*$/.test(line)) fence = !fence; return; }
          if (fence || !line.trim() || /^\s*(\||:::|<!--|!\[\[|---\s*$)/.test(line)) return;
          const words = line.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)/, "").replace(/\s\^[A-Za-z0-9-]+\s*$/, "").trim();
          if (words) lines.push({ index, words, id: anchors.get(index) ?? null });
        });
        list.replaceChildren(el("button", { type: "button", class: "value-picker-item", onclick: () => insert(entry.link, null) },
          el("span", { class: "value-picker-label", text: "The whole note" }), el("span", { class: "value-picker-detail", text: "read-only" })),
        ...lines.slice(0, 200).map(line => el("button", { type: "button", class: "value-picker-item", title: line.words, onclick: async () => {
          let id = line.id;
          if (!id) {
            // The block gets an id in its own note first.
            id = newBlockId(new Set(anchors.values()));
            const latest = await call("notes.get", { id: entry.id });
            const parts = latest.markdown.split("\n");
            if (parts[line.index]?.replace(/\s\^[A-Za-z0-9-]+\s*$/, "").trim().endsWith(line.words)) {
              parts[line.index] = `${parts[line.index].replace(/\s+$/, "")} ^${id}`;
              try { await call("notes.apply", { id: entry.id, edits: [{ setMarkdown: { _0: parts.join("\n") } }], baseRevision: latest.revision, author: "user" }); }
              catch (error) { status.textContent = `Couldn't mark that block: ${errorText(error)}`; return; }
            } else { status.textContent = "That note changed. Try again."; return; }
          }
          insert(entry.link, id);
        } }, el("span", { class: "value-picker-label", text: line.words.length > 48 ? `${line.words.slice(0, 47)}…` : line.words }),
        line.id ? el("span", { class: "value-picker-detail", text: `^${line.id}` }) : null)));
      } catch (error) { list.replaceChildren(el("p", { class: "value-form-error", text: errorText(error) })); }
    }
    const paint = () => {
      const query = input.value.trim().toLowerCase();
      list.replaceChildren(...noteLinkChoices(notes, query).map(entry => el("button", { type: "button", class: "value-picker-item", onclick: () => chooseBlock(entry) },
        el("span", { class: "value-picker-label", text: entry.label }), entry.detail ? el("span", { class: "value-picker-detail", text: entry.detail }) : null)));
    };
    const form = el("form", { class: "value-form embed-form", onsubmit: event => { event.preventDefault(); list.querySelector("button")?.click(); } },
      title, input, list, el("div", { class: "value-form-actions" }, el("button", { type: "button", class: "ghost", onclick: back }, "Cancel")));
    form.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); back(); } event.stopPropagation(); });
    input.addEventListener("input", paint);
    menuState = { kind: "form", from: null, items: [], index: 0 };
    picker.replaceChildren(form);
    picker.dataset.mode = "form";
    placePicker(at);
    input.focus();
    try { notes = (await targets()).filter(entry => entry.id !== note.id); paint(); }
    catch (error) { list.replaceChildren(el("p", { class: "value-form-error", text: errorText(error) })); }
  }

  // MARK: Find (⌘F) and Markdown source (⌘/)

  const findInput = el("input", { type: "search", placeholder: "Find in note", "aria-label": "Find in note", autocomplete: "off" });
  const findCount = el("span", { class: "muted note-find-count", role: "status" });
  const replaceInput = el("input", { type: "text", placeholder: "Replace with", "aria-label": "Replace with", autocomplete: "off", spellcheck: "false" });
  const replaceRow = el("div", { class: "note-replace", hidden: true }, replaceInput,
    el("button", { type: "button", class: "ghost", onclick: () => replaceOne() }, "Replace"),
    el("button", { type: "button", class: "ghost", onclick: () => replaceAll() }, "Replace All"));
  const findBar = el("div", { class: "note-find", role: "search", hidden: true },
    el("div", { class: "note-find-row" }, findInput, findCount,
      el("button", { type: "button", class: "ghost", title: "Previous (⇧⌘G)", "aria-label": "Previous match", onclick: () => stepFind(-1) }, "↑"),
      el("button", { type: "button", class: "ghost", title: "Next (⌘G)", "aria-label": "Next match", onclick: () => stepFind(1) }, "↓"),
      el("button", { type: "button", class: "ghost", "aria-label": "Close find", onclick: () => closeFind() }, "Done")),
    replaceRow);
  function showMatch(select) {
    const found = find.key.getState(view.state);
    findCount.textContent = !found.query ? "" : found.matches.length ? `${found.index + 1} of ${found.matches.length}${found.matches.length >= 2000 ? "+" : ""}` : "No matches";
    const match = found.matches[found.index];
    if (!match || !select) return;
    view.dispatch(view.state.tr.setSelection(PM.TextSelection.create(view.state.doc, match.from, match.to)).scrollIntoView());
  }
  function searchFor(query, index = 0, select = true) {
    view.dispatch(view.state.tr.setMeta(find.key, { query, index }));
    showMatch(select);
  }
  const refind = debounce(() => {
    const found = find.key.getState(view.state);
    if (found.query && found.stale) searchFor(found.query, found.index, false);
  }, 250);
  function stepFind(delta) {
    const found = find.key.getState(view.state);
    if (found.stale || found.query !== findInput.value) return searchFor(findInput.value, 0);
    if (!found.matches.length) return;
    searchFor(found.query, (found.index + delta + found.matches.length) % found.matches.length);
  }
  /* Replace keeps the formatting of the text it replaces, and each replace
   * (or Replace All) is one undoable change. */
  function replaceOne() {
    let found = find.key.getState(view.state);
    if (found.stale || found.query !== findInput.value) { searchFor(findInput.value, 0); found = find.key.getState(view.state); }
    const match = found.matches[found.index];
    if (!match) return;
    const tr = view.state.tr;
    if (replaceInput.value) tr.insertText(replaceInput.value, match.from, match.to); else tr.delete(match.from, match.to);
    view.dispatch(tr);
    searchFor(findInput.value, found.index);
  }
  function replaceAll() {
    const query = findInput.value;
    if (!query) return;
    searchFor(query, 0, false);
    const { matches } = find.key.getState(view.state);
    if (!matches.length) return;
    const tr = view.state.tr;
    for (const match of [...matches].reverse()) {
      if (replaceInput.value) tr.insertText(replaceInput.value, match.from, match.to); else tr.delete(match.from, match.to);
    }
    view.dispatch(tr);
    searchFor(query, 0, false);
    findCount.textContent = `Replaced ${matches.length}`;
  }
  function openReplace() {
    replaceRow.hidden = false;
    openFind();
    if (findInput.value) { replaceInput.focus(); replaceInput.select(); }
  }
  function openFind() {
    findBar.hidden = false;
    const { state } = view;
    const selected = state.selection.empty ? "" : state.doc.textBetween(state.selection.from, state.selection.to, " ").slice(0, 100);
    if (selected && !selected.includes("\n")) findInput.value = selected;
    findInput.focus();
    findInput.select();
    if (findInput.value) searchFor(findInput.value, 0, false);
  }
  function closeFind() {
    findBar.hidden = true;
    replaceRow.hidden = true;
    view.dispatch(view.state.tr.setMeta(find.key, { query: "", index: -1 }));
    findCount.textContent = "";
    view.focus();
  }
  /* ⌘F and ⌥⌘F open Lima's find pill over the note (LimaFind, with
   * note-find.js's provider); the bar above is kept for when it can't. */
  function openPill(replace) {
    bridge.browser("findPill", { replace }).catch(() => (replace ? openReplace() : openFind()));
  }
  findInput.addEventListener("input", debounce(() => searchFor(findInput.value, 0), 120));
  findInput.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") { event.preventDefault(); stepFind(event.shiftKey ? -1 : 1); }
    else if (event.key === "Escape") { event.preventDefault(); closeFind(); }
  });
  replaceInput.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") { event.preventDefault(); if (event.metaKey) replaceAll(); else replaceOne(); }
    else if (event.key === "Escape") { event.preventDefault(); closeFind(); }
  });

  function toggleSource() {
    if (!sourceMode) {
      source.value = serializeNote(view.state.doc, opened.parsed, opened.nodes);
      source.dataset.shown = source.value;
      sourceMode = true;
      view.dom.hidden = true;
      source.hidden = false;
      source.style.height = `${Math.max(320, source.scrollHeight + 24)}px`;
      source.focus();
    } else {
      sourceMode = false;
      source.hidden = true;
      view.dom.hidden = false;
      if (source.value !== source.dataset.shown) {
        // The source as typed becomes the document, as one undoable change.
        try {
          const next = openDocument(PM, source.value);
          opened = next;
          view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, next.doc.content).setMeta("lima-load", true));
          recalc();
        } catch (error) { status.textContent = `That Markdown couldn't be read: ${errorText(error)}`; }
      }
      view.focus();
    }
  }
  source.addEventListener("input", () => { source.style.height = `${Math.max(320, source.scrollHeight + 24)}px`; markDirty(); });

  // MARK: Page

  // A link to a note counts its title's words; other leaves are a space.
  const leafWords = leaf => leaf.type === schema.nodes.note_link ? ` ${leaf.attrs.title} ` : " ";
  // A quiet footer: the word count (of the selection, while there is one).
  const words = el("p", { class: "note-footer", id: "note-word-count", "aria-live": "off" });
  let countedDoc = null;
  let countedTotal = 0;
  const paintWords = (recount = true) => {
    const { doc, selection } = view.state;
    if (recount && doc !== countedDoc) { countedDoc = doc; countedTotal = countWords(doc.textBetween(0, doc.content.size, "\n", leafWords)); }
    const picked = selection.empty || !recount ? 0 : countWords(doc.textBetween(selection.from, selection.to, "\n", leafWords));
    // The status line: words, about how long it takes to read, when it was last edited.
    words.textContent = statusText({ words: countedTotal, picked, modifiedAt: dirty ? Date.now() : note.modifiedAt, saving: dirty && status.textContent === "Saving…" });
  };
  // "Edited 2m ago" moves on while the note sits open.
  // Only the time: counting a long note waits for a pause in typing (below).
  const statusClock = setInterval(() => { if (document.visibilityState === "visible" && countedDoc) paintWords(false); }, 30_000);
  // Counting a long note waits for a quiet moment, so it never slows typing.
  const countWordsSoon = debounce(() => (globalThis.requestIdleCallback ?? setTimeout)(paintWords, { timeout: 1000 }), 400);
  wordCounter = countWordsSoon;

  // MARK: Round 4: focus, versions, templates, tags, locking, daily notes

  let focusOn = false;
  function setFocus(on) {
    focusOn = on;
    document.body.classList.toggle("note-focus", on);
    view.dispatch(view.state.tr.setMeta(extras.fold.key, { focus: on }));
    status.textContent = on ? "Focus Mode · ⇧⌘F or Escape to leave" : "";
    view.focus();
    if (on) typewriter();
  }
  /** Focus Mode is a typewriter: the line you're writing stays in the
   * middle of the window. Under Reduce Motion it jumps instead of gliding. */
  function typewriter() {
    if (!focusOn || sourceMode) return;
    let coords;
    try { coords = view.coordsAtPos(view.state.selection.head); } catch { return; }
    const offset = coords.top - innerHeight * 0.45;
    if (Math.abs(offset) < 24) return;
    scrollBy({ top: offset, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }
  document.addEventListener("keydown", event => { if (focusOn && event.key === "Escape" && picker.hidden && findBar.hidden) setFocus(false); });

  // "Show in Spotlight": only notes you choose, never locked ones.
  let inSpotlight = false;
  if (!note.secured) call("notes.spotlight", { id: note.id }).then(result => { inSpotlight = !!result?.on; }, () => {});
  async function setSpotlight(value) {
    try {
      inSpotlight = !!(await call("notes.spotlight", { id: note.id, on: value }))?.on;
      status.textContent = inSpotlight ? "Shown in Spotlight. Its title and text are in your Mac's search index." : "Removed from Spotlight";
    } catch (error) { status.textContent = errorText(error); }
  }

  let pinned = !!note.pinned;
  async function setPinned(value) {
    await saving;
    try {
      note = await call("notes.apply", { id: note.id, edits: [{ setPinned: { _0: value } }], baseRevision: note.revision, author: "user" });
      pinned = value;
      status.textContent = value ? "Pinned to the top of the Notebook" : "Unpinned";
    } catch (error) { status.textContent = errorText(error); }
  }

  /** Restores a version in the runtime (keeping what the note says now as
   * a version), then shows it here as one change ⌘Z takes back. */
  async function restoreVersion(version) {
    await save.flush(true);
    await saving;
    note = await call("notes.restoreVersion", { id: note.id, revision: version.revision });
    const next = openDocument(PM, note.markdown);
    opened = next;
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, next.doc.content).setMeta("lima-load", true));
    recalc();
    status.textContent = `Restored the version from ${new Date(version.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
  }

  /** Puts back one paragraph of an earlier version (NoteRevisions.swift),
   * then shows the note as it is now; ⌘Z takes it back. */
  async function restoreParagraph(version, change) {
    await save.flush(true);
    await saving;
    note = await call("notes.restoreParagraph", { id: note.id, revision: version.revision, change: change.index, baseRevision: note.revision });
    const next = openDocument(PM, note.markdown);
    opened = next;
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, next.doc.content).setMeta("lima-load", true));
    recalc();
  }

  /** A template's questions ({ask:Client}) are asked first, then it goes in. */
  async function insertTemplate(template) {
    const filled = await askTemplate(template, { title: title.value.trim() });
    if (filled === null) { view.focus(); return; }
    handle.insertMarkdown(fillTemplate(filled, { title: title.value.trim() }));
    recalc();
  }
  async function saveAsTemplate() {
    try {
      const made = await bridge.browser("createNote", { kind: "classic", title: `${title.value.trim() || "Untitled"} template`, markdown: draft().markdown });
      const saved = await call("notes.get", { id: made.id });
      await call("notes.apply", { id: made.id, baseRevision: saved.revision, author: "user", edits: [{ setTags: { _0: [...new Set([...(saved.tags ?? []), "template"])] } }] });
      status.textContent = "Saved as a template. Find it under From Template… in the Notebook.";
    } catch (error) { status.textContent = errorText(error); }
  }

  function insertContents() { insertArtifact("toc", { title: "Contents" }); }
  /** A Lima data block: read-only, and it changes only when you press Refresh. */
  function insertLimaData(source) {
    const item = LIMA_DATA.find(entry => entry.source === source);
    const spec = { source: source === "folder" ? "tabs" : source, ...(item?.spec ?? {}) };
    if (item?.ask) {
      const answer = window.prompt(item.ask);
      if (!answer?.trim()) return;
      spec[source === "folder" ? "folder" : "query"] = answer.trim().slice(0, 200);
    }
    // You asked for it, so it loads once now; after that only Refresh does.
    const at = insertArtifact("lima", spec);
    view.nodeDOM(at)?.querySelector?.(".live-data-refresh")?.click();
  }
  const csvFile = el("input", { type: "file", accept: ".csv,.tsv,text/csv,text/tab-separated-values,text/plain", hidden: true, onchange: async () => {
    const file = csvFile.files[0];
    csvFile.value = "";
    if (!file) return;
    if (file.size > 2_000_000) { status.textContent = "That file is larger than 2 MB."; return; }
    // Each column's type (number, date, choice, checkbox) is guessed from its cells.
    const table = csvTable(await file.text());
    if (!table) { status.textContent = "That file doesn't read as a table (it needs a header row and at least one row)."; return; }
    handle.insertMarkdown(table);
    status.textContent = `Imported ${file.name}`;
  } });
  toolbar.append(csvFile);

  async function mergeInto() {
    const notes = (await call("notes.list").catch(() => [])).filter(entry => !entry.trashed && entry.id !== note.id && entry.kind === "classic" && !entry.secured);
    const choice = el("select", { "aria-label": "Note to merge into" }, el("option", { value: "", text: "Choose a note…" }),
      notes.sort((a, b) => (a.title ?? "").localeCompare(b.title ?? "")).map(entry => el("option", { value: entry.id, text: entry.title || "Untitled" })));
    const go = el("button", { type: "button", class: "primary" }, "Merge");
    const panel = el("div", { class: "note-sheet", role: "dialog", "aria-label": "Merge into another note" },
      el("header", {}, el("strong", { text: "Merge into another note" })),
      el("p", { class: "muted", text: "This note's text goes at the end of the one you choose, under this note's title. Links to this note will point there, and this note moves to the trash." }),
      choice, el("div", { class: "row" }, el("button", { type: "button", class: "ghost", onclick: () => panel.remove() }, "Cancel"), go));
    go.addEventListener("click", async () => {
      if (!choice.value) return;
      go.disabled = true;
      try {
        await save.flush(true);
        await saving;
        const { changed } = await call("notes.merge", { from: note.id, into: choice.value });
        await bridge.browser("trashNote", { noteId: note.id });
        panel.remove();
        const undo = async () => {
          for (const id of changed) await call("notes.undo", { id, author: "user" }).catch(() => {});
          await bridge.browser("restoreNote", { noteId: note.id });
        };
        bridge.openTab(`about:lima?note=${encodeURIComponent(choice.value)}`);
        status.textContent = "Merged. ";
        status.append(el("button", { type: "button", class: "ghost", onclick: () => undo().then(() => { status.textContent = "Merge undone"; }) }, "Undo"));
      } catch (error) { go.disabled = false; panel.append(el("p", { class: "error", text: errorText(error) })); }
    });
    document.body.append(panel);
    choice.focus();
  }

  async function lockNote() {
    if (!confirm("Lock this note? Its text is encrypted with its own key, and opening it asks for Touch ID or your Mac's password. Its title stays visible. Earlier versions of it are deleted, and it stays out of search and connected apps.")) return;
    try {
      await save.flush(true);
      await saving;
      note = await call("notes.secure", { id: note.id });
      inSpotlight = false;
      dropDraft();
      status.textContent = "Locked. It locks again when you close it or Lima.";
      renderNote(app, note.id);
    } catch (error) { status.textContent = errorText(error); }
  }
  async function relockNote() {
    await save.flush(true);
    await saving;
    await call("notes.relock", { id: note.id }).catch(() => {});
    renderNote(app, note.id);
  }
  async function unlockForGood() {
    if (!confirm("Remove the lock? The text is stored like your other notes again: encrypted on this Mac, searchable, and readable by apps you've connected.")) return;
    try {
      await save.flush(true);
      await saving;
      note = await call("notes.unsecure", { id: note.id });
      renderNote(app, note.id);
    } catch (error) { status.textContent = errorText(error); }
  }

  // Tags: chips under the title; add one with the field (Return or comma).
  const tagsRow = el("div", { class: "note-tags", "aria-label": "Tags" });
  const tagInput = el("input", { type: "text", class: "note-tag-input", placeholder: "Add tag", "aria-label": "Add a tag", autocomplete: "off", spellcheck: "false" });
  const visibleTags = () => (note.tags ?? []).filter(tag => !["daily", "research"].includes(tag));
  // Tags Lima suggests from how you tag notes (on-device learning, when on).
  let suggestedTags = [];
  function paintTags() {
    const have = new Set((note.tags ?? []).map(tag => tag.toLowerCase()));
    tagsRow.replaceChildren(...visibleTags().map(tag => el("span", { class: "note-tag" }, `#${tag}`,
      el("button", { type: "button", class: "note-tag-remove", "aria-label": `Remove tag ${tag}`, onclick: () => setTags((note.tags ?? []).filter(entry => entry !== tag)) }, "×"))), tagInput,
      ...suggestedTags.filter(tag => !have.has(tag.toLowerCase())).map(tag => el("button", { type: "button", class: "ghost note-tag-suggested",
        title: "Suggested from how you tag notes", onclick: () => setTags([...(note.tags ?? []), tag]) }, `+ #${tag}`)));
  }
  call("learning.noteSuggestions", { noteId: note.id }).then(found => {
    suggestedTags = (found?.tags ?? []).map(tag => tag.name).slice(0, 3);
    if (suggestedTags.length) paintTags();
  }).catch(() => {});
  async function setTags(tags) {
    await saving;
    const added = tags.filter(tag => !(note.tags ?? []).includes(tag));
    try {
      note = await call("notes.apply", { id: note.id, edits: [{ setTags: { _0: [...new Set(tags)].slice(0, 30) } }], baseRevision: note.revision, author: "user" });
      // A tag you add teaches on-device learning, when it's on.
      for (const tag of added) call("learning.record", { kind: "noteTagged", noteId: note.id, tag }).catch(() => {});
      paintTags();
      tagInput.focus();
    } catch (error) { status.textContent = errorText(error); }
  }
  tagInput.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if ((event.key === "Enter" || event.key === ",") && tagInput.value.trim()) {
      event.preventDefault();
      const tag = tagInput.value.trim().replace(/^#/, "").replace(/\s+/g, "-").slice(0, 40);
      tagInput.value = "";
      setTags([...(note.tags ?? []), tag]);
    } else if (event.key === "Backspace" && !tagInput.value && visibleTags().length) setTags((note.tags ?? []).filter(entry => entry !== visibleTags().at(-1)));
    else if (event.key === "Enter") { event.preventDefault(); view.focus(); }
  });
  paintTags();

  // A daily note steps to the day before or after.
  function dailyNav() {
    if (!(note.tags ?? []).includes("daily")) return "";
    const step = offset => bridge.browser("notebook", { action: "daily", title: note.title, offset }).catch(error => { status.textContent = errorText(error); });
    return el("nav", { class: "daily-nav", "aria-label": "Daily notes" },
      el("button", { type: "button", class: "ghost", onclick: () => step(-1) }, "← Previous Day"),
      el("button", { type: "button", class: "ghost", onclick: () => step(0) }, "Today"),
      el("button", { type: "button", class: "ghost", onclick: () => step(1) }, "Next Day →"));
  }

  // Edits that weren't saved last time, offered back once.
  const recoveredNotice = el("div", { class: "notice warn", role: "status", hidden: true });
  if (!note.secured) call("notes.draft.get", { id: note.id }).then(saved => {
    if (!saved) return;
    draftKept = true;
    if (saved.markdown === note.markdown) return dropDraft();
    recoveredNotice.hidden = false;
    recoveredNotice.append(saved.revision === note.revision ? "This note has changes that weren't saved. "
      : "This note has changes that weren't saved, and it changed elsewhere since. ",
      el("button", { type: "button", onclick: () => {
        const next = openDocument(PM, saved.markdown);
        view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, next.doc.content));
        recoveredNotice.hidden = true;
        recalc();
      } }, "Keep Them"),
      el("button", { type: "button", class: "ghost", onclick: () => { dropDraft(); recoveredNotice.hidden = true; } }, "Discard"));
  }).catch(() => {});

  setPage(note.title || "Untitled", "note");
  // Drag, ⌥-drag to copy, drop beside for columns, click for the block menu.
  const handleNode = blocks.handle(view);
  app.replaceChildren(el("div", { class: "page-wrap" },
    trashedNotice(note, () => renderNote(app, note.id)) ?? "", archivedNotice, recoveredNotice, scripts.card,
    toolbar, findBar, sizeBar, picker,
    el("div", { class: "note-with-pane" },
      el("article", { class: "page-sheet" }, title, el("div", { class: "page-date", text: dateLine(note.createdAt) }), dailyNav(), el("div", { class: "note-meta" }, organization.node, tagsRow),
        el("div", { class: "pm-host" }, handleNode, view.dom), source, words, backlinksSection?.(note) ?? "", relatedSection(note)),
      pane.node)));
  paintToolbar();
  recalc();
  countWordsSoon();
  afterHooks.push(tr => {
    pane.changed();
    if (focusOn && (tr.docChanged || tr.selectionSet)) requestAnimationFrame(typewriter);
  });
  // ⌘O: another note; this one leads the list next time.
  noteOpened(note.id);
  const stopSwitcher = switcherKey(note.id);
  // Mentions show what their tab, folder or note is like now.
  const stopMentions = refreshMentions(view.dom);

  // Remote edits (an agent, another window) show while you're not editing.
  // A locked note's event carries no text, so it never replaces yours.
  const unsubscribe = onEvent(message => {
    // Many notes changing at once (an app filling the Notebook) reloads titles once.
    if (message.event === "notes.changed" && message.data.id !== note.id) loadTitlesSoon();
    // While you're in it (or it has edits not saved yet), another Mac's
    // edits merge into yours where you are, through the note's history.
    if (message.event === "notes.changed" && message.data.id === note.id && message.data.revision > note.revision &&
        !sourceMode && !message.data.secured && (dirty || view.hasFocus())) {
      mergeLive(message.data.revision);
      return;
    }
    if (message.event === "notes.changed" && message.data.id === note.id && message.data.revision > note.revision &&
        !dirty && !sourceMode && !view.hasFocus() && !message.data.secured) {
      note = message.data;
      if (document.activeElement !== title) title.value = note.title === "Untitled" ? "" : note.title;
      setPage(note.title, "note");
      opened = openDocument(PM, note.markdown);
      view.updateState(stateFor(opened.doc));
      crdtLog.reloaded();
      recalc();
      scripts.reloaded();
    }
  });

  /** Merges the saved note (revision `revision`, from another Mac or
   * window) into what's on screen, after any save under way. At most one
   * waits at a time (it takes the newest); the history is kept just after
   * the note is saved, so it may try again a moment later, outside the
   * save queue, so your own saves never wait behind it. */
  let mergeWanted = 0, mergeQueued = false, mergeTries = 0;
  function mergeLive(revision) {
    mergeWanted = Math.max(mergeWanted, revision);
    if (mergeQueued) return;
    mergeQueued = true;
    saving = saving.then(async () => {
      mergeQueued = false;
      if (mergeWanted <= note.revision || conflicted) { mergeTries = 0; return; }
      if (await crdtLog.merge().catch(() => false)) {
        mergeTries = 0;
        if (document.activeElement !== title && !editedTitle) title.value = note.title === "Untitled" ? "" : note.title;
        setPage(note.title, "note");
        recalc();
        if (dirty) save();
        return;
      }
      // Without a history for this note, your next save merges instead.
      if (!crdtLog.available || ++mergeTries > 20) { mergeTries = 0; return; }
      setTimeout(() => mergeLive(mergeWanted), 100);
    }).catch(() => { mergeQueued = false; });
  }

  title.addEventListener("input", () => { editedTitle = true; markDirty(); });
  title.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); view.focus(); }
  });
  const flush = () => {
    if (!dirty) return;
    // Closing mid-save: keep a draft too, in case the save doesn't land.
    if (document.visibilityState === "hidden" || !view.dom.isConnected) keepDraft(draft());
    save.flush(true);
  };
  view.dom.addEventListener("keydown", event => { if (timing) keyStamp = event.timeStamp; }, true);
  // ⌘K in the page is Link, not the command palette.
  view.dom.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k") {
      event.preventDefault();
      event.stopPropagation();
      insertLink();
    }
  });
  const onKey = event => {
    if (!(event.metaKey || event.ctrlKey) || event.isComposing) return;
    // ⌥⌘F: Find and Replace (event.code: ⌥ changes the character typed).
    if (event.altKey) {
      if (event.code === "KeyF" && !event.shiftKey) { event.preventDefault(); openPill(true); }
      return;
    }
    const key = event.key.toLowerCase();
    if (key === "f" && !event.shiftKey) { event.preventDefault(); openPill(false); }
    else if (key === "g" && !findBar.hidden) { event.preventDefault(); stepFind(event.shiftKey ? -1 : 1); }
    else if (key === "/" && !event.shiftKey) { event.preventDefault(); toggleSource(); }
    else if (key === "s" && !event.shiftKey) { event.preventDefault(); flush(); }
    else if (key === "f" && event.shiftKey) { event.preventDefault(); setFocus(!focusOn); }
    else if (key === "o" && event.ctrlKey && event.metaKey) { event.preventDefault(); pane.toggle(); }
    else if (key === "z" && !event.shiftKey && !event.defaultPrevented && !view.hasFocus() &&
        !event.target.closest?.("input, textarea, select") && organization.undo(true)) event.preventDefault();
  };
  document.addEventListener("keydown", onKey);
  view.dom.addEventListener("blur", flush);
  title.addEventListener("blur", flush);
  source.addEventListener("blur", flush);

  /* For the rest of Lima (Quick Note ⌥⌘N, Save to Notebook ⌥⌘S) and tests:
   * the open note's editor. */
  const handle = {
    noteId: note.id,
    structured: true,
    view,
    markdown: () => draft().markdown,
    focus: () => view.focus(),
    /** Inserts Markdown (as blocks) at the cursor, as one undoable change. */
    insertMarkdown(markdown) {
      const blocks = openDocument(PM, markdown).doc.content;
      view.dispatch(view.state.tr.replaceSelection(new PM.Slice(blocks, 0, 0)).scrollIntoView());
    },
    appendMarkdown(markdown) {
      const blocks = openDocument(PM, markdown).doc.content;
      view.dispatch(view.state.tr.insert(view.state.doc.content.size, blocks));
    },
    find: query => searchFor(query, 0),
    /** For Lima's find pill (LimaFindChild). */
    findProvider: find.provider(view),
    flush: () => { save.flush(true); return saving; },
    /** A fresh save of the document, without keeping untouched blocks as written. */
    canonicalMarkdown: () => serializeNote(view.state.doc),
    /** Measures each keystroke: from the key event to the updated, laid-out
     * document. `stop` returns the milliseconds as JSON. */
    timing: {
      start() { timing = []; },
      stop() { const samples = timing ?? []; timing = null; return JSON.stringify(samples); },
    },
  };
  // How long the note took to open: from the start of the page's load to
  // the laid-out editor (milliseconds on the page's clock).
  void view.dom.offsetHeight;
  handle.openedMs = performance.now();
  // Round 8's pieces, for Lima's own tests (notes_blocks.py).
  handle.scripts = scripts.test;
  handle.blocks = { insertMath, insertDatabase, embedForm, dueForCursor, pane, setFocus, restoreParagraph, words: () => words.textContent,
    anchor: pos => ensureAnchor(PM, view, pos) };
  window.limaNoteEditor = handle;
  // Scripts that may run (yours, or ones you reviewed) start: onOpen, then
  // the controls render() describes. Others wait behind the review card.
  if (!note.secured) scripts.load().then(() => scripts.runAll("open")).catch(() => {});
  window.addEventListener("pagehide", () => {
    flush();
    // A locked note closes when you leave it.
    if (note.secured) saving.then(() => call("notes.relock", { id: note.id })).catch(() => {});
    document.removeEventListener("keydown", onKey);
    document.removeEventListener("mousedown", closeMenus);
    unsubscribe();
    stopSwitcher();
    stopMentions();
    scripts.destroy();
    pane.destroy();
    clearInterval(statusClock);
    if (window.limaNoteEditor === handle) delete window.limaNoteEditor;
    view.destroy();
  }, { once: true });

  // A new, empty note has the cursor ready, including one opened in the
  // background and shown a moment later (Quick Note beside a page).
  const ready = () => { if (!note.markdown.trim() && !title.value && !view.state.doc.textContent && document.activeElement !== title) view.focus(); };
  if (!document.hidden) ready();
  else document.addEventListener("visibilitychange", ready, { once: true });
  addEventListener("focus", () => { if (!document.activeElement || document.activeElement === document.body) ready(); });
  return handle;
}
