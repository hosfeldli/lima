import assert from "node:assert/strict";
import test from "node:test";
import { FROM_APPS_DAYS, SESSION_GAP, buildSessions, comingBack, fromOtherApps, countsLabel, focusOrder, layout, moveFocus, restorePlan, summary, visibleRows } from "../overlay/lima/ui/rewind-timeline.sys.mjs";

const NOON = new Date(2026, 11, 2, 12).getTime();
const MIN = 60_000;
let next = 0;
const visit = (url, at, extra = {}) => ({ k: `e${next++}`, kind: "history", url, title: url, at, ...extra });

test("a 30-minute pause or midnight starts a new session, newest first", () => {
  const entries = [
    visit("https://a.test/1", NOON), visit("https://b.test/2", NOON - 10 * MIN), visit("https://c.test/3", NOON - 10 * MIN - SESSION_GAP - 1),
    visit("https://d.test/4", new Date(2026, 11, 1, 23, 59).getTime()), visit("https://e.test/5", new Date(2026, 11, 2, 0, 5).getTime()),
  ];
  const sessions = buildSessions(entries);
  assert.deepEqual(sessions.map(session => session.items.map(item => item.url.slice(8, 9))), [["a", "b"], ["c"], ["e"], ["d"]]);
  assert.equal(sessions[0].end, NOON);
  assert.equal(sessions[0].start, NOON - 10 * MIN);
});

test("a page shows once per session, its closed copy ahead of the History visit", () => {
  const entries = [
    visit("https://a.test/", NOON), visit("https://a.test/", NOON - MIN),
    { ...visit("https://a.test/", NOON - 2 * MIN), kind: "cleared", id: "x", group: "batch" },
    visit("https://b.test/", NOON - 3 * MIN),
  ];
  const [session] = buildSessions(entries);
  assert.deepEqual(session.items.map(item => item.kind), ["cleared", "history"]);
  assert.equal(countsLabel(session), "2 pages · 1 cleared");
  assert.equal(summary(session), "a.test and b.test");
});

test("filters and search narrow by kind, title, address, folder and page text", () => {
  const entries = [
    visit("https://docs.swift.org/concurrency", NOON, { title: "Concurrency", text: "Actors isolate their state" }),
    { ...visit("https://github.com/lima", NOON - MIN), kind: "archived", id: "a", folder: "Work" },
    { ...visit("https://news.test/", NOON - 2 * MIN), kind: "closed", id: "c" },
  ];
  const urls = options => buildSessions(entries, options).flatMap(session => session.items.map(item => item.url));
  assert.deepEqual(urls({ filter: "archived" }), ["https://github.com/lima"]);
  assert.deepEqual(urls({ filter: "closed" }), ["https://news.test/"]);
  assert.deepEqual(urls({ query: "actors" }), ["https://docs.swift.org/concurrency"]);
  assert.deepEqual(urls({ query: "work lima" }), ["https://github.com/lima"]);
  assert.deepEqual(urls({ query: "nothing here" }), []);
});

test("restoring a session brings cleared batches back whole, then closed pages, then History", () => {
  const items = [
    { kind: "cleared", id: "1", group: "g", url: "https://a.test/" },
    { kind: "cleared", id: "2", group: "g", url: "https://b.test/" },
    { kind: "archived", id: "3", url: "https://c.test/" },
    { kind: "closed", id: "4", url: "https://d.test/", restored: 1 },
    { kind: "history", url: "https://a.test/" },
    { kind: "history", url: "https://e.test/" },
  ];
  assert.deepEqual(restorePlan(items), { batches: ["g"], ids: ["3", "4"], urls: ["https://e.test/"] });
});

test("the layout finds the rows on screen among 10,000 entries quickly", () => {
  const entries = Array.from({ length: 10_000 }, (_, index) => visit(`https://site${index % 300}.test/${index}`, NOON - index * (index % 5 ? 4 : 45) * MIN));
  const started = performance.now();
  const sessions = buildSessions(entries);
  const expanded = new Set([sessions[3].key]);
  const view = layout(sessions, { expanded, width: 900 });
  const top = Math.round(view.height / 2);
  const shown = visibleRows(view.rows, top, 900, 0);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 150, `took ${elapsed} ms`);
  assert.ok(shown.length > 0 && shown.every(row => row.top < top + 900 && row.top + row.height > top));
  // Every row follows the one before it.
  for (let index = 1; index < view.rows.length; index++) assert.equal(view.rows[index].top, view.rows[index - 1].top + view.rows[index - 1].height);
  assert.equal(view.columns, 4);
});

test("arrow keys move through a session's grid and back to its header", () => {
  const entries = Array.from({ length: 7 }, (_, index) => visit(`https://a.test/${index}`, NOON - index * MIN));
  entries.push(visit("https://b.test/", NOON - 2 * SESSION_GAP));
  const sessions = buildSessions(entries);
  const expanded = new Set([sessions[0].key]);
  const order = focusOrder(sessions, expanded);
  assert.equal(order.length, 1 + 7 + 1);
  assert.equal(moveFocus(order, 0, "ArrowDown", 3), 1);
  assert.equal(moveFocus(order, 1, "ArrowDown", 3), 4);
  assert.equal(moveFocus(order, 1, "ArrowRight", 3), 2);
  assert.equal(moveFocus(order, 1, "ArrowLeft", 3), 1);
  assert.equal(moveFocus(order, 2, "ArrowUp", 3), 0);
  // From the last row of cards, down leaves the grid for the next session.
  assert.equal(moveFocus(order, 7, "ArrowDown", 3), 8);
  assert.equal(moveFocus(order, 3, "End", 3), 8);
});

