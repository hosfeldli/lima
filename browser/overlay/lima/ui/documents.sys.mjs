/* Document viewers: the parts that need no browser, shared by
 * LimaDocuments (chrome), the viewer page and the tests. Every file is
 * read and converted on this Mac; nothing is uploaded. */

/** How each kind of file shows. Files Gecko already shows well (web pages,
 * PDFs, JSON, pictures it decodes, audio and video) stay
 * Gecko's; PDFs get the viewer bar on top of Firefox's own PDF viewer. */
const KINDS = {
  word: ["docx", "doc", "rtf", "rtfd", "odt", "wordml", "webarchive"],
  sheet: ["xlsx", "xlsm", "xltx", "xltm", "csv", "tsv"],
  // Converted by macOS Quick Look: slides as pages, and the iWork and old
  // Office formats it reads that Lima can't parse itself.
  preview: ["pptx", "ppt", "ppsx", "pps", "potx", "key", "pages", "numbers", "xls", "ods", "odp", "odg"],
  markdown: ["md", "markdown", "mdown", "mkd"],
  epub: ["epub"],
  image: ["heic", "heif", "tif", "tiff", "psd", "dng", "cr2", "cr3", "nef", "arw", "raf", "orf", "tga", "exr", "jp2"],
  code: ["js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cc", "cpp", "hpp", "m", "mm",
    "cs", "php", "pl", "lua", "r", "scala", "sh", "bash", "zsh", "fish", "sql", "css", "scss", "less", "yaml", "yml", "toml", "ini", "cfg",
    "conf", "env", "gradle", "properties", "plist", "lock", "gitignore", "dockerfile", "makefile", "vue", "svelte", "dart", "ex", "exs",
    "hs", "clj", "elm", "erl", "zig", "nim", "tf", "proto", "graphql", "gql", "bat", "ps1", "cmake", "mk", "patch", "diff",
    "mts", "cts", "pyi", "pyw", "kts", "groovy", "cxx", "jl", "ml", "mli", "fs", "fsx", "v", "sv", "vhd", "asm", "s", "nix", "rkt", "lisp",
    "el", "scm", "cr", "d", "pas", "f90", "awk", "tcl", "vim", "astro", "jsonc", "json5", "jsonl", "ndjson", "command", "rake", "editorconfig"],
  // Plain text, edited in Lima's editor.
  text: ["txt", "text", "log", "rst", "adoc", "asciidoc", "org", "tex", "bib", "srt", "vtt", "nfo", "todo"],
  zip: ["zip"],
  pdf: ["pdf"],
};

/** Names with no extension that are code all the same. */
const CODE_NAMES = new Set(["makefile", "dockerfile", "gemfile", "rakefile", "procfile", "brewfile", "podfile", "vagrantfile", ".gitignore",
  ".gitattributes", ".editorconfig", ".npmrc", ".zshrc", ".bashrc", ".bash_profile", ".profile", ".env"]);

/** What Gecko shows itself: never routed to a Lima viewer. */
const GECKO = new Set(["html", "htm", "xhtml", "shtml", "xml", "svg", "json", "png", "jpg", "jpeg", "gif", "webp", "avif",
  "bmp", "ico", "jxl", "mp3", "mp4", "m4a", "m4v", "mov", "webm", "ogg", "oga", "ogv", "wav", "flac", "opus", "aac"]);

export function extensionOf(name) {
  const base = String(name ?? "").split("/").pop().toLowerCase();
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1) : "";
}

/** The viewer for a file name: "word", "sheet", "preview", "markdown",
 * "epub", "image", "code", "text", "zip", "pdf", "unknown", or null for files
 * Gecko shows itself. */
export function documentKind(name) {
  const base = String(name ?? "").split("/").pop().toLowerCase();
  if (CODE_NAMES.has(base)) return "code";
  const ext = extensionOf(base);
  if (GECKO.has(ext)) return null;
  for (const [kind, list] of Object.entries(KINDS)) if (list.includes(ext)) return kind;
  return "unknown";
}

/** Whether Lima can edit and save a file of this name: Markdown, plain
 * text, code, and CSV or TSV tables. */
export function editableKind(name) {
  const kind = documentKind(name);
  if (kind === "markdown" || kind === "code" || kind === "text") return true;
  return kind === "sheet" && ["csv", "tsv"].includes(extensionOf(name));
}

/** Every extension a viewer handles (for Info.plist and the tests). */
export const VIEWER_EXTENSIONS = Object.values(KINDS).flat();

/** Lima's page for a file on this Mac. */
export const viewerURL = path => `about:lima?view=document&path=${encodeURIComponent(path)}`;

