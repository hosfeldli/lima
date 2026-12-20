import test from "node:test";
import assert from "node:assert/strict";
import { HINT_USES, KEY_HINTS, joinedHint, keyHints, modeLesson, modeView, navShown, openingMode, pageForDigit, pageTooltip, pagesView, siteName, sourceName, stepPage } from "../overlay/lima/ui/mini-view.sys.mjs";
import { BEHAVIOR, LEVEL, panelBehavior, parseHandle } from "../overlay/lima/ui/mini-panel.sys.mjs";

test("the header shows the site's name, not the address", () => {
  assert.equal(siteName("https://www.nytimes.com/2026/12/09/world/story.html?x=1"), "nytimes.com");
  assert.equal(siteName("http://docs.example.org/a"), "docs.example.org");
  assert.equal(siteName("about:lima?view=mini"), "Mini Lima");
  assert.equal(siteName("about:reader?url=https%3A%2F%2Fwww.example.com%2Fpost"), "example.com");
  assert.equal(siteName("file:///Users/x/Report%20Q4.pdf"), "Report Q4.pdf");
  assert.equal(siteName("about:blank"), "");
});

test("back, forward and reload appear only after navigating inside the card", () => {
  assert.equal(navShown({}), false);
  assert.equal(navShown({ canGoBack: true }), true);
  assert.equal(navShown({ canGoForward: true }), true);
});

test("the pages row shows from two pages, every page in it", () => {
  assert.deepEqual(pagesView(0), { shown: false, label: "0 pages" });
  assert.deepEqual(pagesView(1), { shown: false, label: "1 page" });
  assert.deepEqual(pagesView(2), { shown: true, label: "2 pages" });
  assert.deepEqual(pagesView(7), { shown: true, label: "7 pages" });
});

test("⌃Tab and the arrow keys step through the pages, wrapping round", () => {
  assert.equal(stepPage(0, 3, 1), 1);
  assert.equal(stepPage(2, 3, 1), 0);
  assert.equal(stepPage(0, 3, -1), 2);
  assert.equal(stepPage(5, 3, 0), 2, "an index past the end is the last page");
  assert.equal(stepPage(0, 0, 1), -1);
});

test("⌘1–8 pick that page and ⌘9 the last", () => {
  assert.equal(pageForDigit(1, 3), 0);
  assert.equal(pageForDigit(3, 3), 2);
  assert.equal(pageForDigit(4, 3), -1);
  assert.equal(pageForDigit(9, 3), 2);
  assert.equal(pageForDigit(9, 12), 11);
  assert.equal(pageForDigit(0, 3), -1);
  assert.equal(pageForDigit(1, 0), -1);
});

test("a page pill's tooltip names the page, its site and its key", () => {
  assert.equal(pageTooltip({ title: "Q4 plan", spec: "https://docs.example.com/x", index: 0, count: 2 }), "Q4 plan · docs.example.com · ⌘1");
  assert.equal(pageTooltip({ title: "", spec: "https://example.com/", index: 1, count: 2 }), "example.com · ⌘2");
  assert.equal(pageTooltip({ title: "Last", spec: "https://a.org/", index: 10, count: 11 }), "Last · a.org · ⌘9");
  assert.equal(pageTooltip({ title: "Middle", spec: "https://a.org/", index: 9, count: 11 }), "Middle · a.org");
});

test("the key hints line shows for the first few uses only", () => {
  assert.deepEqual(keyHints(0), KEY_HINTS);
  assert.deepEqual(keyHints(HINT_USES - 1), KEY_HINTS);
  assert.deepEqual(keyHints(HINT_USES), []);
  assert.deepEqual(keyHints(0, { enabled: false }), []);
  assert.ok(KEY_HINTS.some(([key]) => key === "Esc") && KEY_HINTS.some(([key]) => key === "⌘S") && KEY_HINTS.some(([key]) => key === "⌘O"));
});

test("Quick or Kept is always visible, with why it was kept", () => {
  assert.equal(modeView("quick").kept, false);
  assert.equal(modeView("quick").keepLabel, "Keep");
  assert.equal(modeView("kept").keepLabel, "Kept");
  assert.match(modeView("kept", "typing").keepTitle, /typed/);
  assert.match(modeView("kept", "media").keepTitle, /playing/);
  assert.match(modeView("kept").keepTitle, /stays until you close it/);
});

test("notes name where a page came from", () => {
  assert.equal(joinedHint({ app: "Slack" }), "New page from Slack");
  assert.equal(joinedHint({}), "New page");
  assert.equal(sourceName(" Mail "), "Mail");
  assert.equal(sourceName(""), "another app");
});

test("the panel joins every Space over full-screen apps, without behaviours AppKit refuses together", () => {
  const gecko = BEHAVIOR.fullScreenPrimary | BEHAVIOR.managed;
  const next = panelBehavior(gecko);
  assert.ok(next & BEHAVIOR.canJoinAllSpaces);
  assert.ok(next & BEHAVIOR.fullScreenAuxiliary);
  assert.equal(next & BEHAVIOR.fullScreenPrimary, 0, "primary and auxiliary together throw");
  assert.equal(next & BEHAVIOR.moveToActiveSpace, 0, "all Spaces and move-to-active together throw");
  assert.equal(panelBehavior(BEHAVIOR.moveToActiveSpace) & BEHAVIOR.moveToActiveSpace, 0);
  assert.equal(LEVEL.floating, 3);
  assert.equal(parseHandle("0x1234abcd"), 0x1234abcdn);
  assert.equal(parseHandle("nonsense"), 0n);
  assert.equal(parseHandle(""), 0n);
});

test("learning only ever opens a Mini Lima page Kept, never Quick against your setting", () => {
  assert.deepEqual(openingMode({}), { mode: "quick", keptBy: "" });
  assert.deepEqual(openingMode({ learned: { mode: "kept" } }), { mode: "kept", keptBy: "learned" });
  assert.deepEqual(openingMode({ learned: { mode: "quick" } }), { mode: "quick", keptBy: "" });
  assert.deepEqual(openingMode({ keptByDefault: true, learned: { mode: "quick" } }), { mode: "kept", keptBy: "you" });
  assert.match(modeView("kept", "learned", { app: "Slack" }).keepTitle, /usually keep pages from Slack/);
  assert.match(modeView("kept", "learned").keepTitle, /usually keep/);
});

test("only your own Quick and Keep choices teach, and Quick over a learned Keep is a correction", () => {
  assert.deepEqual(modeLesson({ mode: "quick" }, "kept"), { mode: "kept", amount: 1, corrected: false });
  assert.deepEqual(modeLesson({ mode: "kept", keptBy: "learned" }, "quick"), { mode: "quick", amount: 1, corrected: true });
  assert.deepEqual(modeLesson({ mode: "kept", keptBy: "typing" }, "quick"), { mode: "quick", amount: 1, corrected: false });
  assert.equal(modeLesson({ mode: "kept" }, "kept"), null);
  assert.deepEqual(modeLesson({ mode: "quick" }, "quick", "dismissed"), { mode: "quick", amount: 0.25, corrected: false });
  assert.equal(modeLesson({ mode: "kept" }, "quick", "dismissed"), null);
});
