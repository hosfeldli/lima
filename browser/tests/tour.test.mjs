/* The Welcome Tour's plan (ui/tour.sys.mjs): coach marks on the real
 * controls, skipping what's hidden, and it never changes a setting.
 *
 *   node --test browser/tests/tour.test.mjs */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { TOUR_STEPS, TOUR_WORDS, calloutPosition, planTour } from "../overlay/lima/ui/tour.sys.mjs";

const all = { search: true, essentials: true, pinned: true, tabs: true, "tabs-header": true, notes: true };

test("the tour points at Lima Search, the sidebar, the broom and Save to Notebook, then says where to find it again", () => {
  const plan = planTour(all);
  assert.deepEqual(plan.map(step => step.id), ["search", "sidebar", "cleanup", "notebook", "done"]);
  assert.deepEqual(plan.map(step => step.anchor), ["search", "essentials", "tabs-header", "notes", "search"]);
  assert.equal(plan[0].lines[0], "Search, go anywhere, run any command.");
  assert.equal(plan[0].tryIt, "Try It", "Lima Search's step lets you type one thing");
  assert.match(plan[1].lines.join(" "), /Essentials.*Pinned tabs.*Folders/);
  assert.match(plan[2].lines.join(" "), /Undo/);
  assert.match(plan[3].lines.join(" "), /⌥⌘S/);
  assert.deepEqual(plan.at(-1).lines, ["Find this tour again by searching tutorial."]);
  assert.deepEqual(TOUR_WORDS, ["tutorial", "tour", "onboarding", "welcome", "help"]);
});

test("a hidden control is shown another way or its step is skipped", () => {
  // No Essentials yet: the sidebar step points at pinned tabs, then the tab list.
  assert.equal(planTour({ ...all, essentials: false }).find(step => step.id === "sidebar").anchor, "pinned");
  assert.equal(planTour({ ...all, essentials: false, pinned: false }).find(step => step.id === "sidebar").anchor, "tabs");
  // No temporary tabs yet: no Tabs header, so no broom step.
  assert.ok(!planTour({ ...all, "tabs-header": false }).some(step => step.id === "cleanup"));
  // The sidebar collapsed: only the last card, in the middle of the window.
  assert.deepEqual(planTour({}).map(step => [step.id, step.anchor]), [["done", null]]);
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
    assert.ok(!/prefs\.(set|clear)|setBoolPref|setStringPref|setIntPref|clearUserPref|LimaBridge/.test(source), `${path} writes nothing`);
  }
  assert.equal(TOUR_STEPS.length, 5);
});
