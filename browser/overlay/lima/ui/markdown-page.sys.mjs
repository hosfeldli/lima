/* A Markdown file on the web as blocks to draw (LimaMarkdownChild): the
 * common GitHub grammar READMEs use. Pure, so `browser/tests` runs it in
 * Node. HTML in the file is never run or drawn: its tags go, its words stay,
 * and an <img> becomes a picture.
 *
 * Blocks: { type: "heading", level, id, inline }, { type: "paragraph", inline },
 * { type: "code", text, lang }, { type: "quote", blocks }, { type: "rule" },
 * { type: "list", ordered, start, items: [{ blocks, checked? }] } and
 * { type: "table", align, head, rows }. Inline: text, or { type, inline | text, href, src, alt }. */

/** Past this the page stays as its source, which Gecko draws at any size. */
export const MARKDOWN_LIMIT = 2_000_000;
const DEPTH = 12;

/** Whether a page is a Markdown file shown as its source. */
export function isMarkdownPage(url, contentType) {
  if (/^text\/(x-)?(markdown|web-markdown)$/i.test(contentType ?? "")) return true;
  if (!/^text\/plain$/i.test(contentType ?? "")) return false;
  try { return /\.(md|markdown|mdown|mkd)$/i.test(decodeURIComponent(new URL(url).pathname)); } catch { return false; }
}

/** A link or picture's address, or null for one that isn't the web's. */
export function markdownHref(href, base, { image = false } = {}) {
  try {
    const url = new URL(String(href).trim(), base);
    return (image ? /^https?:$/ : /^(https?|mailto):$/).test(url.protocol) ? url.href : null;
  } catch { return null; }
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "©", mdash: "—", ndash: "–", hellip: "…" };
const entities = text => text.replace(/&(#\d{1,7}|#x[\da-f]{1,6}|[a-z]{2,8});/gi, (all, name) => {
  if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? all;
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : all;
});
const attribute = (tag, name) => { const match = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag); return match ? entities(match[2] ?? match[3] ?? match[4]) : ""; };
const plain = inline => inline.map(item => typeof item === "string" ? item : item.text ?? item.alt ?? (item.inline ? plain(item.inline) : "")).join("");

const INLINE = new RegExp([
  "\\\\([!-/:-@[-`{-~])", // 1 an escaped character
  "(?<!`)(`{1,8})([^`]|[^`][\\s\\S]{0,2000}?[^`])\\2(?!`)", // 2 3 code
  "!\\[([^\\[\\]]{0,500})\\](?:\\(\\s{0,9}<?([^\\s)>]{1,2000})>?[^)]{0,300}\\)|\\[([^\\[\\]]{0,200})\\])", // 4 5 6 a picture
  "\\[((?:!\\[[^\\[\\]]{0,500}\\](?:\\([^()]{0,2000}\\)|\\[[^\\[\\]]{0,200}\\])|[^\\[\\]]){1,1000})\\](?:\\(\\s{0,9}<?((?:[^\\s()>]|\\([^\\s()]{0,500}\\)){0,2000})>?[^)]{0,300}\\)|\\[([^\\[\\]]{0,200})\\])?", // 7 8 9 a link
  "<((?:https?://|mailto:)[^\\s<>]{1,2000})>", // 10 an address in brackets
  "(<\\/?[a-z][^<>]{0,2000}>)", // 11 HTML
  "(\\*\\*|__)(?=[^\\s*_]|[*_][^\\s*_])([\\s\\S]{0,1000}?\\S)\\12(?!\\w)", // 12 13 bold
  "(\\*|(?<!\\w)_)(?=[^\\s*_]|\\*\\*[^\\s*])((?:[^*_]|\\*\\*[^*]{1,300}\\*\\*|(?<=\\w)_(?=\\w)){1,1000}?)(?<=\\S)\\14(?![\\w*])", // 14 15 italic
  "~~(?=\\S)([^~]{0,1000}?\\S)~~", // 16 struck out
  "((?<![\\w/])https?://[^\\s<>()\\[\\]]{0,2000}[^\\s<>()\\[\\].,;:!?'\"*_])", // 17 a bare address
  "((?<! ) {2,}\\n|\\\\\\n)", // 18 a line break
].join("|"), "gi");

