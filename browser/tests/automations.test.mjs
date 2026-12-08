/* Automations' shared rules: names, summaries, shortcuts, times, checks.
 *
 *   node --test browser/tests/automations.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";

import {
  automationSummary, duration, exportAutomation, fillTemplate, nextDue, parseShortcut, problem, recordedSteps, shortcutFrom, siteKey, siteMatches, stepSummary,
  triggerSummary, upcoming, webAddress,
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

test("schedules: every few minutes, once on a date, and the order they come up in", () => {
  const monday = new Date(2026, 10, 30, 8, 10); // Monday 8:10
  assert.equal(+nextDue({ kind: "interval", every: 30 }, monday), +new Date(2026, 10, 30, 8, 30), "counted from midnight");
  assert.equal(+nextDue({ kind: "interval", every: 30 }, new Date(2026, 10, 30, 8, 30)), +new Date(2026, 10, 30, 9, 0));
  assert.equal(+nextDue({ kind: "interval", every: 90, days: [3] }, monday), +new Date(2026, 11, 1, 0, 0), "Tuesday, from midnight");
  assert.equal(+nextDue({ kind: "interval", every: 600 }, new Date(2026, 10, 30, 23, 0)), +new Date(2026, 11, 1, 0, 0), "rolls to the next day");
  const at = +new Date(2026, 11, 24, 18, 0);
  assert.equal(+nextDue({ kind: "date", at }, monday), at);
  assert.equal(nextDue({ kind: "date", at }, new Date(at + 1)), null, "a date runs once");
  const list = upcoming([
    { id: "a", title: "Later", trigger: { kind: "time", time: 600 }, steps: [] },
    { id: "b", title: "Soon", trigger: { kind: "interval", every: 15 }, steps: [] },
    { id: "c", title: "Off", enabled: false, trigger: { kind: "interval", every: 5 }, steps: [] },
    { id: "d", title: "⌘K", trigger: { kind: "command" }, steps: [] },
  ], monday);
  assert.deepEqual(list.map(item => item.automation.id), ["b", "a"]);
  assert.equal(triggerSummary({ kind: "interval", every: 30 }), "Every 30 minutes");
  assert.equal(triggerSummary({ kind: "interval", every: 60, days: [2, 3, 4, 5, 6] }), "Every hour on weekdays");
  assert.equal(triggerSummary({ kind: "interval", every: 90 }), "Every 1 hour 30 minutes");
  assert.equal(triggerSummary({ kind: "date", at }), "Once, Thu, Dec 24 at 6:00 PM");
  assert.equal(triggerSummary({ kind: "wake" }), "When you come back to your Mac");
  assert.equal(triggerSummary({ kind: "site", sites: ["github.com"] }), "On github.com");
  assert.equal(triggerSummary({ kind: "site", sites: ["github.com", "gitlab.com"], auto: true }), "When you open github.com or gitlab.com");
});

test("site triggers match the host, its subdomains and a path", () => {
  const trigger = { kind: "site", sites: ["example.com", "docs.example.org/guide"] };
  assert.ok(siteMatches(trigger, "https://example.com/"));
  assert.ok(siteMatches(trigger, "https://www.example.com/a?b"));
  assert.ok(siteMatches(trigger, "https://app.example.com/x"));
  assert.ok(siteMatches(trigger, "https://docs.example.org/guide/intro"));
  assert.ok(!siteMatches(trigger, "https://docs.example.org/guides"), "a path matches whole segments");
  assert.ok(!siteMatches(trigger, "https://notexample.com/"));
  assert.ok(!siteMatches(trigger, "https://example.com.evil.test/"));
  assert.ok(!siteMatches(trigger, "about:lima"));
  assert.equal(siteKey("https://www.Example.com/Team/"), "example.com/team");
  assert.equal(siteKey("javascript:alert(1)"), "");
});

test("new steps say what they need", () => {
  const base = { title: "Wrap up", trigger: { kind: "command" } };
  assert.equal(problem({ ...base, steps: [{ type: "archiveFolder" }] }), "Step 1: choose a folder.");
  assert.equal(problem({ ...base, steps: [{ type: "notify", title: " " }] }), "Step 1: write what the notice says.");
  assert.equal(problem({ ...base, steps: [{ type: "wait", seconds: 0 }] }), "Step 1: wait from 1 second to 10 minutes.");
  assert.equal(problem({ ...base, steps: [{ type: "saveTabs" }, { type: "openToday" }, { type: "wait", seconds: 30 }] }), null);
  assert.equal(problem({ ...base, trigger: { kind: "interval", every: 2 }, steps: [{ type: "saveTabs" }] }), "Choose how often, from every 5 minutes to every 12 hours.");
  assert.equal(problem({ ...base, trigger: { kind: "site", sites: [] }, steps: [{ type: "saveTabs" }] }), "Add a site, like example.com.");
  assert.equal(problem({ ...base, trigger: { kind: "site", sites: ["not a site"] }, steps: [{ type: "saveTabs" }] }), "“not a site” isn't a site.");
  assert.equal(problem({ ...base, trigger: { kind: "date" }, steps: [{ type: "saveTabs" }] }), "Choose a date and time.");
  assert.equal(stepSummary({ type: "wait", seconds: 90 }), "Wait 2 minutes");
  assert.equal(stepSummary({ type: "archiveFolder", folder: "Research" }), "Archive the “Research” folder");
  assert.equal(duration(5400), "1 hour 30 minutes");
});

test("creating an automation is a walkthrough, with logic's place kept for later", async () => {
  const { WALKTHROUGH, automationSentence, pageProblem, walkthroughPages } = await import("../overlay/lima/ui/automations.sys.mjs");
  assert.deepEqual(walkthroughPages().map(page => page.id), ["trigger", "steps", "review"]);
  // The extension point: conditions go between when and what, once built.
  assert.deepEqual(WALKTHROUGH.map(page => page.id), ["trigger", "logic", "steps", "review"]);
  assert.equal(WALKTHROUGH.find(page => page.id === "logic").later, true);
  // Each page checks only its own part; the review checks everything, name included.
  const draft = { title: "", trigger: { kind: "site", sites: [] }, steps: [] };
  assert.equal(pageProblem("trigger", draft), "Add a site, like example.com.");
  draft.trigger.sites = ["github.com"];
  assert.equal(pageProblem("trigger", draft), null);
  assert.equal(pageProblem("steps", draft), "Add at least one step.");
  draft.steps = [{ id: "a", type: "openToday" }, { id: "b", type: "dailyNote" }];
  assert.equal(pageProblem("steps", draft), null);
  assert.equal(pageProblem("review", draft), "Give the automation a name.");
  assert.equal(automationSentence(draft), "On github.com, Lima will open Today, then create today's note.");
  assert.equal(automationSentence({ trigger: { kind: "command" }, steps: [] }), "From ⌘K, Lima does nothing yet.");
});

test("Automations are a tool, not a setting, and old links still reach them", async () => {
  const { readFileSync } = await import("node:fs");
  const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
  const app = read("../overlay/lima/ui/app.js");
  assert.match(app, /view"\) === "automations", \(\) => renderAutomations\(app\)/);
  assert.match(app, /view"\) === "schedules", \(\) => renderAutomations\(app\)/);
  const views = read("../overlay/lima/ui/views.js");
  assert.match(views, /section === "automations"/, "Settings' old Automations link redirects");
  assert.doesNotMatch(views, /automationSettings\(\)/, "Settings no longer draws the automations list");
  assert.match(read("../overlay/lima/LimaCommands.sys.mjs"), /id: "automations", title: "Automations".*\n.*view=automations"\)/);
  assert.match(read("../overlay/lima/LimaAutomations.sys.mjs"), /editorURL = id => `about:lima\?view=automations/);
  assert.match(read("../overlay/lima/ui/home.js"), /view=automations/);
  assert.match(read("../overlay/lima/actors/LimaParent.sys.mjs"), /view=automations\(&\|\$\)/);
});
