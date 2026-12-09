import test from "node:test";
import assert from "node:assert/strict";
import { STEP_TYPES, actionSummary, automationSentence, problem, stepSummary, teachSteps, teachTitle } from "../overlay/lima/ui/automations.sys.mjs";

let n = 0;
const makeId = () => `s${++n}`;
const field = { tag: "input", label: "Search", selector: "form > input" };
const exportButton = { tag: "button", text: "Export CSV", selector: "main > button" };

test("Teach Lima turns what you did into steps you can schedule", () => {
  const steps = teachSteps([
    { kind: "command", id: "clear-all", title: "Clear All" },
    { kind: "open", url: "https://news.example.com/" },
    { kind: "open", url: "https://mail.example.com/" },
    { kind: "open", url: "https://reports.example.com/weekly" },
    { kind: "page", url: "https://reports.example.com/weekly", action: { kind: "type", target: field, value: "w" } },
    { kind: "page", url: "https://reports.example.com/weekly", action: { kind: "type", target: field, value: "weekly" } },
    { kind: "page", url: "https://reports.example.com/weekly", action: { kind: "key", value: "Enter", target: field } },
    { kind: "page", url: "https://reports.example.com/weekly", action: { kind: "type", target: field, value: "weekly" } },
    { kind: "page", url: "https://reports.example.com/weekly?q=weekly", action: { kind: "click", target: exportButton } },
    { kind: "folder", folder: "Reports" },
  ], { makeId });
  assert.deepEqual(steps.map(step => step.type), ["command", "openURLs", "pageActions", "openFolder"]);
  // The page step opens its own page, so it isn't opened twice.
  assert.deepEqual(steps[1].urls, ["https://news.example.com/", "https://mail.example.com/"]);
  assert.deepEqual(steps[2].urls, ["https://reports.example.com/weekly"]);
  // Typing in one field keeps the last value; the change after Return adds nothing.
  assert.deepEqual(steps[2].actions.map(actionSummary), ["type “weekly” in “Search”", "press Return", "click “Export CSV”"]);
  assert.equal(stepSummary(steps[2]), "On reports.example.com, type “weekly” in “Search”, press Return and 1 more");
  const automation = { title: teachTitle(steps), trigger: { kind: "time", time: 9 * 60, days: [2, 3, 4, 5, 6] }, steps };
  assert.equal(problem(automation), null);
  assert.match(automationSentence(automation), /^Weekdays at 9:00 AM, Lima will run “Clear All”, open news\.example\.com and mail\.example\.com, on reports/);
});

test("a page step with nothing left to do, or no page, can't be saved", () => {
  const base = { title: "x", trigger: { kind: "command" } };
  assert.match(problem({ ...base, steps: [{ id: "a", type: "pageActions", urls: ["https://a.com/"], actions: [] }] }), /nothing left to do/);
  assert.match(problem({ ...base, steps: [{ id: "a", type: "pageActions", urls: [], actions: [{ kind: "click", target: {} }] }] }), /address is missing/);
});

test("the page step is only made by teaching, not picked by hand", () => {
  assert.ok(STEP_TYPES.find(step => step.type === "pageActions").taughtOnly);
  assert.deepEqual(teachSteps([{ kind: "open", url: "about:lima" }, { kind: "page", url: "file:///x", action: { kind: "click", target: {} } }]), []);
});
