/* about:lima?view=document&path=… — Lima's document viewers. One slim bar
 * on top for every kind (the file's name, Open in [its app], Save and
 * Save to Notebook, plus a kind's own control: Edit for Markdown, the
 * language for code, chapters for EPUB), and the document below.
 * LimaDocuments reads and converts the file on this Mac.
 *
 * Markdown, plain text, code and CSV can be edited and saved back to the
 * file (⌘S). Saving checks the file wasn't changed by another app since
 * it was opened, and asks if it was; a save can be undone from its toast;
 * closing the tab with unsaved changes asks in a card of Lima's own. */
import { bridge, el, errorText, icon, markdown, setPage } from "./lib.js";
import { toast } from "./components.js";
import { pageStorage } from "./page-prefs.sys.mjs";
import { formatBytes, sortRows } from "./documents.sys.mjs";
import { detectLanguage, sameVersion, snapshotHistory, toDelimited, withLineEnding } from "./text-editing.sys.mjs";
import { languagePicker, textEditor } from "./text-editor.js";

const KIND_ICONS = { word: "file", sheet: "table", preview: "file", markdown: "paragraph", epub: "notebook", image: "image", code: "code",
  zip: "archive", pdf: "file", unknown: "file" };

const documentRequest = (path, payload) => bridge.browser("document", { path, ...payload });

/** Light reading styles for converted documents, inside their frame. */
const READER_CSS = `
:root { color-scheme: light; }
html { background: #fff; }
body { font: 16px/1.6 -apple-system, system-ui, sans-serif; color: #1f2124; max-width: 46rem; margin: 2.5rem auto; padding: 0 1.75rem 4rem; overflow-wrap: anywhere; }
img, svg, video { max-width: 100%; height: auto; }
table { border-collapse: collapse; } td, th { border: 1px solid #d8dadd; padding: 4px 8px; vertical-align: top; }
pre { white-space: pre-wrap; } a { color: #2459c9; }`;

/* textutil keeps Word's fixed fonts (12 px Times); read them in the system
 * font, a little larger, keeping the document's own relative sizes. */
const WORD_CSS = `${READER_CSS}
body * { font-family: inherit !important; }
body { zoom: 1.2; max-width: 40rem; }`;

/** A converted document in a frame of its own: no scripts, links open in tabs. */
function documentFrame(html, { css = READER_CSS, label }) {
  const page = /<head[^>]*>/i.test(html)
    ? html.replace(/<head([^>]*)>/i, `<head$1><meta charset="utf-8"><base target="_blank"><style>${css}</style>`)
    : `<!doctype html><meta charset="utf-8"><base target="_blank"><style>${css}</style>${html}`;
  const url = URL.createObjectURL(new Blob([page], { type: "text/html" }));
  return el("iframe", { class: "doc-frame", src: url, title: label, sandbox: "allow-same-origin allow-popups allow-popups-to-escape-sandbox" });
}

function binaryBlob(base64, type) {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type }));
}

// MARK: Kinds

