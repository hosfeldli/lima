/* Automations round 4: only-when conditions, what a run would do, command steps.
 *
 *   node --test browser/tests/automation-conditions.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";

import { BY_HAND, conditionProblem, conditionSummary, consequence, problem, stepSummary } from "../overlay/lima/ui/automations.sys.mjs";

const monday = new Date(2026, 11, 7, 9, 0);
const saturday = new Date(2026, 11, 5, 9, 0);

test("conditions read plainly and skip only when they don't hold", () => {
  assert.equal(conditionSummary({ days: [2, 3, 4, 5, 6] }), "Only on weekdays");
  assert.equal(conditionSummary({ days: [2, 3, 4, 5, 6], folderHasTabs: "Work" }), "Only on weekdays and if “Work” has tabs");
  assert.equal(conditionSummary({}), "");
  const weekdays = { conditions: { days: [2, 3, 4, 5, 6] } };
  assert.equal(conditionProblem(weekdays, { now: monday }), null);
  assert.equal(conditionProblem(weekdays, { now: saturday }), "Only on weekdays");
  const folder = { conditions: { folderHasTabs: "Work" } };
  assert.equal(conditionProblem(folder, { folderTabs: () => 3 }), null);
  assert.equal(conditionProblem(folder, { folderTabs: () => 0 }), "Only if “Work” has tabs");
  assert.equal(conditionProblem(folder, { folderTabs: () => null }), "Only if “Work” has tabs");
  assert.equal(conditionProblem({}, {}), null);
  for (const trigger of ["command", "toolbar", "preview", "retry"]) assert.ok(BY_HAND.has(trigger));
  for (const trigger of ["time", "interval", "site", "wake", "launch", "shortcuts"]) assert.ok(!BY_HAND.has(trigger));
});

test("the preview says what each step would do now, and which ones change things", () => {
  const facts = { folderTabs: name => ({ Work: 6 })[name] ?? null, temporaryTabs: 12, commandTitle: id => id === "note" ? "New Note" : null };
  const archive = consequence({ type: "archiveFolder", folder: "Work" }, facts);
  assert.match(archive.text, /Closes the 6 tabs in “Work”.*Undo/);
  assert.equal(archive.changes, true);
  assert.equal(consequence({ type: "archiveFolder", folder: "Gone" }, facts).problem, true);
  assert.match(consequence({ type: "clearAll" }, facts).text, /Closes 12 tabs/);
  assert.equal(consequence({ type: "clearAll" }, { ...facts, temporaryTabs: 0 }).changes, false);
  assert.match(consequence({ type: "openURLs", urls: ["https://a.com/", "https://b.org/"] }, facts).text, /^Opens 2 tabs: a\.com and b\.org\.$/);
  assert.equal(consequence({ type: "openURLs", urls: ["https://a.com/"] }, facts).changes, false);
  assert.match(consequence({ type: "command", command: "note" }, facts).text, /“New Note”/);
  assert.equal(consequence({ type: "command", command: "missing" }, facts).problem, true);
  assert.equal(consequence({ type: "copy" }, facts).changes, true);
});

test("a command step needs a command and names it", () => {
  const base = { title: "Notes", trigger: { kind: "command" } };
  assert.equal(problem({ ...base, steps: [{ type: "command" }] }), "Step 1: choose a command.");
  assert.equal(problem({ ...base, steps: [{ type: "command", command: "note", title: "New Note" }] }), null);
  assert.equal(stepSummary({ type: "command", title: "New Note" }), "Run “New Note”");
});
