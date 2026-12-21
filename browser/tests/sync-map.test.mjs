import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMap, connectProblem, containerPlan, GROUP_PREFIX, linkID, linkRecord, linksText, macRecord, nodeID, planConnect,
  planDisconnect, presetOf, aliasChange, spaceAliases, spaceKeys, suggestions, SYNC_PRESETS, targetsFor } from "../overlay/lima/ui/sync-map.sys.mjs";
import { containerChannel, normalizeContainerChoice, SYNC_KINDS } from "../overlay/lima/ui/sync-kinds.sys.mjs";

const studio = macRecord("studio", { name: "Studio", spaces: [{ name: "Home" }, { name: "Work" }, { name: "Recipes" }], containers: [{ name: "Work", color: "blue" }, { name: "Bank" }] });
const air = macRecord("air", { name: "Air", spaces: [{ name: "Personal" }, { name: "Work" }, { name: "Cooking" }], containers: [{ name: "Work" }, { name: "Clients" }] });
const mini = macRecord("mini", { name: "Mini", spaces: [{ name: "Home" }], containers: [] });
const id = (mac, type, name) => nodeID(mac, type, name);

test("a Mac's record keeps its Spaces in order and each name once", () => {
  const record = macRecord("m", { name: " Studio ", spaces: [{ name: "Home", icon: "🏠" }, { name: "home" }, { name: "" }, { name: "Work" }], containers: [{ name: "Bank", color: "green" }] });
  assert.equal(record.i, "m");
  assert.deepEqual(record.v, { name: "Studio", spaces: [{ name: "Home", icon: "🏠" }, { name: "Work" }], containers: [{ name: "Bank", color: "green" }] });
});

test("Spaces with the same name on two Macs are linked, as Lima always synced them", () => {
  const map = buildMap([air], [], "studio", studio.v);
  assert.deepEqual(map.macs.map(mac => [mac.name, mac.me]), [["Studio", true], ["Air", false]]);
  assert.deepEqual(map.edges.map(edge => [edge.by, edge.id]), [["name", linkID(id("studio", "space", "Work"), id("air", "space", "Work"))]]);
  assert.equal(map.macs[0].spaces[0].main, true);
  // Keys stay the names 6.4 sent, so nothing moves.
  assert.deepEqual(spaceKeys(map), { Home: "Home", Work: "Work", Recipes: "Recipes" });
});

test("a Space you link with a differently named one shares a key with it on every Mac", () => {
  const link = linkRecord(id("studio", "space", "Recipes"), id("air", "space", "Cooking"));
  const here = spaceKeys(buildMap([air], [link], "studio", studio.v));
  const there = spaceKeys(buildMap([studio], [link], "air", air.v));
  assert.ok(here.Recipes.startsWith(GROUP_PREFIX));
  assert.equal(here.Recipes, there.Cooking);
  assert.equal(here.Work, "Work");
  assert.equal(there.Work, "Work");
});

test("cutting a same-name link keeps that Space on its Mac, and connecting again brings it back", () => {
  const map = buildMap([air], [], "studio", studio.v);
  const plan = planDisconnect(map, map.edges[0].id);
  assert.equal(plan.put[0].v.on, false);
  const cut = buildMap([air], plan.put, "studio", studio.v);
  assert.equal(cut.edges.length, 0);
  assert.equal(spaceKeys(cut).Work, null);
  assert.equal(spaceKeys(buildMap([studio], plan.put, "air", air.v)).Work, null);
  const again = planConnect(cut, id("studio", "space", "Work"), id("air", "space", "Work"));
  assert.deepEqual(again, { put: [], remove: [plan.put[0].i] });
});

test("a Space only this Mac has still travels under its name, for a Mac not on the map yet", () => {
  assert.equal(spaceKeys(buildMap([], [], "studio", studio.v)).Recipes, "Recipes");
});

test("three Macs: one link joins a group, and a name two groups share takes the group's own key", () => {
  // Mini's Home and Studio's Home link by name; Air's Personal is drawn to Studio's Home.
  const link = linkRecord(id("studio", "space", "Home"), id("air", "space", "Personal"));
  const keys = [studio, air, mini].map(mac => spaceKeys(buildMap([studio, air, mini].filter(other => other !== mac), [link], mac.i, mac.v)));
  assert.equal(keys[0].Home, keys[1].Personal);
  assert.equal(keys[0].Home, keys[2].Home);
});

test("what can link to what, in plain words", () => {
  const map = buildMap([air], [], "studio", studio.v);
  const node = key => map.nodes.get(key);
  assert.equal(connectProblem(node(id("studio", "space", "Home")), node(id("studio", "space", "Work"))), "Connect it to something on another Mac.");
  assert.equal(connectProblem(node(id("studio", "container", "Bank")), node(id("air", "space", "Work"))), "A container connects to another container, or to a Mac's main Space.");
  assert.equal(connectProblem(node(id("studio", "container", "Bank")), node(id("air", "space", "Personal"))), null);
  assert.equal(connectProblem(node(id("studio", "container", "Bank")), node(id("air", "container", "Clients"))), null);
  assert.throws(() => planConnect(map, id("studio", "space", "Home"), id("studio", "space", "Work")), /another Mac/);
  const targets = targetsFor(map, id("studio", "space", "Work"));
  assert.ok(targets.every(target => target.node.mac === "air"));
  assert.equal(targets.find(target => target.node.name === "Work" && target.node.type === "space").linked, true);
});

