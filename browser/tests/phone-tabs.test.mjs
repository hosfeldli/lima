// Your iPhone's tabs in an "iPhone" container on the Mac: the phone's
// channel, when a Mac makes or keeps the container, the Sync Map leaving it
// unlinked, and a page the phone moved on from following it in place.
import assert from "node:assert/strict";
import test from "node:test";
import { afterContainersChanged, parsePhones, phonesHeard, retargets, shouldMake, stoppedWords } from "../overlay/lima/ui/phone-tabs.sys.mjs";
import { containerChannel, containerTabRecords, normalizeContainerChoice, phoneChannel, phoneOfChannel, planTree, treeItems } from "../overlay/lima/ui/sync-kinds.sys.mjs";
import { buildMap, connectProblem, containerPlan, linksText, macRecord, suggestions } from "../overlay/lima/ui/sync-map.sys.mjs";

const PHONE = "0123456789abcdef0123";
const OTHER = "fedcba9876543210fedc";

test("a phone's channel is its handle, apart from every channel the map makes", () => {
  const channel = phoneChannel(PHONE);
  assert.equal(channel, `c:\u0002phone\u0001${PHONE}`);
  assert.equal(phoneOfChannel(channel), PHONE);
  for (const other of ["c:work", `c:\u0002mac\u0001container\u0001Work`, `c:\u0002phone\u0001short`, "", null]) assert.equal(phoneOfChannel(other), null, String(other));
  assert.equal(phoneChannel("not-a-handle"), null);
  assert.equal(phoneChannel(PHONE.toUpperCase()), null, "handles are lower-case hex");
});

test("a phone container's link follows the phone and is never a map link", () => {
  const choice = normalizeContainerChoice({ mode: "phone", phone: PHONE, channel: "c:anything" });
  assert.deepEqual(choice, { mode: "phone", channel: phoneChannel(PHONE), phone: PHONE }, "the channel always comes from the handle");
  assert.equal(containerChannel("iPhone", choice), phoneChannel(PHONE));
  assert.deepEqual(normalizeContainerChoice({ mode: "phone", phone: "nope" }), { mode: "off", channel: "" });
  // The map can't hand out a phone's channel to a container.
  assert.deepEqual(normalizeContainerChoice({ mode: "map", channel: phoneChannel(PHONE) }), { mode: "off", channel: "" });
  const records = containerTabRecords([{ name: "iPhone", choice, rows: [{ url: "https://example.org/a", title: "A", path: [] }] }]);
  assert.deepEqual(records.map(record => record.i), [phoneChannel(PHONE)], "the Mac sends its iPhone container's tree on the phone's channel");
});

test("the phones in sync.tabs.others are those that say so, with a real handle", () => {
  const heard = phonesHeard([
    { device: PHONE, name: "iPhone", phone: true, tabs: [] },
    { device: OTHER, name: "Studio", tabs: [] },
    { device: "bad", name: "iPhone", phone: true },
    { device: OTHER, name: "\u0001  ", phone: true },
  ]);
  assert.deepEqual(heard, [{ handle: PHONE, name: "iPhone", channel: phoneChannel(PHONE) }, { handle: OTHER, name: "iPhone", channel: phoneChannel(OTHER) }]);
});

test("a Mac makes a phone's container once, never after you deleted it, and again after the phone stopped", () => {
  const phoneContainer = { id: 7, choice: { mode: "phone", phone: PHONE, channel: phoneChannel(PHONE) } };
  assert.equal(shouldMake(PHONE, {}, []), true, "the first time it hears from the phone");
  assert.equal(shouldMake(PHONE, { [PHONE]: { id: 7 } }, [phoneContainer]), false, "it has one");
  assert.equal(shouldMake(PHONE, { [PHONE]: { off: true } }, []), false, "you deleted it");
  assert.equal(shouldMake(PHONE, { [PHONE]: { stopped: true } }, []), true, "the phone turned it off and on again");
  assert.equal(shouldMake(OTHER, { [PHONE]: { id: 7 } }, [phoneContainer]), true, "another phone gets its own");
  assert.equal(shouldMake("bad", {}, []), false);
});

test("deleting a phone's container turns it off on this Mac, and Undo turns it back on", () => {
  const deleted = afterContainersChanged({ [PHONE]: { id: 7 }, [OTHER]: { stopped: true } }, [3, 4]);
  assert.deepEqual(deleted, { [PHONE]: { off: true, was: 7 }, [OTHER]: { stopped: true } });
  assert.deepEqual(afterContainersChanged(deleted, [3, 4, 7]), { [PHONE]: { id: 7 }, [OTHER]: { stopped: true } });
  assert.deepEqual(afterContainersChanged({ [PHONE]: { id: 7 } }, [7]), { [PHONE]: { id: 7 } });
  // The pref keeps only what it may say.
  assert.deepEqual(parsePhones(JSON.stringify({ [PHONE]: { off: true, was: 7 }, [OTHER]: { id: "x" }, bad: { id: 3 } })), { [PHONE]: { off: true, was: 7 } });
  assert.deepEqual(parsePhones("not json"), {});
  assert.match(stoppedWords("iPhone").title, /^iPhone stopped showing its tabs here$/);
});

test("the Sync Map draws an iPhone's container with its mark and never links it", () => {
  const mac = macRecord("mac-a", { name: "Studio", containers: [{ name: "iPhone", color: "blue", phone: true }, { name: "Work" }] });
  assert.deepEqual(mac.v.containers, [{ name: "iPhone", color: "blue", phone: true }, { name: "Work" }]);
  const other = macRecord("mac-b", { name: "Air", containers: [{ name: "iPhone", phone: true }, { name: "Work" }] });
  const phoneA = "mac-a\u0001container\u0001iPhone", phoneB = "mac-b\u0001container\u0001iPhone";
  const map = buildMap([mac, other], [{ i: "x", v: { a: phoneA, b: phoneB, on: true } }], "mac-a");
  assert.equal(map.nodes.get(phoneA).phone, true);
  assert.equal(map.edges.length, 0, "a link to a phone's container is never drawn");
  assert.match(connectProblem(map.nodes.get(phoneA), map.nodes.get("mac-b\u0001container\u0001Work")), /follows the iPhone/);
  assert.deepEqual(suggestions(map).map(item => item.name), ["Work"], "two iPhone containers aren't offered as Link Them");
  assert.equal(linksText(map, phoneA), "Follows your iPhone");
  assert.deepEqual(containerPlan(map).choices, {}, "the map gives a phone's container no channel");
});

test("a page the phone moved on from in the same place follows it here, when it's open here", () => {
  const local = treeItems([
    { url: "https://example.org/one", title: "One", path: [] },
    { url: "https://example.org/two", title: "Two", path: [] },
    { url: "https://example.org/three", title: "Three", path: [] },
  ]);
  // On the phone, the second tab went to another page; the third closed.
  const synced = { items: treeItems([{ url: "https://example.org/one", title: "One", path: [] }, { url: "https://example.org/two-next", title: "Two next", path: [] }]),
    removed: ["https://example.org/two", "https://example.org/three"] };
  const plan = planTree(local, synced);
  const pairs = retargets(local, plan, new Set(["https://example.org/two", "https://example.org/three"]));
  assert.deepEqual(pairs.map(pair => [pair.from.url, pair.to.url]), [["https://example.org/two", "https://example.org/two-next"]]);
  assert.deepEqual(retargets(local, plan, new Set()), [], "a page never opened here closes and the new one opens, as in any linked container");
});
