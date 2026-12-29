import assert from "node:assert/strict";
import test from "node:test";
import {
  EXPANDED_LIMIT, INITIAL_LIMIT, ResultSet, dedupe, matchScore,
  WEB_LIMIT, nearly, navigationURL, normalizeURL, openTabMatch, sameNavigationURL, parseQuery, partialScopes, rankLocal, recentDestinations, scoreItem, suggestionParts,
} from "../overlay/lima/ui/search-ranking.sys.mjs";
import { calculate, convert, nativeTool, password, uuid } from "../overlay/lima/ui/search-tools.sys.mjs";

const NOW = Date.UTC(2026, 10, 23);
const keys = set => set.layout().sections.flatMap(section => section.items.map(item => item.key));
const local = (key, title, extra = {}) => ({ key, kind: "note", title, ...extra });
const best = text => [{ key: "web", title: text }];

test("URLs open directly and only real addresses count as URLs", () => {
  assert.equal(navigationURL("example.com"), "https://example.com");
  assert.equal(navigationURL("github.com/lima/browser?x=1"), "https://github.com/lima/browser?x=1");
  assert.equal(navigationURL("localhost:3000/app"), "http://localhost:3000/app");
  assert.equal(navigationURL("http://192.168.0.1"), "http://192.168.0.1");
  assert.equal(navigationURL("https://lima.dev"), "https://lima.dev");
  for (const text of ["github", "what is lima", "node.js tutorial", "file:///etc/passwd", "javascript:alert(1)", "v1.2"]) {
    assert.equal(navigationURL(text), null, text);
  }
});

test("exact navigation does not switch to a different route or case-sensitive path", () => {
  assert.ok(sameNavigationURL("https://example.com", "https://EXAMPLE.COM/"));
  for (const other of ["https://example.com/Docs#settings", "https://example.com/docs#notes", "http://example.com/Docs#notes"]) {
    assert.equal(sameNavigationURL("https://example.com/Docs#notes", other), false);
  }
});

test("explicit @targets are stripped from the query wherever they appear", () => {
  assert.deepEqual(parseQuery("@tabs github"), { text: "github", target: "tabs" });
  assert.deepEqual(parseQuery("meeting @notes"), { text: "meeting", target: "notes" });
  assert.deepEqual(parseQuery("summarize @page this"), { text: "summarize this", target: "page" });
  assert.deepEqual(parseQuery("email me@tabs.com"), { text: "email me@tabs.com", target: null });
  assert.deepEqual(parseQuery("  plain  "), { text: "plain", target: null });
  assert.deepEqual(parseQuery("@workspaces decant"), { text: "@workspaces decant", target: null });
  assert.deepEqual(parseQuery("@history capital one"), { text: "capital one", target: "history" });
  assert.deepEqual(parseQuery("@history furniture"), { text: "furniture", target: "history" });
});

test("> starts a command search and question marks remain in searches", () => {
  assert.deepEqual(parseQuery(">mute"), { text: "mute", target: "commands" });
  assert.deepEqual(parseQuery("> new note"), { text: "new note", target: "commands" });
  assert.deepEqual(parseQuery("? what is a heat pump"), { text: "? what is a heat pump", target: null });
  assert.deepEqual(parseQuery("what is it?"), { text: "what is it?", target: null }, "a trailing ? is just a question");
  assert.deepEqual(partialScopes("@no"), ["notes"]);
  assert.deepEqual(partialScopes("@b"), []);
  assert.deepEqual(partialScopes("plain"), []);
  // Recipes have their own scope, the Cookbook.
  assert.deepEqual(parseQuery("@cookbook bread"), { text: "bread", target: "cookbook" });
  assert.deepEqual(parseQuery("@recipes pie"), { text: "pie", target: "cookbook" });
  assert.deepEqual(partialScopes("@coo"), ["cookbook"]);
});

test("exact matches outrank prefixes, word prefixes and substrings", () => {
  assert.ok(matchScore("github", "GitHub") > matchScore("github", "GitHub Desktop"));
  assert.ok(matchScore("hub", "Git Hub page") > matchScore("hub", "GitHub"));
  assert.ok(matchScore("hub", "GitHub") > matchScore("hub", "Example", "https://example.com/hub"));
  assert.equal(matchScore("github", "Home", "https://github.com/"), 100);
  assert.equal(matchScore("zzz", "GitHub"), 0);
});

