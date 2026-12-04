import { test } from "node:test";
import assert from "node:assert/strict";
import { CalcGraph } from "../overlay/lima/ui/calc-graph.sys.mjs";
import { evaluateTable } from "../overlay/lima/ui/rich-content.js";

test("changing one cell recalculates only what depends on it", () => {
  const graph = new CalcGraph();
  const rows = [
    ["Item", "Qty", "Price", "Total"],
    ["Flour", "2", "1.50", "=qty * price"],
    ["Eggs", "12", "0.25", "=B3*C3"],
    ["Milk", "1", "0.90", "=B4*C4"],
    ["Sum", "", "", "=sum(D2:D4)"],
  ];
  const first = evaluateTable(rows, {}, graph);
  assert.equal(first.values[4][3], 6.9);
  assert.ok(first.recomputed.length >= 20, "everything is calculated the first time");

  // Nothing changed: nothing is calculated.
  assert.deepEqual(evaluateTable(rows, {}, graph).recomputed, []);

  // Eggs' quantity changes: that cell, its row's total and the sum.
  rows[2][1] = "6";
  const edit = evaluateTable(rows, {}, graph);
  assert.deepEqual([...edit.recomputed].sort(), ["B3", "D3", "D5"]);
  assert.equal(edit.values[2][3], 1.5);
  assert.equal(edit.values[4][3], 5.4);
  assert.equal(edit.values[1][3], 3, "other rows keep their results");

  // A note value only its users follow.
  const taxed = [["Net", "Gross"], ["10", "=A2 * (1 + tax)"], ["5", "=A3 * 2"]];
  const g2 = new CalcGraph();
  evaluateTable(taxed, { tax: 0.2 }, g2);
  const after = evaluateTable(taxed, { tax: 0.5 }, g2);
  assert.deepEqual(after.recomputed, ["B2"]);
  assert.equal(after.values[1][1], 15);
});

test("a loop names its cells and what waits on it, and clears when broken", () => {
  const graph = new CalcGraph();
  const rows = [["A", "B", "C"], ["=B2 + 1", "=A2 * 2", "=A2 + 100"]];
  let result = evaluateTable(rows, {}, graph);
  assert.match(result.errors[1][0], /^Circular: (A2 → B2 → A2|B2 → A2 → B2)$/);
  assert.match(result.errors[1][1], /^Circular/);
  assert.match(result.errors[1][2], /^Circular: needs A2/);
  assert.equal(result.values[1][2], null);
  rows[1][1] = "4";
  result = evaluateTable(rows, {}, graph);
  assert.deepEqual(result.errors.flat().filter(Boolean), []);
  assert.equal(result.values[1][0], 5);
  assert.equal(result.values[1][2], 105);
  // A cell that refers to itself is a loop of one.
  assert.match(evaluateTable([["A"], ["=A2 + 1"]]).errors[1][0], /^Circular: A2 → A2$/);
  // A reference outside the table says so.
  assert.match(evaluateTable([["A"], ["=Z9 + 1"]]).errors[1][0], /no cell Z9/);
});

test("removed rows drop out of the graph", () => {
  const graph = new CalcGraph();
  const rows = [["N"], ["1"], ["2"], ["=sum(A2:A3)"]];
  assert.equal(evaluateTable(rows, {}, graph).values[3][0], 3);
  const shorter = [["N"], ["1"], ["=sum(A2:A3)"]];
  const result = evaluateTable(shorter, {}, graph);
  assert.equal(result.values[2][0], 1);
  assert.ok(!graph.ids().includes("A4"));
});

test("the graph computes in dependency order whatever order cells are defined", () => {
  const graph = new CalcGraph();
  graph.define("c", { key: "c", deps: ["b"], compute: get => get("b") + 1 });
  graph.define("b", { key: "b", deps: ["a"], compute: get => get("a") * 2 });
  graph.define("a", { key: "a1", value: 3 });
  assert.deepEqual(graph.recalc(), ["a", "b", "c"]);
  assert.equal(graph.value("c"), 7);
  graph.define("a", { key: "a2", value: 4 });
  assert.deepEqual(graph.recalc(), ["a", "b", "c"]);
  assert.equal(graph.value("c"), 9);
  graph.define("d", { key: "d", deps: ["a"], compute: () => { throw new Error("nope"); } });
  graph.recalc();
  assert.equal(graph.error("d"), "nope");
  assert.equal(graph.value("c"), 9);
});
