/* The stored note format (Lima's Markdown dialect) as a ProseMirror
 * document, and back. Pure: no Gecko or DOM APIs, so `browser/tests` runs it
 * in Node.
 *
 * The block grammar follows lib.js `markdown()` line for line, and the
 * writer follows notes.js `toMarkdown()`, so a note means the same thing in
 * either editor. The schema holds exactly what the format can store: marks
 * never nest (the format has no syntax for bold inside a link, say), and a
 * quote holds one run of text.
 *
 * Opening a note never changes it. `parseNote` records each top-level
 * block's source text; `serializeNote` writes a block that is still the same
 * node object (ProseMirror shares unchanged nodes between versions) with its
 * original text and spacing, so an edit rewrites only the blocks it touched. */
import { markdownCells, markdownTableAt, widthDashes } from "./rich-content.js";
import { extraBlockAt, mentionFrom, NODE_SPECS, serializeExtraBlock, serializeExtraInline, splitAnchor, splitMath, tableMeta, tableMetaLine } from "./note-nodes.sys.mjs";
import { linkTarget } from "./markdown-link.sys.mjs";

export const ARTIFACT_KINDS = ["chart", "checklist", "quiz", "details", "map", "calculator", "when", "recipe", "form", "color", "timeline", "diagram", "document", "compare", "toc", "lima"];

/** Whether a fence opens as a live block. The editor passes the real check
 * (rich-content.js `artifactFromBlock`); this is its shape. */
export function artifactShape(kind, source) {
  if (!ARTIFACT_KINDS.includes(kind) || source.length > 60000) return false;
  try { const spec = JSON.parse(source); return !!spec && typeof spec === "object"; } catch { return false; }
}

/** `::embed` and `<iframe>` lines become a preview when this accepts the URL
 * (lib.js `noteEmbed`). */
export function embedURL(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !local) || url.username || url.password) return null;
  return url.href;
}

/** Link addresses a click may open. Others stay in the note as written but
 * render as plain text. */
export const openableHref = href => /^(https?:|about:lima)/.test(href) || /^lima-attachment:[0-9a-f-]{36}\.pdf$/i.test(href);

const WIDTH = /^(?:\d{1,4}|\d{1,3}%)$/;
const ALIGN_RULE = { right: "---:", center: ":---:" };

// MARK: Schema

const cellAttrs = { colspan: { default: 1 }, rowspan: { default: 1 }, colwidth: { default: null }, align: { default: null } };
const cellDOM = tag => ({
  tag,
  getAttrs: dom => ({ align: ["right", "center"].includes(dom.style?.textAlign) ? dom.style.textAlign : null }),
});
const cellToDOM = tag => node => [tag, node.attrs.align && node.attrs.align !== "left" ? { style: `text-align: ${node.attrs.align}` } : {}, 0];
const exclusive = spec => ({ ...spec, excludes: "_" });