function sheetView(model, session = null) {
  const sheets = model.sheets ?? [];
  const editable = !!session;
  const tabs = el("div", { class: "doc-sheet-tabs", role: "tablist", "aria-label": "Sheets", hidden: sheets.length < 2 });
  const holder = el("div", { class: "doc-table-wrap" });
  const history = snapshotHistory();
  let current = 0, sort = null;
  const sheetRows = () => sheets[current]?.rows ?? [];
  /** A change to the table's shape (rows or columns): undoable, and it says so. */
  const reshape = (message, change) => {
    history.push(sheetRows());
    change(sheetRows());
    session?.changed();
    paint();
    toast(message, "ok", "check", { undo: () => undo() });
  };
  const undo = () => {
    const previous = history.undo(sheetRows());
    if (!previous) return false;
    sheets[current].rows = previous;
    session?.changed();
    paint();
    return true;
  };
  const redo = () => {
    const next = history.redo(sheetRows());
    if (!next) return false;
    sheets[current].rows = next;
    session?.changed();
    paint();
    return true;
  };
  const cellMenu = (event, row, column) => {
    event.preventDefault();
    const rows = sheetRows();
    const r = rows.indexOf(row);
    const width = Math.max(1, ...rows.map(entry => entry.length));
    const item = (label, run, disabled = false) => el("button", { type: "button", class: "fmt-menu-item", role: "menuitem", disabled: disabled ? "" : null,
      onclick: () => { menu.remove(); run(); } }, el("span", { text: label }));
    const menu = el("div", { class: "doc-cell-menu", role: "menu", style: { left: `${event.clientX}px`, top: `${event.clientY}px` } },
      item("Insert Row Above", () => reshape("Inserted a row", all => all.splice(r, 0, Array(width).fill(""))), r === 0),
      item("Insert Row Below", () => reshape("Inserted a row", all => all.splice(r + 1, 0, Array(width).fill("")))),
      item("Delete Row", () => reshape("Deleted a row", all => all.splice(r, 1)), rows.length < 2),
      el("i", { class: "fmt-menu-sep", role: "separator" }),
      item("Insert Column Left", () => reshape("Inserted a column", all => all.forEach(entry => entry.splice(column, 0, "")))),
      item("Insert Column Right", () => reshape("Inserted a column", all => all.forEach(entry => entry.splice(column + 1, 0, "")))),
      item("Delete Column", () => reshape("Deleted a column", all => all.forEach(entry => entry.splice(column, 1))), width < 2));
    const dismiss = done => { if (!done || !menu.contains(done.target)) { menu.remove(); removeEventListener("mousedown", dismiss, true); } };
    const key = keyEvent => { if (keyEvent.key === "Escape") { menu.remove(); removeEventListener("keydown", key, true); } };
    addEventListener("mousedown", dismiss, true);
    addEventListener("keydown", key, true);
    document.body.append(menu);
    menu.querySelector("button:not([disabled])")?.focus();
  };
  /** A cell you can type in: plain text, written back into its row. */
  const editableCell = (tag, row, column, props = {}) => {
    const cell = el(tag, { ...props, contenteditable: "plaintext-only", spellcheck: "false", text: row[column] ?? "" });
    cell.addEventListener("input", () => {
      while (row.length < column) row.push("");
      row[column] = cell.textContent.replace(/\r?\n$/, "");
      session?.changed();
    });
    cell.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); cell.blur(); }
    });
    cell.addEventListener("contextmenu", event => cellMenu(event, row, column));
    return cell;
  };
  function paint() {
    const sheet = sheets[current] ?? { rows: [] };
    const rows = sort ? sortRows(sheet.rows, sort.column, sort.ascending) : sheet.rows;
    const width = Math.max(1, ...rows.map(row => row.length));
    if (!rows.length) {
      holder.replaceChildren(el("p", { class: "muted doc-empty", text: "This sheet is empty." }),
        editable ? el("button", { type: "button", class: "ghost", onclick: () => reshape("Added a row", all => all.push([""])) }, "Add a Row") : null);
      return;
    }
    const [head, ...body] = rows;
    const sortButton = (column, active, children) => el("button", { type: "button", class: editable ? "doc-sort doc-sort-small" : "doc-sort",
      title: "Sort by this column (the file keeps its order)", onclick: () => {
        sort = active && sort.ascending ? { column, ascending: false } : active ? null : { column, ascending: true };
        paint();
      } }, ...children);
    const header = el("tr", {}, Array.from({ length: width }, (_, column) => {
      const active = sort?.column === column;
      const mark = el("span", { class: "doc-sort-mark", "aria-hidden": "true", text: active ? (sort.ascending ? " ↑" : " ↓") : "" });
      return el("th", { scope: "col", "aria-sort": active ? (sort.ascending ? "ascending" : "descending") : "none" },
        editable ? el("div", { class: "doc-head" }, editableCell("span", head, column, { class: "doc-head-text", "aria-label": `Column ${column + 1} name` }),
          sortButton(column, active, [mark.textContent ? mark : icon("chevron", "icon doc-sort-icon")]))
          : sortButton(column, active, [head[column] ?? "", mark]));
    }));
    holder.replaceChildren(el("table", { class: `doc-table${editable ? " editing" : ""}` }, el("thead", {}, header),
      el("tbody", {}, body.map(row => el("tr", {}, Array.from({ length: width }, (_, column) => editable
        ? editableCell("td", row, column) : el("td", { text: row[column] ?? "" })))))),
    editable ? el("div", { class: "doc-table-add" },
      el("button", { type: "button", class: "ghost", onclick: () => reshape("Added a row", all => all.push(Array(width).fill(""))) }, icon("plus"), "Row"),
      el("button", { type: "button", class: "ghost", onclick: () => reshape("Added a column", all => all.forEach((entry, index) => {
        while (entry.length < width) entry.push("");
        entry.push(index === 0 ? `Column ${width + 1}` : "");
      })) }, icon("plus"), "Column")) : null);
  }
  sheets.forEach((sheet, index) => tabs.append(el("button", { type: "button", role: "tab", "aria-selected": String(index === 0),
    onclick: event => {
      current = index; sort = null;
      for (const button of tabs.children) button.setAttribute("aria-selected", String(button === event.currentTarget));
      paint();
    } }, sheet.name)));
  paint();
  const node = el("div", { class: "doc-sheet" }, tabs, holder);
  // ⌘Z outside a cell undoes the last row or column change.
  if (editable) node.addEventListener("keydown", event => {
    if (!event.metaKey || event.key.toLowerCase() !== "z" || event.target.isContentEditable) return;
    if (event.shiftKey ? redo() : undo()) event.preventDefault();
  });
  return {
    node,
    text: () => toDelimited(sheets[0]?.rows ?? [], model.style ?? {}),
    reload(next) { sheets.splice(0, sheets.length, ...(next.sheets ?? [])); sort = null; paint(); },
  };
}

