import assert from "node:assert/strict";
import test from "node:test";
import { circularResults, conditionTone, evaluateTable, parseValueSource, sharedCalculation, valueSource } from "../overlay/lima/ui/rich-content.js";

test("inputs keep a currency, percent or unit with their value", () => {
  const price = parseValueSource("price := 12.5 as $");
  assert.equal(price.kind, "number");
  assert.equal(price.format, "$");
  assert.equal(valueSource(price, 14), "price := 14 as $");
  const rate = parseValueSource("rate := 5 in 0..20 as %");
  assert.equal(rate.kind, "slider");
  assert.equal(valueSource(rate, 7), "rate := 7 in 0..20 as %");
  assert.equal(parseValueSource("weight := 2 as kg").format, "kg");
  assert.equal(parseValueSource("guests := 4").format, undefined, "plain inputs are unchanged");
});

test("conditional formatting picks the first rule that holds", () => {
  const spec = parseValueSource("balance as $ | red < 0 | green >= goal");
  assert.equal(spec.kind, "result");
  assert.equal(spec.format, "$");
  assert.deepEqual(spec.rules, [{ tone: "red", op: "<", formula: "0" }, { tone: "green", op: ">=", formula: "goal" }]);
  assert.equal(conditionTone(-5, spec.rules, { goal: 100 }), "red");
  assert.equal(conditionTone(150, spec.rules, { goal: 100 }), "green");
  assert.equal(conditionTone(50, spec.rules, { goal: 100 }), "");
  assert.equal(parseValueSource("a | b").rules, undefined, "a | that isn't a rule is left alone");
});

test("units, percentages and dates use Search's calculator", () => {
  const now = new Date(2026, 11, 3);
  assert.ok(Math.abs(sharedCalculation("5 km in mi").value - 3.10686) < 1e-4);
  assert.ok(Math.abs(sharedCalculation("distance km in mi", { distance: 10 }).value - 6.21371) < 1e-4, "note names go in first");
  assert.equal(sharedCalculation("15% of 80").value, 12);
  assert.equal(sharedCalculation("days until dec 25", {}, now).value, 22);
  assert.equal(sharedCalculation("today + 45 days", {}, now).date, true);
  assert.equal(sharedCalculation("hello there"), null);
});

test("table formulas use cells, ranges, column names and the note's values", () => {
  const rows = [
    ["Item", "Qty", "Price", "Total"],
    ["Flour", "2", "1.50", "=qty * price"],
    ["Eggs", "12", "0.25", "=B3*C3"],
    ["Sum", "", "", "=sum(D2:D3)"],
    ["Taxed", "", "", "=D4 * (1 + tax)"],
  ];
  const { values, errors } = evaluateTable(rows, { tax: 0.1 });
  assert.equal(values[1][3], 3);
  assert.equal(values[2][3], 3);
  assert.equal(values[3][3], 6);
  assert.ok(Math.abs(values[4][3] - 6.6) < 1e-9);
  assert.equal(errors.flat().filter(Boolean).length, 0);
  const loop = evaluateTable([["A", "B"], ["=B2", "=A2"]]);
  assert.match(loop.errors[1][0], /^Circular/);
  assert.match(evaluateTable([["A"], ["=nothing + 1"]]).errors[1][0], /Nothing is named/);
});

test("results that need each other say which loop it is", () => {
  const items = ["a = b + 1", "b = c * 2", "c = a - 3", "d = missing + 1"].map(source => ({ spec: parseValueSource(source) }));
  const loops = circularResults(items);
  assert.equal(loops.get(items[0]), "Circular: a → b → c → a");
  assert.equal(loops.has(items[3]), false, "a missing name isn't a loop");
});
