/* The editing core shared by Lima's file editor (Markdown, plain text,
 * CSV) and its code editor: which language a file is, completing words and
 * symbols from the file itself, indenting, commenting lines, writing a
 * table back as CSV, and a small undo history for edits that aren't typing.
 * Pure functions, no browser: the viewer page and the tests use them.
 * Nothing here guesses with a model; completion only offers what's already
 * in the file, and the language's own keywords. */

/** Languages the editor knows: the highlighter's id (note-extras'
 * codeTokens), a name, line comment, and keywords it completes. */
export const EDITOR_LANGUAGES = {
  js: { name: "JavaScript", comment: "//", words: "async await break case catch class const continue default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while yield" },
  ts: { name: "TypeScript", comment: "//", words: "abstract any as async await boolean break case catch class const continue declare default do else enum export extends false finally for from function if implements import in interface keyof let namespace never new null number private protected public readonly return static string super switch this throw true try type typeof undefined unknown var void while" },
  py: { name: "Python", comment: "#", words: "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield print range len" },
  swift: { name: "Swift", comment: "//", words: "actor async await break case catch class continue default defer do else enum extension false fileprivate for func guard if import in init internal let nil private protocol public return self Self static struct super switch throw throws true try var where while" },
  sh: { name: "Shell", comment: "#", words: "case do done echo elif else esac exit export fi for function if in local read return then until while" },
  go: { name: "Go", comment: "//", words: "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false" },
  rust: { name: "Rust", comment: "//", words: "as async await break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while Some None Ok Err" },
  java: { name: "Java", comment: "//", words: "abstract boolean break case catch class continue default do double else enum extends final finally float for if implements import instanceof int interface long new null package private protected public return static super switch this throw throws true false try void while" },
  c: { name: "C", comment: "//", words: "break case char const continue default do double else enum extern float for goto if include int long return short signed sizeof static struct switch typedef union unsigned void volatile while NULL" },
  cpp: { name: "C++", comment: "//", words: "auto bool break case catch class const constexpr continue default delete do else enum false for if include namespace new nullptr private protected public return static struct switch template this throw true try typename using virtual void while" },
  rb: { name: "Ruby", comment: "#", words: "begin break case class def do else elsif end ensure false if module next nil require rescue return self then true unless until when while yield" },
  css: { name: "CSS", comment: null, block: ["/*", "*/"], words: "align-items background border color display flex font grid height margin padding position width" },
  sql: { name: "SQL", comment: "--", words: "SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE JOIN LEFT RIGHT INNER ON GROUP BY ORDER LIMIT AND OR NOT NULL AS" },
  yaml: { name: "YAML", comment: "#", words: "true false null" },
  json: { name: "JSON", comment: null, words: "true false null" },
  html: { name: "HTML", comment: null, block: ["<!--", "-->"], words: "" },
  md: { name: "Markdown", comment: null, block: ["<!--", "-->"], words: "" },
  "": { name: "Plain text", comment: null, words: "" },
};

const EDIT_EXTENSIONS = { js: "js", mjs: "js", cjs: "js", jsx: "js", ts: "ts", tsx: "ts", mts: "ts", cts: "ts", py: "py", pyi: "py", pyw: "py",
  swift: "swift", sh: "sh", bash: "sh", zsh: "sh", fish: "sh", command: "sh", go: "go", rs: "rust", java: "java", kt: "java", kts: "java",
  scala: "java", groovy: "java", gradle: "java", cs: "java", dart: "java", c: "c", h: "c", m: "c", cc: "cpp", cpp: "cpp", cxx: "cpp",
  hpp: "cpp", mm: "cpp", rb: "rb", rake: "rb", css: "css", scss: "css", less: "css", sql: "sql", yaml: "yaml", yml: "yaml", toml: "yaml",
  ini: "yaml", cfg: "yaml", conf: "yaml", properties: "yaml", env: "sh", json: "json", jsonc: "json", json5: "json", jsonl: "json",
  ndjson: "json", html: "html", htm: "html", xml: "html", svg: "html", vue: "html", svelte: "html", astro: "html", php: "js",
  md: "md", markdown: "md", mdown: "md", mkd: "md", lua: "py", r: "py", pl: "sh", tf: "yaml", proto: "java", graphql: "js", gql: "js" };

