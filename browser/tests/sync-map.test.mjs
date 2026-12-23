import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMap, connectProblem, containerPlan, GROUP_PREFIX, linkID, linkRecord, linksText, macRecord, nodeID, planConnect,
  planDisconnect, presetOf, suggestions, SYNC_PRESETS, targetsFor } from "../overlay/lima/ui/sync-map.sys.mjs";
import { containerChannel, normalizeContainerChoice, SYNC_KINDS } from "../overlay/lima/ui/sync-kinds.sys.mjs";

const studio = macRecord("studio", { name: "Studio", containers: [{ name: "Work", color: "blue" }, { name: "Bank" }] });
const air = macRecord("air", { name: "Air", containers: [{ name: "Work" }, { name: "Clients" }, { name: "Money" }] });
const mini = macRecord("mini", { name: "Mini", containers: [{ name: "Work" }] });
const id = (mac, name) => nodeID(mac, "container", name);

test("a Mac's record is its name and its containers, each name once", () => {
  const record = macRecord("m", { name: " Studio ", containers: [{ name: "Bank", color: "green" }, { name: "bank" }, { name: "" }, { name: "Work" }] });
  assert.equal(record.i, "m");
  assert.deepEqual(record.v, { name: "Studio", containers: [{ name: "Bank", color: "green" }, { name: "Work" }] });
  assert.ok(!("spaces" in record.v), "Spaces are never on the map");
});

test("the map has only containers: Spaces older Lima sent, and their links, are left off", () => {
  // What a 6.5 Mac sent: Spaces, a main Space, a link to it and a same-name cut.
  const old = { i: "air", v: { name: "Air", spaces: [{ name: "Home" }, { name: "Work" }], containers: [{ name: "Money" }] } };
  const toSpace = { i: "x", v: { a: id("studio", "Bank"), b: nodeID("air", "space", "Home"), on: true } };
  const spaces = { i: "y", v: { a: nodeID("studio", "space", "Work"), b: nodeID("air", "space", "Work"), on: true } };
  const cut = { i: "z", v: { a: id("studio", "Work"), b: id("air", "Work"), on: false } };
  const map = buildMap([old], [toSpace, spaces, cut], "studio", studio.v);
  assert.deepEqual([...map.nodes.values()].map(node => node.type), ["container", "container", "container"]);
  assert.deepEqual(map.edges, [], "nothing links on its own, and nothing but container to container");
  assert.deepEqual(map.macs.map(mac => [mac.name, mac.me, mac.containers.length]), [["Studio", true, 2], ["Air", false, 1]]);
  assert.deepEqual(containerPlan(map).choices, {});
});

test("only a container links, to a container on another Mac", () => {
  const map = buildMap([air], [], "studio", studio.v);
  const node = key => map.nodes.get(key);
  assert.equal(connectProblem(node(id("studio", "Work")), node(id("studio", "Bank"))), "Link it to a container on another Mac.");
  assert.equal(connectProblem(node(id("studio", "Bank")), node(id("air", "Clients"))), null);
  assert.match(connectProblem(node(id("studio", "Bank")), { id: "air\u0001space\u0001Home", mac: "air", type: "space" }), /Only a container links/);
  assert.equal(connectProblem(node(id("studio", "Bank")), null), "That isn't on the map any more.");
  assert.throws(() => planConnect(map, id("studio", "Work"), id("studio", "Bank")), /another Mac/);
  const targets = targetsFor(map, id("studio", "Work"));
  assert.ok(targets.every(target => target.node.mac === "air" && target.node.type === "container" && !target.problem));
  assert.equal(targets.some(target => target.linked), false, "same names don't link on their own");
});

test("containers stay on their Mac until you link them; a link makes one channel on both", () => {
  assert.deepEqual(containerPlan(buildMap([air], [], "studio", studio.v)).choices, {});
  const same = linkRecord(id("studio", "Work"), id("air", "Work"), { cookies: true });
  const here = containerPlan(buildMap([air], [same], "studio", studio.v));
  const there = containerPlan(buildMap([studio], [same], "air", air.v));
  assert.deepEqual(here.choices, { Work: { mode: "map", channel: "c:work", cookies: true } });
  assert.deepEqual(there.choices.Work, here.choices.Work);
  const other = linkRecord(id("studio", "Bank"), id("air", "Money"));
  const a = containerPlan(buildMap([air], [other], "studio", studio.v)).choices.Bank;
  const b = containerPlan(buildMap([studio], [other], "air", air.v)).choices.Money;
  assert.equal(a.channel, b.channel);
  assert.ok(a.channel.startsWith(`c:${GROUP_PREFIX}`), "different names: the group's own channel");
  assert.equal(a.cookies, false);
});

