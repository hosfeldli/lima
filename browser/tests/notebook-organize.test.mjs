import assert from "node:assert/strict";
import test from "node:test";
import { csvToTable, dailyDate, dailyNote, fillTemplate, lineDiff, matchesSmart, noteLinks, parseFilter, rankItems, rememberItem, shiftDay, showsNote, TEMPLATES } from "../overlay/lima/ui/notebook.sys.mjs";
import { parseNote } from "../overlay/lima/ui/note-format.sys.mjs";
import { valuesInMarkdown } from "../overlay/lima/ui/rich-content.js";

const now = 1_800_000_000_000;
const summary = { id: "n", title: "Trip plan", excerpt: "Flights and hotels", modifiedAt: now, pinned: false, favorite: true, trashed: false, archived: false };

test("the inbox holds notes that aren't in a folder yet", () => {
  assert.equal(showsNote({ collection: "inbox", summary, folder: { isDefault: true } }), true);
  assert.equal(showsNote({ collection: "inbox", summary, folder: { isDefault: false } }), false);
  assert.equal(showsNote({ collection: "inbox", summary: { ...summary, archived: true }, folder: { isDefault: true } }), false);
});

test("smart collections are saved filters", () => {
  const rule = parseFilter("#travel in:Work edited:7d is:favorite hotels");
  assert.deepEqual(rule, { tag: "travel", folder: "Work", days: 7, favorite: true, query: "hotels" });
  assert.equal(matchesSmart(rule, { summary, folderPath: "Work/Trips", tags: ["Travel"], now }), true);
  assert.equal(matchesSmart(rule, { summary, folderPath: "Home", tags: ["travel"], now }), false, "wrong folder");
  assert.equal(matchesSmart(rule, { summary, folderPath: "Work", tags: [], now }), false, "no tag");
  assert.equal(matchesSmart({ days: 7 }, { summary: { ...summary, modifiedAt: now - 8 * 86_400_000 }, now }), false);
  assert.equal(matchesSmart({}, { summary: { ...summary, trashed: true } }), false);
});

test("templates fill in the date and title, and the interactive ones compute", () => {
  const day = new Date(2026, 11, 3, 9, 30);
  assert.equal(fillTemplate("# {title} — {weekday}, {date}", { now: day, title: "Standup", locale: "en-US" }), "# Standup — Thursday, December 3, 2026");
  const budget = valuesInMarkdown(TEMPLATES.find(template => template.id === "budget").markdown);
  assert.equal(budget.income, 4200);
  for (const template of TEMPLATES) assert.ok(parseNote(template.markdown).blocks.length, template.id);
  assert.deepEqual(TEMPLATES.filter(template => template.interactive).map(template => template.id), ["budget", "comparison", "planning"]);
});

test("daily notes step a day at a time and know their date", () => {
  const day = new Date(2026, 11, 31, 8);
  assert.equal(shiftDay(day, 1).getFullYear(), 2027);
  assert.equal(shiftDay(day, 1).getDate(), 1);
  const title = dailyNote("", shiftDay(day, -1), "en-US").title;
  assert.equal(title, "Wednesday, December 30, 2026");
  assert.equal(dailyDate(title, "en-US", day).getDate(), 30);
  assert.equal(dailyDate("Shopping list", "en-US", day), null);
});

test("slash items rank by name, then alias, and recent ones lead", () => {
  const items = ["Heading", "Checklist", "Table", "Table of contents", "Code"].map(label => ({ label }));
  assert.deepEqual(rankItems(items, "ta").map(item => item.label), ["Table", "Table of contents"]);
  assert.deepEqual(rankItems(items, "ta", { recent: ["Table of contents"] }).map(item => item.label), ["Table of contents", "Table"]);
  assert.deepEqual(rankItems(items, "todo", { aliases: { Checklist: "todo task" } }).map(item => item.label), ["Checklist"]);
  assert.deepEqual(rankItems(items, "", { recent: ["Code"] }).map(item => item.label)[0], "Code");
  assert.deepEqual(rememberItem(["A", "B", "C", "D", "E", "F"], "C"), ["C", "A", "B", "D", "E", "F"]);
});

test("CSV and tab-separated text become a table", () => {
  assert.equal(csvToTable('Name,Price,Note\nApple,1.20,"red, crisp"\nPear,0.90,"say ""ripe"""'),
    '| Name | Price | Note |\n| --- | ---: | --- |\n| Apple | 1.20 | red, crisp |\n| Pear | 0.90 | say "ripe" |');
  assert.equal(csvToTable("a\tb\n1\t2"), "| a | b |\n| --- | --- |\n| 1 | 2 |".replace("| --- | --- |", "| ---: | ---: |"));
  assert.equal(csvToTable("just one line, with a comma"), null);
  assert.equal(csvToTable("a,b\n1,2,3"), null, "ragged rows aren't a table");
});

test("comparing versions shows added and removed lines", () => {
  assert.deepEqual(lineDiff("a\nb\nc", "a\nB\nc\nd"), [
    { kind: "same", text: "a" }, { kind: "added", text: "B" }, { kind: "removed", text: "b" }, { kind: "same", text: "c" }, { kind: "added", text: "d" }]);
  assert.deepEqual(lineDiff("x", "x"), [{ kind: "same", text: "x" }]);
});

test("a note's web links are listed once each, outside code", () => {
  assert.deepEqual(noteLinks("See <https://a.example/x> and https://b.example.\n```\nhttps://code.example\n```\n[c](https://a.example/x)"),
    ["https://a.example/x", "https://b.example"]);
});
