import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { LIVE_SOURCES, liveKey, liveRequest, liveRows, liveSpec, liveTitle } from "../overlay/lima/ui/live-data.sys.mjs";

const registry = Object.values(LIVE_SOURCES).map(source => ({ name: source.capability, kind: "read" }));

test("each source runs one read capability with its arguments", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");
  assert.deepEqual(liveRequest({ source: "tabs", folder: "Work" }, registry, now), { name: "tabs_list", arguments: { limit: 100 } });
  assert.deepEqual(liveRequest({ source: "history", query: "github.com", days: 7 }, registry, now),
    { name: "history_search", arguments: { limit: 20, query: "github.com", since: "2026-11-26T12:00:00.000Z" } });
  assert.deepEqual(liveRequest({ source: "notes", query: "recipes" }, registry, now), { name: "notes_search", arguments: { limit: 20, query: "recipes" } });
  assert.deepEqual(liveRequest({ source: "rewind", days: 1 }, registry, now).name, "timeline_search");
});

test("a block never runs anything the registry doesn't list as a read", () => {
  assert.equal(liveRequest({ source: "tabs" }, [{ name: "tabs_list", kind: "create" }]), null);
  assert.equal(liveRequest({ source: "tabs" }, []), null);
  assert.equal(liveRequest({ source: "tabs_close" }, registry), null);
  assert.equal(liveRequest({ source: "notes" }, registry), null, "a search needs words");
  for (const source of Object.values(LIVE_SOURCES)) assert.match(source.capability, /_(list|search)$/);
});

test("rows come from the structured result, tabs filtered by folder", () => {
  const tabs = { tabs: [{ id: "t1", title: "Docs", url: "https://docs.example/a", folder: "Work" },
    { id: "t2", title: "News", url: "https://news.example/", folder: null }] };
  assert.deepEqual(liveRows({ source: "tabs", folder: "work" }, tabs), [{ title: "Docs", url: "https://docs.example/a", detail: "Work", at: null }]);
  assert.equal(liveRows({ source: "tabs" }, tabs).length, 2);
  const visits = { visits: [{ title: "", url: "https://www.github.com/x", visitedAt: "2026-12-02T10:00:00Z" }] };
  assert.deepEqual(liveRows({ source: "history", query: "github" }, visits),
    [{ title: "https://www.github.com/x", url: "https://www.github.com/x", detail: "github.com", at: "2026-12-02T10:00:00Z" }]);
  assert.deepEqual(liveRows({ source: "notes", query: "x" }, { notes: [{ id: "n 1", title: "Plan", folder: "Notes/Work" }] }),
    [{ title: "Plan", url: "about:lima?note=n%201", detail: "Notes/Work" }]);
  assert.deepEqual(liveRows({ source: "rewind" }, { pages: [{ title: "x", url: "javascript:alert(1)" }] })[0].url, null, "only web links");
  assert.equal(liveRows({ source: "tabs", limit: 1 }, tabs).length, 1);
});

test("titles, keys and bad specs", () => {
  assert.equal(liveTitle({ source: "tabs", folder: "Work" }), "Open tabs in Work");
  assert.equal(liveTitle({ source: "history", query: "github.com" }), "History for github.com");
  assert.equal(liveTitle({ source: "notes", query: "pie", title: "Pies" }), "Pies");
  assert.equal(liveKey({ source: "tabs" }), liveKey({ source: "tabs", title: "Renamed" }), "the title doesn't change what's kept");
  assert.notEqual(liveKey({ source: "tabs" }), liveKey({ source: "tabs", folder: "Work" }));
  assert.equal(liveSpec(null), null);
  assert.equal(liveSpec({ source: "nope" }), null);
  assert.equal(liveSpec({ source: "history", days: 9999 }).days, 365);
});

test("blocks refresh only when you press Refresh: no timers or polling", () => {
  const rich = readFileSync(new URL("../overlay/lima/ui/rich-content.js", import.meta.url), "utf8");
  const block = rich.slice(rich.indexOf("function limaData("), rich.indexOf("function editWhen("));
  assert.ok(block.includes('"Refresh"'));
  assert.doesNotMatch(block, /setInterval|setTimeout|requestAnimationFrame|IntersectionObserver|addEventListener\("(visibilitychange|focus)"/);
  assert.equal((block.match(/renderers\.limaData\(/g) ?? []).length, 1, "one fetch, inside the Refresh click");
});
