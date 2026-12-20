/* Document viewers. Anything Lima can show opens in a tab with one slim bar
 * on top (the file's name, Open in [its app], Save, Save to Notebook):
 * Word, RTF and OpenDocument text through macOS's own text system; Excel and CSV
 * as a sortable table; PowerPoint, Keynote, Pages and Numbers through
 * macOS Quick Look; Markdown, EPUB, code, ZIP; pictures Gecko can't decode
 * through ImageIO; and PDFs in Firefox's own viewer under the bar.
 * Everything is read and converted on this Mac; nothing is uploaded. The
 * risky parsing (archives, Word conversion, pictures) runs in Lima's
 * isolated helper (LimaIsolate): no network, no other files, time and
 * memory limits, and a crash there is only an error here.
 *
 * Files reach the viewer however they're opened: Finder's Open With (the
 * types are registered in Info.plist by the repack), dragging a file onto
 * Lima, File → Open, the address field, and Downloads. Every one of those
 * loads a file: address into a tab's <browser>, so that is where Lima looks
 * (`install`); a file Gecko shows itself (web pages, text, pictures, media)
 * is left alone.
 *
 * Markdown, plain text, code and CSV are editable: the page sends the whole
 * text back (`write`) and Lima saves it over the same file, atomically (a
 * temporary file beside it, then a rename), only if the file on disk is
 * still the version the page opened; otherwise the page is told, and asks
 * you. A tab with unsaved changes asks in the page's own card before it
 * closes (`removeTab`). */

import { documentKind, editableKind, epubPackagePath, chapterTitle, parsePackage, parseSharedStrings, parseSheet, parseWorkbook, parseDelimited,
  safeEntryName, tableMarkdown, viewerURL, zipListing, zipResolve, extensionOf, formatBytes } from "resource://lima/ui/documents.sys.mjs";

import { delimitedStyle, lineEnding, sameVersion } from "resource://lima/ui/text-editing.sys.mjs";
import { LimaIsolate } from "resource://lima/LimaIsolate.sys.mjs";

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
  // A document tab with unsaved changes asks first, in its own card: the
  // tab stays, and the page offers Save, Don't Save or Cancel.
  if (gBrowser?.removeTab && !gBrowser.limaDocumentsClose) {
    gBrowser.limaDocumentsClose = true;
    const removeTab = gBrowser.removeTab;
    gBrowser.removeTab = function (tab, params = {}) {
      const browser = tab?.linkedBrowser;
      if (browser?.limaDocumentDirty && !params?.skipPermitUnload && askToClose(win, tab)) return;
      return removeTab.call(this, tab, params);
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

/** Asks a document tab's page about its unsaved changes; true when asked. */
function askToClose(win, tab) {
  try {
    const actor = tab.linkedBrowser.browsingContext?.currentWindowGlobal?.getActor("Lima");
    if (!actor) return false;
    win.gBrowser.selectedTab = tab;
    actor.sendAsyncMessage("event", { event: "document.closeRequested", data: null });
    return true;
  } catch { return false; }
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

/** Text entries of an archive, read in the isolated helper. */
async function zipText(path, names) {
  return LimaIsolate.zipRead(path, names, { text: true, limit: MAX_TEXT * 4 });
}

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

const WORD_FORMATS = { docx: "docx", doc: "doc", rtf: "rtf", odt: "odt", wordml: "wordml", webarchive: "webarchive" };

async function renderWord(path) {
  // An .rtfd is a folder: its text is TXT.rtf inside it.
  const ext = extensionOf(path);
  const source = ext === "rtfd" ? PathUtils.join(path, "TXT.rtf") : path;
  const format = ext === "rtfd" ? "rtf" : WORD_FORMATS[ext] ?? "docx";
  const html = await LimaIsolate.documentHTML(source, format);
  if (html.length > MAX_TEXT) throw new Error("This document is too large to show.");
  return { html: html.replace(/<script\b[\s\S]*?<\/script>/gi, "") };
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
      const names = ["preview.jpg", "QuickLook/Thumbnail.jpg", "QuickLook/Preview.jpg"];
      const found = await LimaIsolate.zipRead(path, names, { limit: 30_000_000 });
      for (const name of names) if (found.has(name)) return { format: "image", data: dataURI(name, found.get(name)), firstPageOnly: true };
    } catch {}
    await run("/usr/bin/qlmanage", ["-t", "-s", "1600", "-o", dir, path], 15_000);
    const thumb = (await IOUtils.getChildren(dir)).find(child => child.endsWith(".png"));
    if (thumb) return { format: "image", data: dataURI(thumb, await IOUtils.read(thumb)), firstPageOnly: true };
    return { format: "none" };
  } finally { IOUtils.remove(dir, { recursive: true }).catch(() => {}); }
}

async function renderImage(path) {
  // Very large pictures are scaled down to 4096 px on their long side;
  // smaller ones keep their size.
  try {
    const { png } = await LimaIsolate.imagePNG(path, 4096);
    return { data: dataURI("image.png", png) };
  } catch (error) {
    throw new Error(/stopped reading/.test(error.message) ? error.message : "macOS couldn't read this picture.");
  }
}

async function renderSheet(path, name) {
  const ext = extensionOf(name);
  if (ext === "csv" || ext === "tsv") return null;
  const parts = await zipText(path, ["xl/sharedStrings.xml", "xl/workbook.xml", "xl/_rels/workbook.xml.rels"]);
  if (!parts.has("xl/workbook.xml")) throw new Error("This workbook has no sheets Lima can read.");
  const shared = parts.has("xl/sharedStrings.xml") ? parseSharedStrings(parts.get("xl/sharedStrings.xml")) : [];
  const sheets = parseWorkbook(parts.get("xl/workbook.xml"), parts.get("xl/_rels/workbook.xml.rels") ?? "").slice(0, 50);
  const bodies = await zipText(path, sheets.map(sheet => sheet.target));
  return { sheets: sheets.filter(sheet => bodies.has(sheet.target))
    .map(sheet => ({ name: sheet.name, rows: parseSheet(bodies.get(sheet.target), shared) })) };
}

async function renderEpub(path) {
  const container = (await zipText(path, ["META-INF/container.xml"])).get("META-INF/container.xml");
  const opf = container ? epubPackagePath(container) : null;
  const pkg = opf ? (await zipText(path, [opf])).get(opf) : null;
  if (!pkg) throw new Error("This EPUB has no table of contents Lima can read.");
  const book = parsePackage(pkg, opf);
  const bodies = await zipText(path, book.chapters);
  const chapters = book.chapters.filter(href => bodies.has(href)).map((href, index) => {
    let title = `Chapter ${index + 1}`;
    try { title = chapterTitle(bodies.get(href).slice(0, 20000), title); } catch {}
    return { href, title };
  });
  return { title: book.title, author: book.author, chapters };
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
      const parsed = await renderSheet(path, name);
      if (parsed) return { ...base, ...parsed };
      if (file.fileSize > MAX_TEXT) return { ...base, tooLarge: true };
      const { text, utf8 } = await readText(path);
      const rows = parseDelimited(text, extensionOf(name) === "tsv" ? "\t" : null);
      // Very long tables show their first 20,000 rows, read-only.
      return { ...base, ...await versionOf(path), editable: utf8 && rows.length <= 20000 && file.isWritable(),
        style: delimitedStyle(text, name), sheets: [{ name, rows: rows.slice(0, 20000) }] };
    }
    case "markdown":
    case "code":
    case "text": {
      if (file.fileSize > MAX_TEXT) return { ...base, tooLarge: true };
      const { text, utf8 } = await readText(path);
      return { ...base, ...await versionOf(path), text, editable: utf8 && file.isWritable(), eol: lineEnding(text) };
    }
    case "epub": return { ...base, ...await renderEpub(path) };
    case "zip": {
      const entries = await LimaIsolate.zipList(path);
      return { ...base, entries: zipListing(entries.map(entry => ({ name: entry.name, size: entry.size }))).slice(0, 5000) };
    }
    case "pdf": return { ...base, data: base64(await IOUtils.read(path)) };
    default: return base;
  }
}

