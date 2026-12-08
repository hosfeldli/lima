// Sidebar, tabs and motion (December 4 requests): the signal light, row
// states, content-aware duplicates, energy and power, speculative loading,
// the recent-tabs switcher, find in the sidebar, learned folder
// suggestions, instant first paint and the Shift-click Glance key.
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register("./resource-loader.mjs", import.meta.url);
const prefs = new Map();
globalThis.ChromeUtils ??= { defineESModuleGetters() {}, importESModule: () => ({}) };
globalThis.Services ??= {
  prefs: {
    getBoolPref: (name, fallback) => prefs.has(name) ? prefs.get(name) : fallback,
    getIntPref: (name, fallback) => prefs.has(name) ? prefs.get(name) : fallback,
    getStringPref: (name, fallback) => prefs.has(name) ? prefs.get(name) : fallback,
  },
};

const { signalDuration, SIGNAL_MS, signal } = await import("../overlay/lima/ui/signal.sys.mjs");
const { rowState, BADGE_STATES } = await import("../overlay/lima/ui/tab-states.sys.mjs");
const { canonicalFor, simhash, hamming, sameArticle } = await import("../overlay/lima/ui/page-identity.sys.mjs");
const { analyze } = await import("../overlay/lima/ui/tab-cleanup.sys.mjs");
const { energyLevel, shareByWindow } = await import("../overlay/lima/LimaEnergy.sys.mjs");
const { unloadAfterWhileSaving, savingWords } = await import("../overlay/lima/LimaPower.sys.mjs");
const { preconnectOrigin, PRECONNECT_LIMIT } = await import("../overlay/lima/LimaSpeculative.sys.mjs");
const { hapticAllowed } = await import("../overlay/lima/LimaHaptics.sys.mjs");
const { rowsToKeep, mayKeepRows } = await import("../overlay/lima/LimaFirstPaint.sys.mjs");
const { glanceActivation } = await import("../overlay/lima/LimaGlanceLinks.sys.mjs");
const { recentTabs, stepTo } = await import("../overlay/lima/LimaTabSwitcher.sys.mjs");
const { rowMatches, startsFind } = await import("../overlay/lima/LimaSidebarFind.sys.mjs");
const { shouldAsk, suggestionFor } = await import("../overlay/lima/LimaFolderSuggest.sys.mjs");
const { previewFacts } = await import("../overlay/lima/LimaTabPreview.sys.mjs");
const { heaviestFirst } = await import("../overlay/lima/LimaMemory.sys.mjs");

test("the signal light has three strengths with the requested timing", () => {
  assert.equal(signalDuration("flash"), 900);
  // Reduce Motion: a still tint for 1.5 s, then a 300 ms fade.
  assert.equal(signalDuration("flash", { reduced: true }), 1800);
  assert.equal(signalDuration("check"), SIGNAL_MS.check);
  assert.equal(signalDuration("glow", { ms: 5000 }), 5000);
  assert.throws(() => signalDuration("blink"));
});

test("a signal lights a node, replaces the last one and ends", () => {
  const timers = [];
  const attrs = new Map();
  const win = { matchMedia: () => ({ matches: false }), setTimeout: (fn, ms) => { timers.push([fn, ms]); return timers.length; },
    clearTimeout: () => {}, addEventListener() {}, removeEventListener() {} };
  const node = { ownerDocument: { defaultView: win }, isConnected: true, getBoundingClientRect() {},
    setAttribute: (name, value) => attrs.set(name, value), getAttribute: name => attrs.get(name) ?? null, removeAttribute: name => attrs.delete(name) };
  const stop = signal(node, "flash");
  assert.equal(attrs.get("lima-signal"), "flash");
  assert.equal(timers.at(-1)[1], 900);
  signal(node, "check");
  assert.equal(attrs.get("lima-signal"), "check");
  stop(); // the old flash's end no longer touches the check
  assert.equal(attrs.get("lima-signal"), "check");
  timers.at(-1)[0]();
  assert.equal(attrs.has("lima-signal"), false);
});

test("a row shows one state, in order", () => {
  assert.equal(rowState({ sharing: true, playing: true, busy: true, woke: true, unloaded: true }), "call");
  assert.equal(rowState({ playing: true, busy: true }), "playing");
  assert.equal(rowState({ busy: true, woke: true }), "loading");
  assert.equal(rowState({ woke: true }), "snoozed");
  // No AI-looking mark: a page Lima learned you come back to looks like any other.
  assert.equal(rowState({ revisit: 0.9, unloaded: true }), "unloaded");
  assert.equal(rowState({ revisit: 0.9 }), null);
  assert.equal(rowState({}), null);
  assert.deepEqual(BADGE_STATES, ["call", "snoozed"]);
});

const ARTICLE = "The city council voted on Tuesday to expand the bike lane network across the downtown core, ".repeat(12);

