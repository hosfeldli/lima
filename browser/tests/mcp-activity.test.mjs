import test from "node:test";
import assert from "node:assert/strict";
import { appLine, CHANGES, dayLabel, groupByDay, INSTALLABLE, lastUsed, monogram, signerText } from "../overlay/lima/ui/mcp-activity.sys.mjs";
import { CLIENTS } from "../overlay/lima/ui/mcp-config.sys.mjs";
import { evidenceText, habitText, learnedHabits, sureness } from "../overlay/lima/ui/learning.sys.mjs";

const NOW = new Date(2026, 11, 4, 15, 30).getTime();

test("one-click Install covers the five apps Lima knows how to set up", () => {
  assert.deepEqual(INSTALLABLE.map(([id]) => id), ["claude-desktop", "claude-code", "codex", "opencode", "cursor"]);
  for (const [id, name] of INSTALLABLE) assert.equal(CLIENTS.find(item => item.id === id)?.name, name);
});

test("rows say when an app was last used, in words", () => {
  assert.equal(lastUsed(NOW - 20_000, NOW), "just now");
  assert.equal(lastUsed(NOW - 2 * 60_000, NOW), "2 min ago");
  assert.equal(lastUsed(NOW - 60 * 60_000, NOW), "1 hour ago");
  assert.equal(lastUsed(NOW - 5 * 3_600_000, NOW), "5 hours ago");
  assert.equal(lastUsed(NOW - 30 * 3_600_000, NOW), "yesterday");
  assert.equal(appLine({ enabled: true, live: false, lastSeen: NOW - 2 * 60_000 }, { now: NOW }), "Last used 2 min ago");
  assert.equal(appLine({ enabled: true, live: true, lastSeen: NOW }, { now: NOW }), "Connected now");
  assert.equal(appLine({ enabled: false, live: false, lastSeen: NOW, limited: true }, { now: NOW }), "Blocked");
  assert.equal(appLine({ enabled: true, live: true, limited: true }, { now: NOW }), "Connected now · limited");
  assert.equal(appLine(null), "Installed · not used yet");
});

test("an app Lima can't verify by its signature says so, calmly", () => {
  assert.equal(appLine({ enabled: true, live: true, verified: false, limited: true }, { now: NOW }), "Connected now · unverified · limited");
  assert.equal(appLine({ enabled: true, live: true, verified: true }, { now: NOW }), "Connected now");
  const raw = signerText({ verified: false, signer: null });
  assert.match(raw, /^Lima can't tell which program connects for it, so Lima lists it as unverified/);
  const node = signerText({ verified: false, signer: { program: "node", verified: false, note: "Zed is connecting through node, which isn't signed by its developer" } });
  assert.match(node, /^Zed is connecting through node, which isn't signed by its developer, so Lima lists it as unverified/);
  assert.match(signerText({ verified: true, signer: { program: "claude", developer: "Anthropic", verified: true } }), /signed by Anthropic\. Blocking it also blocks/);
});

test("activity is grouped by day, newest first, and filtered by Read, Created and Edited", () => {
  const entries = [{ id: "a", at: NOW - 60_000 }, { id: "b", at: NOW - 3_600_000 }, { id: "c", at: NOW - 20 * 3_600_000 },
    { id: "d", at: NOW - 3 * 86_400_000 }];
  const groups = groupByDay(entries, NOW);
  assert.deepEqual(groups.map(([label]) => label).slice(0, 2), ["Today", "Yesterday"]);
  assert.deepEqual(groups.map(([, items]) => items.map(item => item.id)), [["a", "b"], ["c"], ["d"]]);
  assert.equal(dayLabel(NOW, NOW), "Today");
  assert.deepEqual(Object.keys(CHANGES), ["read", "created", "edited", "arranged"]);
});

test("each app gets a two-letter mark", () => {
  assert.equal(monogram("Claude Desktop"), "CD");
  assert.equal(monogram("Cursor"), "CU");
  assert.equal(monogram("OpenCode"), "OP");
  assert.equal(monogram(""), "?");
});

test("what Lima has learned reads as habits with their evidence", () => {
  assert.equal(habitText("placement", { from: "github.com", to: "Development" }), "Tabs from github.com go in Development");
  assert.equal(habitText("search", { from: "“recipe”", to: "Cooking" }), "When you search “recipe”, you pick Cooking");
  assert.equal(habitText("revisit", { from: "nytimes.com" }), "You often come back to nytimes.com");
  assert.equal(sureness(0.2), "still learning");
  assert.equal(sureness(0.5), "fairly sure");
  assert.equal(sureness(0.9), "sure");
  assert.equal(evidenceText({ actions: 1, strength: 0.9 }), "From 1 thing you did · sure");
  const view = learnedHabits({ totals: { associations: 3 }, models: [
    { id: "placement", title: "Where tabs go", actions: 6, items: [{ model: "placement", from: "github.com", to: "Development", strength: 0.7, actions: 6 }] },
    { id: "search", title: "Search", actions: 0, items: [] }],
  recent: [{ id: 1, at: NOW, summary: "Filed a tab" }] });
  assert.equal(view.habits, 3);
  assert.equal(view.actions, 6);
  assert.deepEqual(view.groups.map(group => group.id), ["placement"]);
  assert.equal(view.groups[0].items[0].evidence, "From 6 things you did · sure");
  assert.equal(view.recent.length, 1);
  assert.deepEqual(learnedHabits(null), { groups: [], habits: 0, actions: 0, recent: [] });
});