test("abbreviations and one-letter slips still match, weaker than real matches", () => {
  assert.ok(matchScore("ln", "Lima Notes") > 0);
  assert.ok(matchScore("gh", "GitHub") > 0);
  assert.ok(matchScore("lmia", "Lima website") > 0);
  assert.ok(matchScore("recipie", "Pasta recipe") > 0);
  assert.ok(matchScore("gooogle", "Search", "https://www.google.com/") > 0);
  assert.ok(matchScore("lmia", "Lima website") < matchScore("lim", "Lima website"));
  assert.equal(matchScore("cat", "Car parts"), 0, "short words need an exact match");
  assert.ok(!nearly("budget", "bagels"));
  for (const word of ["recpie", "ercipe", "recip", "rrecipe", "xecipe", "recipex", "recipes"]) assert.ok(nearly(word, "recipe"), word);
  for (const word of ["ercpie", "xxcipe", "rcpe", "recipexy"]) assert.ok(!nearly(word, "recipe"), word);
});

test("tabs, Reading List pages and history for one page merge into a single tab row", () => {
  const merged = dedupe([
    { key: "hist:a", kind: "history", title: "Docs", url: "https://www.example.com/docs/", frecency: 900 },
    { key: "tab:1", kind: "tab", title: "Docs", url: "https://example.com/docs#intro", lastUsed: NOW },
    { key: "bm:a", kind: "reading", title: "Docs", url: "http://example.com/docs" },
    { key: "note:1", kind: "note", title: "Docs" },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].key, "tab:1");
  assert.equal(merged[0].subtitle, "Open tab · Reading List");
  assert.equal(merged[0].frecency, 900);
  assert.equal(normalizeURL("HTTPS://www.Example.com/docs/index.html#x"), "example.com/docs");
});

test("open tabs, current-workspace items and recent use rank higher", () => {
  const ranked = rankLocal("plan", [
    { key: "h", kind: "history", title: "Plan" },
    { key: "t", kind: "tab", title: "Plan" },
    { key: "w", kind: "tab", title: "Plan", inCurrentWorkspace: true },
    { key: "old", kind: "note", title: "Plan", lastUsed: NOW - 90 * 86_400_000 },
    { key: "new", kind: "note", title: "Plan", lastUsed: NOW },
  ], NOW).map(item => item.key);
  assert.equal(ranked[0], "w");
  assert.ok(ranked.indexOf("t") < ranked.indexOf("old"));
  assert.ok(ranked.indexOf("new") < ranked.indexOf("old"));
  assert.ok(ranked.indexOf("t") < ranked.indexOf("h"), "open tabs before history");
  assert.ok(ranked.indexOf("h") < ranked.indexOf("old"), "history before an old note");
});

test("search order: open tab, frequent site, Reading List page, history, note", () => {
  const ranked = rankLocal("docs", [
    { key: "note", kind: "note", title: "Docs" },
    { key: "hist", kind: "history", title: "Docs", url: "https://a.example/docs", frecency: 20 },
    { key: "bm", kind: "reading", title: "Docs", url: "https://b.example/docs", frecency: 20 },
    { key: "freq", kind: "history", title: "Docs", url: "https://c.example/docs", frecency: 90000 },
    { key: "tab", kind: "tab", title: "Docs", url: "https://d.example/docs" },
  ], NOW).map(item => item.key);
  assert.deepEqual(ranked, ["tab", "freq", "bm", "hist", "note"]);
});

test("equal scores keep arrival order, so ranking is deterministic", () => {
  const items = Array.from({ length: 6 }, (_, index) => local(`n${index}`, "Same title"));
  assert.deepEqual(rankLocal("same", items, NOW).map(item => item.key), items.map(item => item.key));
});

