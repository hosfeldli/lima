import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { parseNote, SCHEMA_SPEC, serializeNote } from "../overlay/lima/ui/note-format.sys.mjs";
import { adoptStored, changedRange, fromBase64, keepUntouched, NoteCRDT, openCRDT, seedUpdate, toBase64 } from "../overlay/lima/ui/note-crdt.sys.mjs";

// The vendored bundle, as pages and chrome load it (a classic script).
const sandbox = vm.createContext({ console, crypto: globalThis.crypto, navigator: undefined, document: undefined });
vm.runInContext(readFileSync(new URL("../overlay/lima/ui/vendor/prosemirror.js", import.meta.url), "utf8"), sandbox);
const PM = vm.runInContext("LimaProseMirror", sandbox);
const schema = new PM.Schema(SCHEMA_SPEC);

const fixtures = new URL("./fixtures/notes/", import.meta.url);
const corpus = Object.fromEntries(readdirSync(fixtures).filter(name => name.endsWith(".md")).sort()
  .map(name => [name, readFileSync(new URL(name, fixtures), "utf8")]));

function open(markdown) {
  const parsed = parseNote(markdown);
  const nodes = parsed.blocks.map(block => schema.nodeFromJSON(block.json));
  const doc = schema.node("doc", null, nodes.length ? nodes : [schema.node("paragraph")]);
  return { parsed, nodes, doc };
}
const edit = (doc, fn) => { const state = PM.EditorState.create({ doc }); const tr = state.tr; fn(tr, state); return state.apply(tr).doc; };
const markdownOf = (doc, opened) => serializeNote(keepUntouched(doc, opened.nodes), opened.parsed, opened.nodes);

test("the bundle carries Yjs and y-prosemirror", () => {
  assert.equal(typeof PM.Y.Doc, "function");
  assert.equal(typeof PM.updateYFragment, "function");
  assert.equal(typeof PM.yXmlFragmentToProseMirrorRootNode, "function");
});

test("every note in the corpus goes through Yjs and back unchanged, and saves byte for byte", () => {
  for (const [name, markdown] of Object.entries(corpus)) {
    const opened = open(markdown);
    const { crdt, started } = openCRDT(PM, schema, { doc: opened.doc });
    assert.ok(started, name);
    // From the journal alone, as the next opening would see it.
    const again = new NoteCRDT(PM, schema);
    again.apply([toBase64(started)]);
    const back = again.toDoc();
    back.check();
    assert.ok(back.eq(opened.doc), `${name}: the document survives Yjs`);
    assert.equal(markdownOf(back, opened), markdown, `${name}: saving it writes the note back as it was`);
    assert.equal(crdt.record(opened.doc), null, `${name}: recording the same document changes nothing`);
  }
});

test("an edit is one small update, and replaying the journal gives the edited note", () => {
  const opened = open(corpus["canonical-text.md"]);
  const { crdt, started } = openCRDT(PM, schema, { doc: opened.doc });
  const edited = edit(opened.doc, tr => tr.insertText("Hello ", 1));
  const update = crdt.record(edited);
  assert.ok(update.length < 200, `a few typed letters make a small update (${update.length} bytes)`);
  const replay = new NoteCRDT(PM, schema);
  replay.apply([started, update].map(toBase64));
  assert.ok(replay.toDoc().eq(edited));
  // Only the edited block is written anew.
  const saved = markdownOf(replay.toDoc(), opened);
  assert.ok(saved.startsWith("# Hello "), saved.slice(0, 40));
  assert.equal(saved.split("\n\n").slice(1).join("\n\n"), corpus["canonical-text.md"].split("\n\n").slice(1).join("\n\n"));
});

test("two Macs editing the same note from the same start both keep their edits", () => {
  const opened = open("# Trip\n\nFirst day: the castle.\n\nSecond day: the tower.\n\nPacking: passport.\n");
  const { crdt: here, started } = openCRDT(PM, schema, { doc: opened.doc });
  const there = new NoteCRDT(PM, schema);
  there.apply([started]);
  // Here: a word in the first paragraph. There: a word in the same paragraph, and a new last line.
  const mine = edit(here.toDoc(), (tr, state) => {
    let pos = null;
    state.doc.descendants((node, at) => { if (pos === null && node.isText && node.text.startsWith("First")) pos = at + "First day: the castle".length; });
    tr.insertText(" and the river", pos);
  });
  const theirs = edit(there.toDoc(), (tr, state) => {
    let pos = null;
    state.doc.descendants((node, at) => { if (pos === null && node.isText && node.text.startsWith("First")) pos = at + "First day: ".length; });
    tr.insertText("early, ", pos);
    tr.insert(tr.doc.content.size, schema.nodes.paragraph.create(null, schema.text("Back on Sunday.")));
  });
  const fromHere = here.record(mine), fromThere = there.record(theirs);
  here.apply([fromThere]);
  there.apply([fromHere]);
  const a = here.toDoc(), b = there.toDoc();
  assert.ok(a.eq(b), "both Macs end with the same note");
  const text = a.textBetween(0, a.content.size, "\n");
  assert.match(text, /First day: early, the castle and the river\./);
  assert.match(text, /Back on Sunday\./);
});

