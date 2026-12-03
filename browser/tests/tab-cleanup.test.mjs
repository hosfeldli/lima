import assert from "node:assert/strict";
import test from "node:test";
import { analyze, automaticChanges, changeKey, cleanupSummary, clearerTitle, folderName, pageKey, previewLayout, protection } from "../overlay/lima/ui/tab-cleanup.sys.mjs";

const NOW = Date.UTC(2026, 10, 28);
const DAY = 86_400_000;
const tab = (id, url, extra = {}) => ({ id, url, title: url, lastAccessed: NOW - DAY, ...extra });

test("duplicates ignore tracking parameters and keep the copy used last", () => {
  assert.equal(pageKey("https://example.com/a?utm_source=x&ref=1#top"), "https://example.com/a?ref=1#top");
  for (const url of ["http://example.com/a", "https://www.example.com/a", "https://example.com/a/", "https://example.com/a#/inbox", "https://example.com/a?si=1", "https://example.com/a?ref=1", "https://example.com/a?mc_valid=1"]) {
    assert.notEqual(pageKey(url), pageKey("https://example.com/a"), url);
  }
  const result = analyze([tab("old", "https://shop.com/sofa?utm_source=ad", { lastAccessed: NOW - 3 * DAY }), tab("new", "https://shop.com/sofa", { lastAccessed: NOW - 1000 })], { now: NOW });
  const duplicates = result.suggestions.find(entry => entry.id === "duplicates");
  assert.deepEqual(duplicates.changes.map(change => [change.tabId, change.action]), [["old", "close"]]);
});

test("protected tabs are never suggested, and say why", () => {
  const tabs = [tab("pinned", "https://a.com", { pinned: true }), tab("music", "https://b.com", { playing: true }), tab("download", "https://c.com", { downloading: true }),
    tab("login", "https://d.com/login", { lastAccessed: NOW - 5 * 60_000 }), tab("lima", "about:lima?note=1"), tab("form", "https://e.com", { unsavedInput: true })];
  const result = analyze([...tabs, ...tabs.map(entry => ({ ...entry, id: `${entry.id}2` }))], { now: NOW });
  assert.equal(result.suggestions.flatMap(entry => entry.changes).length, 0);
  assert.equal(protection(tabs[3], NOW), "Signing in or confirming right now");
  assert.equal(result.protected.length, 12);
});

test("review suggests inactive tabs, related tabs, and temporary pages", () => {
  const result = analyze([
    tab("stale", "https://news.com/1", { lastAccessed: NOW - 30 * DAY }),
    tab("g1", "https://github.com/a"), tab("g2", "https://github.com/b"), tab("g3", "https://github.com/c"),
    tab("thanks", "https://store.com/checkout/thank-you", { lastAccessed: NOW - 3 * 60 * 60_000 }),
  ], { now: NOW });
  const byId = Object.fromEntries(result.suggestions.map(entry => [entry.id, entry.changes]));
  assert.deepEqual(byId.inactive.map(change => [change.tabId, change.action]), [["stale", "unload"]]);
  assert.deepEqual(byId.related.map(change => change.destination), ["GitHub", "GitHub", "GitHub"]);
  assert.deepEqual(byId.temporary.map(change => change.tabId), ["thanks"]);
  assert.equal(folderName("docs.python.org"), "Python Docs");
  assert.equal(folderName("127.0.0.1"), "127.0.0.1");
});

test("automatic closing only affects obvious duplicates in ungrouped temporary tabs, and loose copies of pages you kept", () => {
  const loose = (id, url, extra = {}) => tab(id, url, { temporary: true, ...extra });
  const changes = automaticChanges([
    // A saved copy stays, and the loose copy of it goes.
    tab("saved", "https://shop.com/sofa", { lastAccessed: NOW, pinned: true }),
    tab("filed", "https://shop.com/sofa", { folder: "Shopping" }),
    loose("copy", "https://shop.com/sofa"),
    tab("saved-stale", "https://old.com", { lastAccessed: NOW - 30 * DAY }),
    loose("old", "https://news.com/1", { lastAccessed: NOW - DAY }), loose("new", "https://news.com/1", { lastAccessed: NOW - 1000 }),
    loose("stale", "https://stale.com", { lastAccessed: NOW - 30 * DAY }),
    loose("asleep", "https://asleep.com", { lastAccessed: NOW - 30 * DAY, unloaded: true }),
    loose("g1", "https://github.com/a"), loose("g2", "https://github.com/b"), loose("g3", "https://github.com/c"),
    loose("here", "https://here.com", { selected: true }), loose("here2", "https://here.com", { playing: true }),
  ], { now: NOW });
  assert.deepEqual(changes.map(change => [change.tabId, change.action, change.kind]), [["copy", "close", "duplicates"], ["old", "close", "duplicates"]]);
});