test("search combines words with dates: today, yesterday, a weekday, a month and day", () => {
  const now = NOON; // Wednesday, December 2, 2026
  const day = 86_400_000;
  const entries = [
    visit("https://a.test/swift", now - MIN, { title: "Swift guide" }),
    visit("https://b.test/swift", now - day, { title: "Swift forums" }),
    visit("https://c.test/swift", now - 2 * day, { title: "Swift news", folder: "Reading" }),
    visit("https://d.test/may", new Date(2026, 4, 3, 12).getTime(), { title: "May plans" }),
    visit("https://e.test/old", new Date(2026, 10, 2, 12).getTime(), { title: "November page" }),
  ];
  const found = query => buildSessions(entries, { query, now }).flatMap(session => session.items.map(item => item.url.slice(8, 9))).sort().join("");
  assert.equal(found("swift today"), "a");
  assert.equal(found("swift yesterday"), "b");
  assert.equal(found("monday swift"), "c");
  assert.equal(found("reading monday"), "c");
  assert.equal(found("dec 1"), "b");
  assert.equal(found("2 november"), "e");
  assert.equal(found("2026-12-02"), "a");
  // A word that names a date still finds the text.
  assert.equal(found("may"), "d");
  assert.equal(found("swift"), "abc");
});

test("saved sessions have their own shelf, one session each, named", () => {
  const saved = (url, group, name, at) => ({ k: `s${next++}`, kind: "saved", url, title: url, at, group, name, id: url });
  const entries = [visit("https://a.test/", NOON),
    saved("https://x.test/1", "g1", "Trip", NOON - 40 * 86_400_000), saved("https://x.test/2", "g1", "Trip", NOON - 3 * 86_400_000),
    saved("https://y.test/", "g2", "Taxes", NOON - 5 * 86_400_000)];
  assert.deepEqual(buildSessions(entries).map(session => session.items.length), [1]);
  const shelf = buildSessions(entries, { filter: "saved" });
  assert.deepEqual(shelf.map(summary), ["Trip", "Taxes"]);
  assert.equal(shelf[0].items.length, 2);
  assert.equal(countsLabel(shelf[0]), "2 pages");
  assert.deepEqual(restorePlan(shelf[0].items), { batches: [], ids: ["https://x.test/2", "https://x.test/1"], urls: [] });
});

test("the Coming back shelf: snoozed tabs by when they wake, saved sessions newest first", () => {
  const now = Date.UTC(2026, 11, 4, 12);
  const shelf = comingBack({ now,
    snoozed: [{ id: "b", url: "https://www.b.example/x", title: "", until: now + 86_400_000, label: "Tomorrow, 9:00 AM" },
      { id: "a", url: "https://a.example/", title: "Read later", until: now + 20 * 60_000, label: "12:20 PM" }, { id: "bad" }],
    entries: [{ kind: "saved", group: "1", name: "Trip", url: "https://x/1", at: 5 }, { kind: "saved", group: "1", name: "Trip", url: "https://x/1", at: 6 },
      { kind: "saved", group: "1", name: "Trip", url: "https://x/2", at: 7 }, { kind: "saved", group: "2", name: "", url: "https://y/", at: 9 },
      { kind: "closed", url: "https://z/", at: 10 }] });
  assert.deepEqual(shelf.snoozed.map(item => [item.id, item.title, item.soon]), [["a", "Read later", true], ["b", "b.example", false]]);
  assert.equal(shelf.snoozed[1].label, "Tomorrow, 9:00 AM");
  assert.deepEqual(shelf.saved.map(item => [item.name, item.count, item.key]), [["Saved session", 1, "g2"], ["Trip", 2, "g1"]]);
  assert.deepEqual(comingBack(), { snoozed: [], saved: [] });
});

test("From other apps: pages dismissed from Mini Lima in the last 7 days, newest first, with their app", () => {
  const now = Date.UTC(2026, 11, 9, 12);
  const day = 86_400_000;
  const entries = [
    { k: "r1", id: "1", reason: "dismissed", kind: "closed", url: "https://a.example/x", title: "A", at: now - day, name: "Slack" },
    { k: "r2", id: "2", reason: "dismissed", kind: "closed", url: "https://b.example/", title: "", at: now - 2 * day, name: "another app" },
    { k: "r3", id: "3", reason: "dismissed", kind: "closed", url: "https://old.example/", title: "Old", at: now - (FROM_APPS_DAYS + 1) * day, name: "Mail" },
    { k: "r4", id: "4", reason: "closed", kind: "closed", url: "https://c.example/", title: "Closed in Lima", at: now - 1000 },
    { k: "r5", id: "5", reason: "dismissed", kind: "closed", url: "https://a.example/x", title: "A again", at: now - 3 * day, name: "Mail" },
    { k: "r6", id: "6", reason: "dismissed", kind: "closed", url: "https://d.example/", title: "Restored", at: now - 1000, restored: now, name: "Mail" },
    { k: "r7", id: "7", reason: "dismissed", kind: "closed", url: "about:lima?view=mini", title: "Mini", at: now - 1000, name: "Mail" },
    { k: "r8", id: "8", reason: "dismissed", kind: "closed", url: "https://typed.example/", title: "Opened from Lima Search", at: now - 500 },
  ];
  const shelf = fromOtherApps(entries, now);
  assert.deepEqual(shelf.map(item => item.id), ["1", "2"]);
  assert.equal(shelf[0].app, "Slack");
  assert.equal(shelf[1].title, "b.example", "an untitled page shows its site");
  assert.deepEqual(fromOtherApps([], now), []);
});
