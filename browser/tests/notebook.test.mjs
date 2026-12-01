import assert from "node:assert/strict";
import test from "node:test";
import { COLLECTIONS, showsNote, sortNotes } from "../overlay/lima/ui/notebook.sys.mjs";

const now = 1_800_000_000_000;
const note = { id: "n", modifiedAt: now, favorite: false, trashed: false, archived: false };
const mine = { archived: false, isDefault: false };
const top = { archived: false, isDefault: true };
const shows = options => showsNote({ summary: note, folder: mine, now, ...options });

test("a workspace shows only notes linked to it, in every view", () => {
  for (const [collection] of COLLECTIONS) {
    assert.equal(shows({ collection, project: "w", workspaces: ["other"], summary: { ...note, favorite: true, archived: collection === "archive" } }), false);
  }
  assert.equal(shows({ project: "w", workspaces: ["other", "w"] }), true);
});

test("archived notes show only in Archive, and trashed ones nowhere", () => {
  for (const summary of [{ ...note, archived: true }, note]) {
    const folder = summary.archived ? mine : { archived: true };
    for (const [collection] of COLLECTIONS) assert.equal(shows({ collection, summary, folder }), collection === "archive");
  }
  for (const [collection] of COLLECTIONS) assert.equal(shows({ collection, summary: { ...note, trashed: true } }), false);
  assert.equal(showsNote({ summary: undefined }), false);
});

test("recent, favorites and unfiled", () => {
  assert.equal(shows({ collection: "recent" }), true);
  assert.equal(shows({ collection: "recent", summary: { ...note, modifiedAt: now - 15 * 86_400_000 } }), false);
  assert.equal(shows({ collection: "favorites" }), false);
  assert.equal(shows({ collection: "favorites", summary: { ...note, favorite: true } }), true);
  assert.equal(shows({ collection: "unfiled", folder: top }), true);
  assert.equal(shows({ collection: "unfiled", folder: mine }), false);
  assert.equal(shows({ collection: "unfiled", folder: top, workspaces: ["w"] }), false);
});

test("pinned notes lead without reordering the rest", () => {
  const rows = [{ id: "a", modifiedAt: 1 }, { id: "b", modifiedAt: 3 }, { id: "c", modifiedAt: 2 }];
  assert.deepEqual(sortNotes(rows, { pinned: new Set(["c"]) }).map(row => row.id), ["c", "a", "b"]);
  assert.deepEqual(sortNotes(rows, { collection: "recent" }).map(row => row.id), ["b", "c", "a"]);
  assert.deepEqual(rows.map(row => row.id), ["a", "b", "c"]);
});
