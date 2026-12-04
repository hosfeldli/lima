/* Send To…: which targets a page or selection offers, times in a
 * selection, note links and folders as Markdown.
 *
 *   node --test browser/tests/send-to.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";

import {
  folderMarkdown, looksLikeJSON, looksLikeMath, markdownLink, noteLinks, parseWhen, reminderTimes, shortTitle, targetsFor,
} from "../overlay/lima/ui/send-to.sys.mjs";

const now = new Date(2026, 11, 3, 10, 15); // Thursday, Dec 3 2026, 10:15
const at = (...parts) => +new Date(...parts);

test("targets fit what was right-clicked", () => {
  const ids = context => targetsFor(context).map(target => target.id);
  assert.deepEqual(ids({ url: "https://example.com/" }), ["note", "append", "reminder", "calendar", "qr", "markdown"]);
  assert.deepEqual(ids({ text: "12 * 4.5", url: "https://example.com/" }), ["note", "append", "reminder", "calendar", "qr", "calculator"]);
  assert.ok(ids({ text: '{"a": [1, 2]}', url: "https://example.com/" }).includes("format"));
  assert.deepEqual(ids({}), []);
  assert.equal(looksLikeJSON("{not json"), false);
  assert.equal(looksLikeJSON("42"), false);
  assert.ok(looksLikeMath("20% of 80") && looksLikeMath("3 km in miles") && looksLikeMath("(4 + 5) / 3"));
  assert.ok(!looksLikeMath("Meet at 3pm") && !looksLikeMath("Room 101"));
});

test("times in a selection", () => {
  assert.deepEqual(parseWhen("Lunch tomorrow at 1pm", now), { at: at(2026, 11, 4, 13, 0), allDay: false });
  assert.deepEqual(parseWhen("Review Fri 10:30", now), { at: at(2026, 11, 4, 10, 30), allDay: false });
  assert.deepEqual(parseWhen("Launch Dec 9 2pm", now), { at: at(2026, 11, 9, 14, 0), allDay: false });
  assert.deepEqual(parseWhen("Offsite 2027-01-12", now), { at: at(2027, 0, 12), allDay: true });
  assert.deepEqual(parseWhen("Call in 2 hours", now), { at: +now + 7_200_000, allDay: false });
  assert.deepEqual(parseWhen("Standup at 9", now), { at: at(2026, 11, 4, 9, 0), allDay: false }, "a time already past is tomorrow");
  assert.deepEqual(parseWhen("Dinner tonight", now), { at: at(2026, 11, 3, 20, 0), allDay: false });
  assert.deepEqual(parseWhen("Party on 5 March", now), { at: at(2027, 2, 5), allDay: true });
  assert.equal(parseWhen("Room 101 has 3 chairs", now), null);
  assert.equal(parseWhen("", now), null);
});

test("titles, links and reminder times", () => {
  assert.equal(markdownLink("A [draft] plan", "https://example.com/a (b)"), "[A \\[draft\\] plan](https://example.com/a%20%28b%29)");
  // Copy as Markdown leaves off tracking parameters and keeps the rest.
  assert.equal(markdownLink("Story", "https://news.example/a?id=7&utm_source=x&fbclid=y#top"), "[Story](https://news.example/a?id=7#top)");
  assert.equal(markdownLink("Ad", "https://shop.example/?gclid=1"), "[Ad](https://shop.example/)");
  assert.equal(markdownLink("Note", "about:lima?note=1"), "[Note](about:lima?note=1)");
  assert.equal(shortTitle({ text: "\n  First line\nSecond", title: "Page" }), "First line");
  assert.equal(shortTitle({ title: "Page" }), "Page");
  assert.equal(shortTitle({ text: "x".repeat(100) }).length, 80);
  assert.deepEqual(reminderTimes(now).map(time => time.id), ["hour", "tonight", "tomorrow", "none"]);
  assert.deepEqual(reminderTimes(new Date(2026, 11, 3, 21)).map(time => time.id), ["hour", "tomorrow", "none"]);
});

test("a note's links, each once, in order", () => {
  const links = noteLinks("See [Docs](https://docs.example/a) and <https://b.example/x>, then https://c.example/y. Again [Docs](https://docs.example/a)");
  assert.deepEqual(links.map(link => link.url), ["https://docs.example/a", "https://b.example/x", "https://c.example/y"]);
  assert.equal(links[0].title, "Docs");
  assert.equal(noteLinks("javascript:alert(1) and file:///etc/passwd").length, 0);
});

test("a folder keeps its nesting as Markdown", () => {
  const markdown = folderMarkdown({ title: "Trip", links: [{ title: "Flights", url: "https://air.example/" }],
    folders: [{ title: "Hotels", links: [{ title: "Inn", url: "https://inn.example/" }],
      folders: [{ title: "Backups", links: [{ title: "Hostel", url: "https://hostel.example/" }], folders: [] }] },
    { title: "Empty", links: [{ title: "Notes", url: "about:lima?note=1" }], folders: [] }] });
  assert.equal(markdown, [
    "- [Flights](https://air.example/)",
    "- **Hotels**",
    "  - [Inn](https://inn.example/)",
    "  - **Backups**",
    "    - [Hostel](https://hostel.example/)",
    "- **Empty**",
  ].join("\n"));
});
