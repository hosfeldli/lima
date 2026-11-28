import assert from "node:assert/strict";
import test from "node:test";
import { elapsed, layoutTask, stateGroup } from "../overlay/lima/ui/agent-graph.sys.mjs";

const child = (id, extra = {}) => ({ id, title: id, role: "research", state: "running", dependsOn: [], events: [], ...extra });

test("parallel agents share a column; dependents sit to the right", () => {
  const record = { task: { id: "root", state: "running", events: [] }, children: [child("a"), child("b"), child("c", { dependsOn: ["a", "b"] }), child("d", { dependsOn: ["c"] })] };
  const layout = layoutTask(record);
  const at = Object.fromEntries(layout.nodes.map(node => [node.id, [node.column, node.row]]));
  assert.deepEqual(at, { root: [0, 0], a: [1, 0], b: [1, 1], c: [2, 0], d: [3, 0] });
  assert.deepEqual(layout.edges.map(edge => `${edge.from}>${edge.to}:${edge.kind}`).sort(),
    ["a>c:dependency", "b>c:dependency", "c>d:dependency", "root>a:delegation", "root>b:delegation"]);
});

test("states group for the map, approvals stand out", () => {
  assert.equal(stateGroup({ state: "queued" }), "waiting");
  assert.equal(stateGroup({ state: "blocked", attention: { needsUser: true } }), "attention");
  assert.equal(stateGroup({ state: "completed_with_warnings" }), "done");
  const filtered = layoutTask({ task: { id: "r", state: "running" }, children: [child("a"), child("b", { state: "completed" })] }, { filter: "done" });
  assert.deepEqual(filtered.nodes.map(node => node.id), ["r", "b"]);
});

test("large graphs fold agents of one role into a group", () => {
  const children = Array.from({ length: 10 }, (_, index) => child(`r${index}`));
  const layout = layoutTask({ task: { id: "root", state: "running" }, children });
  assert.equal(layout.nodes.filter(node => node.group).length, 1);
  assert.equal(layout.nodes.find(node => node.group).group.members.length, 10);
  assert.equal(elapsed({ startedAt: 0, finishedAt: 75 * 60000 }), "1h 15m");
});