/** A run of text as inline pieces. `refs` holds the file's `[name]: address` lines. */
export function markdownInline(source, refs = new Map(), depth = 0) {
  const out = [];
  const push = item => { if (typeof item === "string" && typeof out.at(-1) === "string") out[out.length - 1] += item; else if (item !== "") out.push(item); };
  if (depth > DEPTH) return [source];
  const inner = text => markdownInline(text, refs, depth + 1);
  const ref = name => refs.get(String(name).trim().toLowerCase());
  let last = 0;
  for (const match of source.matchAll(INLINE)) {
    push(entities(source.slice(last, match.index)).replace(/\n/g, " "));
    last = match.index + match[0].length;
    if (match[1] !== undefined) push(match[1]);
    else if (match[2]) push({ type: "code", text: match[3].replace(/\n/g, " ").replace(/^ (.*\S.*) $/, "$1") });
    else if (match[4] !== undefined) {
      const src = match[5] ?? ref(match[6] || match[4]);
      push(src ? { type: "image", src, alt: match[4] } : match[0]);
    } else if (match[7] !== undefined) {
      const href = match[8] ?? ref(match[9] || match[7]);
      if (href !== undefined) push({ type: "link", href, inline: inner(match[7]) });
      else { push("["); for (const item of inner(match[7])) push(item); push("]"); if (match[9] !== undefined) push(`[${match[9]}]`); }
    } else if (match[10]) push({ type: "link", href: match[10], inline: [match[10].replace(/^mailto:/, "")] });
    else if (match[11]) {
      if (/^<br\b/i.test(match[11])) push({ type: "break" });
      else if (/^<img\b/i.test(match[11]) && attribute(match[11], "src")) push({ type: "image", src: attribute(match[11], "src"), alt: attribute(match[11], "alt") });
    } else if (match[12]) push({ type: "strong", inline: inner(match[13]) });
    else if (match[14]) push({ type: "em", inline: inner(match[15]) });
    else if (match[16]) push({ type: "strike", inline: inner(match[16]) });
    else if (match[17]) push({ type: "link", href: match[17], inline: [match[17]] });
    else push({ type: "break" });
  }
  push(entities(source.slice(last)).replace(/\n/g, " "));
  return out;
}

