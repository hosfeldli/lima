/* Document viewers. Anything Lima can show opens in a tab with one slim bar
 * on top (the file's name, Open in [its app], Save, Save to Notebook):
 * Word, RTF and OpenDocument text through macOS's textutil; Excel and CSV
 * as a sortable table; PowerPoint, Keynote, Pages and Numbers through
 * macOS Quick Look; Markdown, EPUB, code, ZIP; pictures Gecko can't decode
 * through ImageIO (sips); and PDFs in Firefox's own viewer under the bar.
 * Everything is read and converted on this Mac; nothing is uploaded.
 *
 * Files reach the viewer however they're opened: Finder's Open With (the
 * types are registered in Info.plist by the repack), dragging a file onto
 * Lima, File → Open, the address field, and Downloads. Every one of those
 * loads a file: address into a tab's <browser>, so that is where Lima looks
 * (`install`); a file Gecko shows itself (web pages, text, pictures, media)
 * is left alone. */

import { documentKind, epubPackagePath, chapterTitle, parsePackage, parseSharedStrings, parseSheet, parseWorkbook, parseDelimited,
  safeEntryName, tableMarkdown, viewerURL, zipListing, zipResolve, extensionOf, formatBytes } from "resource://lima/ui/documents.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Subprocess: "resource://gre/modules/Subprocess.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const MAX_TEXT = 8_000_000;
const MAX_BYTES = 150_000_000;

/** The file behind a file: address, or null. */
function fileFor(uri) {
  try {
    const parsed = typeof uri === "string" ? Services.io.newURI(uri) : uri;
    if (!parsed?.schemeIs("file")) return null;
    const file = parsed.QueryInterface(Ci.nsIFileURL).file;
    return file.exists() && file.isFile() ? file : null;
  } catch { return null; }
}

/** The viewer page for a file: address Lima shows itself, or null. */
export function viewerFor(uri) {
  const file = fileFor(uri);
  if (!file) return null;
  const kind = documentKind(file.leafName);
  return kind ? viewerURL(file.path) : null;
}

/** Override: a file: address that Gecko would download or show as raw
 * text (a .docx, .md, .zip…) opens in Lima's viewer instead. Gecko's own
 * kinds (web pages, text, pictures, media) load as before. */
export function install(win) {
  const proto = win.customElements.get("browser")?.prototype;
  if (!proto || proto.limaDocuments) return;
  proto.limaDocuments = true;
  const system = () => Services.scriptSecurityManager.getSystemPrincipal();
  const loadURI = proto.loadURI;
  proto.loadURI = function (uri, params = {}) {
    const target = viewerFor(uri);
    if (target) return loadURI.call(this, Services.io.newURI(target), { ...params, triggeringPrincipal: system() });
    return loadURI.call(this, uri, params);
  };
  // New tabs load through tabbrowser's own private path, so addTab is
  // where a file opened into a new tab (Finder, a drop, ⌘-click) is seen.
  const gBrowser = win.gBrowser;
  if (gBrowser?.addTab && !gBrowser.limaDocuments) {
    gBrowser.limaDocuments = true;
    const addTab = gBrowser.addTab;
    gBrowser.addTab = function (uriString, params = {}) {
      const target = typeof uriString === "string" && /^file:/i.test(uriString) ? viewerFor(uriString) : null;
      if (target) return addTab.call(this, target, { ...params, triggeringPrincipal: system() });
      return addTab.call(this, uriString, params);
    };
  }
  const fixup = proto.fixupAndLoadURIString;
  if (fixup) {
    proto.fixupAndLoadURIString = function (uriString, params = {}) {
      const text = String(uriString ?? "");
      const target = /^file:/i.test(text) ? viewerFor(text) : text.startsWith("/") ? viewerFor(Services.io.newFileURI(localFile(text)).spec) : null;
      if (target) return loadURI.call(this, Services.io.newURI(target), { ...params, triggeringPrincipal: system() });
      return fixup.call(this, uriString, params);
    };
  }
}

function localFile(path) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(path);
  return file;
}

/** Opens `path` in Lima's viewer, in a new tab of `win`. */
export function openInViewer(win, path) {
  const { LimaTabs } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
  LimaTabs.openOrFocus(win, viewerURL(path));
}

