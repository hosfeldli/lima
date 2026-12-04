import assert from "node:assert/strict";
import test from "node:test";
import { itemText, learnedFilings, learnedSections, LEARNING_PREF, recentActions, relevantSessions, sessionHosts, unloadDelay, unloadOrder } from "../overlay/lima/ui/learning.sys.mjs";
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