test("containers stay on their Mac until you link them; a link makes one channel on both", () => {
  assert.deepEqual(containerPlan(buildMap([air], [], "studio", studio.v)).choices, {});
  const same = linkRecord(id("studio", "container", "Work"), id("air", "container", "Work"), { cookies: true });
  const here = containerPlan(buildMap([air], [same], "studio", studio.v));
  const there = containerPlan(buildMap([studio], [same], "air", air.v));
  assert.deepEqual(here.choices, { Work: { mode: "map", channel: "c:work", cookies: true } });
  assert.deepEqual(there.choices.Work, here.choices.Work);
  // The channel a 6.5 "same container" choice used.
  assert.equal(containerChannel("Work", here.choices.Work), containerChannel("Work", { mode: "same" }));
  const other = linkRecord(id("studio", "container", "Bank"), id("air", "container", "Clients"));
  const a = containerPlan(buildMap([air], [other], "studio", studio.v)).choices.Bank;
  const b = containerPlan(buildMap([studio], [other], "air", air.v)).choices.Clients;
  assert.equal(a.channel, b.channel);
  assert.equal(a.cookies, false);
});

test("a container linked with a main Space shares the main channel, and that Mac's main Space joins in", () => {
  const link = linkRecord(id("studio", "container", "Bank"), id("air", "space", "Personal"), { cookies: true });
  const here = containerPlan(buildMap([air], [link], "studio", studio.v));
  const there = containerPlan(buildMap([studio], [link], "air", air.v));
  assert.deepEqual(here, { choices: { Bank: { mode: "map", channel: "main", cookies: false } }, mainLinked: false });
  assert.deepEqual(there, { choices: {}, mainLinked: true });
});

test("a link to something no longer there is left off the map", () => {
  const gone = linkRecord(id("studio", "container", "Old"), id("air", "container", "Work"));
  assert.equal(buildMap([air], [gone], "studio", studio.v).edges.length, 1);
});

test("removing a drawn link deletes its record; sign-ins only between two containers", () => {
  const link = linkRecord(id("studio", "container", "Work"), id("air", "container", "Work"));
  const map = buildMap([air], [link], "studio", studio.v);
  const edge = map.edges.find(item => item.by === "drawn");
  assert.deepEqual(planDisconnect(map, edge.id), { put: [], remove: [edge.id] });
  const space = linkRecord(id("studio", "space", "Home"), id("air", "space", "Personal"), { cookies: true });
  assert.equal(buildMap([air], [space], "studio", studio.v).edges.find(item => item.by === "drawn").cookies, false);
});

test("map choices are container choices sync understands", () => {
  assert.deepEqual(normalizeContainerChoice({ mode: "map", channel: "c:work", cookies: true }), { mode: "map", target: "", channel: "c:work", cookies: true });
  assert.deepEqual(normalizeContainerChoice({ mode: "map", channel: "main", cookies: true }), { mode: "map", target: "", channel: "main", cookies: false });
  assert.equal(normalizeContainerChoice({ mode: "map", channel: "evil" }).mode, "off");
});

test("words for links, one-click suggestions and the presets", () => {
  const map = buildMap([air], [], "studio", studio.v);
  assert.equal(linksText(map, id("studio", "space", "Work")), "Work on Air");
  assert.equal(linksText(map, id("studio", "container", "Bank")), "Only on this Mac");
  assert.deepEqual(suggestions(map).map(item => [item.name, item.mac]), [["Work", "Air"]]);
  const kinds = SYNC_KINDS.map(kind => kind.id);
  for (const preset of SYNC_PRESETS) {
    assert.ok(preset.kinds.every(kind => kinds.includes(kind)), preset.id);
    assert.ok(!preset.kinds.includes("cookies"), "sign-ins are never part of a preset");
    assert.equal(presetOf(Object.fromEntries(kinds.map(kind => [kind, preset.kinds.includes(kind)])), kinds), preset.id);
  }
  assert.equal(presetOf({ notebook: true }, kinds), "custom");
});

test("until a linked Mac sends under the group's key, what it sent under its Space's name lands in the Space here", () => {
  const link = linkRecord(id("studio", "space", "Recipes"), id("air", "space", "Cooking"));
  const map = buildMap([air], [link], "studio", studio.v);
  const keys = spaceKeys(map);
  const aliases = spaceAliases(map, keys);
  assert.deepEqual(Object.values(aliases), [keys.Recipes]);
  const pinned = aliasChange("pinned", { k: "pinned", i: "Cooking", d: "air", v: { items: [] } }, aliases);
  assert.equal(pinned.i, keys.Recipes);
  // Only from the Mac that has that Space: another Mac's "Cooking" is its own.
  assert.equal(aliasChange("pinned", { k: "pinned", i: "Cooking", d: "mini", v: {} }, aliases).i, "Cooking");
  const folder = aliasChange("folders", { k: "folders", i: "Cooking\u0001Soups", d: "air", v: { space: "Cooking", path: ["Soups"] } }, aliases);
  assert.deepEqual([folder.i, folder.v.space], [`${keys.Recipes}\u0001Soups`, keys.Recipes]);
  // Spaces linked by name need no alias.
  assert.ok(!Object.keys(aliases).some(key => key.endsWith("\u0001Work")));
});