test("six rows show first; the rest load on scroll", () => {
  const set = new ResultSet("note", { webExpected: false });
  set.setBest(best("note"));
  set.addLocal(Array.from({ length: 20 }, (_, index) => local(`n${index}`, `Note ${index}`)), NOW);
  const { sections, hidden } = set.layout();
  assert.equal(sections.reduce((sum, section) => sum + section.items.length, 0), INITIAL_LIMIT);
  assert.equal(hidden, 21 - INITIAL_LIMIT);
  set.expand();
  assert.equal(keys(set).length, 21);
  assert.ok(keys(set).length <= EXPANDED_LIMIT);
});

test("headings appear only when more than one category is visible", () => {
  const set = new ResultSet("x", { webExpected: false });
  set.setBest(best("x"));
  assert.equal(set.layout().headings, false);
  assert.deepEqual(set.layout().sections.map(section => section.id), ["best"]);
  set.addLocal([local("n", "x note")], NOW);
  assert.equal(set.layout().headings, true);
  assert.deepEqual(set.layout().sections.map(section => section.title), ["Best match", "In Lima"]);
});

test("at most three search suggestions show, below local results", () => {
  const set = new ResultSet("lima", { webExpected: true });
  set.setBest(best("lima"));
  set.addLocal(Array.from({ length: 12 }, (_, index) => local(`n${index}`, `lima ${index}`)), NOW);
  const before = keys(set);
  assert.equal(set.layout().reserve, WEB_LIMIT, "room is kept while suggestions load");
  set.setWeb(["s1", "s2", "s3", "s4", "s5"].map(key => ({ key, title: `lima ${key}` })));
  const after = keys(set);
  assert.deepEqual(after.slice(0, before.length), before);
  assert.deepEqual(after.slice(-3), ["s1", "s2", "s3"]);
  assert.equal(set.layout().sections.at(-1).id, "web");
  const wide = new ResultSet("lima", { webLimit: 8 });
  wide.setWeb(["s1", "s2", "s3", "s4", "s5"].map(key => ({ key, title: key })));
  assert.equal(keys(wide).length, 5, "the Web scope shows more");
});

test("suggestions bold only what differs from the query", () => {
  assert.deepEqual(suggestionParts("furniture deals", "furniture deals reddit"),
    [{ text: "furniture deals", strong: false }, { text: " reddit", strong: true }]);
  assert.deepEqual(suggestionParts("deals", "best deals").map(part => part.strong), [true, false, false]);
});

test("a row Best Match already shows isn't repeated below", () => {
  const set = new ResultSet("lima", { webExpected: false });
  set.setBest([{ key: "tab:1", url: "https://lima.liamhosfeld.com/" }]);
  set.addLocal([{ key: "tab:1", kind: "tab", title: "Lima", url: "https://lima.liamhosfeld.com/" },
    { key: "hist:x", kind: "history", title: "Lima", url: "https://lima.liamhosfeld.com" }], NOW);
  assert.deepEqual(keys(set), ["tab:1"]);
});

test("web suggestions that repeat a visible title are dropped", () => {
  const set = new ResultSet("lima", { webExpected: true });
  set.setBest(best("lima"));
  set.addLocal([local("n", "Lima Beans")], NOW);
  set.setWeb([{ key: "s1", title: "lima beans" }, { key: "s2", title: "lima peru" }]);
  assert.deepEqual(set.web.map(item => item.key), ["s2"]);
});

test("after the user moves the selection, new results never appear above it", () => {
  const set = new ResultSet("plan", { webExpected: true });
  set.setBest(best("plan"));
  set.addLocal([local("a", "plan a"), local("b", "plan b")], NOW);
  set.freeze();
  const frozen = keys(set);
  const selectedIndex = frozen.indexOf("b");
  // A better-scoring local match arrives late.
  set.addLocal([{ key: "tab", kind: "tab", title: "Plan", inCurrentWorkspace: true, lastUsed: NOW }], NOW);
  set.setWeb([{ key: "s1", title: "plan b ideas" }]);
  const after = keys(set);
  assert.equal(after.indexOf("b"), selectedIndex);
  assert.deepEqual(after.slice(0, frozen.length), frozen);
  assert.ok(!after.includes("tab"), "late local results wait in the overflow");
  assert.equal(after.at(-1), "s1", "web suggestions append below everything");
  assert.equal(set.layout().hidden, 1);
});

