import assert from "node:assert/strict";
import test from "node:test";
import { CANVAS_MIME, copyBlocks, imageSize, linkMarkdown, noteMarkdown, pasteEdits, readTransfer, textSize } from "../overlay/lima/ui/canvas-input.sys.mjs";

const transfer = (data, files = []) => ({ types: [...Object.keys(data), ...(files.length ? ["Files"] : [])], getData: type => data[type] ?? "", files });

test("a tab dragged from the sidebar becomes a link with its title", () => {
  const items = readTransfer(transfer({ "text/x-moz-url": "https://example.com/a\nExample A\nhttps://example.com/b\nB", "text/plain": "https://example.com/a" }));
  assert.deepEqual(items, [{ kind: "link", url: "https://example.com/a", title: "Example A" }, { kind: "link", url: "https://example.com/b", title: "B" }]);
  assert.equal(linkMarkdown(items[0].url, items[0].title), "[Example A](https://example.com/a)\n\nexample.com");
  assert.equal(linkMarkdown("https://example.com/x"), "<https://example.com/x>");
  assert.equal(linkMarkdown("https://a.com", "A [draft]"), "[A \\[draft\\]](https://a.com)\n\na.com");
});

test("an address, a note, text and pictures are read in that order of preference", () => {
  assert.deepEqual(readTransfer(transfer({ "text/uri-list": "# comment\nhttps://x.org/p" })), [{ kind: "link", url: "https://x.org/p", title: "" }]);
  assert.deepEqual(readTransfer(transfer({ "text/plain": "  https://x.org  " })), [{ kind: "link", url: "https://x.org", title: "" }]);
  assert.deepEqual(readTransfer(transfer({ "text/lima-note": "n1,n2", "text/plain": "Title" })), [{ kind: "note", id: "n1" }, { kind: "note", id: "n2" }]);
  assert.deepEqual(readTransfer(transfer({ "text/plain": "Buy milk\r\nand eggs" })), [{ kind: "text", text: "Buy milk\nand eggs" }]);
  const picture = { type: "image/png", name: "Sketch.png" };
  assert.deepEqual(readTransfer(transfer({ "text/plain": "ignored" }, [picture])), [{ kind: "image", file: picture, title: "Sketch" }]);
  assert.deepEqual(readTransfer(transfer({}, [{ type: "application/pdf", name: "a.pdf" }])), [{ kind: "unsupported", count: 1 }]);
  assert.deepEqual(readTransfer(transfer({ "text/plain": "   " })), []);
  assert.equal(noteMarkdown("Plans [v2]"), "[[Plans v2]]");
});

test("copied blocks bring their frame's contents and the connectors between them", () => {
  const note = {
    blocks: [{ id: "f", type: "frame", x: 0, y: 0, width: 400, height: 300, z: -1, content: "Ideas" },
      { id: "a", type: "sticky", x: 24, y: 56, width: 200, height: 200, z: 1, content: "A", groupID: "f" },
      { id: "b", type: "shape", x: 600, y: 0, width: 200, height: 112, z: 2, content: "B" }],
    connections: [{ id: "c1", from: "a", to: "b" }, { id: "c2", from: "a", to: "f" }],
  };
  const copied = copyBlocks(note, ["f", "b"]);
  assert.deepEqual(copied.blocks.map(block => block.id), ["f", "a", "b"]);
  assert.deepEqual(copied.connections.map(connection => connection.id), ["c1", "c2"]);
  let n = 0;
  const { edits, ids } = pasteEdits(copied, { topZ: 10, makeId: () => `new${n++}` });
  assert.equal(ids.length, 3);
  const added = edits.filter(edit => edit.addBlock).map(edit => edit.addBlock._0);
  assert.equal(added[0].type, "frame", "frames go first, so what's in them can join them");
  const sticky = added.find(block => block.content === "A");
  assert.equal(sticky.groupID, added[0].id, "the copy sits in the copied frame");
  assert.deepEqual([sticky.x, sticky.y, sticky.z], [48, 80, 10]);
  assert.ok(edits.filter(edit => edit.connect).every(edit => ids.includes(edit.connect._0.from) && ids.includes(edit.connect._0.to)));
  const placed = pasteEdits({ blocks: [{ id: "x", type: "text", x: 500, y: 500, width: 10, height: 10, z: 0, content: "x" }] }, { at: { x: 10, y: 20 }, makeId: () => "y" });
  assert.deepEqual([placed.edits[0].addBlock._0.x, placed.edits[0].addBlock._0.y, placed.edits[0].addBlock._0.groupID], [10, 20, null]);
  assert.ok(CANVAS_MIME.startsWith("application/"));
});

test("pictures and text take the sizes canvas_add gives them", () => {
  assert.deepEqual(imageSize(1600, 1200), { width: 320, height: 240 });
  assert.deepEqual(imageSize(100, 30), { width: 104, height: 48 });
  assert.deepEqual(textSize("Hi"), { width: 200, height: 48 });
  assert.equal(textSize("x".repeat(200)).width, 480);
});