/** ProseMirror schema spec. DOM functions run only in the browser. */
export const SCHEMA_SPEC = {
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*", parseDOM: [{ tag: "p" }], toDOM: () => ["p", 0] },
    heading: {
      group: "block", content: "inline*", defining: true, attrs: { level: { default: 1 } },
      parseDOM: [1, 2, 3, 4, 5, 6].map(level => ({ tag: `h${level}`, attrs: { level } })),
      toDOM: node => [`h${node.attrs.level}`, 0],
    },
    blockquote: { group: "block", content: "inline*", defining: true, parseDOM: [{ tag: "blockquote" }], toDOM: () => ["blockquote", 0] },
    code_block: {
      group: "block", content: "text*", marks: "", code: true, defining: true, attrs: { language: { default: "" } },
      parseDOM: [{ tag: "pre", preserveWhitespace: "full", getAttrs: dom => ({
        language: (/(?:^|\s)language-([\w+-]{1,40})/.exec(dom.querySelector?.("code")?.className ?? "")?.[1] ?? dom.dataset?.language ?? "").toLowerCase(),
      }) }],
      toDOM: node => ["pre", { spellcheck: "false", ...(node.attrs.language ? { "data-language": node.attrs.language } : {}) }, ["code", 0]],
    },
    horizontal_rule: { group: "block", parseDOM: [{ tag: "hr" }], toDOM: () => ["hr"] },
    bullet_list: { group: "block", content: "list_item+", parseDOM: [{ tag: "ul" }], toDOM: () => ["ul", 0] },
    ordered_list: { group: "block", content: "list_item+", parseDOM: [{ tag: "ol" }], toDOM: () => ["ol", 0] },
    list_item: {
      content: "paragraph (bullet_list | ordered_list)*", defining: true, attrs: { checked: { default: null } },
      parseDOM: [{ tag: "li", getAttrs: dom => {
        const box = dom.querySelector?.(":scope > input[type=checkbox]");
        return { checked: box ? !!box.checked : dom.classList?.contains("task") ? false : null };
      } }],
      toDOM: node => node.attrs.checked === null ? ["li", 0]
        : ["li", { class: "task" }, ["input", { type: "checkbox", ...(node.attrs.checked ? { checked: "" } : {}) }], ["div", { class: "task-text" }, 0]],
    },
    // `meta`: a typed table's columns and view (table-data.sys.mjs), as JSON.
    table: { group: "block", content: "table_row+", tableRole: "table", isolating: true, attrs: { meta: { default: null } },
      parseDOM: [{ tag: "table", getAttrs: dom => ({ meta: dom.dataset?.tableMeta || null }) }],
      toDOM: node => ["table", node.attrs.meta ? { "data-table-meta": node.attrs.meta } : {}, ["tbody", 0]] },
    table_row: { content: "(table_cell | table_header)*", tableRole: "row", parseDOM: [{ tag: "tr" }], toDOM: () => ["tr", 0] },
    table_cell: { content: "inline*", attrs: cellAttrs, tableRole: "cell", isolating: true, parseDOM: [cellDOM("td")], toDOM: cellToDOM("td") },
    table_header: { content: "inline*", attrs: cellAttrs, tableRole: "header_cell", isolating: true, parseDOM: [cellDOM("th")], toDOM: cellToDOM("th") },
    columns: {
      group: "block", content: "column{1,3}", isolating: true,
      parseDOM: [{ tag: "div.note-columns" }],
      toDOM: node => ["div", { class: "note-columns", "data-columns": String(node.childCount) }, 0],
    },
    column: { content: "block+", isolating: true, parseDOM: [{ tag: "div.note-column" }], toDOM: () => ["div", { class: "note-column" }, 0] },
    artifact: {
      group: "block", atom: true, selectable: true, draggable: true, attrs: { kind: {}, source: {} },
      parseDOM: [{ tag: "figure[data-artifact]", getAttrs: dom => ({ kind: dom.dataset.artifact, source: dom.dataset.artifactSource ?? "" }) }],
      toDOM: node => ["figure", { class: "rich-artifact", "data-artifact": node.attrs.kind, "data-artifact-source": node.attrs.source }],
    },
    embed: {
      group: "block", atom: true, selectable: true, draggable: true, attrs: { url: {} },
      parseDOM: [{ tag: "figure[data-note-embed]", getAttrs: dom => ({ url: dom.dataset.noteEmbed }) }],
      toDOM: node => ["figure", { class: "note-embed", "data-note-embed": node.attrs.url }, ["a", { href: node.attrs.url }, node.attrs.url]],
    },
    text: { group: "inline" },
    hard_break: { group: "inline", inline: true, selectable: false, marks: "", parseDOM: [{ tag: "br" }], toDOM: () => ["br"] },
    image: {
      group: "inline", inline: true, atom: true, draggable: true, marks: "", attrs: { src: {}, alt: { default: "" }, width: { default: null } },
      parseDOM: [{ tag: "img", getAttrs: dom => {
        const src = dom.dataset?.src ?? dom.getAttribute("src") ?? "";
        if (!src) return false;
        const width = dom.dataset?.width;
        return { src, alt: (dom.getAttribute("alt") ?? "").replace(/[\]|\n]/g, " ").trim(), width: WIDTH.test(width ?? "") ? width : null };
      } }],
      toDOM: node => ["img", { "data-src": node.attrs.src, alt: node.attrs.alt,
        ...(node.attrs.width ? { "data-width": node.attrs.width, style: `width: ${node.attrs.width.endsWith("%") ? node.attrs.width : `${node.attrs.width}px`}` } : {}),
        ...(/^data:image\//.test(node.attrs.src) ? { src: node.attrs.src } : {}) }],
    },
    note_link: {
      group: "inline", inline: true, atom: true, marks: "", attrs: { title: {} },
      parseDOM: [{ tag: "a.note-link", priority: 60, getAttrs: dom => ({ title: (dom.dataset.noteTitle ?? dom.textContent).trim() }) }],
      toDOM: node => ["a", { class: "note-link", href: "#", "data-note-title": node.attrs.title, title: `Open “${node.attrs.title}”` }, node.attrs.title],
    },
    value: {
      group: "inline", inline: true, atom: true, marks: "", attrs: { source: {} },
      parseDOM: [{ tag: ".note-value[data-value-source]", priority: 60, getAttrs: dom => ({ source: dom.dataset.valueSource }) }],
      toDOM: node => ["span", { class: "note-value", "data-value-source": node.attrs.source }, `{{${node.attrs.source}}}`],
    },
    ...NODE_SPECS,
  },
  marks: {
    link: ({
      excludes: "link code strike",
      attrs: { href: {} }, inclusive: false,
      parseDOM: [{ tag: "a[href]", getAttrs: dom => dom.classList.contains("note-link") ? false : { href: dom.getAttribute("href") } }],
      toDOM: mark => mark.attrs.href.startsWith("lima-attachment:") && openableHref(mark.attrs.href)
        ? ["a", { href: mark.attrs.href, class: "note-attachment", title: "Download PDF" }, 0]
        : openableHref(mark.attrs.href) ? ["a", { href: mark.attrs.href, title: mark.attrs.href }, 0] : ["span", { class: "note-link-unsupported", title: mark.attrs.href }, 0],
    }),
    strong: ({
      excludes: "strong code strike",
      parseDOM: [{ tag: "strong" }, { tag: "b", getAttrs: dom => dom.style.fontWeight !== "normal" && null },
        { style: "font-weight", getAttrs: value => /^(bold(er)?|[6-9]\d{2})$/.test(value) && null }],
      toDOM: () => ["strong", 0],
    }),
    em: ({ excludes: "em code strike", parseDOM: [{ tag: "em" }, { tag: "i" }, { style: "font-style=italic" }], toDOM: () => ["em", 0] }),
    strike: exclusive({ parseDOM: [{ tag: "s" }, { tag: "del" }, { tag: "strike" }], toDOM: () => ["s", 0] }),
    code: exclusive({ code: true, parseDOM: [{ tag: "code" }], toDOM: () => ["code", 0] }),
  },
};

// MARK: Reading

const text = (value, marks) => value ? { type: "text", text: value, ...(marks ? { marks } : {}) } : null;
const node = (type, attrs, content) => ({ type, ...(attrs ? { attrs } : {}), ...(content?.length ? { content } : {}) });

/** Inline Markdown as ProseMirror JSON. Follows lib.js `inline` and `inlineText`. */
export function parseInline(source) {
  const out = [];
  const push = item => { if (item) out.push(item); };
  // A block's id (` ^ab12cd`) sits at its end.
  const anchor = splitAnchor(String(source));
  const value = anchor.text;
  let last = 0;
  // Code spans are skipped, so `{{x}}` in code stays literal.
  for (const match of value.matchAll(/(`[^`]*`)|\{\{([^{}\n]{1,300})\}\}/g)) {
    if (match[2] === undefined) continue;
    if (match.index > last) inlineText(value.slice(last, match.index), push);
    push(node("value", { source: match[2] }));
    last = match.index + match[0].length;
  }
  if (last < value.length) inlineText(value.slice(last), push);
  if (anchor.id) push(node("block_anchor", { id: anchor.id }));
  return out;
}

function inlineText(value, push) {
  // Inline math ($x^2$) first; the rest is read as before.
  for (const part of splitMath(value)) {
    if (part.tex !== undefined) push(node("math_inline", { tex: part.tex }));
    else markedText(part.text, push);
  }
}

function markedText(value, push) {
  const pattern = /(!\[([^\]]*)\]\(([^)\s]+)\))|(\[([^\]]+)\]\(([^)\s]+)\))|(`([^`]+)`)|(\*{2,3}([^*]+)\*{2,3})|(\*([^*]+)\*)|(~~([^~]+)~~)|(\[\[([^\[\]\n]{1,120})\]\])/g;
  let last = 0;
  for (const match of value.matchAll(pattern)) {
    if (match.index > last) push(text(value.slice(last, match.index)));
    if (match[15]) push(node("note_link", { title: match[16].trim() }));
    else if (match[1]) {
      const [alt, size] = match[2].split("|");
      push(node("image", { src: match[3], alt, width: WIDTH.test(size ?? "") ? size : null }));
    } else if (match[4] && mentionFrom(match[5], match[6])) push(node("mention", mentionFrom(match[5], match[6])));
    else if (match[4]) {
      // A link's words can be bold, italic or both: [**words**](…).
      const { words, marks } = emphasis(match[5]);
      push(text(words, [{ type: "link", attrs: { href: match[6] } }, ...marks]));
    }
    else if (match[7]) push(text(match[8], [{ type: "code" }]));
    else if (match[9]) push(text(match[10], match[9].startsWith("***") && match[9].endsWith("***") ? [{ type: "strong" }, { type: "em" }] : [{ type: "strong" }]));
    else if (match[11]) push(text(match[12], [{ type: "em" }]));
    else if (match[13]) push(text(match[14], [{ type: "strike" }]));
    last = match.index + match[0].length;
  }
  if (last < value.length) push(text(value.slice(last)));
}

/** `***words***`, `**words**` or `*words*` as the words and their marks. */
export function emphasis(label) {
  const match = /^(\*{1,3})([^*]+)\1$/.exec(label);
  if (!match) return { words: label, marks: [] };
  const stars = match[1].length;
  return { words: match[2], marks: stars === 3 ? [{ type: "strong" }, { type: "em" }] : [{ type: stars === 2 ? "strong" : "em" }] };
}

const PARAGRAPH_END = /^(#{1,6}\s|\s*```|\s*[-*+]\s|\s*\d+\.\s|\s*>|\s*::embed\s|\s*:::|\s*<iframe\s|\s*\$\$|\s*!\[\[[^[\]\n]+\]\]\s*$|\s*<!--\s*lima:table\s)/i;
const EMBED = /^\s*(?:::embed\s+(\S+)|<iframe\s+[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>\s*<\/iframe>)\s*$/i;

/** Splits text into lines, keeping where each starts and ends (a line ends
 * before its "\n" or "\r\n"). */
function lineIndex(source) {
  const lines = [], starts = [], ends = [];
  let start = 0;
  for (const match of source.matchAll(/\r?\n/g)) {
    lines.push(source.slice(start, match.index)); starts.push(start); ends.push(match.index);
    start = match.index + match[0].length;
  }
  lines.push(source.slice(start)); starts.push(start); ends.push(source.length);
  return { lines, starts, ends };
}

/** Block Markdown as ProseMirror JSON blocks, each with the lines it came
 * from. Follows lib.js `markdown()` with Notes' options. */
function parseBlocks(lines, { artifact = artifactShape } = {}) {
  const blocks = [];
  const add = (json, from, to, open = false) => blocks.push({ json, from, to, open });
  let i = 0;
  let lists = [];
  const closeList = () => { lists = []; };
  const asParagraph = content => node("paragraph", null, content);

  while (i < lines.length) {
    const line = lines[i];
    const start = i;
    const frame = EMBED.exec(line);
    const embed = frame && embedURL(frame[1] ?? frame[2]);
    if (embed) { closeList(); add(node("embed", { url: embed }), i, ++i); continue; }
    const extra = extraBlockAt(lines, i);
    if (extra) { closeList(); add(extra.json, i, extra.to, extra.open); i = extra.to; continue; }
    if (/^\s*:::columns\s*$/.test(line)) {
      closeList();
      const columns = [[]];
      i++;
      while (i < lines.length && !/^\s*:::end\s*$/.test(lines[i])) {
        if (/^\s*:::column\s*$/.test(lines[i])) { if (columns.length < 3) columns.push([]); else columns.at(-1).push(""); }
        else columns.at(-1).push(lines[i]);
        i++;
      }
      const closed = i < lines.length;
      i++;
      add(node("columns", null, columns.map(column => {
        const inner = parseBlocks(column, { artifact }).map(block => block.json);
        return node("column", null, inner.length ? inner : [asParagraph()]);
      })), start, Math.min(i, lines.length), !closed);
      continue;
    }
    if (/^\s*```/.test(line)) {
      closeList();
      const kind = line.trim().slice(3).trim().toLowerCase();
      const code = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++]);
      const closed = i < lines.length;
      i++;
      // A fence left open runs to the end of the note; blank lines there aren't code.
      if (!closed) while (code.length && !code.at(-1).trim()) code.pop();
      const data = code.join("\n");
      add(closed && artifact(kind, data) ? node("artifact", { kind, source: data })
        : node("code_block", { language: kind }, data ? [text(data)] : []), start, Math.min(i, lines.length), !closed);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) { closeList(); add(node("heading", { level: heading[1].length }, parseInline(heading[2])), i, ++i); continue; }
    if (/^\s*>\s?/.test(line)) {
      // Consecutive quote lines are one quote, a line break between each.
      closeList();
      const content = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        if (content.length || i > start) content.push(node("hard_break"));
        content.push(...parseInline(lines[i].replace(/^\s*>\s?/, "")));
        i++;
      }
      add(node("blockquote", null, content), start, i);
      continue;
    }
    if (/^\s*(---|\*\*\*)\s*$/.test(line)) { closeList(); add(node("horizontal_rule"), i, ++i); continue; }
    // A typed table's columns and view, on the line above it.
    const meta = markdownTableAt(lines, i + 1) ? tableMeta(line) : null;
    const tableSpec = markdownTableAt(lines, meta ? i + 1 : i);
    if (tableSpec) {
      closeList();
      if (meta) i++;
      const row = (cells, type) => node("table_row", null, tableSpec.headers.map((_, column) =>
        node(type, { colspan: 1, rowspan: 1, colwidth: tableSpec.widths ? [tableSpec.widths[column]] : null, align: tableSpec.alignment[column] }, parseInline(cells[column] ?? ""))));
      const rows = [row(tableSpec.headers, "table_header")];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && !markdownTableAt(lines, i)) rows.push(row(markdownCells(lines[i++]), "table_cell"));
      add(node("table", { meta }, rows), start, i);
      continue;
    }
    const item = /^(\s*)([-*+]|\d+\.)\s+(\[( |x|X)\]\s+)?(.*)$/.exec(line);
    if (item) {
      const ordered = /\d/.test(item[2]);
      const indent = item[1].replace(/\t/g, "    ").length;
      while (lists.length && lists.at(-1).indent > indent) lists.pop();
      if (lists.at(-1)?.indent === indent && lists.at(-1).ordered !== ordered) lists.pop();
      if (!lists.length || lists.at(-1).indent < indent) {
        const list = node(ordered ? "ordered_list" : "bullet_list", null, []);
        list.content = [];
        const parent = lists.at(-1)?.json.content.at(-1);
        if (parent) parent.content.push(list);
        else add(list, i, i + 1);
        lists.push({ json: list, ordered, indent });
      }
      const checked = item[3] === undefined ? null : /x/i.test(item[4]);
      lists.at(-1).json.content.push({ type: "list_item", attrs: { checked }, content: [asParagraph(parseInline(item[5]))] });
      i++;
      blocks.at(-1).to = i;
      continue;
    }
    if (!line.trim()) { closeList(); i++; continue; }
    closeList();
    const para = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !markdownTableAt(lines, i) && !PARAGRAPH_END.test(lines[i])) para.push(lines[i++]);
    add(asParagraph(parseInline(para.join(" "))), start, i);
  }
  for (const block of blocks) tidy(block.json);
  return blocks;
}

/** Drops empty content arrays so JSON matches ProseMirror's own toJSON. */
function tidy(json) {
  if (!json.content) return;
  if (!json.content.length) { delete json.content; return; }
  json.content.forEach(tidy);
}

/** The note as ProseMirror JSON blocks plus what `serializeNote` needs to
 * write untouched blocks back exactly. */
export function parseNote(source, options = {}) {
  source = String(source ?? "");
  const { lines, starts, ends } = lineIndex(source);
  const parsed = parseBlocks(lines, options);
  const blocks = parsed.map((block, index) => ({
    json: block.json,
    open: block.open,
    source: source.slice(starts[block.from], ends[block.to - 1]),
    gap: index ? source.slice(ends[parsed[index - 1].to - 1], starts[block.from]) : "",
  }));
  return {
    blocks,
    lead: blocks.length ? source.slice(0, starts[parsed[0].from]) : source,
    trail: blocks.length ? source.slice(ends[parsed.at(-1).to - 1]) : "",
  };
}

// MARK: Writing

// Works on ProseMirror nodes and on their JSON alike.
const typeOf = item => typeof item.type === "string" ? item.type : item.type.name;
const childrenOf = item => {
  const content = item.content;
  if (!content) return [];
  if (Array.isArray(content)) return content;
  const out = [];
  content.forEach(child => out.push(child));
  return out;
};
const markOf = item => item.marks?.[0] ? { type: typeOf(item.marks[0]), attrs: item.marks[0].attrs ?? {} } : null;
const marksOf = item => (item.marks ?? []).map(mark => ({ type: typeOf(mark), attrs: mark.attrs ?? {} }));

/** Inline content as Markdown. Follows notes.js `toMarkdown` `inline`. */
export function serializeInline(parent) {
  let out = "";
  for (const child of childrenOf(parent)) {
    const type = typeOf(child);
    const attrs = child.attrs ?? {};
    if (type === "text") {
      const value = child.text.replace(/ /g, " ").replace(/​/g, "");
      // What the format can store: bold and italic together (***), and a
      // link whose words are bold or italic. Code and strikethrough stand alone.
      const marks = marksOf(child);
      const has = type => marks.find(mark => mark.type === type);
      const link = has("link");
      let words = value;
      if (has("code")) words = `\`${value}\``;
      else if (has("strike")) words = `~~${value}~~`;
      else if (value.trim() && (has("strong") || has("em"))) words = `${"*".repeat((has("strong") ? 2 : 0) + (has("em") ? 1 : 0))}${value}${"*".repeat((has("strong") ? 2 : 0) + (has("em") ? 1 : 0))}`;
      if (link) out += value ? `[${words}](${linkTarget(link.attrs.href)})` : "";
      else out += words;
    } else if (type === "hard_break") out += "\n";
    else if (type === "note_link") out += `[[${attrs.title}]]`;
    else if (type === "value") out += `{{${attrs.source}}}`;
    else if (type === "image") out += `![${attrs.alt ?? ""}${attrs.width ? `|${attrs.width}` : ""}](${attrs.src})`;
    else out += serializeExtraInline(type, attrs) ?? "";
  }
  return out;
}

function serializeList(list, depth, out) {
  let n = 1;
  const ordered = typeOf(list) === "ordered_list";
  for (const item of childrenOf(list)) {
    const [first, ...nested] = childrenOf(item);
    const words = first && typeOf(first) === "paragraph" ? serializeInline(first).trim() : "";
    const lists = (first && typeOf(first) !== "paragraph" ? [first, ...nested] : nested).filter(child => /_list$/.test(typeOf(child)));
    // An empty item is written only when what's nested under it writes something.
    const inner = [];
    for (const nested of lists) serializeList(nested, depth + 1, inner);
    if (words.replace(/​/g, "") || inner.length) {
      const checked = item.attrs?.checked;
      out.push(`${"  ".repeat(depth)}${ordered ? `${n++}.` : "-"} ${checked === null || checked === undefined ? "" : `[${checked ? "x" : " "}] `}${words}`);
    }
    out.push(...inner);
  }
}

/** One block as Markdown, or "" when it saves nothing (an empty line). */
export function serializeBlock(block) {
  const type = typeOf(block);
  const attrs = block.attrs ?? {};
  switch (type) {
    case "paragraph": {
      // Text that starts like a heading ("#  x", kept from an indented
      // line) keeps one space in front, so it opens as text again.
      const words = serializeInline(block).trim();
      return /^#{1,6}\s/.test(words) ? ` ${words}` : words;
    }
    case "heading": return `${"#".repeat(attrs.level ?? 1)} ${serializeInline(block).trim()}`;
    case "blockquote": {
      const words = serializeInline(block).trim();
      return words ? words.split("\n").map(line => `> ${line}`).join("\n") : "";
    }
    case "horizontal_rule": return "---";
    case "code_block": return ["```" + (attrs.language ?? ""), childrenOf(block).map(child => child.text).join("").replace(/\n$/, ""), "```"].join("\n");
    case "artifact": return ["```" + attrs.kind, attrs.source, "```"].join("\n");
    case "embed": return `::embed ${attrs.url}`;
    case "bullet_list": case "ordered_list": {
      const out = [];
      serializeList(block, 0, out);
      return out.join("\n");
    }
    case "table": {
      const rows = childrenOf(block).map(row => childrenOf(row).map(cell => serializeInline(cell).trim().replace(/\n+/g, " ").replace(/\|/g, "\\|")));
      if (!rows.length) return "";
      const header = childrenOf(childrenOf(block)[0]);
      const dashes = widthDashes(header.map(cell => cell.attrs?.colwidth?.[0] ?? null));
      const rules = header.map((cell, column) => {
        const rule = ALIGN_RULE[cell.attrs?.align] ?? "---";
        return dashes ? rule.replace("---", "-".repeat(dashes[column])) : rule;
      });
      return [...(attrs.meta ? [tableMetaLine(attrs.meta)] : []), `| ${rows[0].join(" | ")} |`, `| ${rules.join(" | ")} |`, ...rows.slice(1).map(row => `| ${row.join(" | ")} |`)].join("\n");
    }
    case "columns": {
      const out = [":::columns"];
      childrenOf(block).slice(0, 3).forEach((column, index) => {
        if (index) out.push(":::column");
        const words = joinBlocks(childrenOf(column).map(serializeBlock)).trim();
        if (words) out.push(words);
      });
      out.push(":::end");
      return out.join("\n");
    }
    default: return serializeExtraBlock(type, attrs) ?? "";
  }
}

const joinBlocks = parts => parts.filter(Boolean).join("\n\n");

/** The document as stored Markdown. With `original` (from `parseNote`, its
 * blocks matched to the document's nodes by `nodes`), blocks that are still
 * the parsed nodes keep their exact text and the spacing between them. */
export function serializeNote(doc, original = null, nodes = null) {
  const index = new Map(nodes?.map((item, position) => [item, position]) ?? []);
  const children = childrenOf(doc);
  let out = "";
  let previous = -2;
  let wrote = false;
  let lastOriginal = false;
  children.forEach((child, position) => {
    let at = index.get(child);
    // An unclosed fence or column set reads to the end, so only stays as
    // written while nothing follows it.
    if (at !== undefined && original.blocks[at].open && position !== children.length - 1) at = undefined;
    const words = at !== undefined ? original.blocks[at].source : serializeBlock(child);
    if (at === undefined && !words) return;
    if (!wrote) out += at === 0 ? original.lead : "";
    else out += at !== undefined && previous === at - 1 ? original.blocks[at].gap : "\n\n";
    out += words;
    wrote = true;
    previous = at ?? -2;
    lastOriginal = at !== undefined && at === original.blocks.length - 1;
  });
  if (!wrote) return original && !original.blocks.length && !children.some(child => serializeBlock(child)) ? original.lead : "";
  return out + (lastOriginal ? original.trail : "\n");
}

/** Plain text of the first line with words, as the store titles a note
 * (NoteModel.swift `titleFromMarkdown`). */
export function titleFromMarkdown(markdown) {
  for (const line of String(markdown).split(/\r?\n/)) {
    const words = line.trim().replace(/^(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)/, "");
    if (words) return words.slice(0, 120);
  }
  return "Untitled";
}

const STRUCTURED = new Set(["heading", "bullet_list", "ordered_list", "blockquote", "code_block", "table", "horizontal_rule", "columns", "artifact", "math_block", "transclusion"]);
const CODE_LINE = /[;{]\s*$|(?<![}])[}]\s*$|^\s*(?:\$ |>>> |#include\b|#!|import |def |function |const |let |var |class \w+[:({])/;

/** Pasted plain text as a parsed note when it should become formatted
 * blocks, or null to keep it as typed text. It converts only when the whole
 * paste reads as Markdown with block structure (a heading, list, quote,
 * fence, table or rule) and no line outside a fence looks like source code.
 * A single heading-like line stays text (it's more often a comment). */
export function pastedMarkdown(text, options = {}) {
  text = String(text ?? "");
  if (!text.trim() || text.length > 200_000) return null;
  let fenced = false;
  const lines = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
    if (!fenced && line.trim()) lines.push(line);
  }
  if (lines.some(line => CODE_LINE.test(line) && !/^\s*(?:[-*+]|\d+\.|>|#{1,6})\s/.test(line))) return null;
  const parsed = parseNote(text, options);
  const kinds = parsed.blocks.map(block => block.json.type);
  if (!kinds.some(kind => STRUCTURED.has(kind))) return null;
  if (kinds.length === 1 && kinds[0] === "heading" && !/\n\s*\S/.test(text.trim())) return null;
  return parsed;
}

const SPACELESS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
/** Words in a note's text, as its footer counts them. Scripts written
 * without spaces (Chinese, Japanese) count a character as a word. */
export function countWords(text) {
  let count = 0;
  for (const word of String(text ?? "").match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’_-]*/gu) ?? []) {
    const spaceless = [...word].filter(char => SPACELESS.test(char)).length;
    count += spaceless + (spaceless < [...word].length ? 1 : 0);
  }
  return count;
}

/** A note's headings for its outline: { level, text, index }, where index
 * is the heading's place among the document's top-level blocks. */
export function noteOutline(doc) {
  const out = [];
  childrenOf(doc).forEach((child, index) => {
    if (typeOf(child) !== "heading") return;
    const text = serializeInline(child).replace(/\*\*|~~|[*`]/g, "").replace(/\s+/g, " ").trim();
    if (text) out.push({ level: child.attrs?.level ?? 1, text, index });
  });
  return out;
}
