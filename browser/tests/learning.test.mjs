import assert from "node:assert/strict";
import test from "node:test";
import { taughtSince } from "../overlay/lima/ui/learning.sys.mjs";
import { countFiled, habitNetwork, habitText, networkItems, routeSuggestion, reviewHabitText, itemText, learnedFilings, learnedReview, sinceYesterday, learnedSections, LEARNING_PREF, recentActions, relevantSessions, sessionHosts, unloadDelay, unloadOrder } from "../overlay/lima/ui/learning.sys.mjs";
import { rankCommands } from "../overlay/lima/ui/commands.sys.mjs";
import { analyze } from "../overlay/lima/ui/tab-cleanup.sys.mjs";
import { SETTINGS } from "../overlay/lima/ui/settings-index.sys.mjs";

const loose = (id, extra = {}) => ({ id, url: `https://example.com/${id}`, title: id, temporary: true, ...extra });
const folders = [{ id: "cooking", label: "Cooking" }, { id: "live", label: "Live", kept: true }];

test("learning is off until you turn it on, and ⌘K can find the switch", () => {
  const setting = SETTINGS.find(item => item.pref === LEARNING_PREF);
  assert.equal(setting.default, false);
  assert.equal(setting.section, "privacy");
  assert.equal(setting.type, "bool");
});

test("learned filings never override a rule, a live folder or a tab you placed", () => {
  const placements = { a: { folder: "cooking", because: "site:allrecipes.com", confidence: 0.7 }, b: { folder: "cooking" }, c: { folder: "live" },
    d: { folder: "gone" }, e: { folder: "cooking" }, f: { folder: "cooking" } };
  const filings = learnedFilings([loose("a"), loose("b"), loose("c"), loose("d"), loose("e", { pinned: true }), loose("f", { arranged: true }), loose("g")],
    { placements, ruled: new Set(["b"]), folders });
  assert.deepEqual(filings, [{ tabId: "a", folder: "cooking", label: "Cooking", because: "site:allrecipes.com", confidence: 0.7 }]);
  assert.deepEqual(learnedFilings([loose("a")], { folders }), [], "nothing learned: the rules alone");
});

test("adaptive unloading only ever waits longer, and only for loose tabs", () => {
  const hour = 3_600_000;
  assert.equal(unloadDelay(hour, { score: 0 }), hour);
  assert.equal(unloadDelay(hour, { score: 0.5 }), 1.5 * hour);
  assert.equal(unloadDelay(hour, { score: 4 }), 2 * hour, "at most twice your setting");
  assert.equal(unloadDelay(hour, { score: 0.9, loose: false }), hour, "folders and pinned tabs keep your setting");
  assert.equal(unloadDelay(0, { score: 1 }), 0, "off stays off");
  const order = unloadOrder([{ url: "a", lastAccessed: 1 }, { url: "b", lastAccessed: 2 }, { url: "c", lastAccessed: 3 }], { a: 0.9 });
  assert.deepEqual(order.map(tab => tab.url), ["b", "c", "a"], "the tab you come back to goes last");
});

test("Cleanup's review offers tabs you rarely revisit for unloading first", () => {
  const NOW = Date.UTC(2026, 11, 3), HOUR = 3_600_000;
  const tabs = [{ id: "mail", url: "https://mail.example.com/", title: "Mail", lastAccessed: NOW - 5 * HOUR, temporary: true },
    { id: "news", url: "https://news.example.com/", title: "News", lastAccessed: NOW - 2 * HOUR, temporary: true }];
  const plain = analyze(tabs, { now: NOW }).suggestions.find(item => item.id === "inactive").changes.map(change => change.tabId);
  assert.deepEqual(plain, ["mail", "news"]);
  const learned = analyze(tabs, { now: NOW, revisit: { "https://mail.example.com/": 0.9 } }).suggestions.find(item => item.id === "inactive").changes.map(change => change.tabId);
  assert.deepEqual(learned, ["news", "mail"]);
});

