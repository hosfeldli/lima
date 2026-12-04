import assert from "node:assert/strict";
import test from "node:test";
import { BOARD_TEMPLATES, COLLECTIONS, boardLanes, graphNeighbors, meaningEdges, showsNote, sortNotes } from "../overlay/lima/ui/notebook.sys.mjs";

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

test("the graph tells links, backlinks and notes alike in meaning apart", () => {
  const edges = [{ from: "a", to: "b", kind: "references" }, { from: "c", to: "a", kind: "references" }, { from: "a", to: "c" },
    { from: "x", to: "y" }, ...meaningEdges([{ noteId: "d", title: "D", suggested: true, reason: "similar in meaning" },
      { noteId: "b", suggested: true, reason: "similar in meaning" }, { noteId: "e", suggested: true, reason: "shares #trip" },
      { noteId: "f", suggested: false, reason: "similar in meaning" }], "a")];
  const near = graphNeighbors(edges, "a");
  assert.deepEqual(near.links.sort(), ["b", "c"]);
  assert.deepEqual(near.backlinks, ["c"]);
  assert.deepEqual(near.meaning, ["d"], "only suggestions by meaning, and not notes already linked");
  assert.deepEqual(graphNeighbors(edges, "zzz"), { links: [], backlinks: [], meaning: [] });
});

test("research boards name their columns by template, Explore by default", () => {
  assert.deepEqual(boardLanes(["research"]).lanes.map(lane => lane.name), ["Question", "Sources", "Evidence", "Answer"]);
  const compare = boardLanes(["research", "board:compare"]);
  assert.equal(compare.template, "compare");
  assert.deepEqual(compare.lanes.map(lane => lane.x), [48, 380, 712, 1044], "the same columns the runtime files cards into");
  assert.equal(boardLanes(["board:nope"]).template, "explore");
  assert.ok(Object.values(BOARD_TEMPLATES).every(lanes => lanes.length === 4));
});