test("a page may name its own address, but only on its own site", () => {
  assert.equal(canonicalFor("https://m.news.example/a?ref=x", { canonical: "https://www.news.example/a" }), "https://www.news.example/a");
  assert.equal(canonicalFor("https://news.example/a", { canonical: "/story/a" }), "https://news.example/story/a");
  assert.equal(canonicalFor("https://news.example/a", { ogURL: "https://news.example/og" }), "https://news.example/og");
  assert.equal(canonicalFor("https://evil.example/a", { canonical: "https://bank.example/" }), null);
  assert.equal(canonicalFor("https://news.example/a", { canonical: "javascript:alert(1)" }), null);
});

test("SimHash: the same words match, different words don't", () => {
  const a = simhash(ARTICLE), b = simhash(`${ARTICLE} Updated.`);
  const other = simhash("Recipes for a quick weeknight dinner with lemon, garlic and fresh herbs from the market stall. ".repeat(12));
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.ok(hamming(a, b) <= 3, `hamming ${hamming(a, b)}`);
  assert.ok(hamming(a, other) > 10, `hamming ${hamming(a, other)}`);
  assert.equal(simhash("too short"), "");
  const page = { url: "https://news.example/a", title: "Council expands bike lanes", fingerprint: a, length: 1100 };
  assert.equal(sameArticle(page, { ...page, url: "https://news.example/amp/a", fingerprint: b }), true);
  assert.equal(sameArticle(page, { ...page, url: "https://other.example/a", fingerprint: b }), false);
  assert.equal(sameArticle(page, { ...page, url: "https://news.example/b", title: "Weather this weekend", fingerprint: b }), false);
});

test("Cleanup closes the same article at two addresses and keeps the one you used last", () => {
  const fingerprint = simhash(ARTICLE);
  const base = { temporary: true, lastAccessed: Date.now() - 60_000, title: "Council expands bike lanes", textLength: 1100 };
  const tabs = [
    { ...base, id: "a", url: "https://news.example/2026/12/bike-lanes?utm_source=x", fingerprint },
    { ...base, id: "b", url: "https://news.example/amp/bike-lanes", fingerprint, lastAccessed: Date.now() - 1000 },
    { ...base, id: "c", url: "https://news.example/print/77", canonical: "https://news.example/2026/12/bike-lanes" },
    { ...base, id: "d", url: "https://news.example/other", title: "Other story" },
  ];
  const duplicates = analyze(tabs).suggestions.find(item => item.id === "duplicates");
  const closed = duplicates.changes.map(change => change.tabId).sort();
  assert.deepEqual(closed, ["a", "c"]);
  assert.ok(duplicates.changes.some(change => /same article/.test(change.reason)));
});

test("energy: CPU is split between a process's tabs and named in three levels", () => {
  const first = { children: [{ pid: 1, cpuTime: 0, windows: [{ outerWindowId: 10 }, { outerWindowId: 11 }] }, { pid: 2, cpuTime: 0, windows: [{ outerWindowId: 12 }] }] };
  const second = { children: [{ pid: 1, cpuTime: 300e6, memory: 400e6, windows: [{ outerWindowId: 10 }, { outerWindowId: 11 }] },
    { pid: 2, cpuTime: 1e6, memory: 100e6, windows: [{ outerWindowId: 12 }] }] };
  const share = shareByWindow(first, second, 600);
  assert.equal(share.get(10).cpu, 0.25);
  assert.equal(share.get(10).memory, 200e6);
  assert.equal(energyLevel(share.get(10)), "high");
  assert.equal(energyLevel(share.get(12)), "low");
  assert.equal(energyLevel({ cpu: 0.05 }), "medium");
  const tabs = [{ id: "quiet", lastAccessed: 1 }, { id: "busy", lastAccessed: 5 }];
  const energy = new Map([[tabs[1], { level: "high" }], [tabs[0], { level: "low" }]]);
  assert.deepEqual(heaviestFirst(tabs, energy).map(tab => tab.id), ["busy", "quiet"]);
});

test("saving power unloads sooner, and says so once", () => {
  assert.equal(unloadAfterWhileSaving(0, false), 0);
  assert.equal(unloadAfterWhileSaving(0, true), 30 * 60_000);
  assert.equal(unloadAfterWhileSaving(60 * 60_000, true), 30 * 60_000);
  assert.equal(unloadAfterWhileSaving(6 * 60_000, true), 5 * 60_000);
  assert.match(savingWords({ lowPower: true }).title, /Low Power Mode/);
  assert.match(savingWords({ onBattery: true }).title, /On battery/);
});

test("speculative loading connects once per site, a few at a time, never to other schemes", () => {
  const seen = new Map();
  assert.equal(preconnectOrigin("https://a.example/x", { now: 0, seen }), "https://a.example");
  assert.equal(preconnectOrigin("https://a.example/y", { now: 10, seen }), null);
  assert.equal(preconnectOrigin("https://a.example/y", { now: 10_001, seen }), "https://a.example");
  assert.equal(preconnectOrigin("about:preferences", { now: 0, seen }), null);
  assert.equal(preconnectOrigin("https://b.example/", { now: 0, seen: new Map(), enabled: false }), null);
  const many = new Map();
  const made = Array.from({ length: 12 }, (_, i) => preconnectOrigin(`https://s${i}.example/`, { now: 0, seen: many })).filter(Boolean);
  assert.equal(made.length, PRECONNECT_LIMIT);
});

