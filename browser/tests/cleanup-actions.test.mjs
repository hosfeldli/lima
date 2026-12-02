import assert from "node:assert/strict";
import test from "node:test";
import { analyze, automaticChanges, emptyGroups, isBlankTab, previewLayout, protection } from "../overlay/lima/ui/tab-cleanup.sys.mjs";
import { categorize } from "../overlay/lima/ui/tab-categories.sys.mjs";

/* Lima 6 Cleanup: the one-click set (duplicates, blank new tabs, named
 * groups, empty groups) and Review's offers (heavy tabs, before and after),
 * never touching tabs you arranged by hand. */

const NOW = Date.UTC(2026, 11, 2);
const DAY = 86_400_000;
const HOUR = 3_600_000;
const tab = (id, url, extra = {}) => ({ id, url, title: url, lastAccessed: NOW - DAY, ...extra });
const loose = (id, url, extra = {}) => tab(id, url, { temporary: true, ...extra });
const groups = tabs => Object.fromEntries(analyze(tabs, { now: NOW }).suggestions.map(entry => [entry.id, entry.changes]));

test("one click closes new tabs never used, but not the one you're on or one with history", () => {
  assert.equal(isBlankTab({ url: "about:newtab" }), true);
  assert.equal(isBlankTab({ url: "about:blank", historyLength: 1 }), true);
  assert.equal(isBlankTab({ url: "about:newtab", historyLength: 3 }), false);
  assert.equal(isBlankTab({ url: "https://a.com" }), false);
  const changes = automaticChanges([
    loose("blank", "about:newtab", { blank: true }),
    loose("here", "about:newtab", { blank: true, selected: true }),
    loose("pinned", "about:newtab", { blank: true, pinned: true }),
    tab("saved", "about:newtab", { blank: true, folder: "F", folderId: "f" }),
    loose("page", "https://a.com"),
  ], { now: NOW });
  assert.deepEqual(changes.map(change => [change.tabId, change.action, change.reason]), [["blank", "close", "A new tab you never used"]]);
  // A browser page that isn't blank is still left alone.
  assert.equal(protection(loose("settings", "about:preferences"), NOW), "A Lima or browser page");
});

test("one click closes exact duplicates in the same container, ignoring tracking parameters", () => {
  const changes = automaticChanges([
    loose("old", "https://shop.com/sofa?utm_source=ad", { lastAccessed: NOW - 2 * DAY }), loose("new", "https://shop.com/sofa", { lastAccessed: NOW - 60_000 }),
    loose("work", "https://shop.com/sofa", { containerId: 2 }),
  ], { now: NOW });
  assert.deepEqual(changes.map(change => change.tabId), ["old"]);
});

test("tabs arranged by hand are never touched, and say why", () => {
  const tabs = [loose("a", "https://shop.com/x", { arranged: true }), loose("b", "https://shop.com/x"),
    loose("c", "about:newtab", { blank: true, arranged: true }), loose("d", "https://news.com/1", { arranged: true, lastAccessed: NOW - 30 * DAY })];
  const result = analyze(tabs, { now: NOW });
  const touched = result.suggestions.flatMap(entry => entry.changes).map(change => change.tabId);
  for (const id of ["a", "c", "d"]) assert.ok(!touched.includes(id), id);
  assert.deepEqual(result.protected.filter(item => item.reason === "You arranged it by hand").map(item => item.id), ["a", "c", "d"]);
  assert.deepEqual(automaticChanges(tabs, { now: NOW }), []);
});

test("call protection still wins over every Cleanup action", () => {
  const tabs = [loose("call", "about:newtab", { blank: true, sharing: true }), loose("after", "https://meet.example/x", { recentCall: true, lastAccessed: NOW - 3 * DAY }),
    loose("after2", "https://meet.example/x", { recentCall: true })];
  assert.equal(analyze(tabs, { now: NOW }).suggestions.length, 0);
  assert.equal(protection(tabs[0], NOW), "In a call or sharing a device");
});