// MARK: Reading files

async function tempDir() {
  const dir = PathUtils.join(PathUtils.tempDir, "lima-documents", Services.uuid.generateUUID().toString().slice(1, 9));
  await IOUtils.makeDirectory(dir, { permissions: 0o700 });
  return dir;
}

/** Runs one of macOS's own tools, stopping it if it takes too long. */
async function run(command, args, timeout = 20_000) {
  const proc = await lazy.Subprocess.call({ command, arguments: args, stderr: "stdout" });
  let output = "";
  const reading = (async () => {
    for (let chunk; (chunk = await proc.stdout.readString());) { output += chunk; if (output.length > 100_000) output = output.slice(-50_000); }
  })().catch(() => {});
  let timer;
  const late = new Promise(resolve => { timer = lazy.setTimeout(() => resolve(null), timeout); });
  const result = await Promise.race([proc.wait(), late]);
  lazy.clearTimeout(timer);
  if (!result) {
    await proc.kill().catch(() => {});
    return { exitCode: -1, output: "timed out" };
  }
  await reading;
  return { exitCode: result.exitCode, output };
}

function zip(path) {
  const reader = Cc["@mozilla.org/libjar/zip-reader;1"].createInstance(Ci.nsIZipReader);
  reader.open(localFile(path));
  return reader;
}

function entryBytes(reader, name) {
  const stream = reader.getInputStream(name);
  const binary = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
  binary.setInputStream(stream);
  const chunks = [];
  let total = 0;
  for (let available; (available = stream.available()) > 0;) {
    const bytes = binary.readByteArray(available);
    total += bytes.length;
    if (total > MAX_BYTES) throw new Error("That part of the file is too large to show.");
    chunks.push(new Uint8Array(bytes));
  }
  stream.close();
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

const entryText = (reader, name) => new TextDecoder().decode(entryBytes(reader, name));
const hasEntry = (reader, name) => { try { return reader.hasEntry(name); } catch { return false; } };

function base64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", svg: "image/svg+xml", webp: "image/webp",
  tif: "image/tiff", tiff: "image/tiff", bmp: "image/bmp", css: "text/css", pdf: "application/pdf", heic: "image/heic" };
const dataURI = (name, bytes) => `data:${MIME[extensionOf(name)] ?? "application/octet-stream"};base64,${base64(bytes)}`;

/** Replaces src="file" and url(file) references to files beside an HTML
 * file with data: URIs, so the page shows on its own. */
