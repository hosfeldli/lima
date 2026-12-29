// What a tap in a formatted note does to the note's Markdown, as plain
// functions of the text (phone-note-page.js draws, this edits). Every change is
// the smallest one that reads back as meant: a ticked box changes one
// character, and nothing else in the note is rewritten.
import { parseInline, parseNote, serializeBlock } from "./shared/note-format.sys.mjs";

/** The note's blocks with where each starts (UTF-16, as Swift's NSString counts). */
export function blocksOf(markdown, options = {}) {
  const parsed = parseNote(markdown, options);
  let at = parsed.lead.length;
  return parsed.blocks.map((block, index) => {
    if (index) at += block.gap.length;
    const entry = { json: block.json, source: block.source, at };
    at += block.source.length;
    return entry;
  });
}

/** Every to-do in a block, in the order they're drawn. */
export function tasksIn(json, out = []) {
  if (json.type === "list_item" && json.attrs?.checked !== null) out.push(json);
  for (const child of json.content ?? []) tasksIn(child, out);
  return out;
}

const readsAs = (source, wanted, options) => {
  const blocks = parseNote(source, options).blocks;
  return blocks.length === 1 && JSON.stringify(blocks[0].json) === wanted;
};

/** A block's source once its JSON has become `json`: the first of `tries` that
 * reads back as it, else the block written afresh, as the Mac's editor would. */
function written(json, tries, options) {
  const wanted = JSON.stringify(json);
  for (const source of tries) if (readsAs(source, wanted, options)) return source;
  return serializeBlock(json);
}

/** The block's source with its `index`th to-do ticked or opened (`json` already changed). */
export function tickedSource(source, json, checked, options = {}) {
  const tries = [];
  for (const match of source.matchAll(/^([ \t]*(?:[-*+]|\d+\.)\s+\[)([ xX])(?=\]\s)/gm)) {
    if ((match[2] !== " ") === checked) continue;
    const at = match.index + match[1].length;
    tries.push(source.slice(0, at) + (checked ? "x" : " ") + source.slice(at + 1));
  }
  return written(json, tries, options);
}

/** The block's source with a value's or a live block's own source changed. */
export function swappedSource(source, json, before, after, options = {}) {
  const tries = [];
  for (let at = source.indexOf(before); at >= 0; at = source.indexOf(before, at + 1)) {
    tries.push(source.slice(0, at) + after + source.slice(at + before.length));
  }
  return written(json, tries, options);
}

/** For tests: ticks the note's `index`th to-do; the whole note back. */
export function tick(markdown, index, checked) {
  for (const block of blocksOf(markdown)) {
    const tasks = tasksIn(block.json);
    if (index >= tasks.length) { index -= tasks.length; continue; }
    tasks[index].attrs.checked = checked;
    return markdown.slice(0, block.at) + tickedSource(block.source, block.json, checked) + markdown.slice(block.at + block.source.length);
  }
  return markdown;
}

const words = json => json.type === "text" ? json.text : json.content ? json.content.map(words).join("") : "";
const squeeze = text => text.replace(/\s+/g, "");

/** A paragraph's lines, each read on its own, since the phone's editor shows a
 * new line as one. Null when a mark runs over a line's end, so it stays whole. */
export function paragraphLines(block) {
  const lines = block.source.split(/\r?\n/);
  if (lines.length < 2) return null;
  const read = lines.map(line => parseInline(line));
  const marks = list => JSON.stringify(list.map(item => item.type === "text" ? [squeeze(item.text), item.marks ?? null] : item).filter(item => !Array.isArray(item) || item[0]));
  const plain = list => list.filter(item => item.type !== "text" || item.marks);
  const whole = block.json.content ?? [];
  return marks(plain(read.flat())) === marks(plain(whole)) && squeeze(words({ content: read.flat() })) === squeeze(words(block.json)) ? read : null;
}

/** Where in a block's source the words around a tap are: `before` and `after`
 * are the drawn text either side of it. */
export function tappedOffset(source, before, after) {
  const near = before.length / Math.max(1, before.length + after.length) * source.length;
  const closest = (text, shift) => {
    let best = -1;
    for (let at = source.indexOf(text); at >= 0; at = source.indexOf(text, at + 1)) {
      if (best < 0 || Math.abs(at + shift - near) < Math.abs(best - near)) best = at + shift;
    }
    return best;
  };
  // The words both sides, then fewer of them: marks between them aren't drawn.
  for (const size of [12, 8, 5, 3]) {
    const left = before.slice(-size), right = after.slice(0, size);
    if (left && right) { const at = closest(left + right, left.length); if (at >= 0) return at; }
  }
  for (const size of [16, 10, 6, 3]) {
    if (before.length >= size) { const at = closest(before.slice(-size), size); if (at >= 0) return at; }
    if (after.length >= size) { const at = closest(after.slice(0, size), 0); if (at >= 0) return at; }
  }
  return before ? source.length : 0;
}