test("⌘K ranks the command you chose for what you typed higher", () => {
  const command = (id, title) => ({ id, title, contexts: [], aliases: [], group: "Tabs" });
  const commands = [command("new-note", "New Note"), command("new-tab", "New Tab")];
  assert.equal(rankCommands("new", { commands })[0].command.id, "new-note", "ties keep title order");
  assert.equal(rankCommands("new", { commands, learned: { "new-tab": 12 } })[0].command.id, "new-tab");
  assert.equal(rankCommands("new", { commands, learned: { "new-tab": 1e6 } })[0].weight - rankCommands("new", { commands })[1].weight, 30, "capped");
});

test("the readable view says what Lima learned in words", () => {
  const snapshot = {
    models: [
      { id: "placement", title: "Where you file tabs", associations: 2, actions: 2, items: [{ model: "placement", context: "site:allrecipes.com", label: "f1", from: "allrecipes.com", to: "Cooking", strength: 0.4 }] },
      { id: "revisit", title: "Sites you come back to", associations: 1, actions: 1, items: [{ model: "revisit", from: "mail.example.com", to: "", strength: 0.3 }] },
      { id: "command", title: "Commands you choose", associations: 0, actions: 0, items: [] },
    ],
    recent: Array.from({ length: 8 }, (_, id) => ({ id, summary: `event ${id}` })),
  };
  const sections = learnedSections(snapshot);
  assert.deepEqual(sections.map(section => section.id), ["placement", "revisit"]);
  assert.equal(sections[0].items[0].text, "allrecipes.com → Cooking");
  assert.equal(sections[0].summary, "2 things learned from 2 actions");
  assert.equal(sections[1].items[0].text, "You come back to mail.example.com");
  assert.equal(itemText("noteTag", { from: "“budget”", to: "money" }), "“budget” → tag money");
  assert.equal(recentActions(snapshot).length, 5);
  assert.deepEqual(learnedSections(null), []);
});

test("Rewind marks only the sessions you clearly bring back", () => {
  assert.deepEqual([...relevantSessions({ a: 0.9, b: 0.2, c: 0.6, d: 0.55, e: 0.7 })], ["a", "e", "c"]);
  assert.deepEqual(sessionHosts({ items: [{ url: "https://www.nytimes.com/a" }, { url: "https://nytimes.com/b" }, { url: "not a url" }] }), ["nytimes.com"]);
});

// A snapshot in the shape `learning.snapshot` returns (docs/architecture/learning.md).
const NOW = new Date(2026, 11, 4, 9, 30).getTime();
const HOUR = 3_600_000;
const todaySnapshot = {
  version: 1, enabled: true,
  models: [
    { id: "placement", title: "Where you file tabs", associations: 3, actions: 4, items: [
      { model: "placement", context: "site:github.com", label: "dev", from: "github.com", to: "Development", strength: 0.39, actions: 1, learnedAt: NOW - 2 * HOUR, confirmedAt: NOW - 2 * HOUR },
      { model: "placement", context: "site:allrecipes.com", label: "cook", from: "allrecipes.com", to: "Cooking", strength: 0.7, actions: 3, learnedAt: NOW - 10 * 24 * HOUR, confirmedAt: NOW - HOUR },
      { model: "placement", context: "word:invoice", label: "money", from: "“invoice”", to: "Finance", strength: 0.5, actions: 2, learnedAt: null, confirmedAt: null },
    ] },
    { id: "command", title: "Commands you run", associations: 1, actions: 1, items: [
      { model: "command", context: "nn", label: "new-note", from: "“nn”", to: "New Note", strength: 0.3, actions: 1, learnedAt: NOW - 40 * HOUR, confirmedAt: NOW - 40 * HOUR },
    ] },
    { id: "revisit", title: "Tabs you come back to", associations: 0, actions: 0, items: [] },
  ],
  totals: { associations: 4, taught: 6, corrected: 0, journal: 6 },
  recent: [
    { id: 6, at: NOW - 2 * HOUR, kind: "taught", model: "placement", summary: "Filed “PR #12” in Development", associations: [{ model: "placement", context: "site:github.com", label: "dev" }] },
    { id: 5, at: NOW - HOUR * 1.5, kind: "taught", model: "placement", summary: "Filed “Pie” in Cooking", associations: [{ model: "placement", context: "site:allrecipes.com", label: "cook" }] },
  ],
  corrections: [],
};