/** A file's text, and whether it was all valid UTF-8 (only then may it be
 * saved back: Lima never rewrites bytes it couldn't read). */
async function readText(path) {
  const bytes = await IOUtils.read(path);
  // A byte-order mark stays in the text, so saving writes it back.
  try { return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), utf8: true }; }
  catch { return { text: new TextDecoder().decode(bytes), utf8: false }; }
}

/** The version of the file on disk: when it last changed, and its size. */
async function versionOf(path) {
  const info = await IOUtils.stat(path);
  return { version: { modified: info.lastModified, size: info.size } };
}

const MAX_WRITE = 20_000_000;

/**
 * Saves `text` over `path`, which must be a file Lima can edit, only when
 * the file on disk is still `base` (unless `force`). The text goes to a
 * temporary file beside it and is renamed over it, so a crash mid-save
 * leaves the old file whole; the file keeps its permissions. A link is
 * saved through to the file it points at. Returns the new version.
 */
export async function writeText(path, text, { base = null, force = false } = {}) {
  if (!editableKind(path)) throw new Error("Lima can't save this kind of file.");
  const value = String(text ?? "");
  if (value.length > MAX_WRITE) throw new Error("This file is too large to save from Lima.");
  let target = localFile(path);
  if (target.isSymlink()) { target = target.clone(); target.normalize(); }
  if (!target.exists() || !target.isFile()) throw new Error("This file isn't there any more. Save a copy instead.");
  const info = await IOUtils.stat(target.path);
  if (!force && base && !sameVersion(base, { modified: info.lastModified, size: info.size })) {
    const error = new Error("This file changed on disk since you opened it.");
    error.changed = true;
    throw error;
  }
  const temporary = `${target.path}.lima-saving-${Services.uuid.generateUUID().toString().slice(1, 9)}`;
  try {
    await IOUtils.writeUTF8(temporary, value, { mode: "create" });
    if (info.permissions) await IOUtils.setPermissions(temporary, info.permissions).catch(() => {});
    await keepAttributes(target.path, temporary);
    await IOUtils.move(temporary, target.path);
  } catch (error) {
    IOUtils.remove(temporary).catch(() => {});
    throw new Error(/denied|permission/i.test(String(error?.message)) ? "Lima isn't allowed to change this file. Save a copy instead." : `Lima couldn't save this file: ${error?.message ?? error}`);
  }
  return versionOf(target.path);
}

