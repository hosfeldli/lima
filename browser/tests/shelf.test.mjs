// The Shelf (Zen's Essentials): sorting keeps sections, how sections move, save and undo, and the name Lima uses.
import assert from "node:assert/strict";
import test from "node:test";
import { SHELF, SORTS, changeSection, hasSections, layOut, makeSection, moveSection, moveTiles, orderOf, parseStart, readShelf, reconcileShelf, rejoin,
  removeSection, restoreShelf, sameOrder, sectionLabel, shelfRoom, sortedShelf, startValue, startsOf, tidyShelf } from "../overlay/lima/ui/shelf.sys.mjs";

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

// Sections. A Shelf written short: "ab|Work:cd|-:e" is two loose tiles, an
// open section called Work, and a closed one with no name.
const build = text => tidyShelf(text.split("|").map((part, index) => {
  const [head, body] = part.includes(":") ? part.split(":") : [null, part];
  return makeSection({ key: `k${index}`, headed: head !== null, closed: !!head?.startsWith("-"), name: head?.replace("-", "") ?? "", tiles: [...body] });
}));
const show = shelf => shelf.map(section => `${section.headed ? `${section.closed ? "-" : ""}${section.name}:` : ""}${section.tiles.join("")}`).join("|");

test("today's row starts load as sections with no name, losing nothing", () => {
  const shelf = readShelf([["a", ""], ["b", ""], ["c", "1"], ["d", ""], ["e", "1"]]);
  assert.equal(show(shelf), "ab|:cd|:e");
  // A row start on the very first tile never made a row.
  assert.equal(show(readShelf([["a", "1"], ["b", ""]])), "ab");
  assert.equal(hasSections(readShelf([["a", "1"], ["b", ""]])), false);
  assert.equal(show(readShelf([["a", "not json"], ["b", null]])), "ab");
});

test("a section is saved on its first tile and reads back the same", () => {
  const shelf = build("ab|Work:cd|-Home:e");
  const values = startsOf(shelf);
  assert.deepEqual([...values.keys()], ["c", "e"]);
  assert.deepEqual(readShelf(orderOf(shelf).map(id => [id, values.get(id)])).map(({ key, name, closed, tiles }) => [key, name, closed, tiles.join("")]).slice(1),
    [["k1", "Work", false, "cd"], ["k2", "Home", true, "e"]]);
  // A section can be the first thing on the Shelf, named or not.
  const top = build(":ab|Work:c");
  assert.equal(show(readShelf(orderOf(top).map(id => [id, startsOf(top).get(id)]))), ":ab|Work:c");
});

test("a section passes to its next tile when the first one goes", () => {
  const shelf = build("ab|Work:cd|Home:e");
  assert.equal(show(reconcileShelf(shelf, [..."abde"])), "ab|Work:d|Home:e");
  assert.equal(startsOf(reconcileShelf(shelf, [..."abde"])).get("d"), startValue({ key: "k1", name: "Work" }));
  // The last tile takes the section with it.
  assert.equal(show(reconcileShelf(shelf, [..."abcd"])), "ab|Work:cd");
  // Brought back, a tile takes its place at the head of its section again.
  const back = reconcileShelf(reconcileShelf(shelf, [..."abde"]), [..."abcde"], { starts: new Map([["c", parseStart(startsOf(shelf).get("c"))]]) });
  assert.equal(show(back), "ab|Work:cd|Home:e");
  const gone = reconcileShelf(reconcileShelf(shelf, [..."abcd"]), [..."abcde"], { starts: new Map([["e", parseStart(startsOf(shelf).get("e"))]]) });
  assert.equal(show(gone), "ab|Work:cd|Home:e");
  assert.equal(gone[2].key, "k2");
});

test("a tile Zen moved joins the section it landed in", () => {
  const shelf = build("ab|Work:cd|Home:e");
  assert.equal(show(reconcileShelf(shelf, [..."acbde"], { moved: new Set("b") })), "a|Work:cbd|Home:e");
  assert.equal(show(reconcileShelf(shelf, [..."cabde"], { moved: new Set("c") })), "cab|Work:d|Home:e");
  assert.equal(show(reconcileShelf(shelf, [..."abdce"], { moved: new Set("c") })), "ab|Work:dc|Home:e");
  // One tile a section, and the moved one is known.
  assert.equal(show(reconcileShelf(build("ab|Work:c"), [..."acb"], { moved: new Set("b") })), "a|Work:cb");
  // A new tile at the end joins the last section; on an empty Shelf it's loose.
  assert.equal(show(reconcileShelf(shelf, [..."abcdef"])), "ab|Work:cd|Home:ef");
  assert.equal(show(reconcileShelf([], [..."ab"])), "ab");
});