/** Code and plain text: the editor, straight away. Read-only when the file
 * can't be saved (not UTF-8, or not yours to change). */
function codeView(model, extras, session) {
  const editor = textEditor({ text: model.text ?? "", language: model.kind === "text" ? "" : detectLanguage(model.name, model.text),
    readOnly: !session, label: model.name, onChange: () => session?.changed() });
  if (model.kind === "code") extras.push(languagePicker(editor));
  extras.push(el("button", { type: "button", class: "ghost", "data-action": "copy", onclick: () => {
    bridge.copy?.(editor.value) ?? navigator.clipboard?.writeText(editor.value);
    toast("Copied");
  } }, icon("copy"), "Copy"));
  return { node: editor.node, text: () => withLineEnding(editor.value, model.eol), reload: next => editor.setValue(next.text ?? ""), focus: () => editor.focus() };
}

/** Markdown: read it rendered; Edit opens the same text in the editor,
 * and Done shows what you wrote. */
function markdownView(model, extras, session) {
  const rendered = el("div", { class: "doc-markdown" }, markdown(model.text ?? "", { values: false }));
  const reading = el("div", { class: "doc-reading" }, rendered);
  const editor = textEditor({ text: model.text ?? "", language: "md", readOnly: !session, label: model.name, onChange: () => session?.changed() });
  editor.node.hidden = true;
  const holder = el("div", { class: "doc-markdown-view" }, reading, editor.node);
  const show = editing => {
    if (editing === reading.hidden) return;
    editor.node.hidden = !editing;
    reading.hidden = editing;
    view.setAttribute("aria-pressed", String(!editing));
    edit.setAttribute("aria-pressed", String(editing));
    if (editing) editor.focus();
    else rendered.replaceChildren(markdown(editor.value, { values: false }));
  };
  const view = el("button", { type: "button", "data-action": "view", "aria-pressed": "true", text: "View", onclick: () => show(false) });
  const edit = el("button", { type: "button", "data-action": "edit", "aria-pressed": "false", text: session ? "Edit" : "Source", onclick: () => show(true) });
  extras.push(el("div", { class: "segmented", role: "group", "aria-label": "Show this file as" }, view, edit));
  return { node: holder, text: () => withLineEnding(editor.value, model.eol),
    reload(next) { editor.setValue(next.text ?? ""); if (!reading.hidden) rendered.replaceChildren(markdown(editor.value, { values: false })); },
    focus: () => editor.focus() };
}

