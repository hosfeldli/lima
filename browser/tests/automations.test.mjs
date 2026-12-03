/* Automations' shared rules: names, summaries, shortcuts, times, checks.
 *
 *   node --test browser/tests/automations.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";

import {
  automationSummary, exportAutomation, fillTemplate, nextDue, parseShortcut, problem, recordedSteps, shortcutFrom, stepSummary,
  triggerSummary, webAddress,
} from "../overlay/lima/ui/automations.sys.mjs";
import { listCommands, registerCommand, unregisterPrefix } from "../overlay/lima/ui/commands.sys.mjs";

const open = { id: "s1", type: "openURLs", urls: ["https://example.com/", "https://www.example.org/a"] };

test("steps and triggers read as plain sentences", () => {
  assert.equal(stepSummary(open), "Open example.com and example.org");
  assert.equal(stepSummary({ type: "openFolder", folder: "Work" }), "Open the “Work” folder");
  assert.equal(stepSummary({ type: "cleanup" }), "Clean up tabs");
  assert.equal(stepSummary({ type: "mcpTool", tool: "create_issue" }, { toolName: "Create Issue" }), "Run Create Issue");
  assert.equal(automationSummary({ steps: [open, { type: "cleanup" }] }), "Open example.com and example.org, then clean up tabs");
  assert.equal(automationSummary({ steps: [open, { type: "cleanup" }, { type: "copy" }] }), "Open example.com and example.org, then 2 more");
  assert.equal(automationSummary({ cantRun: "Recorded", steps: [] }), "Recorded steps · can't run");
  assert.equal(triggerSummary({ kind: "command" }), "From ⌘K");
  assert.equal(triggerSummary({ kind: "shortcut", shortcut: "⌃⌥1" }), "With ⌃⌥1");
  assert.equal(triggerSummary({ kind: "time", time: 540, days: [] }), "Every day at 9:00 AM");
  assert.equal(triggerSummary({ kind: "time", time: 1020, days: [2, 3, 4, 5, 6] }), "Weekdays at 5:00 PM");
  assert.equal(triggerSummary({ kind: "time", time: 0, days: [1, 7] }), "Weekends at 12:00 AM");
  assert.equal(triggerSummary({ kind: "time", time: 750, days: [2, 4] }), "Mondays and Wednesdays at 12:30 PM");
  assert.equal(triggerSummary({ kind: "launch" }), "When Lima opens");
});

test("a shortcut needs ⌃ or ⌘ and one more modifier, and never takes a standard one", () => {
  assert.deepEqual(shortcutFrom({ key: "¡", code: "Digit1", ctrlKey: true, altKey: true }), { label: "⌃⌥1", key: "1", modifiers: "control,alt" });
  assert.deepEqual(shortcutFrom({ key: "j", code: "KeyJ", metaKey: true, altKey: true }), { label: "⌥⌘J", key: "J", modifiers: "alt,accel" });
  assert.ok(shortcutFrom({ key: "t", code: "KeyT", metaKey: true }).error, "⌘T alone is a browser shortcut");
  assert.ok(shortcutFrom({ key: "T", code: "KeyT", metaKey: true, shiftKey: true }).error, "⇧⌘T is a browser shortcut");
  assert.ok(shortcutFrom({ key: "a", code: "KeyA", altKey: true, shiftKey: true }).error, "needs ⌃ or ⌘");
  assert.ok(shortcutFrom({ key: "F5", code: "F5", ctrlKey: true, altKey: true }).error);
  assert.equal(shortcutFrom({ key: "Shift", shiftKey: true }), null, "a modifier alone waits for the key");
  assert.deepEqual(parseShortcut("⌃⌥1"), { key: "1", modifiers: "control,alt" });
  assert.deepEqual(parseShortcut("⌥⌘J"), { key: "J", modifiers: "alt,accel" });
  assert.equal(parseShortcut("⌘T"), null);
  assert.equal(parseShortcut("hello"), null);
});

test("time triggers come due at the next matching day", () => {
  const monday = new Date(2026, 10, 30, 8, 0); // Monday 8:00
  assert.equal(+nextDue({ kind: "time", time: 540 }, monday), +new Date(2026, 10, 30, 9, 0));
  assert.equal(+nextDue({ kind: "time", time: 420 }, monday), +new Date(2026, 11, 1, 7, 0), "already past today: tomorrow");
  assert.equal(+nextDue({ kind: "time", time: 540, days: [7] }, monday), +new Date(2026, 11, 5, 9, 0), "Saturday");
  assert.equal(nextDue({ kind: "command" }, monday), null);
});

test("an automation says what's missing before it saves", () => {
  const base = { title: "Start my day", trigger: { kind: "command" }, steps: [open, { id: "s2", type: "cleanup" }] };
  assert.equal(problem(base), null);
  assert.equal(problem({ ...base, title: " " }), "Give the automation a name.");
  assert.equal(problem({ ...base, steps: [] }), "Add at least one step.");
  assert.equal(problem({ ...base, steps: [{ type: "openURLs", urls: ["javascript:alert(1)"] }] }), "Step 1: “javascript:alert(1)” isn't a web address.");
  assert.equal(problem({ ...base, steps: [{ type: "openFolder", folder: "" }] }), "Step 1: choose a folder.");
  assert.equal(problem({ ...base, steps: [{ type: "mcpTool", connection: "c" }] }), "Step 1: choose a connected tool.");
  assert.equal(problem({ ...base, steps: [{ type: "click" }] }), "Step 1 isn't a step Lima knows.");
  assert.equal(problem({ ...base, trigger: { kind: "shortcut", shortcut: "⌘T" } }), "Press the shortcut you want.");
  assert.equal(problem({ ...base, trigger: { kind: "time", time: 2000 } }), "Choose a time of day.");
  assert.equal(problem({ ...base, steps: [], cantRun: "Recorded" }), null, "a migrated recording stays viewable");
  assert.equal(webAddress("example.com/news"), "https://example.com/news");
  assert.equal(webAddress("http://localhost:3000"), "http://localhost:3000");
  assert.equal(webAddress("not an address"), "not an address");
});

test("templates fill in the date and the step before", () => {
  const now = new Date(2026, 11, 2, 9, 5);
  assert.equal(fillTemplate("{date}", { now }), "Dec 2, 2026");
  assert.equal(fillTemplate("## {weekday} {iso}", { now }), "## Wednesday 2026-12-02");
  assert.equal(fillTemplate("Result: {result}", { now, result: "42" }), "Result: 42");
});

test("export keeps the recording readable and drops run history", () => {
  const recording = JSON.stringify({ steps: [{ type: "open", label: "Open shop" }, { type: "click", label: "Click Buy" }] });
  const automation = { id: "r2", title: "Order coffee", cantRun: "Recorded", recording, steps: [], runs: [{ at: 1 }] };
  const exported = JSON.parse(exportAutomation(automation));
  assert.equal(exported.format, "lima-automation");
  assert.equal(exported.runs, undefined);
  assert.equal(exported.recording.steps[1].label, "Click Buy");
  assert.deepEqual(recordedSteps(automation), ["Open shop", "Click Buy"]);
});

test("each saved automation is a ⌘K command that can be replaced as a set", () => {
  registerCommand({ id: "automation:a", title: "Start My Day", group: "Automations", run: () => {} });
  registerCommand({ id: "automation:b", title: "Wrap Up", group: "Automations", run: () => {} });
  assert.equal(listCommands().filter(command => command.id.startsWith("automation:")).length, 2);
  unregisterPrefix("automation:");
  assert.equal(listCommands().filter(command => command.id.startsWith("automation:")).length, 0);
});