test("reconciling never loses or repeats a tile", () => {
  let seed = 7;
  const random = limit => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % limit; };
  let shelf = build("abc|Work:def|-Home:gh|:ij");
  for (let turn = 0; turn < 500; turn++) {
    const order = orderOf(shelf);
    const id = order[random(order.length)];
    const rest = order.filter(other => other !== id);
    rest.splice(random(rest.length + 1), 0, id);
    shelf = reconcileShelf(shelf, rest, { moved: new Set([id]) });
    assert.deepEqual(orderOf(shelf), rest);
    assert.ok(shelf.every((section, index) => section.tiles.length && (section.headed || index === 0)));
    if (shelf.length < 3) shelf = moveTiles(shelf, [orderOf(shelf)[0]], { name: "New" });
  }
});

test("tiles move between sections, and into a new one", () => {
  const shelf = build("ab|Work:cd|Home:e");
  assert.equal(show(moveTiles(shelf, ["a"], { index: 1, before: "d" })), "b|Work:cad|Home:e");
  assert.equal(show(moveTiles(shelf, ["e"], { index: 0 })), "abe|Work:cd");
  assert.equal(show(moveTiles(shelf, ["c", "a"], { index: 2, before: "e" })), "b|Work:d|Home:cae");
  assert.equal(show(moveTiles(shelf, ["c"], { index: 1, before: "c" })), show(shelf));
  assert.equal(show(moveTiles(shelf, ["b", "c"], { name: "Trip" })), "a|Work:d|Home:e|Trip:bc");
  assert.equal(show(shelf), "ab|Work:cd|Home:e");
});

test("sections move as a whole, below the tiles with no header", () => {
  const shelf = build("a|Work:b|Home:c|Trip:d");
  assert.equal(show(moveSection(shelf, 3, 1)), "a|Trip:d|Work:b|Home:c");
  assert.equal(show(moveSection(shelf, 1, 4)), "a|Home:c|Trip:d|Work:b");
  assert.equal(show(moveSection(shelf, 3, 0)), "a|Trip:d|Work:b|Home:c");
  assert.equal(show(moveSection(shelf, 0, 2)), show(shelf));
  assert.equal(show(moveSection(shelf, 1, 2)), show(shelf));
});

test("removing a section keeps its tiles in sight", () => {
  assert.equal(show(removeSection(build("a|Work:b|Home:c"), "k2")), "a|Work:bc");
  assert.equal(show(removeSection(build("a|-Work:b|Home:c"), "k2")), "a|Work:bc");
  assert.equal(show(removeSection(build("Work:b|Home:c"), "k0")), "b|Home:c");
  assert.equal(show(changeSection(build("a|Work:b"), "k1", { name: "  Day   job ", closed: true })), "a|-Day job:b");
});

test("undo brings back the sections, keeping what changed since", () => {
  const before = build("ab|Work:cd|Home:e");
  // d was closed and f added since.
  assert.equal(show(restoreShelf(before, build("abc||Home:ef"))), "ab|Work:c|Home:ef");
  assert.equal(show(restoreShelf(build("ab"), build("a|Work:b"))), "ab");
});

test("headers get room above the tile they lead to", () => {
  const plain = layOut(build("abc"));
  assert.deepEqual([plain.tiles.size, plain.heads.length, plain.hidden.length, plain.tail], [0, 0, 0, 0]);
  const shelf = build("ab|-Work:cd|Home:e|-Trip:fg");
  const closed = layOut(shelf);
  assert.deepEqual([...closed.tiles], [["e", 2]]);
  assert.deepEqual(closed.heads, [{ key: "k1", tile: "e", up: 2 }, { key: "k2", tile: "e", up: 1 }, { key: "k3", tile: null, up: 0 }]);
  assert.deepEqual([closed.hidden.join(""), closed.tail], ["cdfg", 1]);
  // The tile you're on stays under its closed section's header.
  const on = layOut(shelf, id => id === "d");
  assert.deepEqual([...on.tiles], [["d", 1], ["e", 1]]);
  assert.equal(on.hidden.join(""), "cfg");
});

test("sections without a name go by their place, and a full Shelf says so", () => {
  const shelf = build("a|:b|Work:c|:d");
  assert.deepEqual(shelf.map((_, index) => sectionLabel(shelf, index)), ["Top of the Shelf", "Section 1", "Work", "Section 3"]);
  assert.equal(shelfRoom(3, 4, 18).fits, true);
  assert.deepEqual(shelfRoom(10, 12, 18), { fits: false, room: 6, words: "The Shelf holds 18 tiles and has room for 6" });
});

test("a first tile brought back at the end goes to the front of its section", () => {
  const shelf = build("a|Work:cd|Home:e");
  const start = parseStart(startValue(shelf[1]));
  const without = reconcileShelf(shelf, [..."ade"]);
  const starts = new Map([["c", start]]);
  const back = reconcileShelf(without, [..."adec"], { starts });
  assert.equal(show(rejoin(back, starts)), "a|Work:cd|Home:e");
  const settled = rejoin(back, starts);
  assert.equal(rejoin(settled, starts), settled);
  // With its section gone, it brings the section back instead.
  const gone = reconcileShelf(build("a"), [..."ac"], { starts });
  assert.equal(rejoin(gone, starts), gone);
  assert.equal(show(gone), "a|Work:c");
});