/** The note highlighter's language for a file (note-extras' codeTokens). */
export function codeLanguage(name) {
  const ext = extensionOf(name);
  const map = { mjs: "js", cjs: "js", jsx: "js", tsx: "ts", bash: "sh", zsh: "sh", fish: "sh", yml: "yaml", hpp: "cpp", cc: "cpp", h: "c",
    m: "c", mm: "cpp", rs: "rust", scss: "css", less: "css", rb: "rb", py: "py", swift: "swift", go: "go", java: "java", kt: "java",
    sql: "sql", css: "css", js: "js", ts: "ts", sh: "sh", yaml: "yaml", c: "c", cpp: "cpp", toml: "yaml", ini: "yaml", cfg: "yaml",
    conf: "yaml", env: "sh", md: "md", vue: "html", svelte: "html", php: "js", cs: "java", dart: "java", scala: "java" };
  if (map[ext]) return map[ext];
  if (/^(makefile|dockerfile|\.zshrc|\.bashrc|\.profile|\.bash_profile)$/i.test(String(name).split("/").pop())) return "sh";
  return "";
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1000) return `${bytes} bytes`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1000, unit = 0;
  while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit++; }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

// MARK: Tables

/** CSV or TSV text as rows of cells (quotes, doubled quotes, line breaks
 * inside quotes). The delimiter is guessed when not given. */
export function parseDelimited(text, delimiter = null) {
  const source = String(text ?? "").replace(/^﻿/, "");
  if (!delimiter) {
    const first = source.split(/\r?\n/, 1)[0] ?? "";
    const counts = [",", "\t", ";"].map(d => [d, first.split(d).length]);
    delimiter = counts.sort((a, b) => b[1] - a[1])[0][0];
  }
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
      continue;
    }
    if (ch === '"' && cell === "") quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && source[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const XML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function xmlText(value) {
  return String(value ?? "").replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (match, code) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : match;
    }
    return XML_ENTITIES[code] ?? match;
  });
}

