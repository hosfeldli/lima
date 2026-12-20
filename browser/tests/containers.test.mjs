// Containers: the saved folder map, colours, which pages move in, and
// Forget on Close kept per container.
import assert from "node:assert/strict";
import test from "node:test";
import { CONTAINER_COLORS, containerColor, containerName, forgetPlan, movesIntoContainer, nextColor, parseContainers, siteKey }
  from "../overlay/lima/ui/containers.sys.mjs";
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