/* What a save must not lose: macOS's quarantine (so Gatekeeper still checks
 * a downloaded file), Finder tags and colour, and where it came from. Gecko
 * can't list a file's attributes, so these are copied by name. */
const KEPT_ATTRIBUTES = ["com.apple.quarantine", "com.apple.metadata:_kMDItemUserTags",
  "com.apple.FinderInfo", "com.apple.metadata:kMDItemWhereFroms"];

async function keepAttributes(from, to) {
  for (const name of KEPT_ATTRIBUTES) {
    let value = null;
    try { value = await IOUtils.getMacXAttr(from, name); } catch { continue; }
    if (value?.length) await IOUtils.setMacXAttr(to, name, value).catch(() => {});
  }
}

/** A Quick Look picture of a file on this Mac, for Lima Search's preview:
 * macOS's own thumbnail (qlmanage -t), as a data: URI, or null. Cached per
 * file and change time for the session. */
const quickLooks = new Map();
export async function quickLookPicture(path, size = 480) {
  let file;
  try { file = localFile(path); } catch { return null; }
  if (!file.exists() || !file.isFile()) return null;
  const key = `${file.path}|${file.lastModifiedTime}|${size}`;
  if (quickLooks.has(key)) return quickLooks.get(key);
  const dir = await tempDir();
  let picture = null;
  try {
    await run("/usr/bin/qlmanage", ["-t", "-s", String(Math.max(64, Math.min(1024, size))), "-o", dir, file.path], 8_000);
    const png = (await IOUtils.getChildren(dir)).find(child => child.endsWith(".png"));
    if (png) picture = dataURI(png, await IOUtils.read(png));
  } catch {} finally {
    IOUtils.remove(dir, { recursive: true, ignoreAbsent: true }).catch(() => {});
  }
  if (quickLooks.size > 40) quickLooks.delete(quickLooks.keys().next().value);
  quickLooks.set(key, picture);
  return picture;
}

/** One EPUB chapter, with its pictures as data: URIs. */
export async function epubChapter(path, href) {
  if (!safeEntryName(href)) throw new Error("That chapter isn't in this book.");
  let html = (await zipText(path, [href])).get(href);
  if (html == null) throw new Error("That chapter isn't in this book.");
  const sources = new Map();
  for (const [, src] of html.matchAll(/(?:src|xlink:href|href)="([^"]+\.(?:png|jpe?g|gif|svg|webp))"/gi)) {
    const target = zipResolve(href, src);
    if (target && !sources.has(src)) sources.set(src, target);
  }
  const pictures = sources.size ? await LimaIsolate.zipRead(path, [...new Set(sources.values())].slice(0, 500), { limit: 30_000_000 }) : new Map();
  for (const [src, target] of sources) if (pictures.has(target)) html = html.split(`"${src}"`).join(`"${dataURI(target, pictures.get(target))}"`);
  return { href, html: html.replace(/<script\b[\s\S]*?<\/script>/gi, "") };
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
  const bytes = (await LimaIsolate.zipRead(path, [name], { limit: MAX_BYTES })).get(name);
  if (!bytes) throw new Error("That file isn't in this archive.");
  const dir = await tempDir();
  const target = PathUtils.join(dir, name.split("/").pop());
  await IOUtils.write(target, bytes);
  await carryQuarantine(path, target);
  return target;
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
  quickLookPicture,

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
      // Editing: the page's own file only (LimaParent checks the path).
      case "version": return (await versionOf(path)).version;
      case "write": {
        // A write error says whether the file changed underneath, so the
        // page can ask; the message alone crosses the actor.
        try { return { version: (await writeText(path, payload.text, { base: payload.base ?? null, force: payload.force === true })).version }; }
        catch (error) { if (error.changed) return { changed: true }; throw error; }
      }
      case "dirty": { if (browser) browser.limaDocumentDirty = payload.dirty === true; return null; }
      // The page asked about unsaved changes and you chose to close.
      case "close": {
        if (!browser) return null;
        browser.limaDocumentDirty = false;
        const tab = win.gBrowser?.getTabForBrowser(browser);
        if (tab) win.gBrowser.removeTab(tab, { skipPermitUnload: true });
        return null;
      }
      case "save": {
        const source = localFile(path);
        const target = await pickSaveTarget(win, source.leafName);
        if (!target) return null;
        await IOUtils.copy(source.path, target.path);
        return { saved: target.leafName };
      }
      // Save… from an editor: what you see, to a file you pick.
      case "saveAs": {
        if (!editableKind(path)) throw new Error("Lima can't save this kind of file.");
        const target = await pickSaveTarget(win, localFile(path).leafName);
        if (!target) return null;
        await IOUtils.writeUTF8(target.path, String(payload.text ?? "").slice(0, MAX_WRITE));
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
