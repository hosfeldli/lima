// Report Issue: what the operations journal may say about pages, and the
// preview's lines, which you can delete, becoming exactly what's sent.
import test from "node:test";
import assert from "node:assert/strict";
import { asText, keptCount, keptSections, limaSource, makePreview, onSite, payload, removeLine, removeSection, removedCount, restoreAll, scrubDetail, siteName, sizeLabel, splitLines, undoRemove }
  from "../overlay/lima/ui/report-issue.sys.mjs";

test("pages are named by their site only", () => {
  assert.equal(siteName("https://www.GitHub.com/anthropic/secret?x=1#top"), "github.com");
  assert.equal(siteName("http://user:pw@files.example.org:8080/a"), "files.example.org");
  for (const local of ["about:lima?view=integrations", "file:///Users/ana/plan.txt", "data:text/html,<title>Ana</title>", "", null, "not a url"]) {
    assert.equal(siteName(local), "", local);
  }
  assert.equal(onSite("a tab", "https://news.example.com/story/123"), "a tab on news.example.com");
  assert.equal(onSite("a tab", "about:blank"), "a tab");
});

test("journal lines keep Lima's file:line and lose addresses, emails and tokens", () => {
  const line = scrubDetail("TypeError: x is null at resource://lima/LimaSidebar.sys.mjs:412 loading https://mail.example.com/u/0/#inbox/abc " +
    "for ana@example.com with sk-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 from file:///Users/ana/Desktop/plan.txt password=hunter2 in /Users/ana/Library");
  assert.match(line, /LimaSidebar\.sys\.mjs:412/);
  assert.match(line, /loading mail\.example\.com for/);
  for (const secret of ["/u/0", "inbox", "ana@example.com", "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "plan.txt", "hunter2", "/Users/ana"]) {
    assert.ok(!line.includes(secret), `${secret} in ${line}`);
  }
  assert.ok(scrubDetail("x".repeat(1000)).length <= 240);
  assert.equal(limaSource("resource://lima/LimaOps.sys.mjs", 12), "LimaOps.sys.mjs:12");
  assert.equal(limaSource("resource://lima-ui/report-issue.js", 3), "report-issue.js:3");
  assert.equal(limaSource("about:lima?view=integrations&section=about", 9), "about:lima:9");
  assert.equal(limaSource("https://example.com/app.js", 1), "", "a page's own errors are never Lima's");
});

const sections = [
  { id: "summary", title: "What happened", lines: ["It froze after Clear All"] },
  { id: "operations", title: "Lima's activity, last 30 minutes", lines: ["12:00:01  tab  switched to a tab on github.com", "12:00:02  cleanup  Clear All (closed 4)"] },
  { id: "freezes", title: "Freezes", lines: ["None"] },
];

test("a deleted line isn't sent, and a part left empty isn't either", () => {
  const preview = makePreview(sections);
  removeLine(preview, 1, 0);
  removeLine(preview, 2, 0);
  removeLine(preview, 9, 9); // nothing there: no change
  assert.equal(removedCount(preview), 2);
  assert.deepEqual(keptSections(preview), [
    { id: "summary", title: "What happened", lines: ["It froze after Clear All"] },
    { id: "operations", title: "Lima's activity, last 30 minutes", lines: ["12:00:02  cleanup  Clear All (closed 4)"] },
  ]);
  restoreAll(preview);
  assert.equal(removedCount(preview), 0);
  assert.deepEqual(keptSections(preview), sections);
});

test("the payload is exactly the preview, the reply address and the screenshot you chose", () => {
  const preview = makePreview(sections);
  removeLine(preview, 1, 1);
  const sent = payload(preview, { replyTo: "  me@example.com ", screenshot: null });
  assert.deepEqual(Object.keys(sent).sort(), ["replyTo", "sections"]);
  assert.equal(sent.replyTo, "me@example.com");
  assert.deepEqual(sent.sections, keptSections(preview));
  assert.deepEqual(Object.keys(payload(preview)), ["sections"], "no reply address, no screenshot, nothing else");
  const withShot = payload(preview, { screenshot: { type: "image/jpeg", data: "AAAA", width: 10 } });
  assert.deepEqual(withShot.screenshot, { type: "image/jpeg", data: "AAAA" });
});

test("Save Report writes the same lines as text", () => {
  const preview = makePreview(sections);
  removeLine(preview, 0, 0);
  const text = asText(preview);
  assert.ok(text.startsWith("Lima problem report\n"));
  assert.ok(!text.includes("What happened") && !text.includes("It froze"));
  assert.ok(text.includes("— Lima's activity, last 30 minutes —\n12:00:01  tab  switched to a tab on github.com"));
  assert.match(sizeLabel(preview), /^\d+ bytes$/);
});

test("every line shown is its own line, even inside one entry", () => {
  assert.deepEqual(splitLines("one\ntwo\r\nthree\rfour"), ["one", "two", "three", "four"]);
  const preview = makePreview([{ id: "summary", title: "What happened", lines: ["It froze\nwhen I opened Mail", "Reply to: me@example.com"] },
    { id: "page", title: "This page (example.com)", lines: ["Answered 200\nBlocked 3 requests"] }]);
  assert.deepEqual(preview.sections[0].lines.map(line => line.text), ["It froze", "when I opened Mail", "Reply to: me@example.com"]);
  assert.equal(keptCount(preview), 5);
});

test("any single line, a whole part, and Undo: the upload is exactly what's left", () => {
  const preview = makePreview([
    { id: "summary", title: "What happened", lines: ["first", "second"] },
    { id: "system", title: "This Mac", lines: ["Lima 6", "macOS 26", "8 cores"] },
    { id: "operations", title: "Activity", lines: ["a", "b"] },
  ]);
  removeLine(preview, 0, 1);
  removeLine(preview, 1, 0);
  removeLine(preview, 1, 0);
  assert.equal(preview.undo.length, 2, "deleting a deleted line again isn't another step");
  removeSection(preview, 2);
  assert.deepEqual(payload(preview).sections, [
    { id: "summary", title: "What happened", lines: ["first"] },
    { id: "system", title: "This Mac", lines: ["macOS 26", "8 cores"] },
  ]);
  // Undo brings the whole part back in one step, then the line before it.
  assert.deepEqual(undoRemove(preview), [[2, 0], [2, 1]]);
  assert.deepEqual(keptSections(preview).map(section => section.id), ["summary", "system", "operations"]);
  undoRemove(preview);
  assert.deepEqual(keptSections(preview)[1].lines, ["Lima 6", "macOS 26", "8 cores"]);
  // Every line deleted: nothing is sent but what you asked for.
  for (let s = 0; s < preview.sections.length; s++) removeSection(preview, s);
  assert.deepEqual(payload(preview, { replyTo: " me@example.com " }), { sections: [], replyTo: "me@example.com" });
  assert.equal(keptCount(preview), 0);
  restoreAll(preview);
  assert.equal(removedCount(preview), 0);
  assert.deepEqual(preview.undo, []);
});