async function inlineResources(html, dir) {
  const names = new Set();
  for (const [, name] of html.matchAll(/(?:src|href)="([^":?#]+\.(?:png|jpe?g|gif|svg|webp|tiff?|bmp|css))"/gi)) names.add(name);
  for (const [, name] of html.matchAll(/url\(["']?([^"'):?#]+\.(?:png|jpe?g|gif|svg|webp))["']?\)/gi)) names.add(name);
  let out = html;
  for (const name of names) {
    const path = PathUtils.join(dir, ...decodeURIComponent(name).split("/").filter(part => part && part !== ".."));
    if (!path.startsWith(dir) || !await IOUtils.exists(path)) continue;
    const uri = dataURI(name, await IOUtils.read(path));
    out = out.split(`"${name}"`).join(`"${uri}"`).split(`(${name})`).join(`(${uri})`);
  }
  return out;
}

/** The app macOS opens the file with, by name ("Pages"), or null. */
function defaultApp(file) {
  try {
    const mime = Cc["@mozilla.org/mime;1"].getService(Ci.nsIMIMEService);
    const info = mime.getFromTypeAndExtension("", extensionOf(file.leafName));
    const name = info?.defaultDescription || null;
    return name && !/^Lima\b/i.test(name) ? name : null;
  } catch { return null; }
}

async function renderWord(path) {
  const dir = await tempDir();
  try {
    const out = PathUtils.join(dir, "document.html");
    const { exitCode, output } = await run("/usr/bin/textutil", ["-convert", "html", "-output", out, path]);
    if (exitCode !== 0 || !await IOUtils.exists(out)) throw new Error(`macOS couldn't convert this document (${output.trim().slice(0, 200) || exitCode}).`);
    let html = await IOUtils.readUTF8(out);
    if (html.length > MAX_TEXT) throw new Error("This document is too large to show.");
    html = await inlineResources(html.replace(/<script\b[\s\S]*?<\/script>/gi, ""), dir);
    return { html };
  } finally { IOUtils.remove(dir, { recursive: true }).catch(() => {}); }
}

/** PowerPoint, Keynote, Pages, Numbers and older Office files: macOS
 * Quick Look's own preview (HTML, or a PDF), else its picture of page one. */
async function renderPreview(path) {
  const dir = await tempDir();
  try {
    await run("/usr/bin/qlmanage", ["-p", "-o", dir, path], 15_000);
    const children = await IOUtils.getChildren(dir);
    const bundle = children.find(child => child.endsWith(".qlpreview"));
    if (bundle) {
      const html = PathUtils.join(bundle, "Preview.html");
      const pdf = PathUtils.join(bundle, "Preview.pdf");
      if (await IOUtils.exists(html)) {
        const text = await IOUtils.readUTF8(html);
        if (text.length < MAX_TEXT * 4) return { format: "html", html: await inlineResources(text.replace(/<script\b[\s\S]*?<\/script>/gi, ""), bundle) };
      }
      if (await IOUtils.exists(pdf)) return { format: "pdf", data: base64(await IOUtils.read(pdf)) };
      for (const name of (await IOUtils.getChildren(bundle)).filter(child => /\.(png|jpe?g|tiff?)$/i.test(child)).sort()) {
        return { format: "image", data: dataURI(name, await IOUtils.read(name)) };
      }
    }
    // iWork files carry a picture of their first page or slide.
    try {
      const reader = zip(path);
      try {
        for (const name of ["preview.jpg", "QuickLook/Thumbnail.jpg", "QuickLook/Preview.jpg"]) {
          if (hasEntry(reader, name)) return { format: "image", data: dataURI(name, entryBytes(reader, name)), firstPageOnly: true };
        }
      } finally { reader.close(); }
    } catch {}
    await run("/usr/bin/qlmanage", ["-t", "-s", "1600", "-o", dir, path], 15_000);
    const thumb = (await IOUtils.getChildren(dir)).find(child => child.endsWith(".png"));
    if (thumb) return { format: "image", data: dataURI(thumb, await IOUtils.read(thumb)), firstPageOnly: true };
    return { format: "none" };
  } finally { IOUtils.remove(dir, { recursive: true }).catch(() => {}); }
}

async function renderImage(path) {
  const dir = await tempDir();
  try {
    const out = PathUtils.join(dir, "image.png");
    // Very large pictures are scaled down to 4096 px on their long side;
    // smaller ones keep their size (sips -Z would scale them up).
    const size = await run("/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", path]);
    const longest = Math.max(0, ...[...size.output.matchAll(/pixel(?:Width|Height):\s*(\d+)/g)].map(match => Number(match[1])));
    const { exitCode } = await run("/usr/bin/sips", ["-s", "format", "png", ...(longest > 4096 ? ["-Z", "4096"] : []), path, "--out", out]);
    if (exitCode !== 0 || !await IOUtils.exists(out)) throw new Error("macOS couldn't read this picture.");
    return { data: dataURI("image.png", await IOUtils.read(out)) };
  } finally { IOUtils.remove(dir, { recursive: true }).catch(() => {}); }
}

function renderSheet(path, name) {
  const ext = extensionOf(name);
  if (ext === "csv" || ext === "tsv") return null;
  const reader = zip(path);
  try {
    const shared = hasEntry(reader, "xl/sharedStrings.xml") ? parseSharedStrings(entryText(reader, "xl/sharedStrings.xml")) : [];
    const sheets = parseWorkbook(entryText(reader, "xl/workbook.xml"), entryText(reader, "xl/_rels/workbook.xml.rels"));
    return { sheets: sheets.filter(sheet => hasEntry(reader, sheet.target)).slice(0, 50)
      .map(sheet => ({ name: sheet.name, rows: parseSheet(entryText(reader, sheet.target), shared) })) };
  } finally { reader.close(); }
}

function renderEpub(path) {
  const reader = zip(path);
  try {
    const opf = epubPackagePath(entryText(reader, "META-INF/container.xml"));
    if (!opf || !hasEntry(reader, opf)) throw new Error("This EPUB has no table of contents Lima can read.");
    const book = parsePackage(entryText(reader, opf), opf);
    const chapters = book.chapters.filter(href => hasEntry(reader, href)).map((href, index) => {
      let title = `Chapter ${index + 1}`;
      try { title = chapterTitle(entryText(reader, href).slice(0, 20000), title); } catch {}
      return { href, title };
    });
    return { title: book.title, author: book.author, chapters };
  } finally { reader.close(); }
}

/** Everything the viewer needs to show `path`. */
export async function render(path) {
  const file = localFile(path);
  if (!file.exists() || !file.isFile()) throw new Error("This file isn't there any more. It may have been moved or deleted.");
  const name = file.leafName;
  const kind = documentKind(name) ?? "unknown";
  const base = { path: file.path, name, kind, size: file.fileSize, sizeText: formatBytes(file.fileSize), app: defaultApp(file) };
  if (file.fileSize > MAX_BYTES && kind !== "unknown" && kind !== "pdf") return { ...base, tooLarge: true };
  switch (kind) {
    case "word": return { ...base, ...await renderWord(path) };
    case "preview": return { ...base, ...await renderPreview(path) };
    case "image": return { ...base, ...await renderImage(path) };
    case "sheet": {
      const parsed = renderSheet(path, name);
      if (parsed) return { ...base, ...parsed };
      const text = await IOUtils.readUTF8(path);
      if (text.length > MAX_TEXT) return { ...base, tooLarge: true };
      return { ...base, sheets: [{ name, rows: parseDelimited(text, extensionOf(name) === "tsv" ? "\t" : null).slice(0, 20000) }] };
    }
    case "markdown":
    case "code": {
      if (file.fileSize > MAX_TEXT) return { ...base, tooLarge: true };
      return { ...base, text: new TextDecoder().decode(await IOUtils.read(path)) };
    }
    case "epub": return { ...base, ...renderEpub(path) };
    case "zip": {
      const reader = zip(path);
      try {
        const entries = [];
        for (const entry of reader.findEntries(null)) entries.push({ name: entry, size: reader.getEntry(entry).realSize });
        return { ...base, entries: zipListing(entries).slice(0, 5000) };
      } finally { reader.close(); }
    }
    case "pdf": return { ...base, data: base64(await IOUtils.read(path)) };
    default: return base;
  }
}

/** One EPUB chapter, with its pictures as data: URIs. */
export function epubChapter(path, href) {
  if (!safeEntryName(href)) throw new Error("That chapter isn't in this book.");
  const reader = zip(path);
  try {
    let html = entryText(reader, href);
    const pictures = new Map();
    for (const [, src] of html.matchAll(/(?:src|xlink:href|href)="([^"]+\.(?:png|jpe?g|gif|svg|webp))"/gi)) {
      const target = zipResolve(href, src);
      if (target && hasEntry(reader, target) && !pictures.has(src)) pictures.set(src, dataURI(target, entryBytes(reader, target)));
    }
    for (const [src, uri] of pictures) html = html.split(`"${src}"`).join(`"${uri}"`);
    return { href, html: html.replace(/<script\b[\s\S]*?<\/script>/gi, "") };
  } finally { reader.close(); }
}

