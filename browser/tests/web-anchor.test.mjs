import assert from "node:assert/strict";
import test from "node:test";
import { anchor, describe, fragmentLink, pageKey } from "../overlay/lima/ui/web-anchor.sys.mjs";

const page = "The quick brown fox jumps over the lazy dog. A second sentence follows, and the fox appears again here. " +
  "Finally the last paragraph closes the article with a short summary of everything said so far.";

test("a page's highlights belong to its address without the fragment, web pages only", () => {
  assert.equal(pageKey("https://example.com/a?b=1#top"), "https://example.com/a?b=1");
  assert.equal(pageKey("about:lima"), null);
  assert.equal(pageKey("file:///Users/me/a.html"), null);
  assert.equal(pageKey("not a url"), null);
});

test("an unchanged page anchors by position", () => {
  const start = page.indexOf("second sentence");
  const selector = describe(page, start, start + "second sentence".length);
  assert.deepEqual(anchor(page, selector), { start, end: selector.end, how: "position" });
});

test("text added above moves the highlight with its words", () => {
  const start = page.indexOf("lazy dog");
  const selector = describe(page, start, start + 8);
  const changed = "BREAKING: an update was added to the top of this page. " + page;
  const found = anchor(changed, selector);
  assert.equal(changed.slice(found.start, found.end), "lazy dog");
  assert.equal(found.how, "quote");
});

test("a passage that appears twice anchors to the one with matching context", () => {
  const second = page.indexOf("fox", page.indexOf("fox") + 1);
  const selector = describe(page, second, second + 3);
  const changed = `Intro. ${page}`;
  const found = anchor(changed, selector);
  assert.equal(found.start, second + "Intro. ".length);
});

test("small edits inside the passage still anchor, fuzzily", () => {
  const exact = "closes the article with a short summary";
  const start = page.indexOf(exact);
  const selector = describe(page, start, start + exact.length);
  const edited = page.replace("a short summary", "a brief summary");
  const found = anchor(edited, selector);
  assert.equal(found.how, "fuzzy");
  assert.match(edited.slice(found.start, found.end), /closes the article with a brief summary/);
  // Long passages too.
  const long = page.slice(0, 150);
  const longSelector = describe(page, 0, 150);
  const rewritten = `New header. ${page.replace("jumps over", "leaps over")}`;
  const longFound = anchor(rewritten, longSelector);
  assert.equal(longFound.how, "fuzzy");
  assert.ok(rewritten.slice(longFound.start, longFound.end).startsWith("The quick brown fox leaps"), long);
});

test("a passage that's gone doesn't anchor anywhere", () => {
  const selector = describe(page, 4, 19);
  assert.equal(anchor("A completely different page about gardening and soil.", selector), null);
});

test("notes link back to the passage with a text fragment", () => {
  assert.equal(fragmentLink("https://example.com/a", "lazy dog"), "https://example.com/a#:~:text=lazy%20dog");
  assert.equal(fragmentLink("https://example.com/a", "one two three four five six seven eight nine"),
    "https://example.com/a#:~:text=one%20two%20three%20four,six%20seven%20eight%20nine");
});