function cells(line) {
  const out = [""];
  let code = false;
  const row = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  for (let i = 0; i < row.length; i++) {
    if (row[i] === "\\" && row[i + 1] === "|") { out[out.length - 1] += "|"; i++; continue; }
    if (row[i] === "`") code = !code;
    if (row[i] === "|" && !code) out.push(""); else out[out.length - 1] += row[i];
  }
  return out.map(cell => cell.trim());
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`]*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:( +)(.*)|\s*)$/;
const QUOTE = /^ {0,3}> ?/;
const tableAt = (lines, i) => {
  if (!lines[i]?.includes("|") || !/^[\s|:-]+$/.test(lines[i + 1] ?? "") || !lines[i + 1].includes("-")) return null;
  const head = cells(lines[i]), rule = cells(lines[i + 1]);
  return head.length === rule.length && rule.every(cell => /^:?-+:?$/.test(cell)) ? { head, rule } : null;
};

/** The file's text as blocks. */
export function markdownBlocks(source) {
  const refs = new Map(), ids = new Map();
  let text = String(source ?? "").replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").replace(/^---\n[\s\S]*?\n---\n/, "");
  const lines = [];
  // A script's or a style's insides aren't words to read.
  let hidden = "";
  let fence = null, comment = false;
  for (const raw of text.split("\n")) {
    let line = raw.replace(/^\t+/, tabs => "    ".repeat(tabs.length));
    const mark = FENCE.exec(line.trimStart());
    if (fence) { if (mark && mark[1].startsWith(fence) && !mark[2]) fence = null; lines.push(line); continue; }
    if (!comment && mark) { fence = mark[1]; lines.push(line); continue; }
    // Comments go, wherever they start and end.
    if (comment) { const end = line.indexOf("-->"); if (end < 0) continue; line = line.slice(end + 3); comment = false; }
    line = line.replace(/<!--[\s\S]*?-->/g, "");
    if (hidden) { const end = line.toLowerCase().indexOf(`</${hidden}`); if (end < 0) continue; line = line.slice(end).replace(/^[^>]*>/, ""); hidden = ""; if (!line.trim()) continue; }
    line = line.replace(/<(script|style)\b[^<>]{0,2000}>.*?<\/\1\s*>/gi, "");
    const starts = /^(\s*)<(script|style)\b/i.exec(line);
    if (starts) { hidden = starts[2].toLowerCase(); continue; }
    const open = line.indexOf("<!--");
    if (open >= 0) { line = line.slice(0, open); comment = true; }
    const named = /^ {0,3}\[([^\]^][^\]]*)\]:\s*<?([^\s>]+)>?/.exec(line);
    if (named) { const name = named[1].trim().toLowerCase(); if (!refs.has(name)) refs.set(name, named[2]); continue; }
    lines.push(line);
  }
  const inline = value => markdownInline(value, refs);
  const heading = (level, value) => {
    const content = inline(value);
    const slug = plain(content).trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
    const seen = ids.get(slug) ?? 0;
    ids.set(slug, seen + 1);
    return { type: "heading", level, id: seen ? `${slug}-${seen}` : slug, inline: content };
  };

  const read = (lines, depth) => {
    const blocks = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const open = FENCE.exec(line);
      if (open) {
        const code = [], indent = line.search(/\S/);
        i++;
        while (i < lines.length) {
          const close = FENCE.exec(lines[i]);
          if (close && close[1].startsWith(open[1]) && !close[2]) break;
          code.push(lines[i++].replace(new RegExp(`^ {0,${indent}}`), ""));
        }
        i++;
        blocks.push({ type: "code", text: code.join("\n"), lang: open[2].trim().split(/\s/)[0] });
        continue;
      }
      if (/^ {4}/.test(line)) {
        const code = [];
        while (i < lines.length && (/^ {4}/.test(lines[i]) || !lines[i].trim())) code.push(lines[i++].slice(4));
        blocks.push({ type: "code", text: code.join("\n").trimEnd(), lang: "" });
        continue;
      }
      const head = HEADING.exec(line);
      if (head) { blocks.push(heading(head[1].length, head[2] ?? "")); i++; continue; }
      if (RULE.test(line)) { blocks.push({ type: "rule" }); i++; continue; }
      if (QUOTE.test(line) && depth < DEPTH) {
        const inside = [];
        while (i < lines.length && lines[i].trim()) inside.push(lines[i++].replace(QUOTE, ""));
        blocks.push({ type: "quote", blocks: read(inside, depth + 1) });
        continue;
      }
      const table = tableAt(lines, i);
      if (table) {
        const rows = [];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes("|")) { const row = cells(lines[i++]); rows.push(table.head.map((_, column) => inline(row[column] ?? ""))); }
        blocks.push({ type: "table", align: table.rule.map(cell => cell.endsWith(":") ? (cell.startsWith(":") ? "center" : "right") : "left"), head: table.head.map(inline), rows });
        continue;
      }
      const first = ITEM.exec(line);
      if (first && depth < DEPTH) {
        const kind = first[2].at(-1), list = { type: "list", ordered: /\d/.test(first[2]), start: parseInt(first[2], 10) || 0, items: [] };
        while (i < lines.length) {
          const item = ITEM.exec(lines[i]);
          if (!item || item[2].at(-1) !== kind || RULE.test(lines[i])) break;
          const spaces = item[3]?.length ?? 1;
          const width = item[1].length + item[2].length + (spaces > 4 ? 1 : spaces);
          const inside = [item[4] ?? ""];
          i++;
          while (i < lines.length) {
            const next = lines[i];
            if (!next.trim()) {
              // A blank line stays in the item only if what follows is indented under it.
              let after = i;
              while (after < lines.length && !lines[after].trim()) after++;
              if (after >= lines.length || lines[after].search(/\S/) < width) break;
              inside.push("");
            } else if (next.search(/\S/) >= width) inside.push(next.slice(width));
            else if (ITEM.test(next) || HEADING.test(next) || FENCE.test(next) || QUOTE.test(next) || RULE.test(next) || !inside.at(-1).trim()) break;
            else inside.push(next.trimStart());
            i++;
          }
          const task = /^\[([ xX])\]\s+/.exec(inside[0]);
          if (task) inside[0] = inside[0].slice(task[0].length);
          list.items.push({ blocks: read(inside, depth + 1), ...(task ? { checked: task[1] !== " " } : {}) });
          let after = i;
          while (after < lines.length && !lines[after].trim()) after++;
          if (after < lines.length && after > i && ITEM.exec(lines[after])?.[2].at(-1) === kind) i = after;
        }
        blocks.push(list);
        continue;
      }
      const words = [line.trimStart()];
      let level = 0;
      i++;
      while (i < lines.length && lines[i].trim()) {
        const under = /^ {0,3}(=+|-+)\s*$/.exec(lines[i]);
        if (under) { level = under[1][0] === "=" ? 1 : 2; i++; break; }
        if (HEADING.test(lines[i]) || FENCE.test(lines[i]) || RULE.test(lines[i]) || (QUOTE.test(lines[i]) && depth < DEPTH) || tableAt(lines, i)) break;
        const item = ITEM.exec(lines[i]);
        if (item?.[4] && depth < DEPTH && (!/\d/.test(item[2]) || parseInt(item[2], 10) === 1)) break;
        words.push(lines[i++].trimStart());
      }
      if (level) { blocks.push(heading(level, words.join("\n"))); continue; }
      const content = inline(words.join("\n"));
      if (content.some(piece => typeof piece !== "string" || piece.trim())) blocks.push({ type: "paragraph", inline: content });
    }
    return blocks;
  };
  return read(lines, 0);
}
