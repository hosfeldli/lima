import assert from "node:assert/strict";
import test from "node:test";
import {
  CHIP_SCOPES, KEYS, PANEL, WIDE_MIN_WINDOW, firstLines, listTitle, minutesText, noResultsLine, panelPlacement, previewButtons, previewKind,
  recipeBlockOf, recipeSummary, rowMeta, tryInstead,
} from "../overlay/lima/ui/search-preview.sys.mjs";
import { SCOPES } from "../overlay/lima/ui/search-ranking.sys.mjs";

test("the wide panel is 780 px, centred over the page area, 72 px down", () => {
  const placed = panelPlacement({ windowWidth: 1280, windowHeight: 820, area: { left: 248, top: 40, width: 1032 } });
  assert.equal(placed.wide, true);
  assert.equal(placed.width, PANEL.wide);
  assert.equal(placed.left, Math.round(248 + (1032 - 780) / 2));
  assert.equal(placed.top, 112);
  assert.ok(placed.maxHeight >= PANEL.minBody);
});

test("below 900 px the panel falls back to a 560 px list", () => {
  assert.equal(WIDE_MIN_WINDOW, 900);
  const narrow = panelPlacement({ windowWidth: 899, windowHeight: 700, area: { left: 0, top: 40, width: 899 } });
  assert.equal(narrow.wide, false);
  assert.equal(narrow.width, 560);
  assert.equal(panelPlacement({ windowWidth: 900, windowHeight: 700 }).wide, true);
  // It never leaves the window, even beside a wide sidebar.
  const tight = panelPlacement({ windowWidth: 920, windowHeight: 700, area: { left: 360, top: 0, width: 560 } });
  assert.ok(tight.left + tight.width <= 920 - PANEL.margin && tight.left >= PANEL.margin, JSON.stringify(tight));
  assert.ok(panelPlacement({ windowWidth: 500, windowHeight: 600 }).width <= 500 - 2 * PANEL.margin);
});

test("each result kind gets its preview and buttons, ↩ first", () => {
  const labels = item => previewButtons(item).map(button => button.label);
  assert.deepEqual(labels({ key: "tab:1", kind: "tab" }), ["Switch to tab", "Duplicate", "Move to folder…"]);
  assert.deepEqual(previewButtons({ key: "tab:1", kind: "tab" }, { isPrivate: true }).map(b => b.id), ["switch", "duplicate"]);
  assert.deepEqual(labels({ key: "lima:n", kind: "note" }), ["Open note", "Open beside this tab", "Copy link"]);
  assert.deepEqual(labels({ key: "recipe:r", kind: "recipe", recipe: { id: "r" } }), ["Open in Cookbook", "Start Cook along", "Add to shopping list"]);
  assert.deepEqual(labels({ key: "file:/a.pdf", kind: "file" }), ["Open in Lima", "Open in its own app", "Show in Finder"]);
  assert.deepEqual(labels({ key: "hist:x", kind: "history", url: "https://a.com/" }), ["Open", "Open in new tab"]);
  assert.deepEqual(labels({ key: "hist:x", kind: "bookmark", url: "https://a.com/" }), ["Open", "Open in new tab"]);
  assert.deepEqual(labels({ key: "cmd:x", kind: "command", cmd: {} }), ["Run"]);
  assert.deepEqual(labels({ key: "set:x", kind: "setting", action: "Turn On" }), ["Turn On"]);
  assert.equal(previewKind({ key: "web", browser: true }), "search");
  assert.equal(previewKind({ key: "nav:https://a.com/", browser: true, url: "https://a.com/" }), "page");
  assert.equal(previewKind({ key: "x", switchTo: true, kind: "tab" }), "tab");
  assert.equal(previewKind({ key: "read:empty", info: true }), "info");
  assert.deepEqual(previewButtons({ key: "read:empty", info: true }), []);
  assert.equal(previewKind(null), "none");
});

