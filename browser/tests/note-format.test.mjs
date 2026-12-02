import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { parseInline, parseNote, SCHEMA_SPEC, serializeBlock, serializeNote } from "../overlay/lima/ui/note-format.sys.mjs";

const fixtures = new URL("./fixtures/notes/", import.meta.url);
const corpus = Object.fromEntries(readdirSync(fixtures).filter(name => name.endsWith(".md")).sort()
  .map(name => [name, readFileSync(new URL(name, fixtures), "utf8")]));
// Written the way the editors write: a fresh save reproduces them exactly.
const CANONICAL = Object.keys(corpus).filter(name => name !== "legacy.md");
corpus["legacy-crlf.md"] = corpus["legacy.md"].replace(/\n/g, "\r\n");
corpus["empty.md"] = "";
corpus["blank.md"] = "\n\n  \n";

// The vendored ProseMirror, as the page loads it (a classic script).
const sandbox = vm.createContext({ console, navigator: undefined, document: undefined });
vm.runInContext(readFileSync(new URL("../overlay/lima/ui/vendor/prosemirror.js", import.meta.url), "utf8"), sandbox);
const PM = vm.runInContext("LimaProseMirror", sandbox);
const schema = new PM.Schema(SCHEMA_SPEC);

function open(markdown) {
  const parsed = parseNote(markdown);
  const nodes = parsed.blocks.map(block => schema.nodeFromJSON(block.json));
  const doc = schema.node("doc", null, nodes.length ? nodes : [schema.node("paragraph")]);
  doc.check();
  return { parsed, nodes, doc };
}
const json = markdown => parseNote(markdown).blocks.map(block => block.json);
/** The document as a reader sees it: spaces at the edges of a line of text
 * and a code block's last line break don't show, and both editors drop them. */
const visible = markdown => JSON.parse(JSON.stringify(json(markdown)), (key, value) => {
  if (!value?.content || !Array.isArray(value.content)) return value;
  const content = value.content;
  const first = content[0], last = content.at(-1);
  if (first?.type === "text") first.text = first.text.replace(/^\s+/, "");
  if (last?.type === "text") last.text = value.type === "code_block" ? last.text.replace(/\n$/, "") : last.text.replace(/\s+$/, "");
  return { ...value, content: content.filter(item => item.type !== "text" || item.text) };
});

test("the corpus covers every block, mark and inline node the schema defines", () => {
  const seen = new Set();
  const visit = node => {
    seen.add(node.type.name);
    for (const mark of node.marks) seen.add(`mark:${mark.type.name}`);
    node.forEach(visit);
  };
  for (const markdown of Object.values(corpus)) visit(open(markdown).doc);
  const expected = [...Object.keys(SCHEMA_SPEC.nodes), ...Object.keys(SCHEMA_SPEC.marks).map(name => `mark:${name}`)];
  assert.deepEqual(expected.filter(name => !seen.has(name)), []);
});

test("opening and saving a note without edits writes it back byte for byte", () => {
  for (const [name, markdown] of Object.entries(corpus)) {
    const { parsed, nodes, doc } = open(markdown);
    assert.equal(serializeNote(doc, parsed, nodes), markdown, name);
  }
});

test("a fresh save of a canonical note is byte-identical", () => {
  for (const name of CANONICAL) {
    assert.equal(serializeNote(open(corpus[name]).doc), corpus[name], name);
  }
});

test("a fresh save of any note reads back as the same document", () => {
  for (const [name, markdown] of Object.entries(corpus)) {
    const fresh = serializeNote(open(markdown).doc);
    assert.deepEqual(visible(fresh), visible(markdown), name);
    if (CANONICAL.includes(name)) assert.deepEqual(json(fresh), json(markdown), name);
    assert.equal(serializeNote(open(fresh).doc), fresh, `${name} is stable`);
    // ProseMirror's own JSON is the parser's JSON: nothing is normalized away.
    assert.deepEqual(JSON.parse(JSON.stringify(open(markdown).doc.toJSON().content ?? [])), json(markdown).length ? json(markdown) : [{ type: "paragraph" }], name);
  }
});