test("the copy you're on stays, and shared links match the page", () => {
  const loose = (id, url, extra = {}) => tab(id, url, { temporary: true, ...extra });
  for (const [shared, page] of [["https://www.youtube.com/watch?v=abc&si=Xy1", "https://www.youtube.com/watch?v=abc"],
    ["https://www.nytimes.com/2026/a.html?smid=nytcore-ios-share", "https://www.nytimes.com/2026/a.html"],
    ["https://www.amazon.com/dp/B0CHX/ref=sr_1_1?crid=2&qid=1", "https://www.amazon.com/dp/B0CHX"],
    ["https://shop.com/a?utm_campaign=x&utm_whatever=y", "https://shop.com/a"]]) {
    assert.equal(pageKey(shared), pageKey(page), shared);
  }
  // A video's own parameters still count.
  assert.notEqual(pageKey("https://www.youtube.com/watch?v=abc"), pageKey("https://www.youtube.com/watch?v=def"));
  const changes = automaticChanges([loose("here", "https://a.com/x", { selected: true, lastAccessed: NOW - DAY }),
    loose("newer", "https://a.com/x?utm_source=mail", { lastAccessed: NOW - 1000 }),
    loose("n1", "about:newtab", { blank: true }), loose("n2", "about:newtab", { blank: true })], { now: NOW });
  assert.deepEqual(changes.map(change => [change.tabId, change.kind]), [["n1", "blank"], ["n2", "blank"], ["newer", "duplicates"]]);
});

const folder = (id, label, extra = {}) => ({ id, label, parent: null, parentLabel: null, tabs: [], folders: [], kept: false, ...extra });
const groups = (tabs, folders = []) => Object.fromEntries(analyze(tabs, { now: NOW, folders }).suggestions.map(entry => [entry.id, entry.changes]));

test("unused loose tabs are archived, and unused saved tabs are only unloaded", () => {
  const old = { lastAccessed: NOW - 20 * DAY };
  const found = groups([tab("loose", "https://a.com", { ...old, temporary: true }), tab("filed", "https://b.com", { ...old, folder: "F", folderId: "f" }),
    tab("asleep", "https://c.com", { ...old, folder: "F", folderId: "f", unloaded: true }), tab("never", "https://d.com", { lastAccessed: 0, temporary: true })]);
  assert.deepEqual(found.archive.map(change => [change.tabId, change.action, change.reason]), [["loose", "archive", "Not used for 20 days"]]);
  assert.deepEqual(found.inactive.map(change => change.tabId), ["filed"]);
});

test("duplicate detection respects containers, private browsing, groups you made and typed input", () => {
  const url = "https://shop.com/sofa";
  const original = tab("a", url);
  for (const extra of [{ containerId: 2 }, { privateBrowsingId: 1 }, { grouped: true }, { unsavedInput: true }]) {
    assert.equal(groups([original, tab("b", url, extra)]).duplicates, undefined);
  }
});

test("empty, repeated and needlessly nested folders are suggested, while live folders are kept", () => {
  const found = groups([], [folder("empty", "Empty"), folder("kept", "Live folder", { kept: true }),
    folder("trips", "Trips", { tabs: ["1"] }), folder("again", "trips ", { tabs: ["2"], folders: ["x"] }), folder("x", "Trips", { parent: "again", tabs: ["3"] }),
    folder("elsewhere", "Trips", { parent: "other", tabs: ["4"] }), folder("lima", "Trips", { kept: true, tabs: ["5"] }),
    folder("outer", "Outer", { folders: ["inner"] }), folder("inner", "Inner", { parent: "outer", tabs: ["6"] }),
    folder("holder", "Holder", { folders: ["kept"] })]);
  assert.deepEqual(found.empty.map(change => change.folderId), ["empty"]);
  assert.deepEqual(found.folders.map(change => [change.action, change.folderId, change.into]), [["mergeFolder", "again", "trips"], ["unwrapFolder", "outer", "inner"]]);
});

test("loose tabs join a folder only when it holds nothing but their site", () => {
  const filed = (id, url, folderId) => tab(id, url, { folder: folderId, folderId });
  const tabs = [filed("m1", "https://maps.com/1", "maps"), filed("m2", "https://maps.com/2", "maps"), filed("x1", "https://mixed.com/1", "mixed"), filed("x2", "https://other.com/1", "mixed"),
    tab("loose", "https://maps.com/3"), tab("mixed", "https://mixed.com/2")];
  const folders = [folder("maps", "Maps", { tabs: ["m1", "m2"] }), folder("mixed", "Mixed", { tabs: ["x1", "x2"] })];
  assert.deepEqual(groups(tabs, folders).file.map(change => [change.tabId, change.into, change.destination]), [["loose", "maps", "Maps"]]);
  assert.equal(groups(tabs, folders.map(item => ({ ...item, kept: true }))).file, undefined);
});

