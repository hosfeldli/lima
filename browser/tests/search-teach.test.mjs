import assert from "node:assert/strict";
import test from "node:test";
import {
  MATCH, isSunk, lessonFor, lessonMatch, lessonWords, offerTeach, pinFor, placeOf, sinkRows, stem, sunkFor, targetKey, targetOf, taughtText, teachable,
} from "../overlay/lima/ui/search-teach.sys.mjs";
import { ResultSet } from "../overlay/lima/ui/search-ranking.sys.mjs";

const note = { key: "lima:note:n1", kind: "note", noteId: "n1", title: "2026 taxes", folder: "Finance", url: "about:lima?note=n1" };
const irs = { key: "hist:https://www.irs.gov/transcript", kind: "history", title: "Get your tax record", url: "https://www.irs.gov/transcript/" };
const lesson = (kind, query, target, at = 1) => ({ kind, query, target, at, place: "Notes ▸ 2026 taxes", title: "2026 taxes" });

test("a taught query matches itself and its close variants, and nothing else", () => {
  assert.equal(lessonMatch("Tax", "tax"), MATCH.exact);
  assert.equal(lessonMatch("the taxes", "tax"), MATCH.words, "a plural, and a word that says nothing");
  assert.equal(lessonMatch("taxes 2026", "2026 tax"), MATCH.words, "any order");
  assert.equal(lessonMatch("recipt scanner", "receipt scanner"), MATCH.slip, "one slip in a longer word");
  assert.equal(lessonMatch("receipt sca", "receipt scanner"), MATCH.typing, "still typing it");
  assert.equal(lessonMatch("receipt s", "receipt scanner"), 0, "one letter of the last word is too few");
  assert.equal(lessonMatch("ta", "tax"), 0, "two letters are too few");
  assert.equal(lessonMatch("tax return", "tax"), 0, "more words mean something else");
  assert.equal(lessonMatch("taxi", "tax"), 0);
  assert.equal(lessonMatch("recipt scaner", "receipt scanner"), 0, "two slips");
  assert.equal(lessonMatch("Café", "cafe"), MATCH.exact, "accents");
  assert.deepEqual(lessonWords("My taxes!"), ["taxes"]);
  assert.deepEqual(lessonWords("the"), ["the"], "a query of only small words keeps them");
  assert.deepEqual(["taxes", "notes", "classes", "berries", "bus", "2026s"].map(stem), ["tax", "note", "class", "berry", "bus", "2026s"]);
});

test("the first place you taught wins for its words; Not This sinks a result only for its words", () => {
  const lessons = [lesson("first", "tax", "note:n1", 1), lesson("first", "taxes 2026", "url:https://www.irs.gov/transcript/", 2),
    lesson("not", "tax", "url:https://www.irs.gov/transcript", 3)];
  assert.equal(pinFor("tax", lessons).lesson.target, "note:n1");
  assert.equal(pinFor("taxes", lessons).lesson.target, "note:n1");
  assert.equal(pinFor("2026 taxes", lessons).lesson.target, "url:https://www.irs.gov/transcript/");
  assert.equal(pinFor("weather", lessons), null);
  assert.equal(pinFor("tax", lessons, { exists: entry => entry.target !== "note:n1" }), null, "a note that's gone isn't offered");
  const sunk = sunkFor("taxes", lessons);
  assert.ok(isSunk(irs, sunk), "the same page, with or without www and the slash");
  assert.ok(!isSunk(irs, sunkFor("2026 taxes", lessons)));
  assert.ok(!isSunk(irs, sunkFor("ta", lessons)), "not while still typing");
  // Not This for the words themselves beats a first place a variant gave it.
  assert.equal(pinFor("tax", [lesson("first", "taxes", "note:n1"), lesson("not", "tax", "note:n1")]), null);
  // The newest of two equally close first places.
  assert.equal(pinFor("tax", [lesson("first", "taxes", "note:a", 1), lesson("first", "Taxes", "note:b", 5)]).lesson.target, "note:b");
});