test("legacy spellings save in the canonical form", () => {
  const fresh = serializeNote(open(corpus["legacy.md"]).doc);
  for (const line of ["#Not a heading without a space", "# Heading with extra space", "A paragraph written over three lines by an agent.",
    "- star bullet", "- plus bullet", "1. starts at three", "2. then four", "- [x] capital X task", "---", "> quoted",
    "| a | b |\n| --- | --- |\n| 1 | 2 |\n| only one |  |", "![remote picture](https://example.com/picture.png)", "![sized oddly](lima-attachment:",
    "[mail me](mailto:someone@example.com)", "[[Spaced title]]", "::embed https://www.youtube.com/embed/dQw4w9WgXcQ",
    ":::columns\none\n:::column\ntwo\n:::column\nthree\n\nfour\n:::end", "Trailing spaces stay\n", "```\nan unclosed fence at the end\nkeeps going\n```\n"]) {
    assert.ok(fresh.includes(line), `fresh save has ${JSON.stringify(line)}\n${fresh}`);
  }
});

test("an edit rewrites only the block it touched", () => {
  for (const name of CANONICAL.concat("legacy.md", "legacy-crlf.md")) {
    const markdown = corpus[name];
    const { parsed, nodes, doc } = open(markdown);
    const state = PM.EditorState.create({ doc });
    // Type into the last textblock that isn't inside the first block.
    let target = null;
    doc.descendants((node, pos) => { if (node.isTextblock && !node.type.spec.code && pos > nodes[0].nodeSize) target = pos + 1; });
    if (target === null) continue;
    const edited = state.apply(state.tr.insertText("Z", target)).doc;
    const touched = edited.content.content.filter(child => !nodes.includes(child));
    assert.equal(touched.length, 1, name);
    const index = edited.content.content.indexOf(touched[0]);
    // The other blocks and the spacing between them stay byte for byte.
    let expected = "";
    parsed.blocks.forEach((block, i) => {
      if (i) expected += i === index || i - 1 === index ? "\n\n" : block.gap;
      else if (index !== 0) expected += parsed.lead;
      expected += i === index ? serializeBlock(touched[0]) : block.source;
    });
    expected += index === parsed.blocks.length - 1 ? "\n" : parsed.trail;
    assert.equal(serializeNote(edited, parsed, nodes), expected, name);
  }
});

test("a block added after an unclosed fence closes the fence first", () => {
  const { parsed, nodes, doc } = open("Intro\n\n```\nopen code");
  const state = PM.EditorState.create({ doc });
  const edited = state.apply(state.tr.insert(doc.content.size, schema.node("paragraph", null, schema.text("After")))).doc;
  assert.equal(serializeNote(edited, parsed, nodes), "Intro\n\n```\nopen code\n```\n\nAfter\n");
});

test("new and moved blocks are separated by a blank line", () => {
  const { parsed, nodes, doc } = open("# Title\nBody right under it\n");
  const state = PM.EditorState.create({ doc });
  const swapped = state.apply(state.tr.replaceWith(0, doc.content.size, [nodes[1], nodes[0]])).doc;
  assert.equal(serializeNote(swapped, parsed, nodes), "Body right under it\n\n# Title\n");
  const added = state.apply(state.tr.insert(nodes[0].nodeSize, schema.node("paragraph", null, schema.text("Middle")))).doc;
  assert.equal(serializeNote(added, parsed, nodes), "# Title\n\nMiddle\n\nBody right under it\n");
});

test("inline Markdown reads as the old renderer read it", () => {
  assert.deepEqual(parseInline("**a** *b* ~~c~~ `{{d}}` {{e := 1}}"), [
    { type: "text", text: "a", marks: [{ type: "strong" }] }, { type: "text", text: " " },
    { type: "text", text: "b", marks: [{ type: "em" }] }, { type: "text", text: " " },
    { type: "text", text: "c", marks: [{ type: "strike" }] }, { type: "text", text: " " },
    { type: "text", text: "{{d}}", marks: [{ type: "code" }] }, { type: "text", text: " " },
    { type: "value", attrs: { source: "e := 1" } },
  ]);
  // Marks hold plain text: a link's label is never bold.
  assert.deepEqual(parseInline("[**x**](https://a.example)"), [{ type: "text", text: "**x**", marks: [{ type: "link", attrs: { href: "https://a.example" } }] }]);
});

test("marks never nest, because the format can't store nesting", () => {
  const { doc } = open("**bold**");
  const state = PM.EditorState.create({ doc });
  const both = state.apply(state.tr.addMark(1, 5, schema.marks.em.create())).doc;
  assert.equal(serializeNote(both), "*bold*\n");
});