function epubView(model, extras) {
  const chapters = model.chapters ?? [];
  const key = `lima.epub:${model.path}`;
  let index = 0;
  try { index = Math.min(chapters.length - 1, Math.max(0, Number(pageStorage.getItem(key)) || 0)); } catch {}
  const select = el("select", { class: "doc-chapters", "aria-label": "Chapter" },
    chapters.map((chapter, i) => el("option", { value: String(i), text: chapter.title })));
  const progress = el("span", { class: "muted doc-progress", role: "status" });
  const holder = el("div", { class: "doc-epub" });
  const previous = el("button", { type: "button", class: "ghost", onclick: () => show(index - 1) }, icon("previous"), "Previous");
  const next = el("button", { type: "button", class: "ghost", onclick: () => show(index + 1) }, "Next", icon("next"));
  async function show(target) {
    if (target < 0 || target >= chapters.length) return;
    index = target;
    select.value = String(index);
    previous.disabled = index === 0;
    next.disabled = index === chapters.length - 1;
    try { pageStorage.setItem(key, String(index)); } catch {}
    const paintProgress = (fraction = 0) => {
      const whole = chapters.length ? Math.round(((index + fraction) / chapters.length) * 100) : 0;
      progress.textContent = `Chapter ${index + 1} of ${chapters.length} · ${whole}%`;
    };
    paintProgress();
    try {
      const chapter = await documentRequest(model.path, { action: "chapter", href: chapters[index].href });
      const frame = documentFrame(chapter.html, { label: chapters[index].title,
        css: `${READER_CSS} body { font-family: "New York", Charter, Georgia, serif; font-size: 18px; line-height: 1.65; }` });
      frame.addEventListener("load", () => {
        const win = frame.contentWindow;
        win?.addEventListener("scroll", () => {
          const doc = win.document.documentElement;
          const max = Math.max(1, doc.scrollHeight - win.innerHeight);
          paintProgress(Math.min(1, win.scrollY / max));
        }, { passive: true });
      });
      holder.replaceChildren(frame);
    } catch (error) { holder.replaceChildren(el("p", { class: "error", text: errorText(error) })); }
  }
  select.addEventListener("change", () => show(Number(select.value)));
  extras.push(select);
  if (chapters.length) show(index);
  else holder.append(el("p", { class: "muted doc-empty", text: "This book has no chapters Lima can show." }));
  return el("div", { class: "doc-book" }, holder, el("div", { class: "row doc-book-nav" }, previous, progress, next));
}

function zipView(model, status) {
  const entries = model.entries ?? [];
  if (!entries.length) return el("p", { class: "muted doc-empty", text: "This archive is empty." });
  const act = async (entry, action) => {
    try {
      const result = await documentRequest(model.path, { action, entry: entry.name });
      if (result?.saved) status.textContent = `Saved ${result.saved}.`;
    } catch (error) { status.textContent = errorText(error); }
  };
  return el("ul", { class: "list doc-zip", "aria-label": `Files in ${model.name}` }, entries.map(entry => el("li", { class: "row", "data-entry": entry.name },
    icon("file"), el("span", { class: "grow" }, entry.folder ? el("span", { class: "muted", text: `${entry.folder}/` }) : null, entry.file),
    el("span", { class: "muted", text: formatBytes(entry.size) }),
    // Only files Lima shows itself open from here; anything else (an app, a
    // script, a .terminal file) is saved or shown in Finder, where macOS
    // checks it before it runs.
    entry.viewable ? el("button", { type: "button", class: "ghost", onclick: () => act(entry, "entryOpen") }, "Open")
      : el("button", { type: "button", class: "ghost", onclick: () => act(entry, "entryReveal") }, "Show in Finder"),
    el("button", { type: "button", class: "ghost", onclick: () => act(entry, "entrySave") }, "Save…"))));
}

function cannotShow(model, open, text) {
  return el("div", { class: "doc-cannot" },
    icon("file"),
    el("h1", { text }),
    el("p", { class: "muted", text: `${model.name}${model.sizeText ? ` · ${model.sizeText}` : ""}` }),
    el("button", { type: "button", class: "primary", onclick: open }, model.app ? `Open in ${model.app}` : "Open in Its App"));
}