test("Best Match is never replaced by a late local result", () => {
  const set = new ResultSet("github", { webExpected: false });
  set.setBest([{ key: "nav:https://github.com" }, { key: "web" }]);
  set.addLocal([{ key: "tab", kind: "tab", title: "github", url: "https://github.com", lastUsed: NOW, inCurrentWorkspace: true }], NOW);
  assert.deepEqual(keys(set).slice(0, 2), ["nav:https://github.com", "web"]);
});

test("the empty state shows at most four recent destinations, unfinished work first", () => {
  const recent = recentDestinations([
    { key: "t1", kind: "tab", title: "Mail", url: "https://mail.example.com", when: NOW - 1000 },
    { key: "t2", kind: "tab", title: "Mail again", url: "https://mail.example.com/", when: NOW - 2000 },
    { key: "n1", kind: "note", title: "Ideas", when: NOW - 5000 },
    { key: "c1", kind: "chat", title: "Refactor", when: NOW - 86_400_000, unfinished: true },
    { key: "w1", kind: "workspace", title: "Launch", when: NOW - 60_000 },
    { key: "n2", kind: "note", title: "Old", when: NOW - 60 * 86_400_000 },
    { key: "n3", kind: "note", title: "Later", when: NOW - 9000 },
  ], 4, NOW).map(item => item.key);
  assert.equal(recent.length, 4);
  assert.equal(recent[0], "c1");
  assert.ok(!recent.includes("t2"), "duplicates of one page are merged");
  assert.ok(!recent.includes("n2"), "stale items are left out");
});

test("a late tab for a selected note preserves the note row and its destination", () => {
  const set = new ResultSet("plan", { webExpected: false });
  const url = "about:lima?note=a";
  const note = { ...local("n", "Weekend plan"), url, kind: "note", subtitle: "Plan a hike", highlights: ["plan"] };
  set.addLocal([note], NOW);
  set.freeze();
  set.addLocal([{ ...local("t", "Weekend plan"), kind: "tab", url }], NOW);
  const rows = set.layout().sections.flatMap(section => section.items);
  assert.deepEqual(rows.map(row => [row.key, row.kind, row.subtitle]), [["n", "note", "Plan a hike"]]);
  set.expand();
  assert.deepEqual(set.layout().sections.flatMap(section => section.items).map(row => row.key), ["n"], "expanding keeps the row in place");
});

test("loading more after arrowing appends below and never reorders", () => {
  const set = new ResultSet("plan", { webExpected: false });
  set.addLocal(Array.from({ length: 10 }, (_, index) => local(`n${index}`, `Plan ${index}`)), NOW);
  const before = set.layout().sections.flatMap(section => section.items).map(row => row.key);
  assert.equal(before.length, INITIAL_LIMIT);
  set.freeze();
  set.addLocal([{ key: "tab", kind: "tab", title: "Plan", lastUsed: NOW }], NOW);
  set.expand();
  const after = set.layout().sections.flatMap(section => section.items).map(row => row.key);
  assert.deepEqual(after.slice(0, before.length), before);
  assert.equal(after.length, 11);
  assert.ok(after.includes("tab"));
});