const QUARANTINE = "com.apple.quarantine";

/**
 * Gives `target` the quarantine of the archive it came from, so macOS checks
 * it before it runs. An archive without one (made on this Mac) still marks
 * what Lima pulls out of it.
 */
export async function carryQuarantine(source, target) {
  let value;
  try { value = await IOUtils.getMacXAttr(source, QUARANTINE); } catch {}
  if (!value?.length) value = new TextEncoder().encode(`0081;${Math.floor(Date.now() / 1000).toString(16)};Lima;`);
  await IOUtils.setMacXAttr(target, QUARANTINE, value);
}

/** A file from inside a ZIP, written to a private temporary folder, quarantined like its archive. */
export async function extractEntry(path, name) {
  if (!safeEntryName(name)) throw new Error("That file isn't in this archive.");
  const reader = zip(path);
  try {
    if (!hasEntry(reader, name)) throw new Error("That file isn't in this archive.");
    const dir = await tempDir();
    const target = PathUtils.join(dir, name.split("/").pop());
    await IOUtils.write(target, entryBytes(reader, name));
    await carryQuarantine(path, target);
    return target;
  } finally { reader.close(); }
}

async function pickSaveTarget(win, name) {
  const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
  picker.init(win.browsingContext, "Save a copy", Ci.nsIFilePicker.modeSave);
  picker.defaultString = name;
  const ext = extensionOf(name);
  if (ext) picker.defaultExtension = ext;
  const result = await new Promise(resolve => picker.open(resolve));
  return result === Ci.nsIFilePicker.returnOK || result === Ci.nsIFilePicker.returnReplace ? picker.file : null;
}

