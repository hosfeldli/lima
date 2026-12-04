/* Download rules, and a Rewind session as a research note.
 *
 *   node --test browser/tests/download-rules.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";

import { cleanRules, freeName, matchRule, ruleSite, ruleSummary } from "../overlay/lima/ui/download-rules.sys.mjs";
import { sessionMarkdown } from "../overlay/lima/ui/rewind-timeline.sys.mjs";

const rules = [
  { id: "a", kind: "site", match: "https://www.GitHub.com/releases", folder: "/Users/me/Code" },
  { id: "b", kind: "type", match: "images", folder: "/Users/me/Pictures" },
  { id: "c", kind: "type", match: "pdfs", folder: "/Users/me/Documents/Papers" },
  { id: "bad", kind: "type", match: "everything", folder: "/tmp" },
  { id: "relative", kind: "type", match: "audio", folder: "Music" },
];

test("rules are cleaned and the first that fits wins", () => {
  assert.deepEqual(cleanRules(rules).map(rule => rule.id), ["a", "b", "c"]);
  assert.equal(cleanRules(rules)[0].match, "github.com");
  assert.equal(matchRule(rules, { name: "photo.JPG", url: "https://cdn.example/photo.JPG" })?.id, "b");
  assert.equal(matchRule(rules, { name: "logo.png", url: "https://objects.githubusercontent.com/x", referrer: "https://github.com/me/repo" })?.id, "a");
  assert.equal(matchRule(rules, { name: "paper.pdf", url: "https://arxiv.org/pdf/1" })?.id, "c");
  assert.equal(matchRule(rules, { name: "song.mp3", url: "https://music.example/" }), null);
  assert.equal(matchRule([], { name: "a.png" }), null);
});

test("words and free names", () => {
  assert.equal(ruleSummary(cleanRules(rules)[1]), "Images → Pictures");
  assert.equal(ruleSummary(cleanRules(rules)[0]), "From github.com → Code");
  assert.equal(ruleSite("not a site"), "");
  assert.equal(freeName("report.pdf", new Set()), "report.pdf");
  assert.equal(freeName("report.pdf", new Set(["report.pdf", "report 2.pdf"])), "report 3.pdf");
  assert.equal(freeName("Makefile", new Set(["Makefile"])), "Makefile 2");
});

test("a Rewind session becomes a research note grouped by site", () => {
  const markdown = sessionMarkdown({ items: [
    { url: "https://docs.example/b", title: "Second", at: 2 },
    { url: "https://docs.example/a", title: "First [draft]", at: 1 },
    { url: "https://news.example/x", title: "News", at: 3 },
    { url: "https://docs.example/a", title: "First again", at: 4 },
    { url: "about:blank", title: "Blank", at: 5 },
  ] }, "Dec 3, 9–10 AM");
  assert.equal(markdown, [
    "Pages from Dec 3, 9–10 AM.",
    "## docs.example",
    "- [First \\[draft\\]](https://docs.example/a)\n- [Second](https://docs.example/b)",
    "## news.example",
    "- [News](https://news.example/x)",
    "## Notes",
    "",
  ].join("\n\n"));
});