/** The document's view: a node, or for a file you can edit, { node, text, reload, focus }. */
function body(model, extras, status, open, session) {
  if (model.tooLarge) return cannotShow(model, open, "This file is too large to show here");
  switch (model.kind) {
    case "word": return documentFrame(model.html, { label: model.name, css: WORD_CSS });
    case "preview":
      if (model.format === "html") return documentFrame(model.html, { label: model.name, css: "html { background: #fff; color-scheme: light; } body { margin: 0 auto; max-width: 1100px; }" });
      if (model.format === "pdf") return el("iframe", { class: "doc-frame doc-pdf", src: binaryBlob(model.data, "application/pdf"), title: model.name });
      if (model.format === "image") {
        return el("div", { class: "doc-picture" }, el("img", { src: model.data, alt: model.name }),
          model.firstPageOnly ? el("p", { class: "muted", text: `macOS shows only the first page here. Open in ${model.app ?? "its app"} to see the rest.` }) : null);
      }
      return cannotShow(model, open, "macOS can't preview this file");
    case "pdf": return el("iframe", { class: "doc-frame doc-pdf", src: binaryBlob(model.data, "application/pdf"), title: model.name });
    case "image": return el("div", { class: "doc-picture" }, el("img", { src: model.data, alt: model.name }));
    case "sheet": return model.style ? sheetView(model, session) : sheetView(model).node;
    case "markdown": return markdownView(model, extras, session);
    case "code":
    case "text": return codeView(model, extras, session);
    case "epub": return epubView(model, extras);
    case "zip": return zipView(model, status);
    default: return cannotShow(model, open, "Lima can't show this kind of file");
  }
}

/** A card of Lima's own with a question and its choices; resolves with
 * the chosen value (Escape is the last choice, Cancel). */
function askCard(heading, detail, choices) {
  return new Promise(resolve => {
    const dialog = el("dialog", { class: "doc-ask", "aria-labelledby": "doc-ask-title" });
    const done = value => { dialog.close(); dialog.remove(); resolve(value); };
    dialog.append(el("h2", { id: "doc-ask-title", text: heading }), el("p", { class: "muted", text: detail }),
      el("div", { class: "doc-ask-actions" }, choices.map(choice => el("button", { type: "button", class: choice.primary ? "primary" : "ghost",
        "data-choice": choice.value, onclick: () => done(choice.value) }, choice.label))));
    dialog.addEventListener("cancel", event => { event.preventDefault(); done(choices.at(-1).value); });
    document.body.append(dialog);
    dialog.showModal();
    dialog.querySelector(".primary")?.focus();
  });
}

/**
 * Editing a file: whether it has unsaved changes, saving it over the file
 * (⌘S) only if no other app changed it meanwhile, Undo for a save, and
 * the questions before closing or when the file changed on disk.
 */