test("rows show a short meta on the right", () => {
  assert.equal(rowMeta({ key: "tab:1", kind: "tab" }), "Tab");
  assert.equal(rowMeta({ key: "tab:1", kind: "tab", group: "Reading" }), "Reading");
  assert.equal(rowMeta({ key: "hist:1", kind: "history" }), "History");
  assert.equal(rowMeta({ key: "lima:1", kind: "note", folder: "Baking" }), "Baking");
  assert.equal(rowMeta({ key: "web" }, { engine: "Google" }), "Google");
  assert.equal(rowMeta({ key: "cmd:x", kind: "command", shortcut: "⌥⌘S" }), "", "keycaps instead");
  assert.equal(rowMeta({ key: "recall:x", kind: "history" }), "Remembered");
  assert.equal(listTitle("Notes", 3), "Notes · 3");
});

test("a note's first lines leave out Markdown, code and recipe blocks", () => {
  const md = "---\ntags: x\n---\n# Sourdough timings\n\n- [ ] Feed the **starter**\n- see [the guide](https://x.com)\n\n```recipe\n{\"a\":1}\n```\n| a | b |\n| --- | --- |\n![pic](lima-attachment:1)\nProof [[Overnight|cold]] {{t := 12}}";
  assert.deepEqual(firstLines(md), ["Sourdough timings", "Feed the starter", "see the guide", "| a | b |", "Proof cold t := 12"]);
  assert.deepEqual(firstLines("a\nb\nc", { lines: 2 }), ["a", "b"]);
  assert.equal(firstLines("x".repeat(500), { chars: 20 })[0].length, 20);
  assert.deepEqual(firstLines(""), []);
});

test("a recipe's summary: time, servings, one line of ingredients", () => {
  const block = recipeBlockOf("Saved.\n\n```recipe\n" + JSON.stringify({ servings: 4, totalMinutes: 80,
    ingredients: [{ name: "bread flour", quantity: 500 }, { kind: "group", name: "For the levain" }, { name: "water" }, { name: "salt" }, { name: "starter" }, { name: "Water" }] }) + "\n```\n");
  assert.deepEqual(recipeSummary(block), { time: "1 h 20 min", servings: "Serves 4", ingredients: "Bread flour, water, salt and starter" });
  assert.deepEqual(recipeSummary({ minutes: 25, servings: null, yieldText: "12 cookies", ingredients: ["butter", "sugar", "flour", "eggs", "vanilla"] }),
    { time: "25 min", servings: "12 cookies", ingredients: "Butter, sugar, flour, eggs and 1 more" });
  assert.equal(recipeSummary({ ingredients: ["2 cups all-purpose flour, sifted", "1 tsp salt"] }).ingredients, "All-purpose flour and salt");
  assert.equal(recipeBlockOf("no block"), null);
  assert.equal(recipeBlockOf("```recipe\nnot json\n```"), null);
  assert.equal(minutesText(0), "");
  assert.equal(minutesText(120), "2 h");
});

test("no results offers what to try instead, the web first", () => {
  assert.deepEqual(tryInstead("zzq", { recall: true }).map(row => row.id), ["web", "tabs", "history", "recall"]);
  assert.deepEqual(tryInstead("zzq").map(row => row.id), ["web", "tabs", "history"]);
  // Private windows: no history or Recall.
  assert.deepEqual(tryInstead("zzq", { isPrivate: true, recall: true }).map(row => row.id), ["web", "tabs"]);
  assert.equal(tryInstead("zzq")[1].shortcut, "⌥⌘F");
  assert.deepEqual(tryInstead("  "), []);
  assert.equal(noResultsLine("zzq"), "Nothing in tabs, notes, history or commands matches “zzq”.");
  assert.equal(noResultsLine("zzq", { scope: "Notes" }), "Nothing in notes matches “zzq”.");
});

test("the @ preview's chips are real scopes, Cookbook among them", () => {
  const ids = new Set(SCOPES.map(scope => scope.id));
  for (const id of CHIP_SCOPES) assert.ok(ids.has(id), id);
  assert.ok(ids.has("cookbook"));
  assert.equal(KEYS.length, 7);
});
