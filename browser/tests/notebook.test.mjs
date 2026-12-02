import assert from "node:assert/strict";
import test from "node:test";
import { COLLECTIONS, showsNote, sortNotes } from "../overlay/lima/ui/notebook.sys.mjs";

const now = 1_800_000_000_000;
const note = { id: "n", modifiedAt: now, favorite: false, trashed: false, archived: false };
const mine = { archived: false, isDefault: false };
const top = { archived: false, isDefault: true };
const shows = options => showsNote({ summary: note, folder: mine, now, ...options });

test("archived notes show only in Archive, and trashed ones nowhere", () => {
  for (const summary of [{ ...note, archived: true }, note]) {
    const folder = summary.archived ? mine : { archived: true };
    for (const [collection] of COLLECTIONS) assert.equal(shows({ collection, summary, folder }), false);
    assert.equal(shows({ collection: "archive", summary, folder }), true);
  }
  for (const [collection] of COLLECTIONS) assert.equal(shows({ collection, summary: { ...note, trashed: true } }), false);
  assert.equal(showsNote({ summary: undefined }), false);
});

test("recent, favorites and folders", () => {
  assert.equal(shows({ collection: "recent" }), true);
  assert.equal(shows({ collection: "recent", summary: { ...note, modifiedAt: now - 15 * 86_400_000 } }), false);
  assert.equal(shows({ collection: "favorites" }), false);
  assert.equal(shows({ collection: "favorites", summary: { ...note, favorite: true } }), true);
  assert.equal(shows({ collection: "folders", folder: top }), false);
  assert.equal(shows({ collection: "folders", folder: mine }), true);
});

test("pinned notes lead without reordering the rest", () => {
  const rows = [{ id: "a", modifiedAt: 1 }, { id: "b", modifiedAt: 3 }, { id: "c", modifiedAt: 2, pinned: true }];
  assert.deepEqual(sortNotes(rows).map(row => row.id), ["c", "a", "b"]);
  assert.deepEqual(sortNotes(rows, { collection: "recent" }).map(row => row.id), ["c", "b", "a"]);
  assert.deepEqual(rows.map(row => row.id), ["a", "b", "c"]);
});
