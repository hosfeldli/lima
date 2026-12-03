import assert from "node:assert/strict";
import test from "node:test";
import { countWords, noteOutline, parseNote, pastedMarkdown } from "../overlay/lima/ui/note-format.sys.mjs";
import { dailyNote, DAILY_TEMPLATE } from "../overlay/lima/ui/notebook.sys.mjs";

const kinds = text => pastedMarkdown(text)?.blocks.map(block => block.json.type) ?? null;

test("pasted plain text converts only when the whole paste is Markdown with block structure", () => {
  assert.deepEqual(kinds("# Trip\n\n- passport\n- tickets\n\n> pack light"), ["heading", "bullet_list", "blockquote"]);
  assert.deepEqual(kinds("1. one\n2. two"), ["ordered_list"]);
  assert.deepEqual(kinds("| a | b |\n| --- | --- |\n| 1 | 2 |"), ["table"]);
  assert.deepEqual(kinds("Intro line\n\n```js\nlet x = 1;\n```"), ["paragraph", "code_block"]);
  // Prose, even with emphasis, stays as typed.
  assert.equal(kinds("Just a sentence with *stars* in it."), null);
  assert.equal(kinds("two\n\nparagraphs"), null);
  // Source code, shell sessions and a lone comment line stay as text.
  assert.equal(kinds("function go() {\n  return 1;\n}"), null);
  assert.equal(kinds("$ npm install\n- added 3 packages"), null);
  assert.equal(kinds("# just a comment"), null);
  // Value blocks end in }} and aren't code.
  assert.deepEqual(kinds("- total {{a + b}}\n- tax {{t := 2}}"), ["bullet_list"]);
  assert.equal(kinds(""), null);
});

test("word count counts words, and characters in scripts without spaces", () => {
  assert.equal(countWords("The quick brown fox's den — 42 times."), 7);
  assert.equal(countWords("日本語のテキスト"), 8);
  assert.equal(countWords("hello 世界"), 3);
  assert.equal(countWords("  \n"), 0);
});

test("the outline lists headings in order with their block index", () => {
  const doc = { type: "doc", content: parseNote("# One\n\ntext\n\n## Two **bold**\n\n### \n\n#### Four").blocks.map(block => block.json) };
  assert.deepEqual(noteOutline(doc), [{ level: 1, text: "One", index: 0 }, { level: 2, text: "Two bold", index: 2 }, { level: 4, text: "Four", index: 4 }]);
});

test("today's note fills the template and is titled with the date", () => {
  const now = new Date(2026, 11, 2, 9, 5);
  const note = dailyNote("# {weekday}\n\nWritten {date} at {time}. {unknown}", now, "en-US");
  assert.equal(note.title, "Wednesday, December 2, 2026");
  assert.equal(note.markdown.replace(/ /g, " "), "# Wednesday\n\nWritten December 2, 2026 at 9:05 AM. {unknown}");
  assert.equal(dailyNote("", now, "en-US").markdown, DAILY_TEMPLATE);
});