test("native tools answer calculations, conversions and generators offline", () => {
  assert.equal(calculate("2100 / 2"), 1050);
  assert.equal(calculate("20% of 150"), 30);
  assert.equal(calculate("(2+3)*4^2"), 80);
  assert.equal(calculate("1,050 * 2"), 2100);
  assert.equal(calculate("10 % 3"), 1);
  assert.equal(calculate("42"), null, "a lone number isn't a calculation");
  assert.equal(calculate("lima"), null);
  assert.equal(calculate("process.exit()"), null);
  assert.equal(nativeTool("2100 / 2").title, "1,050");
  assert.equal(Math.round(convert("5 km to mi").value * 100) / 100, 3.11);
  assert.equal(Math.round(convert("212 f to c").value), 100);
  assert.equal(convert("5 kg to mi"), null, "different kinds don't convert");
  assert.equal(nativeTool("time in tokyo", { now: new Date(Date.UTC(2026, 10, 28, 15, 0)) }).title, "12:00 AM");
  assert.equal(nativeTool("days until dec 25", { now: new Date(2026, 10, 28) }).copy, "27");
  assert.equal(nativeTool("#ff8800").detail, "rgb(255, 136, 0) · hsl(32, 100%, 50%)");
  assert.equal(nativeTool("facade"), null, "a word isn't a color");
  let counter = 0;
  const random = n => Uint8Array.from({ length: n }, () => (counter += 37) % 256);
  assert.equal(password(24, random).length, 24);
  assert.match(uuid(random), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(nativeTool("password", { random }).secret, true);
  assert.equal(nativeTool("password"), null, "no generator without a random source");
  for (const text of ["what is a heat pump?", "furniture deals", "lima", "github.com"]) assert.equal(nativeTool(text), null, text);
});

test("an open tab you mean becomes Switch to Tab: by address, by site, or by title", () => {
  const tabs = [
    { key: "gh", url: "https://github.com/lima/lima/pulls", title: "Pull requests · lima", lastUsed: 5 },
    { key: "gh2", url: "https://github.com/notifications", title: "Notifications", lastUsed: 9 },
    { key: "meet", url: "https://meet.google.com/abc-defg-hij", title: "Meet - Weekly sync", lastUsed: 3 },
    { key: "docs", url: "https://developer.mozilla.org/en-US/docs/Web", title: "Web technology for developers", lastUsed: 2 },
    { key: "note", url: "about:lima?note=1", title: "Trip ideas", lastUsed: 1 },
  ];
  const match = text => { const found = openTabMatch(text, tabs); return found && [found.tab.key, found.by]; };
  assert.deepEqual(match("https://github.com/notifications"), ["gh2", "url"]);
  assert.deepEqual(match("github.com"), ["gh2", "domain"], "a bare site switches to its most recent tab");
  assert.deepEqual(match("git"), ["gh2", "domain"]);
  assert.deepEqual(match("meet"), ["meet", "domain"]);
  assert.deepEqual(match("google"), ["meet", "domain"], "a whole label of the site counts");
  assert.deepEqual(match("developer.mozilla.org"), ["docs", "domain"]);
  assert.deepEqual(match("Web tech"), ["docs", "title"]);
  assert.deepEqual(match("trip"), ["note", "title"]);
  assert.equal(match("gi"), null, "too short");
  assert.equal(match("github.com/other/repo"), null, "another page on the site opens it");
  assert.equal(match("weekly sync"), null, "the title has to start with it");
  assert.equal(match("ogle"), null);
  assert.equal(openTabMatch("git", []), null);
});

test("ranking only the rows that can show gives the same top rows as ranking everything", async () => {
  const { rankLocal: rank } = await import("../overlay/lima/ui/search-ranking.sys.mjs");
  const kinds = ["tab", "reading", "history", "note", "command"];
  const items = Array.from({ length: 3000 }, (_, index) => ({
    key: `k${index}`, kind: kinds[index % kinds.length],
    title: `Page ${index % 7 ? "github" : "gitlab"} ${index % 13} notes`,
    url: `https://site${index % 400}.example/${index % 3 ? "a" : "b"}`,
    lastUsed: 1_700_000_000_000 - index * 1000, frecency: index % 50,
  }));
  for (const query of ["g", "gi", "github", "githbu", "notes 4"]) {
    const all = rank(query, items, 1_700_000_100_000);
    const top = rank(query, items, 1_700_000_100_000, 40);
    const strip = rows => rows.slice(0, 40).map(({ key, rank: score, sources, subtitle }) => ({ key, score, sources, subtitle }));
    assert.deepEqual(strip(top), strip(all), query);
  }
});

test("a page Places is about to recount (negative frecency) still ranks", () => {
  const now = Date.now();
  const rows = [-1, -2, 0, 20979].map((frecency, i) => ({ key: `hist:${i}`, kind: "history", title: "Budget planner", url: `https://budget${i}.example.com/`, frecency, lastUsed: now }));
  for (const row of rows) assert.ok(Number.isFinite(scoreItem("budget", row, now)) && scoreItem("budget", row, now) > 0, `frecency ${row.frecency}`);
  assert.equal(rankLocal("budget", rows, now, 10).length, 4);
});
