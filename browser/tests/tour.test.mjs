/* The Welcome Tour's plan (ui/tour.sys.mjs): coach marks on the real
 * controls, skipping what's hidden, and it never changes a setting.
 *
 *   node --test browser/tests/tour.test.mjs */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CHAPTERS, TOUR_STEPS, TOUR_WORDS, calloutPosition, planTour, tourSummary } from "../overlay/lima/ui/tour.sys.mjs";

const all = { search: true, essentials: true, pinned: true, tabs: true, "tabs-header": true, notes: true };

test("a short tour of thirteen cards, each one thing in two lines, in chapters", () => {
  const plan = planTour(all);
  assert.deepEqual(plan.map(step => step.id), ["search", "sidebar", "cleanup", "notebook", "rewind", "glance", "mini", "music", "privacy", "automate", "connect", "site", "done"]);
  assert.deepEqual(plan.slice(0, 4).map(step => step.anchor), ["search", "essentials", "tabs-header", "notes"]);
  for (const step of plan.slice(0, -1)) {
    assert.ok(step.lines.length <= 2, `${step.id} is short`);
    assert.ok(CHAPTERS[step.chapter], `${step.id} has a chapter`);
    assert.ok(step.lines.join(" ").length <= 200, `${step.id} reads in seconds`);
  }
  // Things to try, and things it notices you doing.
  assert.equal(plan.filter(step => step.tryIt).length, 6);
  assert.deepEqual(plan.filter(step => step.detect).map(step => step.detect), ["search", "pinOrFolder", "cleanup", "note", "glance", "mini", "censor", "teach"]);
  assert.deepEqual(plan.at(-1).lines, ["Find this tour again by searching tutorial."]);
  assert.deepEqual(TOUR_WORDS, ["tutorial", "tour", "onboarding", "welcome", "help"]);
});

test("the last card says how much you tried", () => {
  const plan = planTour(all);
  assert.match(tourSummary(new Set(), plan), /Lima Search too/);
  assert.equal(tourSummary(new Set(["search", "notebook"]), plan), "You tried 2 of 10. The rest are in Lima Search when you want them.");
  assert.equal(tourSummary(new Set(plan.map(step => step.id)), plan), "You tried all 10. Nicely done.");
});

test("a hidden control's card sits in the middle instead", () => {
  // No Essentials yet: the sidebar step points at pinned tabs, then the tab list.
  assert.equal(planTour({ ...all, essentials: false }).find(step => step.id === "sidebar").anchor, "pinned");
  assert.equal(planTour({ ...all, essentials: false, pinned: false }).find(step => step.id === "sidebar").anchor, "tabs");
  assert.equal(planTour({ ...all, "tabs-header": false }).find(step => step.id === "cleanup").anchor, null);
  // Nothing on screen: every card but Lima Search's, in the middle of the window.
  assert.equal(planTour({}).length, 12);
});

test("callouts sit beside the control, inside the window", () => {
  const size = { width: 1280, height: 800 };
  const card = { width: 300, height: 160 };
  const right = calloutPosition({ left: 8, top: 100, right: 240, bottom: 132, width: 232, height: 32 }, card, size);
  assert.deepEqual([right.side, right.x], ["right", 254]);
  assert.ok(right.y >= 12 && right.y + card.height <= size.height - 12);
  const low = calloutPosition({ left: 8, top: 760, right: 240, bottom: 792, width: 232, height: 32 }, card, size);
  assert.ok(low.y + card.height <= size.height - 12, "clamped above the bottom edge");
  const narrow = calloutPosition({ left: 0, top: 100, right: 380, bottom: 140, width: 380, height: 40 }, card, { width: 600, height: 800 });
  assert.equal(narrow.side, "below");
  const center = calloutPosition(null, card, size);
  assert.deepEqual([center.side, center.x], ["center", 490]);
});

test("the tour never changes a setting", () => {
  for (const path of ["LimaTour.sys.mjs", "ui/tour.sys.mjs"]) {
    const source = readFileSync(new URL(`../overlay/lima/${path}`, import.meta.url), "utf8");
    // It may listen (LimaBridge.onEvent), never ask the runtime for anything.
    assert.ok(!/prefs\.(set|clear)|setBoolPref|setStringPref|setIntPref|clearUserPref|LimaBridge\.request/.test(source), `${path} writes nothing`);
  }
  assert.equal(TOUR_STEPS.length, 13);
});
