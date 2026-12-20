// The Shelf (Zen's Essentials): sorting keeps rows, and the name Lima uses.
import assert from "node:assert/strict";
import test from "node:test";
import { SHELF, SORTS, sameOrder, sortedShelf } from "../overlay/lima/ui/shelf.sys.mjs";

const tiles = [
  { id: "c", title: "Calendar", url: "https://calendar.google.com/", lastAccessed: 30 },
  { id: "g", title: "Gmail", url: "https://mail.google.com/", lastAccessed: 50 },
  { id: "a", title: "Apple Music", url: "https://music.apple.com/", lastAccessed: 10 },
  { id: "y", title: "YouTube", url: "https://www.youtube.com/", lastAccessed: 40, rowStart: true },
  { id: "n", title: "Netflix", url: "https://www.netflix.com/", lastAccessed: 20 },
];

test("sorting orders each row by itself", () => {
  assert.deepEqual(sortedShelf(tiles, "name"), ["a", "c", "g", "n", "y"]);
  assert.deepEqual(sortedShelf(tiles, "recent"), ["g", "c", "a", "y", "n"]);
  // By site: apple.com, google.com (calendar before mail by title), then the next row.
  assert.deepEqual(sortedShelf(tiles, "site"), ["a", "c", "g", "n", "y"]);
});

test("an unknown sort and a sort that changes nothing say so", () => {
  assert.deepEqual(sortedShelf(tiles, "colour"), tiles.map(tile => tile.id));
  assert.equal(sameOrder(["a", "b"], ["a", "b"]), true);
  assert.equal(sameOrder(["a", "b"], ["b", "a"]), false);
  assert.equal(sameOrder(["a"], ["a", "b"]), false);
});

test("names are case-blind and number-aware", () => {
  const order = sortedShelf([{ id: 1, title: "tab 10" }, { id: 2, title: "Tab 9" }, { id: 3, title: "alpha" }], "name");
  assert.deepEqual(order, [3, 2, 1]);
});

test("Lima calls Essentials the Shelf", () => {
  assert.equal(SHELF.name, "Shelf");
  assert.equal(SHELF.add, "Add to Shelf");
  assert.deepEqual(SORTS.map(([key]) => key), ["name", "site", "recent"]);
});