test("Today's review says only what the snapshot shows, newest habits first", () => {
  const review = learnedReview(todaySnapshot, { now: NOW, filed: 6 });
  assert.equal(review.lead, "Filed 6 tabs the way you do");
  assert.deepEqual(review.lines.map(line => line.text), [
    "New: github.com pages go to Development",
    "More sure: allrecipes.com pages go to Cooking",
  ], "learned since yesterday, then confirmed; older habits and the day before yesterday stay out");
  assert.deepEqual(review.lines[0].ref, { model: "placement", context: "site:github.com", label: "dev" });
  assert.equal(review.lines[0].eventId, 6, "Undo takes back the action that taught it");
  assert.equal(learnedReview(todaySnapshot, { now: NOW, filed: 1 }).lead, "Filed 1 tab the way you do");
  assert.equal(learnedReview(todaySnapshot, { now: NOW }).lead, null);
  const empty = learnedReview({ models: [], recent: [], totals: { associations: 0 } }, { now: NOW });
  assert.deepEqual(empty.lines, []);
  assert.equal(empty.habits, 0);
  assert.equal(reviewHabitText({ model: "placement", context: "word:recipe", from: "“recipe”", to: "Cooking" }), "Pages about “recipe” go to Cooking");
  assert.equal(reviewHabitText({ model: "command", context: "nn", from: "“nn”", to: "New Note" }), "“nn” runs New Note");
});

test("Today lists what you taught Search since yesterday first, each with what Forget needs", () => {
  const lessons = [
    { id: 9, kind: "first", query: "tax", text: "Taught: “tax” → Notes ▸ 2026 taxes", at: NOW - HOUR },
    { id: 4, kind: "not", query: "budget", text: "Not this for “budget”: budget.example.com ▸ Planner", at: NOW - 3 * 24 * HOUR },
  ];
  const review = learnedReview({ ...todaySnapshot, lessons }, { now: NOW });
  assert.deepEqual(review.lines.map(line => line.text), [
    "Taught: “tax” → Notes ▸ 2026 taxes",
    "New: github.com pages go to Development",
    "More sure: allrecipes.com pages go to Cooking",
  ], "an explicit lesson leads; one from three days ago stays out");
  assert.equal(review.lines[0].kind, "taught");
  assert.equal(review.lines[0].lesson, 9);
  assert.equal(review.lines[0].ref, null);
  // With learning off Today still lists them, from the same rule.
  assert.deepEqual(taughtSince({ lessons }, NOW - 2 * HOUR).map(line => line.lesson), [9]);
  assert.deepEqual(taughtSince(null, 0), []);
});