test("three Macs in one group share one channel, and a name two groups share keeps them apart", () => {
  const links = [linkRecord(id("studio", "Work"), id("air", "Work")), linkRecord(id("air", "Work"), id("mini", "Work"))];
  const channels = [studio, air, mini].map(mac => containerPlan(buildMap([studio, air, mini].filter(other => other !== mac), links, mac.i, mac.v)).choices.Work.channel);
  assert.deepEqual(channels, ["c:work", "c:work", "c:work"]);
  // Studio's Work ↔ Air's Work, and a separate Mini Work ↔ Air's Clients: two groups with "work" in them.
  const two = [linkRecord(id("studio", "Work"), id("air", "Work")), linkRecord(id("mini", "Work"), id("air", "Clients"))];
  const one = containerPlan(buildMap([air, mini], two, "studio", studio.v)).choices.Work.channel;
  const other = containerPlan(buildMap([studio, air], two, "mini", mini.v)).choices.Work.channel;
  assert.notEqual(one, other);
});

test("two containers on one Mac in one group: only the first takes part, so they don't fight", () => {
  const links = [linkRecord(id("air", "Clients"), id("studio", "Bank")), linkRecord(id("air", "Money"), id("studio", "Bank"))];
  const plan = containerPlan(buildMap([studio], links, "air", air.v));
  assert.deepEqual(Object.keys(plan.choices), ["Clients"]);
});

test("unlinking deletes the link's record; a link can share sign-ins", () => {
  const link = linkRecord(id("studio", "Work"), id("air", "Work"), { cookies: true });
  const map = buildMap([air], [link], "studio", studio.v);
  const edge = map.edges[0];
  assert.equal(edge.cookies, true);
  assert.deepEqual(planDisconnect(map, edge.id), { put: [], remove: [edge.id] });
  assert.deepEqual(planDisconnect(map, "nothing"), { put: [], remove: [] });
  assert.deepEqual(planConnect(map, id("studio", "Work"), id("air", "Work")), { put: [], remove: [] }, "already linked");
  assert.equal(linkID(id("air", "Work"), id("studio", "Work")), edge.id, "either Mac names a link alike");
});

test("a link to a container no longer there is left off the map", () => {
  const gone = linkRecord(id("studio", "Old"), id("air", "Work"));
  assert.equal(buildMap([air], [gone], "studio", studio.v).edges.length, 0);
});

test("only map choices on a container channel count; older choices are off until you link", () => {
  assert.deepEqual(normalizeContainerChoice({ mode: "map", channel: "c:work", cookies: true }), { mode: "map", channel: "c:work", cookies: true });
  for (const choice of [{ mode: "map", channel: "main" }, { mode: "map", channel: "evil" }, { mode: "same" }, { mode: "other", target: "Work" },
    { mode: "main" }, null, undefined]) {
    assert.equal(normalizeContainerChoice(choice).mode, "off", JSON.stringify(choice));
    assert.equal(containerChannel("Work", choice), null);
  }
});

test("words for links, one-click suggestions and the presets", () => {
  const map = buildMap([air], [linkRecord(id("studio", "Bank"), id("air", "Money"))], "studio", studio.v);
  assert.equal(linksText(map, id("studio", "Bank")), "Money on Air");
  assert.equal(linksText(map, id("studio", "Work")), "Only on this Mac");
  assert.deepEqual(suggestions(map).map(item => [item.name, item.mac]), [["Work", "Air"]]);
  const kinds = SYNC_KINDS.map(kind => kind.id);
  for (const preset of SYNC_PRESETS) {
    assert.ok(preset.kinds.every(kind => kinds.includes(kind)), preset.id);
    assert.ok(!preset.kinds.includes("cookies"), "sign-ins are never part of a preset");
    assert.equal(presetOf(Object.fromEntries(kinds.map(kind => [kind, preset.kinds.includes(kind)])), kinds), preset.id);
  }
  assert.equal(presetOf({ notebook: true }, kinds), "custom");
});

test("a Mac's record carries what it syncs and its Lima, and the map keeps them", async () => {
  const { buildMap, macRecord } = await import("../overlay/lima/ui/sync-map.sys.mjs");
  const record = macRecord("m1", { name: "Air", containers: [], kinds: ["cookbook", "notebook", "bad kind!", "cookbook"], version: "6.5.10" });
  assert.deepEqual(record.v.kinds, ["cookbook", "notebook"]);
  assert.equal(record.v.version, "6.5.10");
  assert.equal(macRecord("m1", { version: "<b>" }).v.version, undefined);
  const map = buildMap([record, { i: "m2", v: { name: "Old", containers: [] } }], [], "m1");
  assert.deepEqual(map.macs.map(mac => [mac.name, mac.kinds, mac.version]), [["Air", ["cookbook", "notebook"], "6.5.10"], ["Old", null, ""]]);
});