test("sunk rows move below the rest, in order, and Search's ranking keeps them there", () => {
  const rows = [{ ...irs }, { ...note }, { key: "tab:1", kind: "tab", title: "Inbox", url: "https://mail.example.com/" }];
  const out = sinkRows(rows, new Set([targetKey(targetOf(irs))]));
  assert.deepEqual(out.map(row => row.key), ["lima:note:n1", "tab:1", irs.key]);
  assert.equal(out[2].sunk, true);
  assert.equal(sinkRows(rows, new Set()), rows, "nothing sunk, nothing copied");
  const set = new ResultSet("tax");
  set.sink = list => sinkRows(list, new Set([targetKey(targetOf(irs))]));
  set.addLocal([{ ...irs, title: "Tax record", frecency: 900 }, { key: "hist:b", kind: "history", title: "Tax rates", url: "https://b.example/" }]);
  assert.deepEqual(set.local.map(row => row.key), ["hist:b", irs.key]);
});

test("what can be taught: places you'd open, never the web search, answers or the teach row", () => {
  assert.ok(teachable(note));
  assert.ok(teachable(irs));
  assert.ok(teachable({ key: "tab:x", kind: "tab", url: "https://a.example/", title: "A" }));
  assert.ok(teachable({ key: "cmd:new-note", kind: "command", cmd: { id: "new-note" }, inline: true, title: "New Note" }));
  assert.ok(teachable({ key: "set:x", kind: "setting", setting: { id: "x" }, inline: true, title: "X" }));
  assert.ok(teachable({ key: "file:/a", kind: "file", path: "/Users/me/a.pdf", title: "a.pdf" }));
  assert.ok(!teachable({ key: "web", icon: "search", title: "Search the web", browser: true }));
  assert.ok(!teachable({ key: "tool:calc", kind: "tool", inline: true }));
  assert.ok(!teachable({ key: "teach", kind: "teach", teach: true }));
  assert.ok(!teachable({ key: "cmd:x", kind: "command", cmd: { id: "x", mcp: true } }), "a connected app's tool");
  assert.ok(!teachable({ key: "suggest:x", kind: "suggestion", title: "x" }));
  assert.ok(!teachable({ key: "tab:about", kind: "tab", url: "about:blank" }));
});

test("a lesson says where its result lives, in words", () => {
  assert.equal(placeOf(note), "Notes ▸ Finance ▸ 2026 taxes");
  assert.equal(placeOf({ ...note, folder: null }), "Notes ▸ 2026 taxes");
  assert.equal(placeOf(irs), "irs.gov ▸ Get your tax record");
  assert.equal(placeOf({ kind: "setting", setting: { id: "x" }, title: "Tab previews" }), "Settings ▸ Tab previews");
  const taught = lessonFor(note, " tax ");
  assert.deepEqual(taught, { kind: "first", query: "tax", target: "note:n1", title: "2026 taxes", place: "Notes ▸ Finance ▸ 2026 taxes", source: "note" });
  assert.equal(lessonFor(note, "  "), null);
  assert.equal(taughtText(taught), "Taught: “tax” → Notes ▸ Finance ▸ 2026 taxes");
  assert.equal(taughtText({ ...taught, kind: "not" }), "Not this for “tax”: Notes ▸ Finance ▸ 2026 taxes");
});

test("“Not what you're looking for?” waits until it's needed", () => {
  const ready = { text: "tax", settled: true, hidden: 0 };
  assert.ok(offerTeach(ready));
  assert.ok(!offerTeach({ ...ready, settled: false }), "while sources are still answering");
  assert.ok(!offerTeach({ ...ready, hidden: 4 }), "while more results wait below");
  assert.ok(!offerTeach({ ...ready, isPrivate: true }));
  assert.ok(!offerTeach({ ...ready, text: "t" }));
  assert.ok(!offerTeach({ ...ready, text: "= 2 + 2" }));
  assert.ok(!offerTeach({ ...ready, address: true }), "an address you typed");
  assert.ok(!offerTeach({ ...ready, target: "commands" }));
  assert.ok(!offerTeach({ ...ready, target: "notes" }), "a first place leads the unscoped list, so it's taught there");
  assert.ok(!offerTeach({ ...ready, view: true }), "the calculator, clipboard and other views");
});