/** "AB" → 27 (0-based column index 27). */
export function columnIndex(letters) {
  let n = 0;
  for (const ch of String(letters).toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** xl/sharedStrings.xml → the workbook's strings. */
export function parseSharedStrings(xml) {
  const strings = [];
  for (const [, item] of String(xml ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    strings.push([...item.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(([, text]) => xmlText(text)).join(""));
  }
  return strings;
}

/** xl/workbook.xml and its relationships → [{ name, target }] in order. */
export function parseWorkbook(xml, relsXml) {
  const targets = new Map();
  for (const [tag] of String(relsXml ?? "").matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(tag)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
    if (id && target) targets.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`);
  }
  const sheets = [];
  for (const [tag] of String(xml ?? "").matchAll(/<sheet\b[^>]*>/g)) {
    const name = xmlText(/\bname="([^"]*)"/.exec(tag)?.[1] ?? `Sheet ${sheets.length + 1}`);
    const id = /\br:id="([^"]+)"/.exec(tag)?.[1];
    if (id && targets.has(id)) sheets.push({ name, target: targets.get(id) });
  }
  return sheets;
}

/** A worksheet's XML → rows of cell text, at most `maxRows` by `maxColumns`. */
export function parseSheet(xml, shared = [], { maxRows = 5000, maxColumns = 200 } = {}) {
  const rows = [];
  for (const [, rowAttrs, body] of String(xml ?? "").matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const r = Number(/\br="(\d+)"/.exec(rowAttrs)?.[1] ?? rows.length + 1) - 1;
    if (r >= maxRows) break;
    const row = [];
    let next = 0;
    for (const [, attrs, inner = ""] of body.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1];
      const col = ref ? columnIndex(ref) : next;
      next = col + 1;
      if (col >= maxColumns) continue;
      const type = /\bt="(\w+)"/.exec(attrs)?.[1];
      const value = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let text = "";
      if (type === "s") text = shared[Number(value)] ?? "";
      else if (type === "inlineStr") text = [...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(([, t]) => xmlText(t)).join("");
      else if (type === "b") text = value === "1" ? "TRUE" : "FALSE";
      else text = xmlText(value ?? "");
      row[col] = text;
    }
    rows[r] = Array.from(row, cell => cell ?? "");
  }
  return Array.from(rows, row => row ?? []);
}

/** Rows sorted by one column, numbers as numbers, blanks last; the first
 * row stays on top when `header` is set. */
export function sortRows(rows, column, ascending = true, { header = true } = {}) {
  const head = header && rows.length ? [rows[0]] : [];
  const body = rows.slice(head.length);
  const number = value => { const n = Number(String(value).replace(/[,\s$€£%]/g, "")); return String(value).trim() !== "" && Number.isFinite(n) ? n : null; };
  const sorted = body.map((row, index) => ({ row, index })).sort((a, b) => {
    const x = a.row[column] ?? "", y = b.row[column] ?? "";
    if (x === "" || y === "") return (x === "") - (y === "") || a.index - b.index;
    const nx = number(x), ny = number(y);
    const order = nx !== null && ny !== null ? nx - ny : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: "base" });
    return (ascending ? order : -order) || a.index - b.index;
  });
  return [...head, ...sorted.map(item => item.row)];
}

/** A table as Markdown, for Save to Notebook (at most `limit` rows). */
export function tableMarkdown(rows, limit = 200) {
  const shown = rows.slice(0, limit);
  if (!shown.length) return "";
  const width = Math.max(...shown.map(row => row.length), 1);
  const cell = value => String(value ?? "").replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
  const line = row => `| ${Array.from({ length: width }, (_, i) => cell(row[i])).join(" | ")} |`;
  return [line(shown[0]), `| ${Array(width).fill("---").join(" | ")} |`, ...shown.slice(1).map(line)].join("\n") +
    (rows.length > limit ? `\n\n*${rows.length - limit} more rows in the file.*` : "");
}

// MARK: EPUB

/** META-INF/container.xml → the package document's path. */
export function epubPackagePath(xml) {
  return /<rootfile\b[^>]*\bfull-path="([^"]+)"/.exec(String(xml ?? ""))?.[1] ?? null;
}

/** Resolves `href` against the folder of `base` inside a ZIP. */
export function zipResolve(base, href) {
  // A malformed escape ("%E0%A4") in a book's link mustn't stop the book from opening.
  let clean;
  try { clean = decodeURIComponent(String(href ?? "").split("#")[0]); } catch { return null; }
  if (!clean || /^[a-z][a-z0-9+.-]*:/i.test(clean)) return null;
  const parts = clean.startsWith("/") ? [] : String(base ?? "").split("/").slice(0, -1);
  for (const part of clean.replace(/^\//, "").split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/** The package document → its title and chapters in reading order. */
export function parsePackage(xml, path) {
  const source = String(xml ?? "");
  const title = xmlText(/<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/.exec(source)?.[1]?.trim() ?? "");
  const author = xmlText(/<dc:creator\b[^>]*>([\s\S]*?)<\/dc:creator>/.exec(source)?.[1]?.trim() ?? "");
  const manifest = new Map();
  for (const [tag] of source.matchAll(/<item\b[^>]*>/g)) {
    const id = /\bid="([^"]+)"/.exec(tag)?.[1];
    const href = /\bhref="([^"]+)"/.exec(tag)?.[1];
    const type = /\bmedia-type="([^"]+)"/.exec(tag)?.[1] ?? "";
    if (id && href) manifest.set(id, { href: zipResolve(path, xmlText(href)), type });
  }
  const chapters = [];
  for (const [tag] of source.matchAll(/<itemref\b[^>]*>/g)) {
    const item = manifest.get(/\bidref="([^"]+)"/.exec(tag)?.[1]);
    if (item && /xhtml|html/.test(item.type) && !/\blinear="no"/.test(tag)) chapters.push(item.href);
  }
  return { title, author, chapters };
}

/** A chapter's title from its own markup (first heading, else <title>). */
export function chapterTitle(html, fallback) {
  const source = String(html ?? "");
  const heading = /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(source)?.[1] ?? /<title>([\s\S]*?)<\/title>/i.exec(source)?.[1] ?? "";
  const text = xmlText(heading.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  return text.slice(0, 120) || fallback;
}

// MARK: ZIP

/** A ZIP's entries as a sorted list of files (folders implied by paths). */
export function zipListing(entries) {
  return entries.filter(entry => !entry.name.endsWith("/") && !/(^|\/)(__MACOSX|\.DS_Store)(\/|$)/.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    .map(entry => ({ name: entry.name, size: entry.size, folder: entry.name.split("/").slice(0, -1).join("/"), file: entry.name.split("/").pop(), viewable: documentKind(entry.name) !== "unknown" }));
}

/** A ZIP entry's name is safe to extract (no absolute paths or ".."). */
export function safeEntryName(name) {
  const value = String(name ?? "");
  return value.length > 0 && value.length < 1024 && !value.startsWith("/") && !value.split("/").includes("..") && !value.includes("\0");
}
