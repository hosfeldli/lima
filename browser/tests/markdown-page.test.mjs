import assert from "node:assert/strict";
import { test } from "node:test";
import { isMarkdownPage, markdownBlocks, markdownHref, markdownInline } from "../overlay/lima/ui/markdown-page.sys.mjs";

test("a Markdown file on the web is known by its type or its name", () => {
  assert.ok(isMarkdownPage("https://a.example/README.md?x=1", "text/plain") && isMarkdownPage("https://a.example/raw", "text/markdown"));
  assert.ok(!isMarkdownPage("https://a.example/README.md", "text/html") && !isMarkdownPage("https://a.example/a.txt", "text/plain"));
});

test("a README's blocks are read", () => {
  const blocks = markdownBlocks("---\ntitle: x\n---\n<!-- a\nnote -->\nTitle\n=====\n\n## Set up ##\n## Set up\n\n1. One\n   ```sh\n   # not a heading\n   ```\n2. Two\n   - [x] inner\n   - [ ] other\n\n> quote\n> - in it\n\n| A | B |\n|:--|--:|\n| `a|b` | 2 |\n\n~~~\n<b>raw</b>\n~~~\n\n***\nlast\nline");
  assert.deepEqual(blocks.map(block => block.type), ["heading", "heading", "heading", "list", "quote", "table", "code", "rule", "paragraph"]);
  assert.deepEqual(blocks.slice(0, 3).map(block => [block.level, block.id]), [[1, "title"], [2, "set-up"], [2, "set-up-1"]]);
  const list = blocks[3];
  assert.ok(list.ordered && list.items.length === 2);
  assert.deepEqual(list.items[0].blocks[1], { type: "code", text: "# not a heading", lang: "sh" });
  assert.deepEqual(list.items[1].blocks[1].items.map(item => item.checked), [true, false]);
  assert.equal(blocks[4].blocks[1].type, "list");
  assert.deepEqual(blocks[5].align, ["left", "right"]);
  assert.deepEqual(blocks[5].rows[0][0], [{ type: "code", text: "a|b" }]);
  assert.equal(blocks[6].text, "<b>raw</b>");
  assert.deepEqual(blocks[8].inline, ["last line"]);
});

test("links, pictures and marks are read, and HTML only leaves its words", () => {
  const refs = new Map([["docs", "./docs"]]);
  assert.deepEqual(markdownInline("**b** _i_ ~~s~~ snake_case_name \\*x\\* &amp;", refs),
    [{ type: "strong", inline: ["b"] }, " ", { type: "em", inline: ["i"] }, " ", { type: "strike", inline: ["s"] }, " snake_case_name *x* &"]);
  assert.deepEqual(markdownInline("[a](b_(c)) [Docs] [no]", refs), [{ type: "link", href: "b_(c)", inline: ["a"] }, " ", { type: "link", href: "./docs", inline: ["Docs"] }, " [no]"]);
  assert.deepEqual(markdownInline("[![logo](l.png)](https://a.example)"), [{ type: "link", href: "https://a.example", inline: [{ type: "image", src: "l.png", alt: "logo" }] }]);
  assert.deepEqual(markdownInline('<b onclick="x()">hi</b><script>no</script><img src="p.png" onerror="x()">'), ["hino", { type: "image", src: "p.png", alt: "" }]);
  assert.deepEqual(markdownBlocks("a <script>x()</script>b\n<style>\np{}\n</style>\nc").map(block => block.inline), [["a b c"]]);
  assert.deepEqual(markdownInline("see https://a.example/x."), ["see ", { type: "link", href: "https://a.example/x", inline: ["https://a.example/x"] }, "."]);
});

test("only web addresses are linked or loaded", () => {
  const base = "https://a.example/docs/README.md";
  assert.equal(markdownHref("../b.md#x", base), "https://a.example/b.md#x");
  for (const bad of ["javascript:alert(1)", " JaVaScript:x", "data:text/html,x", "file:///etc/passwd", "about:config", "https://"]) assert.equal(markdownHref(bad, base), null, bad);
  assert.equal(markdownHref("mailto:a@b.example", base, { image: true }), null);
});

test("a long or odd file is read quickly", () => {
  const start = Date.now();
  for (const text of ["*".repeat(20_000), "[".repeat(5_000), "_a".repeat(10_000), "`".repeat(20_001), "> ".repeat(3_000) + "x", "- ".repeat(3_000), "**a ".repeat(5_000), "<a ".repeat(10_000), "![".repeat(5_000), "[a](".repeat(5_000)]) markdownBlocks(text);
  assert.ok(Date.now() - start < 3000, `${Date.now() - start} ms`);
});
