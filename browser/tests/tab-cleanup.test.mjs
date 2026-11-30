import assert from "node:assert/strict";
import test from "node:test";
import { analyze, automaticChanges, folderName, pageKey, protection } from "../overlay/lima/ui/tab-cleanup.sys.mjs";

const NOW = Date.UTC(2026, 10, 28);
const DAY = 86_400_000;
const tab = (id, url, extra = {}) => ({ id, url, title: id, lastAccessed: NOW - DAY, ...extra });

test("duplicates ignore tracking parameters and keep the copy used last", () => {
  assert.equal(pageKey("https://www.example.com/a/?utm_source=x#top"), pageKey("https://example.com/a"));
  const result = analyze([tab("old", "https://shop.com/sofa?utm_source=ad", { lastAccessed: NOW - 3 * DAY }), tab("new", "https://shop.com/sofa", { lastAccessed: NOW - 1000 })], { now: NOW });
  const duplicates = result.suggestions.find(entry => entry.id === "duplicates");
  assert.deepEqual(duplicates.changes.map(change => [change.tabId, change.action]), [["old", "close"]]);
});

test("protected tabs are never suggested, and say why", () => {
  const tabs = [tab("pinned", "https://a.com", { pinned: true }), tab("music", "https://b.com", { playing: true }), tab("agent", "https://c.com", { agent: true }),
    tab("login", "https://d.com/login", { lastAccessed: NOW - 5 * 60_000 }), tab("lima", "about:lima?note=1"), tab("form", "https://e.com", { unsavedInput: true })];
  const result = analyze([...tabs, ...tabs.map(entry => ({ ...entry, id: `${entry.id}2` }))], { now: NOW });
  assert.equal(result.suggestions.flatMap(entry => entry.changes).length, 0);
  assert.equal(protection(tabs[3], NOW), "Signing in or confirming right now");
  assert.equal(result.protected.length, 12);
});

test("inactive tabs are unloaded, related tabs become folders, finished research and temporary pages close", () => {
  const result = analyze([
    tab("stale", "https://news.com/1", { lastAccessed: NOW - 30 * DAY }),
    tab("g1", "https://github.com/a"), tab("g2", "https://github.com/b"), tab("g3", "https://github.com/c"),
    tab("done", "https://sofa.com", { workspace: "w", workspaceDone: true }),
    tab("thanks", "https://store.com/checkout/thank-you", { lastAccessed: NOW - 3 * 60 * 60_000 }),
  ], { now: NOW });
  const byId = Object.fromEntries(result.suggestions.map(entry => [entry.id, entry.changes]));
  assert.deepEqual(byId.inactive.map(change => [change.tabId, change.action]), [["stale", "unload"]]);
  assert.deepEqual(byId.related.map(change => change.destination), ["GitHub", "GitHub", "GitHub"]);
  assert.deepEqual(byId.completed.map(change => change.tabId), ["done"]);
  assert.deepEqual(byId.temporary.map(change => change.tabId), ["thanks"]);
  assert.equal(folderName("docs.python.org"), "Python Docs");
  assert.equal(folderName("127.0.0.1"), "127.0.0.1");
});

test("the broom changes only temporary tabs, and never files them into folders", () => {
  const loose = (id, url, extra = {}) => tab(id, url, { temporary: true, ...extra });
  const changes = automaticChanges([
    // A saved copy neither goes nor counts as the copy to keep.
    tab("saved", "https://shop.com/sofa", { lastAccessed: NOW }),
    tab("filed", "https://shop.com/sofa", { folder: "Shopping" }),
    loose("copy", "https://shop.com/sofa"),
    tab("research", "https://sofa.com", { workspace: "w", workspaceDone: true }),
    tab("saved-stale", "https://old.com", { lastAccessed: NOW - 30 * DAY }),
    loose("old", "https://news.com/1", { lastAccessed: NOW - DAY }), loose("new", "https://news.com/1", { lastAccessed: NOW - 1000 }),
    loose("stale", "https://stale.com", { lastAccessed: NOW - 30 * DAY }),
    loose("asleep", "https://asleep.com", { lastAccessed: NOW - 30 * DAY, unloaded: true }),
    loose("g1", "https://github.com/a"), loose("g2", "https://github.com/b"), loose("g3", "https://github.com/c"),
    loose("here", "https://here.com", { selected: true }), loose("here2", "https://here.com", { playing: true }),
  ], { now: NOW });
  assert.deepEqual(changes.map(change => [change.tabId, change.action]), [["old", "close"], ["stale", "unload"]]);
});