function editingSession(path, model, { status, title, saveButton }) {
  let view = null;
  let version = model.version;
  let saved = null;
  let dirty = false;
  const edited = el("span", { class: "doc-edited muted", hidden: true, text: " · Edited" });
  title.append(edited);
  const hold = event => event.preventDefault();
  const setDirty = next => {
    if (next === dirty) return;
    dirty = next;
    edited.hidden = !dirty;
    saveButton.disabled = !dirty;
    if (dirty) addEventListener("beforeunload", hold); else removeEventListener("beforeunload", hold);
    documentRequest(path, { action: "dirty", dirty }).catch(() => {});
  };
  const session = {
    attach(next) { view = next; saved = view.text(); },
    get dirty() { return dirty; },
    changed() { setDirty(view?.text() !== saved); },
    /** Saves; true when the file now holds what you see. */
    async save({ force = false } = {}) {
      if (!view) return false;
      const text = view.text();
      let result;
      try { result = await documentRequest(path, { action: "write", text, base: version, force }); }
      catch (error) { toast(errorText(error), "bad"); return false; }
      if (result?.changed) {
        const choice = await askCard(`${model.name} changed on disk`, "Another app changed this file since you opened it. Keep your version, or open theirs and lose your changes?",
          [{ label: "Save Mine", value: "mine", primary: true }, { label: "Open Theirs", value: "theirs" }, { label: "Cancel", value: "cancel" }]);
        if (choice === "mine") return session.save({ force: true });
        if (choice === "theirs") await session.reload();
        return false;
      }
      const before = saved;
      const beforeVersion = result.version;
      version = result.version;
      saved = text;
      session.changed();
      // Saving over another app's change can't be undone: Lima never read their version.
      if (force) { toast(`Saved ${model.name}`); return true; }
      toast(`Saved ${model.name}`, "ok", "check", { undo: async () => {
        // Puts the file back as it was; what you see stays, now unsaved.
        try {
          const back = await documentRequest(path, { action: "write", text: before, base: beforeVersion });
          if (back?.changed) { toast(`${model.name} changed again on disk, so Lima left it.`, "bad"); return; }
          version = back.version;
          saved = before;
          session.changed();
          status.textContent = `${model.name} is back as it was.`;
        } catch (error) { toast(errorText(error), "bad"); }
      } });
      return true;
    },
    /** Reads the file again (another app changed it). */
    async reload() {
      const next = await documentRequest(path, { action: "render" });
      version = next.version;
      model.eol = next.eol;
      model.style = next.style;
      view.reload(next);
      saved = view.text();
      session.changed();
    },
    /** Back in this tab: a file changed elsewhere reloads, unless you have changes of your own. */
    async check() {
      let now;
      try { now = await documentRequest(path, { action: "version" }); } catch { return; }
      if (sameVersion(now, version)) return;
      if (!dirty) { await session.reload(); status.textContent = `${model.name} changed on disk, so Lima reloaded it.`; }
      else status.textContent = `${model.name} changed on disk. Saving will ask which version to keep.`;
    },
    async close() {
      const choice = await askCard(`Save changes to ${model.name}?`, "Your changes will be lost if you don't save them.",
        [{ label: "Save", value: "save", primary: true }, { label: "Don't Save", value: "discard" }, { label: "Cancel", value: "cancel" }]);
      if (choice === "cancel") return;
      if (choice === "save" && !await session.save()) return;
      removeEventListener("beforeunload", hold);
      await documentRequest(path, { action: "close" }).catch(() => {});
    },
  };
  return session;
}

export async function renderDocument(app, path) {
  const name = String(path ?? "").split("/").pop() || "Document";
  setPage(name, "file");
  const status = el("p", { class: "muted doc-status", role: "status" });
  const title = el("span", { class: "doc-name" }, el("strong", { text: name }));
  const actions = el("div", { class: "doc-actions" });
  const bar = el("header", { class: "doc-bar", "aria-label": "Document" }, el("span", { class: "doc-icon" }, icon("file")), title, actions);
  const main = el("div", { class: "doc-body", "aria-busy": "true" }, el("p", { class: "muted doc-loading", text: `Opening ${name}…` }));
  app.replaceChildren(el("div", { class: "doc-viewer" }, bar, main, status));
  document.documentElement.classList.add("doc-page");
  const act = async (payload, done) => {
    try { const result = await documentRequest(path, payload); const text = done?.(result); if (text) status.textContent = text; }
    catch (error) { status.textContent = errorText(error); }
  };
  const open = () => act({ action: "openDefault" });
  let model;
  try {
    model = await documentRequest(path, { action: "render" });
  } catch (error) {
    main.removeAttribute("aria-busy");
    main.replaceChildren(el("div", { class: "doc-cannot" }, icon("warning"), el("h1", { text: "Lima couldn't open this file" }),
      el("p", { class: "muted", text: errorText(error) })));
    return;
  }
  setPage(model.name, KIND_ICONS[model.kind] ?? "file");
  document.documentElement.dataset.kind = model.kind;
  bar.querySelector(".doc-icon").replaceChildren(icon(KIND_ICONS[model.kind] ?? "file"));
  if (model.sizeText) title.append(el("span", { class: "muted", text: ` · ${model.sizeText}` }));
  const extras = [];
  const saveButton = el("button", { type: "button", class: "ghost", "data-action": "write", title: "Save your changes to the file (⌘S)", disabled: "" }, "Save");
  const session = model.editable && !model.tooLarge ? editingSession(path, model, { status, title, saveButton }) : null;
  const view = body(model, extras, status, open, session);
  const content = view instanceof Node ? view : view.node;
  if (session && !(view instanceof Node)) {
    session.attach(view);
    saveButton.addEventListener("click", () => session.save());
    document.addEventListener("keydown", event => {
      if (event.metaKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "s") { event.preventDefault(); session.save(); }
    });
    onDocumentEvent(event => { if (event?.event === "document.closeRequested") session.close(); });
    addEventListener("focus", () => session.check());
    document.addEventListener("visibilitychange", () => { if (!document.hidden) session.check(); });
  } else if (model.editable === false && ["markdown", "code", "text"].includes(model.kind) || model.kind === "sheet" && model.style && !model.editable) {
    title.append(el("span", { class: "muted", text: " · Read-only" }));
  }
  actions.replaceChildren(...extras, session ? saveButton : null,
    el("button", { type: "button", class: "ghost", "data-action": "open", title: "Open the file in the app macOS uses for it", onclick: open },
      model.app ? `Open in ${model.app}` : "Open in Its App"),
    el("button", { type: "button", class: "ghost", "data-action": "save", title: "Save a copy somewhere else",
      onclick: () => act(session ? { action: "saveAs", text: view.text() } : { action: "save" }, result => result?.saved ? `Saved ${result.saved}.` : "") }, "Save…"),
    el("button", { type: "button", class: "ghost", "data-action": "notebook", onclick: () => act({ action: "saveToNotebook" }, result => result ? "Saved to your Notebook." : "") },
      icon("notebook"), "Save to Notebook"));
  main.removeAttribute("aria-busy");
  main.replaceChildren(content);
  if (session) view.focus?.();
}