const EDIT_NAMES = { makefile: "sh", dockerfile: "sh", gemfile: "rb", rakefile: "rb", podfile: "rb", brewfile: "rb", vagrantfile: "rb",
  procfile: "yaml", ".zshrc": "sh", ".bashrc": "sh", ".bash_profile": "sh", ".profile": "sh", ".env": "sh", ".gitignore": "sh",
  ".npmrc": "yaml", ".editorconfig": "yaml" };

/** The language of a file, from its name, else its first line (a #! line,
 * <?php, <?xml, JSON), else what its text looks like. "" is plain text. */
export function detectLanguage(name, text = "") {
  const base = String(name ?? "").split("/").pop().toLowerCase();
  if (EDIT_NAMES[base] !== undefined) return EDIT_NAMES[base];
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot + 1) : "";
  if (EDIT_EXTENSIONS[ext] !== undefined) return EDIT_EXTENSIONS[ext];
  const source = String(text ?? "").slice(0, 4000);
  const first = source.split("\n", 1)[0];
  const bang = /^#!\s*(?:\/usr\/bin\/env\s+(?:-S\s+)?)?(?:\S*\/)?([a-z]+)/i.exec(first)?.[1]?.toLowerCase();
  if (bang) {
    if (/^python/.test(bang)) return "py";
    if (/^(node|deno|bun)$/.test(bang)) return "js";
    if (/^(ruby)$/.test(bang)) return "rb";
    if (/^(swift)$/.test(bang)) return "swift";
    if (/^(sh|bash|zsh|dash|ksh|fish)$/.test(bang)) return "sh";
  }
  if (/^<\?php/.test(first)) return "js";
  if (/^\s*<(\?xml|!doctype html|html|svg)\b/i.test(source)) return "html";
  if (/^\s*[[{]/.test(source) && /^\s*[[{][\s\S]*[\]}]\s*$/.test(source)) {
    try { JSON.parse(String(text)); return "json"; } catch {}
  }
  // What the text looks like: a few telltale lines are enough.
  const score = { py: 0, js: 0, swift: 0, go: 0, rust: 0, c: 0, sh: 0, md: 0 };
  for (const line of source.split("\n").slice(0, 80)) {
    if (/^\s*(def|class) \w+.*:\s*$/.test(line) || /^\s*(from \S+ )?import \w+(\s+as \w+)?\s*$/.test(line) && !/;\s*$/.test(line)) score.py += 2;
    if (/^\s*(const|let|var) \w+\s*=/.test(line) || /\bfunction\s*\w*\s*\(/.test(line) || /=>\s*[{(]?/.test(line) || /^\s*import .* from ["']/.test(line)) score.js += 2;
    if (/^\s*func \w+\(.*\)\s*(->|\{)/.test(line) || /^\s*(guard|struct \w+:|@MainActor|import (Foundation|SwiftUI))/.test(line)) score.swift += 3;
    if (/^package \w+$/.test(line) || /^\s*func (\(\w+ \*?\w+\) )?\w+\(.*\)\s*\w*\s*\{$/.test(line) || /:=/.test(line)) score.go += 2;
    if (/^\s*(fn |let mut |impl |use \w+::|pub fn )/.test(line)) score.rust += 3;
    if (/^#include\s*[<"]/.test(line) || /^\s*int main\s*\(/.test(line)) score.c += 3;
    if (/^\s*(if \[|fi$|then$|echo |export \w+=)/.test(line)) score.sh += 2;
    if (/^#{1,6} \S/.test(line) || /^\s*[-*] \S/.test(line) || /\[[^\]]+\]\([^)]+\)/.test(line)) score.md += 1;
  }
  const [best, points] = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
  return points >= 3 ? best : "";
}

const EDIT_WORD = /[A-Za-z_$][\w$]*/g;

/** The word being typed just before `cursor`: { from, prefix }. */
export function wordBefore(text, cursor) {
  const before = String(text ?? "").slice(Math.max(0, cursor - 120), cursor);
  const match = /[A-Za-z_$][\w$]*$/.exec(before);
  return match ? { from: cursor - match[0].length, prefix: match[0] } : { from: cursor, prefix: "" };
}

/**
 * Completions for the word before `cursor`: words and symbols already in
 * the file (most used and nearest first), then the language's keywords.
 * Case-insensitive prefix match; the word being typed is never offered
 * back to itself. Returns at most `limit` strings.
 */
export function completions(text, cursor, { language = "", limit = 8, minPrefix = 1 } = {}) {
  const source = String(text ?? "");
  const { from, prefix } = wordBefore(source, cursor);
  if (prefix.length < minPrefix) return [];
  const lower = prefix.toLowerCase();
  const found = new Map();
  // Large files: only the 400 KB around the cursor.
  const start = Math.max(0, cursor - 200_000), end = Math.min(source.length, cursor + 200_000);
  for (const match of source.slice(start, end).matchAll(EDIT_WORD)) {
    const word = match[0];
    const at = start + match.index;
    if (at === from || word.length <= prefix.length || !word.toLowerCase().startsWith(lower)) continue;
    const entry = found.get(word) ?? { word, count: 0, distance: Infinity };
    entry.count++;
    entry.distance = Math.min(entry.distance, Math.abs(at - cursor));
    found.set(word, entry);
  }
  const keywords = (EDITOR_LANGUAGES[language]?.words ?? "").split(" ").filter(word => word.length > prefix.length && word.toLowerCase().startsWith(lower));
  const ranked = [...found.values()].sort((a, b) =>
    (b.word.startsWith(prefix) - a.word.startsWith(prefix)) || (b.count - a.count) || (a.distance - b.distance) || a.word.localeCompare(b.word))
    .map(entry => entry.word);
  return [...new Set([...ranked, ...keywords])].slice(0, limit);
}

/** The text and cursor after Return at `cursor`: the line's indent, one
 * level more after an opening bracket or a line ending in ":" (Python,
 * YAML), and a closing bracket typed between a pair moves to its own line. */
export function newlineIndent(text, cursor, { language = "", unit = "  " } = {}) {
  const source = String(text ?? "");
  const lineStart = source.lastIndexOf("\n", cursor - 1) + 1;
  const line = source.slice(lineStart, cursor);
  const indent = /^[ \t]*/.exec(line)[0];
  const opens = /[{[(]\s*$/.test(line) || (/:\s*$/.test(line) && ["py", "yaml"].includes(language));
  const next = source[cursor];
  const closes = opens && /[}\])]/.test(next ?? "") && "{[(".indexOf(line.trimEnd().at(-1)) === "}])".indexOf(next);
  const inner = opens ? indent + unit : indent;
  const insert = closes ? `\n${inner}\n${indent}` : `\n${inner}`;
  return { insert, cursor: cursor + 1 + inner.length };
}

/** The indent unit a file uses: a tab, else its most common step of spaces (2 or 4). */
export function indentUnit(text) {
  const lines = String(text ?? "").split("\n").slice(0, 400);
  let tabs = 0, two = 0, four = 0;
  for (const line of lines) {
    if (line.startsWith("\t")) tabs++;
    const spaces = /^ +/.exec(line)?.[0].length ?? 0;
    if (spaces && spaces % 4 === 0) four++;
    else if (spaces && spaces % 2 === 0) two++;
  }
  if (tabs > two + four) return "\t";
  return two > 0 && two >= four / 3 ? "  " : four ? "    " : "  ";
}

/** Comments or uncomments the lines from `from` to `to` (⌘/). Returns
 * { text, from, to } with the selection kept over the same lines. */
export function toggleComment(text, from, to, language) {
  const spec = EDITOR_LANGUAGES[language] ?? EDITOR_LANGUAGES[""];
  const source = String(text ?? "");
  const start = source.lastIndexOf("\n", from - 1) + 1;
  let end = source.indexOf("\n", Math.max(from, to - (to > from && source[to - 1] === "\n" ? 1 : 0)));
  if (end < 0) end = source.length;
  const lines = source.slice(start, end).split("\n");
  let out;
  if (spec.comment) {
    const mark = spec.comment;
    const filled = lines.filter(line => line.trim());
    const all = filled.length > 0 && filled.every(line => line.trimStart().startsWith(mark));
    const depth = Math.min(...filled.map(line => /^[ \t]*/.exec(line)[0].length), Infinity);
    out = lines.map(line => {
      if (!line.trim()) return line;
      if (all) return line.replace(new RegExp(`^([ \\t]*)${mark.replace(/[/*]/g, "\\$&")} ?`), "$1");
      return `${line.slice(0, depth)}${mark} ${line.slice(depth)}`;
    }).join("\n");
  } else if (spec.block) {
    const [open, close] = spec.block;
    const body = lines.join("\n");
    const trimmed = body.trim();
    out = trimmed.startsWith(open) && trimmed.endsWith(close)
      ? body.replace(open + " ", "").replace(open, "").replace(new RegExp(`\\s?${close.replace(/[*/]/g, "\\$&")}(\\s*)$`), "$1")
      : `${open} ${body} ${close}`;
  } else return { text: source, from, to };
  return { text: source.slice(0, start) + out + source.slice(end), from: start, to: start + out.length };
}

/** A file's line ending: "\r\n" when most lines end that way, else "\n". */
export function lineEnding(text) {
  const source = String(text ?? "");
  const crlf = (source.match(/\r\n/g) ?? []).length;
  const lf = (source.match(/\n/g) ?? []).length;
  return crlf > 0 && crlf >= lf / 2 ? "\r\n" : "\n";
}

/** Text from the editor (always \n) back in the file's own line ending. */
export function withLineEnding(text, eol) {
  const plain = String(text ?? "").replace(/\r\n/g, "\n");
  return eol === "\r\n" ? plain.replace(/\n/g, "\r\n") : plain;
}

/** Rows written back as CSV or TSV: a cell is quoted only when it has to
 * be (the delimiter, a quote, a line break, or spaces at its ends), so a
 * file saved without changes reads the same. Ragged rows keep their length. */
export function toDelimited(rows, { delimiter = ",", eol = "\n", trailing = true, bom = false } = {}) {
  const needs = new RegExp(`[${delimiter === "\t" ? "\\t" : delimiter.replace(/[\\\]^-]/g, "\\$&")}"\\r\\n]|^\\s|\\s$`);
  const cell = value => {
    const text = String(value ?? "");
    return needs.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const body = rows.map(row => row.map(cell).join(delimiter)).join(eol);
  return (bom ? "\uFEFF" : "") + (trailing && rows.length ? body + eol : body);
}

/** A table's delimiter and line ending, as read from its text. */
export function delimitedStyle(text, name = "") {
  const source = String(text ?? "");
  let delimiter = /\.tsv$/i.test(name) ? "\t" : null;
  if (!delimiter) {
    const first = source.split(/\r?\n/, 1)[0] ?? "";
    delimiter = [",", "\t", ";"].map(d => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  }
  return { delimiter, eol: lineEnding(source), trailing: /\r?\n$/.test(source), bom: source.startsWith("\uFEFF") };
}

/** An undo history of snapshots, for edits that aren't typing (a table's
 * rows added, moved or deleted). `push` records the state before a change. */
export function snapshotHistory(limit = 100) {
  const undo = [], redo = [];
  return {
    push(state) { undo.push(structuredClone(state)); if (undo.length > limit) undo.shift(); redo.length = 0; },
    undo(current) { if (!undo.length) return null; redo.push(structuredClone(current)); return undo.pop(); },
    redo(current) { if (!redo.length) return null; undo.push(structuredClone(current)); return redo.pop(); },
    get canUndo() { return undo.length > 0; },
    get canRedo() { return redo.length > 0; },
  };
}

/** Whether the file on disk is still the one the editor opened (or last
 * saved): same modification time and size. */
export function sameVersion(a, b) {
  return !!a && !!b && Number(a.modified) === Number(b.modified) && Number(a.size) === Number(b.size);
}

/** Markdown's highlighting tokens (headings, emphasis, code, links,
 * quotes and list marks), in codeTokens' shape. */
export function markdownTokens(text) {
  const source = String(text ?? "");
  if (source.length > 200_000) return [];
  const out = [];
  const pattern = /^(#{1,6} .*)$|^(```[^\n]*\n[\s\S]*?\n```|~~~[^\n]*\n[\s\S]*?\n~~~)$|(`[^`\n]+`)|(\*\*[^*\n]+\*\*|__[^_\n]+__)|(\[[^\]\n]+\]\([^)\s]+\))|^([ \t]*(?:[-*+]|\d+\.) (?:\[[ xX]\] )?|>+ ?)/gm;
  for (const match of source.matchAll(pattern)) {
    const kind = match[1] ? "keyword" : match[2] || match[3] ? "string" : match[4] ? "keyword" : match[5] ? "number" : "comment";
    out.push({ from: match.index, to: match.index + match[0].length, kind });
    if (out.length > 8000) break;
  }
  return out;
}
