/* The note format's round 8 constructs, kept apart from note-format.sys.mjs
 * so other streams can add theirs beside it. Each is plain text in the
 * stored Markdown, so sync, search, export and apps over MCP see it as text,
 * and other Markdown readers show something sensible:
 *
 *   Block anchor   `Some paragraph ^ab12cd` (a stable id other notes embed)
 *   Live embed     `![[Note title#^ab12cd]]` on its own line (that block,
 *                  edited in place in both notes); `![[Note title]]` the note
 *   Display math   `$$` … `$$` (TeX), or `$$ x^2 $$` on one line
 *   Inline math    `$x^2$` (Pandoc's rule: "$5 and $10" stays text)
 *   Mention        `[@Title](lima-tab:ID)`, `lima-folder:ID`, `lima-note:ID`
 *   Typed table    `<!-- lima:table {"columns":{…},"view":{…}} -->` on the
 *                  line above a table (see table-data.sys.mjs)
 *   Task due date  `- [ ] Call Sam 📅 2026-12-12` (note-tasks.sys.mjs)
 *
 * Pure: no Gecko or DOM APIs, so `browser/tests` runs it in Node. */
import { findInlineMath } from "./tex-mathml.sys.mjs";

/** A block id: letters, digits and dashes, as other notes write it after #^. */
export const BLOCK_ID = /^[A-Za-z0-9][A-Za-z0-9-]{1,39}$/;
const ANCHOR_AT_END = /\s\^([A-Za-z0-9][A-Za-z0-9-]{1,39})\s*$/;
const TRANSCLUSION = /^\s*!\[\[([^[\]\n#|]{1,200})(?:#\^([A-Za-z0-9][A-Za-z0-9-]{1,39}))?\]\]\s*$/;
const MATH_OPEN = /^\s*\$\$(.*)$/;
export const TABLE_META = /^\s*<!--\s*lima:table\s+(\{.*\})\s*-->\s*$/;
/** Lines that end a paragraph and start one of these blocks. */
export const EXTRA_BLOCK_START = /^\s*(?:\$\$|!\[\[[^[\]\n]+\]\]\s*$|<!--\s*lima:table\s)/;
export const MENTION_KINDS = ["tab", "folder", "note"];
const MENTION_HREF = /^lima-(tab|folder|note):([^\s()[\]]{1,200})$/;

/** A new block id: six letters and digits, not one of `taken`. */
export function newBlockId(taken = new Set(), random = Math.random) {
  for (;;) {
    let id = "";
    for (let i = 0; i < 6; i++) id += "abcdefghijkmnpqrstuvwxyz23456789"[Math.floor(random() * 32)];
    if (!taken.has(id)) return id;
  }
}

// MARK: Schema

const mathDOM = (tag, display) => ({
  tag: `${tag}[data-math]`, getAttrs: dom => ({ tex: dom.dataset.math ?? "" }), ...(display ? {} : { priority: 60 }),
});

/** ProseMirror node specs. The editor's node views draw them. */
export const NODE_SPECS = {
  math_block: {
    group: "block", atom: true, selectable: true, draggable: true, attrs: { tex: { default: "" } },
    parseDOM: [mathDOM("div", true)],
    toDOM: node => ["div", { class: "note-math display", "data-math": node.attrs.tex }, `$$${node.attrs.tex}$$`],
  },
  transclusion: {
    group: "block", atom: true, selectable: true, draggable: true, attrs: { note: {}, block: { default: null } },
    parseDOM: [{ tag: "div[data-transclusion]", getAttrs: dom => ({ note: dom.dataset.transclusion, block: dom.dataset.block || null }) }],
    toDOM: node => ["div", { class: "note-transclusion", "data-transclusion": node.attrs.note, ...(node.attrs.block ? { "data-block": node.attrs.block } : {}) },
      `![[${node.attrs.note}${node.attrs.block ? `#^${node.attrs.block}` : ""}]]`],
  },
  math_inline: {
    group: "inline", inline: true, atom: true, marks: "", attrs: { tex: { default: "" } },
    parseDOM: [mathDOM("span", false)],
    toDOM: node => ["span", { class: "note-math", "data-math": node.attrs.tex }, `$${node.attrs.tex}$`],
  },
  mention: {
    group: "inline", inline: true, atom: true, marks: "", attrs: { kind: {}, id: {}, label: { default: "" } },
    parseDOM: [{ tag: "a.note-mention[data-mention]", priority: 60, getAttrs: dom => {
      const [kind, ...id] = String(dom.dataset.mention ?? "").split(":");
      return MENTION_KINDS.includes(kind) && id.length ? { kind, id: id.join(":"), label: dom.dataset.label ?? dom.textContent.replace(/^@/, "") } : false;
    } }],
    toDOM: node => ["a", { class: "note-mention", href: "#", "data-mention": `${node.attrs.kind}:${node.attrs.id}`, "data-label": node.attrs.label }, `@${node.attrs.label}`],
  },
  block_anchor: {
    group: "inline", inline: true, atom: true, selectable: false, marks: "", attrs: { id: {} },
    parseDOM: [{ tag: "span.block-anchor[data-block-id]", priority: 60, getAttrs: dom => BLOCK_ID.test(dom.dataset.blockId ?? "") ? { id: dom.dataset.blockId } : false }],
    toDOM: node => ["span", { class: "block-anchor", "data-block-id": node.attrs.id, title: `Block ^${node.attrs.id}` }],
  },
};

// MARK: Reading

const jsonNode = (type, attrs, content) => ({ type, ...(attrs ? { attrs } : {}), ...(content?.length ? { content } : {}) });

/** A block that starts at `lines[i]`: `{ json, to, open }` (to is the line
 * after it; open is a $$ never closed), or null. */
export function extraBlockAt(lines, i) {
  const line = lines[i];
  const embed = TRANSCLUSION.exec(line);
  if (embed) return { json: jsonNode("transclusion", { note: embed[1].trim(), block: embed[2] ?? null }), to: i + 1, open: false };
  const math = MATH_OPEN.exec(line);
  if (math) {
    const rest = math[1];
    // $$ x $$ on one line.
    const single = /^(.*\S.*?)\$\$\s*$/.exec(rest);
    if (single) return { json: jsonNode("math_block", { tex: single[1].trim() }), to: i + 1, open: false };
    const body = rest.trim() ? [rest] : [];
    let j = i + 1;
    while (j < lines.length) {
      const close = /^(.*?)\$\$\s*$/.exec(lines[j]);
      if (close) { if (close[1].trim()) body.push(close[1]); break; }
      body.push(lines[j++]);
    }
    const closed = j < lines.length;
    if (!closed) while (body.length && !body.at(-1).trim()) body.pop();
    return { json: jsonNode("math_block", { tex: body.join("\n").trim() }), to: Math.min(j + 1, lines.length), open: !closed };
  }
  return null;
}

/** The table metadata on a `<!-- lima:table {…} -->` line, as the JSON text
 * the table node keeps, or null when the line isn't one. */
export function tableMeta(line) {
  const match = TABLE_META.exec(line ?? "");
  if (!match) return null;
  try { const meta = JSON.parse(match[1]); return meta && typeof meta === "object" && !Array.isArray(meta) ? JSON.stringify(meta) : null; } catch { return null; }
}
export const tableMetaLine = meta => `<!-- lima:table ${meta} -->`;

/** Text with a trailing ` ^id`: the text before it and the id. */
export function splitAnchor(text) {
  const match = ANCHOR_AT_END.exec(text);
  return match ? { text: text.slice(0, match.index), id: match[1] } : { text, id: null };
}

/** A mention in a link `[@label](lima-kind:id)`, or null. */
export function mentionFrom(label, href) {
  const match = MENTION_HREF.exec(href ?? "");
  if (!match || !String(label ?? "").startsWith("@")) return null;
  return { kind: match[1], id: match[2], label: label.slice(1).trim() };
}

/** Splits text into plain runs and inline math: [{ text } | { tex }]. Code
 * spans are left alone. */
export function splitMath(value) {
  const text = String(value ?? "");
  if (!text.includes("$")) return [{ text }];
  const code = [...text.matchAll(/`[^`]*`/g)].map(match => [match.index, match.index + match[0].length]);
  const found = findInlineMath(text).filter(math => !code.some(([from, to]) => math.from < to && math.to > from));
  if (!found.length) return [{ text }];
  const out = [];
  let last = 0;
  for (const math of found) {
    if (math.from > last) out.push({ text: text.slice(last, math.from) });
    out.push({ tex: math.tex });
    last = math.to;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

// MARK: Writing

const clean = value => String(value ?? "").replace(/[\]\n]/g, " ").trim();

/** Markdown for one of these blocks, or undefined for another type. */
export function serializeExtraBlock(type, attrs = {}) {
  if (type === "math_block") return `$$\n${String(attrs.tex ?? "").trim()}\n$$`;
  if (type === "transclusion") return `![[${clean(attrs.note).replace(/[#|]/g, " ")}${attrs.block ? `#^${attrs.block}` : ""}]]`;
  return undefined;
}

/** Markdown for one of these inline nodes, or undefined for another type. */
export function serializeExtraInline(type, attrs = {}) {
  if (type === "math_inline") return `$${String(attrs.tex ?? "").replace(/\n/g, " ").trim()}$`;
  if (type === "mention") return `[@${clean(attrs.label).replace(/[[(]/g, " ") || attrs.id}](lima-${attrs.kind}:${attrs.id})`;
  if (type === "block_anchor") return ` ^${attrs.id}`;
  return undefined;
}

// MARK: Reading blocks back out (outline, embeds)

/** Every block anchor in Markdown: [{ id, text, line }], where text is the
 * block's line without the anchor. Code fences are skipped. */
export function blockAnchors(markdown) {
  const out = [];
  let fence = false;
  String(markdown ?? "").split(/\r?\n/).forEach((line, index) => {
    if (/^\s*```/.test(line)) { fence = !fence; return; }
    if (fence) return;
    const { text, id } = splitAnchor(line);
    if (id) out.push({ id, text: text.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)/, "").trim(), line: index });
  });
  return out;
}

/** The Markdown line that holds block `id` in `markdown`, with the line's
 * prefix (list marker, heading hashes) and its words apart, or null. */
export function findAnchoredLine(markdown, id) {
  const lines = String(markdown ?? "").split("\n");
  let fence = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].replace(/\r$/, "");
    if (/^\s*```/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const anchor = splitAnchor(line);
    if (anchor.id !== id) continue;
    const prefix = /^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)?/.exec(anchor.text)[0];
    return { index, prefix, words: anchor.text.slice(prefix.length), lines };
  }
  return null;
}

/** `markdown` with block `id`'s words replaced by `words` (one line; its list
 * marker or heading level stays), or null when the block is gone. */
export function replaceAnchoredBlock(markdown, id, words) {
  const found = findAnchoredLine(markdown, id);
  if (!found) return null;
  const crlf = /\r$/.test(found.lines[found.index]);
  found.lines[found.index] = `${found.prefix}${String(words).replace(/\s*\n\s*/g, " ").trim()} ^${id}${crlf ? "\r" : ""}`;
  return found.lines.join("\n");
}