test("trackpad taps: only the three named ones, only in front, never twice in 150 ms", () => {
  assert.equal(hapticAllowed({ pattern: "snap", focused: true, now: 1000, lastAt: 0 }), true);
  assert.equal(hapticAllowed({ pattern: "snap", focused: false, now: 1000, lastAt: 0 }), false);
  assert.equal(hapticAllowed({ pattern: "snap", focused: true, now: 1100, lastAt: 1000 }), false);
  assert.equal(hapticAllowed({ pattern: "buzz", focused: true, now: 1000, lastAt: 0 }), false);
});

test("first paint keeps visible rows, small icons, never private or locked", () => {
  const rows = rowsToKeep([
    { kind: "tab", title: "A", icon: "https://a.example/favicon.ico", depth: 0 },
    { kind: "tab", title: "Hidden", hidden: true },
    { kind: "folder", title: "Work", depth: 0 },
    { kind: "tab", title: "B", icon: `data:image/png;base64,${"A".repeat(5000)}`, depth: 1, selected: true },
    { kind: "tab", title: "C", icon: "file:///etc/passwd" },
  ]);
  assert.deepEqual(rows.map(row => [row.title, row.icon ? "icon" : "", row.depth]), [["A", "icon", 0], ["Work", "", 0], ["B", "", 1], ["C", "", 0]]);
  assert.equal(rowsToKeep(Array.from({ length: 200 }, (_, i) => ({ kind: "tab", title: String(i) }))).length, 80);
  assert.equal(mayKeepRows({}), true);
  assert.equal(mayKeepRows({ privateWindow: true }), false);
  assert.equal(mayKeepRows({ locked: true }), false);
  assert.equal(mayKeepRows({ censored: true }), false);
});

test("Shift-click is Glance's key unless you turn it off", () => {
  assert.equal(glanceActivation(true), "shift");
  assert.equal(glanceActivation(false), "");
});

test("the recent-tabs switcher orders by use and wraps", () => {
  const tabs = [{ id: 1, lastAccessed: 5 }, { id: 2, lastAccessed: 9 }, { id: 3, lastAccessed: 1, selected: true }];
  assert.deepEqual(recentTabs(tabs).map(tab => tab.id), [3, 2, 1]);
  assert.equal(recentTabs(Array.from({ length: 20 }, (_, id) => ({ id, lastAccessed: id }))).length, 8);
  assert.equal(stepTo(1, 3), 1);
  assert.equal(stepTo(-1, 3), 2);
  assert.equal(stepTo(4, 3), 1);
  assert.equal(stepTo(1, 1), 0);
});

test("find in the sidebar matches every word in a title, address or folder", () => {
  const row = { title: "Pull request #12", url: "https://www.github.com/lima/pull/12", folder: "Development" };
  assert.equal(rowMatches(row, "github pull"), true);
  assert.equal(rowMatches(row, "develop"), true);
  assert.equal(rowMatches(row, "gitlab"), false);
  assert.equal(rowMatches(row, ""), true);
  assert.equal(startsFind({ key: "g" }), true);
  assert.equal(startsFind({ key: "g", metaKey: true }), false);
  assert.equal(startsFind({ key: " " }), false);
  assert.equal(startsFind({ key: "Enter" }), false);
});

test("learned folder suggestions ask once per site a day, only when sure, and never move by themselves", () => {
  const seen = new Set();
  const now = Date.UTC(2026, 11, 4, 12);
  assert.equal(shouldAsk({ url: "https://github.com/a", loose: true, openedAt: now - 1000, now, seen }), true);
  assert.equal(shouldAsk({ url: "https://github.com/b", loose: true, openedAt: now - 1000, now, seen }), false);
  assert.equal(shouldAsk({ url: "https://github.com/b", loose: true, openedAt: now + 86_399_000, now: now + 86_400_000, seen }), true);
  assert.equal(shouldAsk({ url: "https://news.example/", loose: false, openedAt: now, now, seen }), false);
  assert.equal(shouldAsk({ url: "https://old.example/", loose: true, openedAt: now - 3_600_000, now, seen }), false);
  const folders = [{ id: "dev", label: "Development" }];
  const tab = { id: "t", url: "https://github.com/a", title: "Repo" };
  assert.equal(suggestionFor(tab, { t: { folder: "dev", confidence: 0.9 } }, folders).label, "Development");
  assert.equal(suggestionFor(tab, { t: { folder: "dev", confidence: 0.5 } }, folders), null);
  assert.equal(suggestionFor(tab, { t: { folder: "gone", confidence: 0.9 } }, folders), null);
});

test("the preview's line names last visit, energy and snooze", () => {
  const now = 10 * 3_600_000;
  assert.deepEqual(previewFacts({ lastAccessed: now - 2 * 3_600_000, energy: "high", now }), ["Viewed 2 h ago", "High energy use"]);
  assert.deepEqual(previewFacts({ selected: true, woke: true, now }), ["Back from snooze", "Open now"]);
  assert.deepEqual(previewFacts({ lastAccessed: now - 5 * 60_000, unloaded: true, now }), ["Viewed 5 min ago", "Unloaded"]);
});
