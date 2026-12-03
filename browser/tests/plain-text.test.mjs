/* ⇧⌘V: what "paste as plain text" leaves of the clipboard.
 *
 *   node --test browser/tests/plain-text.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";

import { plainText, stripMarkdown, unwrapLines } from "../overlay/lima/ui/plain-text.sys.mjs";

const ch = code => String.fromCharCode(code);

test("Markdown syntax goes, the words stay", () => {
  assert.equal(plainText("# Trip\n\n- passport\n- tickets\n\n> pack light"), "Trip\n\npassport\ntickets\n\npack light");
  assert.equal(plainText("**Bold**, *italic*, _also_, ~~gone~~ and `code`"), "Bold, italic, also, gone and code");
  assert.equal(plainText("Read [the docs](https://example.com/docs) or ![a cat](cat.png)."), "Read the docs or a cat.");
  assert.equal(plainText("## Heading ##"), "Heading");
  assert.equal(plainText("- [ ] buy milk\n- [x] call mum"), "buy milk\ncall mum");
  assert.equal(plainText("See <https://lima.example>"), "See https://lima.example");
  assert.equal(plainText("Price: 5 \\* 3"), "Price: 5 * 3");
  assert.equal(plainText("above\n\n---\n\nbelow"), "above\n\nbelow");
  assert.equal(plainText("[1]: https://example.com\ntext"), "text");
});

test("ordinary text that only looks like Markdown is kept", () => {
  assert.equal(plainText("snake_case_name and file_name.txt"), "snake_case_name and file_name.txt");
  assert.equal(plainText("2 * 3 * 4 = 24"), "2 * 3 * 4 = 24");
  assert.equal(plainText("1. First\n2. Second"), "1. First\n2. Second", "numbered lists keep their numbers");
  assert.equal(plainText("C# and F# are languages"), "C# and F# are languages");
});

test("tables become tab-separated rows", () => {
  assert.equal(plainText("| Name | Qty |\n| --- | ---: |\n| Eggs | 12 |"), "Name\tQty\nEggs\t12");
});

test("code keeps its lines but loses its fences", () => {
  assert.equal(plainText("```js\nfunction go() {\n  return 1;\n}\n```"), "function go() {\n  return 1;\n}");
});

test("invisible characters are removed and odd spaces become spaces", () => {
  const dirty = `zero${ch(0x200B)}width${ch(0xFEFF)} soft${ch(0xAD)}hyphen ${ch(0x200E)}mark`;
  assert.equal(plainText(dirty), "zerowidth softhyphen mark");
  assert.equal(plainText(`non${ch(0xA0)}breaking${ch(0x202F)}narrow${ch(0x3000)}ideographic`), "non breaking narrow ideographic");
  assert.equal(plainText(`emoji ${ch(0xD83D)}${ch(0xDC69)}${ch(0x200D)}${ch(0xD83D)}${ch(0xDCBB)} stays`).includes(ch(0x200D)), true, "joiners in emoji stay");
});

test("whitespace and line breaks are normalised", () => {
  assert.equal(plainText("a\r\nb\rc"), "a\nb\nc");
  assert.equal(plainText(`one${ch(0x2028)}two`), "one\ntwo");
  assert.equal(plainText("\n\n  lead\n\n\n\n\nmiddle   spaces   \n\n"), "lead\n\nmiddle spaces");
  assert.equal(plainText("indented\n    code stays"), "indented\n    code stays");
});

test("lines wrapped inside a paragraph are joined", () => {
  const wrapped = "This sentence was copied from a PDF where every line\nwraps at a fixed width, so it breaks in the middle\nof a thought.\n\nA new paragraph.";
  assert.equal(plainText(wrapped), "This sentence was copied from a PDF where every line wraps at a fixed width, so it breaks in the middle of a thought.\n\nA new paragraph.");
  assert.equal(unwrapLines("A line long enough to count as wrapped text that ends in exam-\nple words"), "A line long enough to count as wrapped text that ends in example words");
  assert.equal(plainText("Short line\nnext line"), "Short line\nnext line", "short lines are deliberate breaks");
  assert.equal(plainText("- a list item that is long enough to look like wrapped text\n- another item"), "a list item that is long enough to look like wrapped text\nanother item");
  assert.equal(plainText("Ends with a full stop, so the break is a real one here.\nnew line"), "Ends with a full stop, so the break is a real one here.\nnew line");
});

test("one line for single-line fields", () => {
  assert.equal(plainText("  first\n\nsecond  \n third ", { singleLine: true }), "first second third");
});

test("Markdown can be left alone", () => {
  assert.equal(plainText("**keep**", { markdown: false }), "**keep**");
  assert.equal(stripMarkdown("plain"), "plain");
});