test("review offers to unload heavy background tabs, oldest first, and never the current one", () => {
  const found = groups([tab("recent", "https://a.com/1", { lastAccessed: NOW - 10 * 60_000 }), tab("older", "https://b.com/1", { lastAccessed: NOW - 5 * HOUR }),
    tab("oldest", "https://c.com/1", { lastAccessed: NOW - 3 * DAY }), tab("asleep", "https://d.com/1", { lastAccessed: NOW - 5 * HOUR, unloaded: true }),
    tab("here", "https://e.com/1", { lastAccessed: NOW - 5 * HOUR, selected: true })]);
  assert.deepEqual(found.inactive.map(change => [change.tabId, change.action]), [["oldest", "unload"], ["older", "unload"]]);
  assert.match(found.inactive[1].reason, /^Not used for 5 hours/);
});

test("review offers the brief's other actions: archive idle, sign-in pages, titles and folder merges", () => {
  const found = groups([loose("idle", "https://old.com/1", { lastAccessed: NOW - 20 * DAY }),
    loose("signin", "https://acme.com/login", { lastAccessed: NOW - 3 * HOUR }),
    tab("long", "https://docs.example/a", { title: "How to choose a sofa that lasts | Docs Example", folder: "F", folderId: "f" })]);
  assert.deepEqual(found.archive.map(change => change.tabId), ["idle"]);
  assert.deepEqual(found.temporary.map(change => change.tabId), ["signin"]);
  assert.deepEqual(found.titles.map(change => change.destination), ["How to choose a sofa that lasts"]);
});

test("related tabs gather into named groups, never a catch-all, and lone tabs stay", () => {
  const item = (id, url, extra = {}) => ({ id, url, temporary: true, ...extra });
  const sorted = categorize([item("g1", "https://github.com/a"), item("g2", "https://gitlab.com/b"), item("s1", "https://docs.swift.org/a"),
    item("s2", "https://docs.swift.org/b"), item("lone", "https://lonely.example/"), item("mine", "https://docs.swift.org/c", { arranged: true }),
    item("new", "about:newtab", { blank: true })]);
  assert.deepEqual(sorted.map(([name, list]) => [name, list.map(entry => entry.id)]), [["Development", ["g1", "g2", "s1", "s2"]]]);
  const named = categorize([item("x1", "https://www.tripnotes.example/a"), item("x2", "https://tripnotes.example/b")]);
  assert.deepEqual(named.map(([name]) => name), ["Example Tripnotes"]);
  for (const [name] of [...sorted, ...named]) assert.ok(!/^(misc|miscellaneous|other|tabs|group)\b/i.test(name), name);
});

test("empty temporary groups are removed, ones with tabs are kept", () => {
  assert.deepEqual(emptyGroups([{ id: "a", label: "Shopping", size: 0 }, { id: "b", label: "News", size: 2 }]).map(change => [change.groupId, change.action]),
    [["a", "removeGroup"]]);
});

test("review shows the sidebar now and after the chosen changes", () => {
  const layout = [
    { id: "pinned", label: "Pinned", rows: [{ id: "f", label: "Docs", kind: "folder", tabs: [{ id: "t1", title: "Swift Guide | Swift" }] },
      { id: "g", label: "Old", kind: "folder", tabs: [] }] },
    { id: "tabs", label: "Tabs", rows: [{ id: "a", title: "A" }, { id: "b", title: "B" }, { id: "c", title: "C" }, { id: "dup", title: "A" }] },
  ];
  assert.deepEqual(previewLayout(layout, []).map(section => section.rows.length), [2, 4]);
  const [pinned, tabs] = previewLayout(layout, [
    { action: "close", tabId: "dup" }, { action: "group", tabId: "a", destination: "Reading" }, { action: "group", tabId: "b", destination: "Reading" },
    { action: "file", tabId: "c", into: "f" }, { action: "rename", tabId: "t1", destination: "Swift Guide" }, { action: "removeFolder", folderId: "g" },
  ]);
  assert.deepEqual(pinned.rows.map(row => [row.label, row.tabs.map(entry => entry.title)]), [["Docs", ["Swift Guide", "C"]]]);
  assert.deepEqual(tabs.rows.map(row => [row.label, row.made, row.tabs?.map(entry => entry.id)]), [["Reading", true, ["a", "b"]]]);
  // The original layout is unchanged, so the Now column still shows it.
  assert.equal(layout[1].rows.length, 4);
});