test("the living network draws each learned habit once, thicker as it's confirmed", () => {
  const network = habitNetwork(todaySnapshot, { now: NOW });
  const ids = network.nodes.map(node => node.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual([...new Set(network.nodes.map(node => node.layer))].sort(), [0, 1, 2]);
  assert.ok(network.nodes.every(node => node.x >= 0 && node.x <= 1 && node.y >= 0 && node.y <= 1));
  // Four habits: four inputs, two kinds, four outputs; each habit two links.
  assert.equal(network.nodes.filter(node => node.layer === 0).length, 4);
  assert.equal(network.nodes.filter(node => node.layer === 1).length, 2);
  const github = network.links.find(link => link.from === "in:placement:site:github.com");
  const recipes = network.links.find(link => link.from === "in:placement:site:allrecipes.com");
  assert.ok(recipes.width > github.width, "a habit confirmed three times draws thicker");
  assert.equal(github.isNew, true);
  assert.equal(recipes.isNew, false);
  assert.equal(network.nodes.find(node => node.id === "out:placement:dev").isNew, true);
  assert.equal(network.nodes.find(node => node.id === "kind:placement").isNew, false);
  assert.deepEqual(habitNetwork(todaySnapshot, { now: NOW }), network, "the same snapshot draws the same picture");
  assert.deepEqual(habitNetwork(null), { nodes: [], links: [] });
});

test("the tabs Lima filed your way are counted for today and yesterday only", () => {
  let record = countFiled({ "2026-12-01": 9 }, "2026-12-03", "2026-12-02");
  record = countFiled(record, "2026-12-04", "2026-12-03", 5);
  assert.deepEqual(record, { "2026-12-03": 1, "2026-12-04": 5 });
  assert.equal(sinceYesterday(NOW), new Date(2026, 11, 3).getTime());
});

test("where links open: a learned place is suggested, never for a page already there, and rules of thumb hold", () => {
  const glance = { to: "glance", confidence: 0.8 };
  const offer = routeSuggestion({ url: "https://www.nytimes.com/a", route: glance });
  assert.deepEqual({ kind: offer.kind, host: offer.host, text: offer.text }, { kind: "glance", host: "nytimes.com", text: "Glance?" });
  assert.match(offer.why, /usually read nytimes.com in Glance/);
  assert.equal(routeSuggestion({ url: "https://nytimes.com/a", where: "glance", route: glance }), null, "already in Glance");
  assert.equal(routeSuggestion({ url: "https://nytimes.com/a", route: { to: "glance", confidence: 0.5 } }), null, "not sure enough");
  assert.equal(routeSuggestion({ url: "https://nytimes.com/a", route: glance, dismissed: ["nytimes.com"] }), null, "Not for This Site");
  assert.equal(routeSuggestion({ url: "https://nytimes.com/a", route: { to: "tab", confidence: 0.9 } }), null, "a full tab is where it is");
  assert.equal(routeSuggestion({ url: "about:lima?view=today", route: glance }), null, "web pages only");
  assert.equal(routeSuggestion({ url: "https://docs.example.com", route: { to: "mini", confidence: 0.9 } }).text, "Mini Lima?");
  // A folder for a loose tab, when no place is learned.
  const folder = routeSuggestion({ url: "https://allrecipes.com/x", placement: { folder: "f1", name: "Cooking", confidence: 0.8 } });
  assert.deepEqual({ kind: folder.kind, folder: folder.folder, text: folder.text }, { kind: "folder", folder: "f1", text: "Cooking?" });
  assert.equal(routeSuggestion({ url: "https://allrecipes.com/x", inFolder: true, placement: { folder: "f1", name: "Cooking", confidence: 0.8 } }), null);
  // A place wins over a folder.
  assert.equal(routeSuggestion({ url: "https://nytimes.com/a", route: glance, placement: { folder: "f1", name: "News", confidence: 0.9 } }).kind, "glance");
});

test("the network shows every kind of habit, not only the most common", () => {
  const item = (model, context, strength) => ({ model, context, label: "x", from: context, to: "x", strength, actions: 1 });
  const snapshot = { models: [
    { id: "placement", title: "Where you file tabs", items: Array.from({ length: 12 }, (_, index) => item("placement", `site:s${index}.com`, 0.9 - index * 0.01)) },
    { id: "miniMode", title: "How you keep Mini Lima pages", items: [item("miniMode", "app:com.tinyspeck.slackmacgap", 0.3)] },
    { id: "routing", title: "Where you read links", items: [item("routing", "site:nytimes.com", 0.2)] },
  ] };
  const picked = networkItems(snapshot, 9);
  assert.equal(picked.length, 9);
  assert.ok(picked.some(entry => entry.kind === "miniMode") && picked.some(entry => entry.kind === "routing"));
  const kinds = habitNetwork(snapshot, { limit: 9 }).nodes.filter(node => node.layer === 1).map(node => node.label);
  assert.deepEqual(new Set(kinds), new Set(["Where you file tabs", "How you keep Mini Lima pages", "Where you read links"]));
  assert.equal(habitText("miniMode", { from: "Slack", to: "Kept" }), "You keep Mini Lima pages from Slack");
  assert.equal(habitText("routing", { from: "nytimes.com", to: "Glance" }), "You read nytimes.com in Glance");
  assert.equal(reviewHabitText({ model: "routing", from: "nytimes.com", to: "Glance" }), "nytimes.com links open in Glance");
});
