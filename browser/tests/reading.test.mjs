/* Reading: where you got to in long pages, page outlines and links from a
 * selection (ui/reading.sys.mjs).
 *
 *   node --test browser/tests/reading.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";

import { inProgress, isLong, linksMarkdown, outline, percent, progressKey, rememberProgress, resumable, PROGRESS_LIMIT } from "../overlay/lima/ui/reading.sys.mjs";

test("one article is one entry, whatever tracking or fragment its link carried", () => {
  assert.equal(progressKey("https://example.com/post?id=4&utm_source=x#comments"), "https://example.com/post?id=4");
  assert.equal(progressKey("http://example.com/post"), "https://example.com/post");
  assert.equal(progressKey("about:lima"), null);
  assert.equal(progressKey("not a link"), null);
});

test("progress is kept for long pages, forgotten when finished, and capped", () => {
  const now = 1_000_000_000_000;
  let store = rememberProgress({}, { url: "https://a.example/1", fraction: 0.42, y: 3000, title: "One" }, now);
  assert.deepEqual(store["https://a.example/1"], { fraction: 0.42, y: 3000, title: "One", at: now });
  // A glance at the top of a page you never read isn't worth keeping.
  assert.deepEqual(rememberProgress({}, { url: "https://a.example/2", fraction: 0.02, y: 10 }, now), {});
  store = rememberProgress(store, { url: "https://a.example/1#end", fraction: 0.97, y: 9000 }, now + 1);
  assert.deepEqual(store, {}, "finished");
  for (let i = 0; i < PROGRESS_LIMIT + 20; i++) store = rememberProgress(store, { url: `https://a.example/${i}`, fraction: 0.5, y: 1 }, now + i);
  assert.equal(Object.keys(store).length, PROGRESS_LIMIT);
  assert.ok(store[`https://a.example/${PROGRESS_LIMIT + 19}`] && !store["https://a.example/0"], "the oldest go first");
  assert.equal(inProgress(store, now + 1000)[0].url, `https://a.example/${PROGRESS_LIMIT + 19}`);
});

test("Continue Reading is offered partway through, a little later, not forever", () => {
  const now = 2_000_000_000_000;
  assert.ok(resumable({ fraction: 0.5, at: now - 10 * 60_000 }, now));
  assert.ok(!resumable({ fraction: 0.5, at: now - 30_000 }, now), "you just left it");
  assert.ok(!resumable({ fraction: 0.05, at: now - 3_600_000 }, now), "barely started");
  assert.ok(!resumable({ fraction: 0.93, at: now - 3_600_000 }, now), "nearly done");
  assert.ok(!resumable({ fraction: 0.5, at: now - 90 * 86_400_000 }, now), "too long ago");
  assert.ok(!resumable(undefined, now));
  assert.equal(percent(0.426), "43%");
  assert.ok(isLong({ scrollHeight: 3000, viewport: 900 }) && !isLong({ scrollHeight: 2000, viewport: 900 }));
});

test("the outline keeps headings in order, indented from the top level", () => {
  const headings = outline([{ level: 2, text: "  Intro ", index: 0 }, { level: 3, text: "Detail", index: 1 }, { level: 2, text: "", index: 2 }, { level: 4, text: "Deep\n part", index: 3 }]);
  assert.deepEqual(headings.map(heading => [heading.text, heading.depth, heading.index]), [["Intro", 0, 0], ["Detail", 1, 1], ["Deep part", 2, 3]]);
  assert.deepEqual(outline([]), []);
});

test("links from a selection become a Markdown list, once each", () => {
  const markdown = linksMarkdown([
    { href: "https://a.example/x", text: "First [link]" }, { href: "https://a.example/x", text: "again" },
    { href: "javascript:alert(1)", text: "no" }, { href: "https://b.example/a b", text: "" },
  ]);
  assert.equal(markdown, "- [First \\[link\\]](<https://a.example/x>)\n- [https://b.example/a b](<https://b.example/a%20b>)");
});
