/* about:lima?view=document&path=… — Lima's document viewers. One slim bar
 * on top for every kind (the file's name, Open in [its app], Save and
 * Save to Notebook, plus a kind's own control: Source for Markdown, Copy
 * for code, chapters for EPUB), and the document below. LimaDocuments
 * reads and converts the file on this Mac. */
import { bridge, el, errorText, icon, markdown, setPage } from "./lib.js";
import { codeTokens } from "./note-extras.js";
import { pageStorage } from "./page-prefs.sys.mjs";
import { codeLanguage, formatBytes, sortRows } from "./documents.sys.mjs";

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

function sheetView(model) {
  const sheets = model.sheets ?? [];
  const tabs = el("div", { class: "doc-sheet-tabs", role: "tablist", "aria-label": "Sheets", hidden: sheets.length < 2 });
  const holder = el("div", { class: "doc-table-wrap" });
  let current = 0, sort = null;
  function paint() {
    const sheet = sheets[current] ?? { rows: [] };
    const rows = sort ? sortRows(sheet.rows, sort.column, sort.ascending) : sheet.rows;
    const width = Math.max(1, ...rows.map(row => row.length));
    if (!rows.length) { holder.replaceChildren(el("p", { class: "muted doc-empty", text: "This sheet is empty." })); return; }
    const [head, ...body] = rows;
    const header = el("tr", {}, Array.from({ length: width }, (_, column) => {
      const active = sort?.column === column;
      return el("th", { scope: "col", "aria-sort": active ? (sort.ascending ? "ascending" : "descending") : "none" },
        el("button", { type: "button", class: "doc-sort", title: "Sort by this column", onclick: () => {
          sort = active && sort.ascending ? { column, ascending: false } : active ? null : { column, ascending: true };
          paint();
        } }, head[column] ?? "", el("span", { class: "doc-sort-mark", "aria-hidden": "true", text: active ? (sort.ascending ? " ↑" : " ↓") : "" })));
    }));
    holder.replaceChildren(el("table", { class: "doc-table" }, el("thead", {}, header),
      el("tbody", {}, body.map(row => el("tr", {}, Array.from({ length: width }, (_, column) => el("td", { text: row[column] ?? "" })))))));
  }
  sheets.forEach((sheet, index) => tabs.append(el("button", { type: "button", role: "tab", "aria-selected": String(index === 0),
    onclick: event => {
      current = index; sort = null;
      for (const button of tabs.children) button.setAttribute("aria-selected", String(button === event.currentTarget));
      paint();
    } }, sheet.name)));
  paint();
  return el("div", { class: "doc-sheet" }, tabs, holder);
}

function codeView(model) {
  const text = model.text ?? "";
  const code = el("code");
  const tokens = codeTokens(text, codeLanguage(model.name));
  let at = 0;
  for (const token of tokens) {
    if (token.from > at) code.append(text.slice(at, token.from));
    code.append(el("span", { class: `tok-${token.kind}`, text: text.slice(token.from, token.to) }));
    at = token.to;
  }
  code.append(text.slice(at));
  const lines = text.split("\n").length;
  const gutter = el("pre", { class: "doc-gutter", "aria-hidden": "true", text: Array.from({ length: lines }, (_, i) => i + 1).join("\n") });
  return el("div", { class: "doc-code" }, gutter, el("pre", { class: "doc-code-text" }, code));
}

function markdownView(model, extras) {
  const rendered = el("div", { class: "doc-markdown" }, markdown(model.text ?? "", { values: false }));
  const source = el("pre", { class: "doc-source", hidden: true, text: model.text ?? "" });
  const toggle = el("button", { type: "button", class: "ghost", "aria-pressed": "false", onclick: () => {
    const showing = source.hidden;
    source.hidden = !showing; rendered.hidden = showing;
    toggle.setAttribute("aria-pressed", String(showing));
  } }, "Source");
  extras.push(toggle);
  return el("div", { class: "doc-reading" }, rendered, source);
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

function body(model, extras, status, open) {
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
    case "sheet": return sheetView(model);
    case "markdown": return markdownView(model, extras);
    case "code": {
      extras.push(el("button", { type: "button", class: "ghost", onclick: () => {
        bridge.copy?.(model.text ?? "") ?? navigator.clipboard?.writeText(model.text ?? "");
        status.textContent = "Copied.";
      } }, icon("copy"), "Copy"));
      return codeView(model);
    }
    case "epub": return epubView(model, extras);
    case "zip": return zipView(model, status);
    default: return cannotShow(model, open, "Lima can't show this kind of file");
  }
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
  const content = body(model, extras, status, open);
  actions.replaceChildren(...extras,
    el("button", { type: "button", class: "ghost", "data-action": "open", title: "Open the file in the app macOS uses for it", onclick: open },
      model.app ? `Open in ${model.app}` : "Open in Its App"),
    el("button", { type: "button", class: "ghost", "data-action": "save", onclick: () => act({ action: "save" }, result => result?.saved ? `Saved ${result.saved}.` : "") }, "Save…"),
    el("button", { type: "button", class: "ghost", "data-action": "notebook", onclick: () => act({ action: "saveToNotebook" }, result => result ? "Saved to your Notebook." : "") },
      icon("notebook"), "Save to Notebook"));
  main.removeAttribute("aria-busy");
  main.replaceChildren(content);
}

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