/** Plain words for Save to Notebook. */
function notebookMarkdown(model) {
  const source = `*From ${model.name} on this Mac.*`;
  switch (model.kind) {
    case "markdown": return `${model.text}\n\n${source}`;
    case "code": return `\`\`\`${extensionOf(model.name)}\n${model.text.slice(0, 200_000)}\n\`\`\`\n\n${source}`;
    case "sheet": return `${model.sheets.map(sheet => `### ${sheet.name}\n\n${tableMarkdown(sheet.rows)}`).join("\n\n")}\n\n${source}`;
    case "epub": return `${[model.title, model.author].filter(Boolean).join(" — ")}\n\n${model.chapters.map(chapter => `- ${chapter.title}`).join("\n")}\n\n${source}`;
    case "zip": return `${model.entries.slice(0, 300).map(entry => `- ${entry.name} (${formatBytes(entry.size)})`).join("\n")}\n\n${source}`;
    default: return source;
  }
}

export const LimaDocuments = {
  install,
  viewerFor,
  render,

  /** Requests from the viewer page (LimaParent `document`), for its own file only. */
  async handle(win, browser, path, payload = {}) {
    const action = String(payload.action ?? "render");
    switch (action) {
      case "render": return render(path);
      case "chapter": return epubChapter(path, String(payload.href ?? ""));
      case "openDefault": {
        const file = localFile(path);
        file.launch();
        return null;
      }
      case "reveal": { localFile(path).reveal(); return null; }
      case "save": {
        const source = localFile(path);
        const target = await pickSaveTarget(win, source.leafName);
        if (!target) return null;
        await IOUtils.copy(source.path, target.path);
        return { saved: target.leafName };
      }
      case "entryOpen":
      case "entryReveal":
      case "entrySave": {
        const entry = String(payload.entry ?? "");
        // Lima never launches a file from an archive: it shows the kinds it
        // can show, and anything else is saved or revealed, quarantined.
        if (action === "entryOpen" && documentKind(entry) === "unknown") throw new Error("Lima can't show this file. Save it or show it in Finder.");
        const extracted = await extractEntry(path, entry);
        if (action === "entrySave") {
          const target = await pickSaveTarget(win, PathUtils.filename(extracted));
          if (target) {
            await IOUtils.copy(extracted, target.path);
            await carryQuarantine(path, target.path);
          }
          return target ? { saved: target.leafName } : null;
        }
        if (action === "entryReveal") localFile(extracted).reveal();
        else openInViewer(win, extracted);
        return null;
      }
      case "saveToNotebook": {
        const model = await render(path);
        let markdown;
        if (model.kind === "word" || model.kind === "preview" && model.format === "html") {
          const { htmlToMarkdown } = ChromeUtils.importESModule("resource://lima/LimaNotebook.sys.mjs");
          const doc = new win.DOMParser().parseFromString(model.html, "text/html");
          markdown = `${htmlToMarkdown(doc.body)}\n\n*From ${model.name} on this Mac.*`;
        } else markdown = notebookMarkdown(model);
        const { saveCapture } = ChromeUtils.importESModule("resource://lima/LimaNotebook.sys.mjs");
        const title = model.title || model.name.replace(/\.[^.]+$/, "");
        const note = await saveCapture(win, browser, title, markdown);
        return note ? { id: note.id, title: note.title } : null;
      }
    }
    throw new Error("Lima's viewer can't do that.");
  },

  /** Downloads: a finished file Lima can show opens in its viewer. */
  openDownload(win, path) {
    const kind = documentKind(path);
    if (!kind || kind === "unknown" || kind === "pdf") return false;
    openInViewer(win, path);
    return true;
  },
};
