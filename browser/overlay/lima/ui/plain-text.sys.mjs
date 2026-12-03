/* ⇧⌘V: the clipboard as plain text. Formatting is gone (the clipboard's
 * plain-text flavour is used), and so are Markdown syntax, invisible
 * characters and odd spacing:
 *
 *   **Bold** and [a link](https://…)  →  Bold and a link
 *   "# Title" · "- item" · "> quote"  →  Title · item · quote
 *   zero-width spaces, soft hyphens, direction marks  →  removed
 *   non-breaking and other wide spaces  →  one ordinary space
 *   lines hard-wrapped inside a paragraph (PDFs, email)  →  one line
 *
 * Pure, so node tests cover it (browser/tests/plain-text.test.mjs). */

// Characters that never show but break search, links and code: zero-width
// space, word joiner, BOM, soft hyphen, direction marks and embeddings,
// invisible operators, object replacement. Joiners (ZWJ, ZWNJ) stay: emoji
// sequences and some scripts need them.
const INVISIBLE = /[\u00AD\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFC]/g;
// Spaces that look like a space but aren't one.
const WIDE_SPACES = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g;
const LIST_ITEM = /^\s*(?:[-*+•◦▪‣]|\d{1,3}[.)])\s+/;

/** Markdown syntax out, words kept. Code keeps its text, without fences. */
export function stripMarkdown(text) {
  const lines = String(text).split("\n");
  const out = [];
  let fenced = false;
  for (let line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) { out.push(line); continue; }
    // Table separators and horizontal rules carry no words.
    const bare = line.replace(/\s/g, "");
    if (/^[|:-]+$/.test(bare) && /-{3,}/.test(bare) && (bare.includes("|") || /^-+$/.test(bare))) continue;
    if (/^(?:\*{3,}|_{3,})$/.test(bare)) continue;
    // Link reference definitions: [id]: https://…
    if (/^\s{0,3}\[[^\]]+\]:\s+\S+/.test(line)) continue;
    const heading = /^\s{0,3}#{1,6}\s+/.test(line);
    line = line.replace(/^\s{0,3}#{1,6}\s+/, "");  // # Heading
    if (heading) line = line.replace(/\s+#+\s*$/, ""); // # Heading ##
    line = line
      .replace(/^(\s*>\s?)+/, "")                  // > quote
      .replace(/^(\s*)(?:[-*+]|\d{1,3}[.)])\s+\[[ xX]\]\s+/, "$1") // - [ ] task
      .replace(/^(\s*)[-*+]\s+/, "$1");            // - item
    // Tables: | a | b |  →  a<tab>b
    if (/^\s*\|.*\|\s*$/.test(line)) line = line.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim()).join("\t");
    line = line
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")      // ![alt](src)
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")       // [text](url)
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")      // [text][ref]
      .replace(/<((?:https?|mailto):[^>\s]+)>/g, "$1") // <https://…>
      .replace(/(`+)(.+?)\1/g, "$2")                 // `code`
      .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2") // **bold**
      .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "$1")      // ~~struck~~
      .replace(/(^|[^\w*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\w*])/g, "$1$2") // *italic*
      .replace(/(^|[^\w])_(?=\S)([^_\n]+?)(?<=\S)_(?!\w)/g, "$1$2")      // _italic_ (not snake_case)
      .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1"); // \* escapes
    out.push(line);
  }
  return out.join("\n");
}

/** Joins lines that were wrapped to a width inside one paragraph: a line
 * that runs on (no closing punctuation) into a line starting in lowercase.
 * List items, short lines and code-looking lines keep their breaks. */
export function unwrapLines(text) {
  const lines = text.split("\n");
  const out = [];
  let fenced = false;
  for (const line of lines) {
    const fence = /^\s*(?:```|~~~)/.test(line);
    if (fence) fenced = !fenced;
    const previous = out.length ? out[out.length - 1] : null;
    const joins = !fenced && !fence && previous && !/^\s*(?:```|~~~|#|>|\|)/.test(previous) && previous.trim() && line.trim() &&
      previous.length >= 40 && !/[.!?:;。！？]["'”’)\]]?\s*$/.test(previous) && !/[{}();]\s*$/.test(previous) &&
      /^\s*\p{Ll}/u.test(line) && !LIST_ITEM.test(line) && !/^\s{2,}/.test(line);
    if (!joins) { out.push(line); continue; }
    // "exam-\nple" from hyphenated wrapping becomes "example".
    out[out.length - 1] = /\p{L}-$/u.test(previous) ? previous.slice(0, -1) + line.trim() : `${previous.trimEnd()} ${line.trim()}`;
  }
  return out.join("\n");
}

/** The clipboard text, ready to paste as plain text. `singleLine` (an
 * <input>) puts everything on one line. */
export function plainText(text, { singleLine = false, markdown = true } = {}) {
  let value = String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u2028\u2029\u0085\u000B\u000C]/g, "\n")
    .replace(INVISIBLE, "")
    .replace(WIDE_SPACES, " ");
  // Unwrap first, while list markers and fences still show where lines belong.
  value = unwrapLines(value);
  if (markdown) value = stripMarkdown(value);
  value = value
    .split("\n").map(line => line.replace(/[ \t]+$/g, "").replace(/(\S) {2,}(?=\S)/g, "$1 ")).join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\s+|\s+$/g, "");
  if (singleLine) value = value.replace(/\s*\n+\s*/g, " ").replace(/ {2,}/g, " ").trim();
  return value;
}
