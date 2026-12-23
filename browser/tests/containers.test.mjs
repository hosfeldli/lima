// Containers: the saved folder map, colours, which pages move in, and
// Forget on Close kept per container.
import assert from "node:assert/strict";
import test from "node:test";
import { afterMove, CONTAINER_COLORS, containerColor, containerName, firstTemporary, forgetPlan, joinsTemporary, movesIntoContainer, nextColor,
  parseContainers, siteKey } from "../overlay/lima/ui/containers.sys.mjs";
import { isFolderColor } from "../overlay/lima/ui/folder-colors.sys.mjs";

test("the saved map keeps folder ids with positive whole container ids", () => {
  assert.deepEqual(parseContainers('{"1796-12": 3, "1796-13": "4", "bad": 0, "neg": -2, "frac": 1.5, "": 7}'), { "1796-12": 3, "1796-13": 4 });
  assert.deepEqual(parseContainers(""), {});
  assert.deepEqual(parseContainers("{broken"), {});
  assert.deepEqual(parseContainers("[1, 2]"), {});
  assert.deepEqual(parseContainers("null"), {});
});

test("a new container takes the colour fewest others use, in order", () => {
  assert.equal(nextColor([]), "blue");
  assert.equal(nextColor(["blue"]), "purple");
  assert.equal(nextColor(["blue", "purple", "green", "orange", "red"]), "turquoise");
  assert.equal(nextColor(["blue", "purple", "green", "orange", "red", "turquoise", "pink", "yellow"]), "blue");
  assert.equal(nextColor(["blue", "blue", "purple"]), "green");
  assert.equal(nextColor(["cyan", "toolbar"]), "blue");
  // Every container colour is also a folder colour Lima draws.
  assert.deepEqual([...CONTAINER_COLORS].sort(), ["blue", "green", "orange", "pink", "purple", "red", "turquoise", "yellow"]);
  for (const color of CONTAINER_COLORS) assert.ok(isFolderColor(color), color);
});

test("colours and names fall back to something Lima can show", () => {
  assert.equal(containerColor("green"), "green");
  assert.equal(containerColor("pink"), "pink");
  assert.equal(containerColor("toolbar"), "blue");
  assert.equal(containerName("  Work   account "), "Work account");
  assert.equal(containerName(""), "New Container");
  assert.equal(containerName("x".repeat(200)).length, 80);
});

test("only web pages and blank tabs are reopened in a container", () => {
  assert.equal(movesIntoContainer("https://mail.example.com/inbox"), true);
  assert.equal(movesIntoContainer("http://127.0.0.1:8000/"), true);
  assert.equal(movesIntoContainer("about:blank"), true);
  assert.equal(movesIntoContainer("about:lima?note=1"), false);
  assert.equal(movesIntoContainer("about:preferences"), false);
  assert.equal(movesIntoContainer("file:///Users/me/a.pdf"), false);
  assert.equal(movesIntoContainer(null), false);
});

test("Forget on Close clears one container, and history once none has the site", () => {
  assert.equal(siteKey("shop.com", 0), "shop.com|0");
  assert.equal(siteKey("shop.com", "3"), "shop.com|3");
  // The last tab in container 2 closes while the default still has the site.
  assert.deepEqual(forgetPlan("shop.com", 2, ["shop.com|0", "news.com|2"]), { userContextId: 2, history: false });
  // Nothing open on the site anywhere: everything goes.
  assert.deepEqual(forgetPlan("shop.com", 0, ["news.com|0"]), { userContextId: 0, history: true });
  // Another tab in the same container is still on it: nothing yet.
  assert.equal(forgetPlan("shop.com", 2, ["shop.com|2"]), null);
  assert.equal(forgetPlan(null, 0, []), null);
  // A site that merely starts the same isn't the same site.
  assert.deepEqual(forgetPlan("shop.com", 1, ["shop.com.au|1"]), { userContextId: 1, history: true });
});

test("a new container's name is never one another container has", async () => {
  const { uniqueName } = await import("../overlay/lima/ui/containers.sys.mjs");
  assert.equal(uniqueName("New Container", []), "New Container");
  assert.equal(uniqueName("New Container", ["New Container"]), "New Container 2");
  assert.equal(uniqueName("New Container", ["new container", "New Container 2"]), "New Container 3");
  assert.equal(uniqueName("Work", ["New Container"]), "Work");
});

test("a tab opened from a container's folder joins its temporary tabs, and nothing else does", () => {
  // A link, ⌘-click, middle-click or window.open from a tab in Alice's folder.
  assert.equal(joinsTemporary(3, { userContextId: 3 }), true);
  // Links from tabs outside a container (or a container tab out of its folder) open as before.
  assert.equal(joinsTemporary(0, { userContextId: 0 }), false);
  assert.equal(joinsTemporary(0, { userContextId: 3 }), false);
  // A site rule that sent the page to another container wins.
  assert.equal(joinsTemporary(3, { userContextId: 5 }), false);
  assert.equal(joinsTemporary(3, { userContextId: 0 }), false);
  // Glance previews and split views stay Zen's; pinned, Essential and filed tabs are already somewhere.
  for (const kind of ["glance", "split", "pinned", "essential", "inFolder", "privateWindow"]) {
    assert.equal(joinsTemporary(3, { userContextId: 3, [kind]: true }), false, kind);
  }
  assert.equal(joinsTemporary("3", { userContextId: "3" }), true);
  assert.equal(joinsTemporary(undefined, { userContextId: 3 }), false);
});

test("the temporary section stays in one piece at the end of the container's folder", () => {
  const rows = (...spec) => spec.map(([id, temporary]) => ({ id, temporary }));
  // A temporary tab dragged above a kept one is kept.
  assert.deepEqual(afterMove(rows(["a", false], ["t1", true], ["b", false], ["t2", true]), "t1"), { keep: true });
  // Moving within the section, or to its very end, changes nothing.
  assert.equal(afterMove(rows(["a", false], ["t2", true], ["t1", true]), "t2"), null);
  assert.equal(afterMove(rows(["a", false], ["t1", true]), "t1"), null);
  // A kept tab dropped among the temporary ones goes back above them.
  assert.deepEqual(afterMove(rows(["a", false], ["t1", true], ["b", false], ["t2", true]), "b"), { before: "t1" });
  assert.deepEqual(afterMove(rows(["t1", true], ["sub", false]), "sub"), { before: "t1" });
  // Kept rows above the section, and rows that aren't there, are left alone.
  assert.equal(afterMove(rows(["b", false], ["a", false], ["t1", true]), "b"), null);
  assert.equal(afterMove(rows(["a", false]), "gone"), null);
  assert.equal(firstTemporary(rows(["a", false], ["t1", true], ["t2", true])), "t1");
  assert.equal(firstTemporary(rows(["a", false])), null);
});