/** Events the browser sends this page (a close asking about unsaved changes). */
function onDocumentEvent(listener) { bridge?.on?.(listener); }

const escapeHTML = text => String(text ?? "").replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);

/** about:lima?view=offline&url=… — the readable copy Read Later kept, for
 * reading without a connection, under the same bar as documents. */
export async function renderOffline(app, url) {
  setPage("Saved copy", "paragraph");
  document.documentElement.classList.add("doc-page");
  document.documentElement.dataset.kind = "offline";
  const status = el("p", { class: "muted doc-status", role: "status" });
  const title = el("span", { class: "doc-name" }, el("strong", { text: url }));
  const main = el("div", { class: "doc-body", "aria-busy": "true" }, el("p", { class: "muted doc-loading", text: "Opening the saved copy…" }));
  const actions = el("div", { class: "doc-actions" },
    el("button", { type: "button", class: "ghost", "data-action": "original", onclick: () => bridge.openTab(url) }, icon("external"), "Open Original"),
    el("button", { type: "button", class: "ghost", "data-action": "notebook", onclick: () => bridge.browser("offline", { url, action: "notebook" })
      .then(result => { if (result) status.textContent = "Saved to your Notebook."; }).catch(error => { status.textContent = errorText(error); }) },
    icon("notebook"), "Save to Notebook"));
  app.replaceChildren(el("div", { class: "doc-viewer" },
    el("header", { class: "doc-bar", "aria-label": "Saved copy" }, el("span", { class: "doc-icon" }, icon("paragraph")), title, actions), main, status));
  let copy;
  try { copy = await bridge.browser("offline", { url }); }
  catch (error) {
    main.removeAttribute("aria-busy");
    main.replaceChildren(el("div", { class: "doc-cannot" }, icon("warning"), el("h1", { text: "No saved copy" }), el("p", { class: "muted", text: errorText(error) })));
    return;
  }
  setPage(copy.title || url, "paragraph");
  let host = url;
  try { host = new URL(url).host.replace(/^www\./, ""); } catch {}
  title.replaceChildren(el("strong", { text: copy.title || url }),
    el("span", { class: "muted", text: ` · ${copy.siteName || host} · saved ${new Date(copy.savedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` }));
  const heading = `<h1>${escapeHTML(copy.title)}</h1>${copy.byline ? `<p class="byline">${escapeHTML(copy.byline)}</p>` : ""}`;
  main.removeAttribute("aria-busy");
  main.replaceChildren(documentFrame(`${heading}${copy.html}`, { label: copy.title || url,
    css: `${READER_CSS} body { font-family: "New York", Charter, Georgia, serif; font-size: 19px; line-height: 1.65; }
h1 { font-family: -apple-system, system-ui, sans-serif; line-height: 1.2; } .byline { color: #6b6f76; }` }));
}