test("a clearer title uses only the page's own words", () => {
  assert.equal(clearerTitle("How to choose a sofa that lasts | Sofas Example", "https://www.sofas.example/a"), "How to choose a sofa that lasts");
  assert.equal(clearerTitle("(3) A very long video name that goes on - YouTube", "https://www.youtube.com/watch?v=1"), "A very long video name that goes on");
  assert.equal(clearerTitle("Fix a crash - Pull Request #12 · owner/repo · GitHub", "https://github.com/owner/repo/pull/12"), "Fix a crash - Pull Request #12 · owner/repo");
  // Too short to need it, or nothing but the page's own title to keep.
  assert.equal(clearerTitle("Home | GitHub", "https://github.com"), null);
  assert.equal(clearerTitle("A long title that says nothing about its site", "https://a.com"), null);
});

test("only saved pages are renamed, never to a name another tab has", () => {
  const long = "How to choose a sofa that lasts | Sofas";
  const saved = { folder: "F", folderId: "f" };
  const url = "https://sofas.com/a";
  const rename = (extra, others = []) => groups([tab("one", url, { title: long, ...extra }), ...others]).titles?.map(change => change.destination);
  assert.deepEqual(rename(saved), ["How to choose a sofa that lasts"]);
  for (const extra of [{}, { ...saved, renamed: true }, { ...saved, keptFolder: true }]) assert.equal(rename(extra), undefined);
  assert.equal(rename(saved, [tab("two", "https://b.com", { title: "How to choose a sofa that lasts" })]), undefined);
});

test("tabs in a split view or in a live folder are protected", () => {
  for (const name of ["split", "live"]) assert.ok(protection(tab("t", "https://a.com", { [name]: true }), NOW));
});

test("a suggestion's key changes when what it would do changes", () => {
  const change = { action: "rename", tabId: "t", destination: "A" };
  assert.equal(changeKey(change), changeKey({ ...change, title: "x", reason: "y" }));
  assert.notEqual(changeKey(change), changeKey({ ...change, destination: "B" }));
  assert.notEqual(changeKey({ action: "file", tabId: "t", into: "a" }), changeKey({ action: "file", tabId: "t", into: "b" }));
  assert.equal(cleanupSummary({ closed: 2, removed: 1, unloaded: 0 }), "Closed 2 tabs, removed 1 folder");
  assert.equal(cleanupSummary({ closed: 0 }), "");
});

test("reviewing one folder finds its duplicates and its sites, and the preview shows them inside it", () => {
  const inWork = (id, url, extra = {}) => tab(id, url, { folder: "Work", folderId: "work", pinned: false, temporary: false, arranged: true, ...extra });
  const tabs = [
    inWork("a", "https://github.com/a/b/issues/1", { lastAccessed: NOW - 2 * DAY }),
    inWork("b", "https://github.com/a/b/issues/1", { lastAccessed: NOW - 1000 }),
    inWork("c", "https://github.com/a/b/pull/2"),
    inWork("d", "https://figma.com/file/1"),
    inWork("e", "https://figma.com/file/2"),
    inWork("f", "https://docs.example/y"),
  ];
  // Without a scope, every tab in a folder is saved and left alone.
  assert.equal(analyze(tabs, { now: NOW }).suggestions.length, 0);
  const result = analyze(tabs, { now: NOW, scope: "work", scopeLabel: "Work" });
  const duplicates = result.suggestions.find(entry => entry.id === "duplicates");
  assert.deepEqual(duplicates.changes.map(change => [change.tabId, change.action, change.keepTabId]), [["a", "close", "b"]]);
  const related = result.suggestions.find(entry => entry.id === "related").changes;
  assert.deepEqual(related.map(change => [change.tabId, change.destination, change.parent]),
    [["b", "GitHub", "work"], ["c", "GitHub", "work"], ["d", "Figma", "work"], ["e", "Figma", "work"]]);
  assert.match(related[0].reason, /in Work are from github\.com/);
  assert.notEqual(changeKey(related[0]), changeKey({ ...related[0], parent: null }));
  // The preview shows the new folders inside the folder, and the closed copy gone.
  const layout = [{ id: "folder", label: "Work", rows: tabs.map(entry => ({ id: entry.id, title: entry.title })) }];
  const after = previewLayout(layout, [...duplicates.changes, ...related]);
  assert.deepEqual(after[0].rows.map(row => row.tabs ? [row.label, row.kind, row.tabs.map(item => item.id)] : row.id),
    [["Figma", "folder", ["d", "e"]], ["GitHub", "folder", ["b", "c"]], "f"]);
  // A folder holding a single site isn't split up.
  const one = analyze([inWork("x", "https://a.com/1"), inWork("y", "https://a.com/2")], { now: NOW, scope: "work" });
  assert.equal(one.suggestions.find(entry => entry.id === "related"), undefined);
});