test("a note's history starts the same way wherever it starts, so it's never doubled", () => {
  const { doc } = open("# Trip\n\nFirst day.\n");
  const one = seedUpdate(PM, schema, doc, "note-1:# Trip"), two = seedUpdate(PM, schema, doc, "note-1:# Trip");
  assert.deepEqual(one, two);
  const merged = new NoteCRDT(PM, schema);
  merged.apply([one, two]);
  assert.ok(merged.toDoc().eq(doc), "applying the seed twice still holds the text once");
});

test("a save that changed elsewhere merges with your unsaved edits instead of conflicting", () => {
  // Revision 1 is saved; you typed (pending); an AI app saved revision 2 from revision 1.
  const opened = open("Groceries\n\n- [ ] Flour\n- [ ] Eggs\n");
  const seed = seedUpdate(PM, schema, opened.doc, "n:1");
  const editor = new NoteCRDT(PM, schema);
  editor.apply([seed]);
  const yours = edit(editor.toDoc(), tr => tr.insertText(" for bread", 1 + "Groceries".length));
  const pending = editor.record(yours);
  const theirs = open("Groceries\n\n- [ ] Flour\n- [ ] Eggs\n- [ ] Milk\n").doc;
  // The browser brings the journal's saved state up to the stored note...
  const adopted = adoptStored(PM, schema, { journal: { updates: [toBase64(seed)], pending: [toBase64(pending)] }, doc: theirs });
  assert.deepEqual(adopted.commit, [], "your edits weren't what was saved");
  assert.ok(adopted.update, "their change is recorded on the saved state");
  assert.ok(adopted.crdt.toDoc().eq(theirs));
  // ...and the editor merges it under your edits.
  editor.apply([adopted.update]);
  const markdown = serializeNote(editor.toDoc());
  assert.match(markdown, /^Groceries for bread/);
  assert.match(markdown, /- \[ \] Eggs\n- \[ \] Milk/);
});

test("pending edits whose save landed are committed, not recorded again", () => {
  const opened = open("One\n\nTwo\n");
  const seed = seedUpdate(PM, schema, opened.doc, "n:1");
  const editor = new NoteCRDT(PM, schema);
  editor.apply([seed]);
  const first = editor.record(edit(editor.toDoc(), tr => tr.insertText("A ", 1)));
  const saved = editor.toDoc();
  const second = editor.record(edit(saved, tr => tr.insertText("B ", 1)));
  const journal = { updates: [toBase64(seed)], pending: [first, second].map(toBase64) };
  // The save carried the first edit only; the second came after it.
  const adopted = adoptStored(PM, schema, { journal, doc: saved });
  assert.deepEqual(adopted.commit, [toBase64(first)]);
  assert.equal(adopted.update, null);
  // Nothing to do when the journal already matches.
  assert.equal(adoptStored(PM, schema, { journal: { updates: [toBase64(seed)] }, doc: opened.doc }).update, null);
  // A note with no journal gets its seed.
  assert.ok(adoptStored(PM, schema, { journal: null, doc: opened.doc, seed: "n:1" }).started);
});

test("a remote change replaces only the blocks it touched", () => {
  const before = open("One\n\nTwo\n\nThree\n").doc;
  const after = open("One\n\nTwo, changed\n\nThree\n").doc;
  const range = changedRange(before, after);
  assert.equal(range.nodes.length, 1);
  assert.equal(range.nodes[0].textContent, "Two, changed");
  assert.equal(range.from, before.child(0).nodeSize);
  assert.equal(changedRange(before, before), null);
});

test("updates travel as base64", () => {
  const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => i % 256);
  assert.deepEqual(fromBase64(toBase64(bytes)), bytes);
});
