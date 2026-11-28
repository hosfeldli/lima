import assert from "node:assert/strict";
import test from "node:test";
import { evaluateFormula, formatValue, parseValueSource, todayNumber, valueSource, valuesInMarkdown } from "../overlay/lima/ui/rich-content.js";

test("dates are values you can change and do arithmetic with", () => {
  const trip = parseValueSource("trip := 2026-12-24");
  assert.equal(trip.kind, "date");
  assert.equal(valueSource(trip, trip.value + 1), "trip := 2026-12-25");
  assert.equal(evaluateFormula("trip - date(2026, 11, 28)", { trip: trip.value }), 26);
  assert.equal(evaluateFormula("weekday(date(2026, 11, 28))", {}), 6, "Saturday");
  assert.equal(evaluateFormula("today", {}), todayNumber());
  assert.match(formatValue(trip.value, "date"), /Dec 24, 2026/);
  assert.equal(parseValueSource("trip := 2026-02-30").kind, "result", "an impossible date isn't a date");
});

test("progress, buttons and linked values parse into their own blocks", () => {
  assert.deepEqual(parseValueSource("done / tasks as progress"), { kind: "result", name: null, formula: "done / tasks", format: "progress" });
  assert.equal(formatValue(1.4, "progress"), "100%");
  assert.deepEqual(parseValueSource('button "Reset": guests = 4'), { kind: "button", label: "Reset", target: "guests", formula: "4" });
  assert.deepEqual(parseValueSource('budget := from "Trip plan"'), { kind: "linked", name: "budget", note: "Trip plan", value: NaN });
});

test("another note's values include its named results, in any order", () => {
  assert.deepEqual(valuesInMarkdown("{{each = budget / guests}} {{guests := 4 in 1..12}} `{{nope := 1}}` {{budget := 120}} {{when := 2026-01-01}}"),
    { guests: 4, budget: 120, each: 30, when: parseValueSource("when := 2026-01-01").value });
});

test("formulas can't reach anything but numbers and the note's names", () => {
  for (const source of ["constructor", "fetch(1)", "__proto__", "this.x", "a.b"]) assert.throws(() => evaluateFormula(source, {}), source);
});

test("live values name an https address and a path, and never fetch by themselves", () => {
  assert.deepEqual(parseValueSource('rate := live "https://api.example.com/r.json" at rates.EUR'),
    { kind: "live", name: "rate", url: "https://api.example.com/r.json", path: "rates.EUR", value: NaN });
  assert.equal(parseValueSource('rate := live "http://insecure.example.com"').kind, "result", "https only");
  assert.equal(valuesInMarkdown('{{rate := live "https://a.example/x.json"}}').rate, undefined);
});
