import test from "node:test";
import assert from "node:assert/strict";
import { HINT_USES, KEY_HINTS, fanLayout, joinedHint, keyHints, modeView, navShown, siteName, sourceName, stackView } from "../overlay/lima/ui/mini-view.sys.mjs";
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

test("pages stack as cards: the one before peeks with +1, at most two peeking", () => {
  assert.deepEqual(stackView(1), { peeks: 0, badge: "" });
  assert.deepEqual(stackView(2), { peeks: 1, badge: "+1" });
  assert.deepEqual(stackView(5), { peeks: 2, badge: "+4" });
  assert.deepEqual(stackView(0), { peeks: 0, badge: "" });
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

test("fanned-out cards sit side by side, centred, turned a little", () => {
  const two = fanLayout(2, 900);
  assert.equal(two.length, 2);
  assert.equal(two[0].x, -two[1].x);
  assert.ok(two[0].rotate < 0 && two[1].rotate > 0);
  const one = fanLayout(1, 900);
  assert.deepEqual(one, [{ x: 0, y: 0, rotate: 0 }]);
  const seven = fanLayout(7, 760);
  assert.equal(seven.length, 7);
  assert.ok(new Set(seven.map(place => place.y)).size >= 2, "more than fit go on a second row");
  assert.deepEqual(fanLayout(0, 900), []);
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
