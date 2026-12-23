import assert from "node:assert/strict";
import test from "node:test";
import {
  clearCommands, commandScore, contextKinds, emptyRows, emptySections, getCommand, leadingCommand, listCommands, oneLine, onCommandsChanged, rankCommands,
  registerCommand, remember, sentenceTitle, shortcutLabel, starterRows, STARTER_COMMANDS, unregisterPrefix,
} from "../overlay/lima/ui/commands.sys.mjs";
import { rankLocal } from "../overlay/lima/ui/search-ranking.sys.mjs";
import { SETTINGS, settingLabel, settingSchema } from "../overlay/lima/ui/settings-index.sys.mjs";
import { currency, looksLikeCurrency, nativeTool } from "../overlay/lima/ui/search-tools.sys.mjs";
import { validateValues } from "../overlay/lima/ui/schema-form.sys.mjs";

const run = () => {};
const fixtures = () => {
  clearCommands();
  registerCommand({ id: "cleanup", title: "Clean Up Tabs", description: "Close duplicates and group related tabs", aliases: ["tidy", "organize tabs"], group: "Tabs", run, private: true });
  registerCommand({ id: "clear-all", title: "Clear All Tabs", description: "Close temporary tabs in this window", group: "Tabs", run, private: true });
  registerCommand({ id: "format-json", title: "Format JSON", description: "Pretty-print JSON", contexts: ["text"], run });
  registerCommand({ id: "convert-image", title: "Convert Image to PNG", description: "Save an image as PNG, JPEG or WebP", contexts: ["image"], run });
  registerCommand({ id: "group-selection", title: "Group Selected Tabs", description: "Put the selected tabs in a group", contexts: ["tabs"], group: "Tabs", run });
  registerCommand({ id: "note", title: "New Note", description: "A page in your Notebook", group: "Notes", run });
  registerCommand({ id: "mcp:gh:create_issue", title: "Create Issue", suffix: "GitHub", description: "Open an issue", group: "Connections", run });
};

test("commands register, replace and unregister", () => {
  fixtures();
  let changes = 0;
  const off = onCommandsChanged(() => changes++);
  const remove = registerCommand({ id: "x", title: "Do X", run });
  assert.equal(getCommand("x").title, "Do X");
  registerCommand({ id: "x", title: "Do X Again", run });
  assert.equal(getCommand("x").title, "Do X Again");
  remove();
  assert.equal(getCommand("x"), null);
  unregisterPrefix("mcp:gh:");
  assert.equal(getCommand("mcp:gh:create_issue"), null);
  assert.equal(changes, 4);
  off();
  assert.throws(() => registerCommand({ id: "y", title: "Y" }), /run function/);
  assert.throws(() => registerCommand({ id: "y", title: "Y", run, contexts: ["moon"] }), /unknown context/);
});

test("private windows only list commands marked private", () => {
  fixtures();
  assert.deepEqual(listCommands({ isPrivate: true }).map(command => command.id), ["cleanup", "clear-all"]);
  registerCommand({ id: "never", title: "Never Here", run, available: () => false });
  assert.ok(!listCommands().some(command => command.id === "never"));
});

test("aliases find commands: tidy finds Clean Up Tabs", () => {
  fixtures();
  const [first] = rankCommands("tidy", { commands: listCommands() });
  assert.equal(first.command.id, "cleanup");
  assert.equal(first.alias, "tidy");
  assert.equal(rankCommands("json", { commands: listCommands() })[0].command.id, "format-json");
  assert.equal(rankCommands("github", { commands: listCommands() })[0].command.id, "mcp:gh:create_issue", "the connection name finds its tools");
  assert.ok(commandScore("duplicates", getCommand("cleanup")).score > 0, "a description word finds it, weakly");
  assert.ok(commandScore("duplicates", getCommand("cleanup")).score < commandScore("clean", getCommand("cleanup")).score);
});

test("context ranks matching commands first", () => {
  fixtures();
  const commands = listCommands();
  assert.deepEqual([...contextKinds({ text: "hi", image: "https://x/y.png", tabs: 3, url: "https://x" })].sort(), ["group", "image", "page", "tabs", "text"]);
  // "convert" or "format": with an image under the pointer, image commands lead.
  const image = rankCommands("", { commands, context: { image: "https://example.com/a.webp" } });
  assert.equal(image[0].command.id, "convert-image");
  assert.ok(image[0].contextual);
  const text = rankCommands("", { commands, context: { text: "{\"a\":1}" } });
  assert.equal(text[0].command.id, "format-json");
  const tabs = rankCommands("", { commands, context: { tabs: 2 } });
  assert.equal(tabs[0].command.id, "group-selection");
});

test("the empty palette shows pinned, then recent, then context, then the rest", () => {
  fixtures();
  const sections = emptySections({ commands: listCommands(), pinned: ["note"], recent: ["note", "clear-all", "gone"], context: { text: "selected" } });
  assert.deepEqual(sections.map(section => [section.id, section.title]),
    [["pinned", "Pinned"], ["recent", "Recent"], ["context", "For the selection"], ["all", "All commands"]]);
  assert.deepEqual(sections[0].items.map(command => command.id), ["note"]);
  assert.deepEqual(sections[1].items.map(command => command.id), ["clear-all"], "each command appears once");
  assert.deepEqual(sections[2].items.map(command => command.id), ["format-json"]);
  const all = sections[3].items.map(command => command.group);
  assert.deepEqual(all, [...all].sort((a, b) => ["Tabs", "Notes", "Tools", "Connections"].indexOf(a) - ["Tabs", "Notes", "Tools", "Connections"].indexOf(b)));
  assert.deepEqual(emptySections({ commands: listCommands() }).map(section => section.title), ["Commands"]);
});

test("browsing commands lead; settings follow unless named exactly", () => {
  fixtures();
  const settings = SETTINGS.map(setting => ({ ...setting, id: `setting:${setting.id}`, group: "Settings", contexts: [], weight: -25, run }));
  const commands = [...listCommands(), ...settings];
  const tab = rankCommands("tab", { commands }).map(row => row.command.id);
  assert.ok(tab.indexOf("clear-all") < tab.indexOf("setting:tab-previews"));
  assert.equal(rankCommands("tab previews", { commands })[0].command.id, "setting:tab-previews");
  assert.ok(!rankCommands("tidy", { commands }).some(row => row.score > 0 && row.score < 34 && !row.contextual && row.score !== 28),
    "with a clear match, distant guesses drop");
});

test("recent commands stay newest first and bounded", () => {
  assert.deepEqual(remember(["a", "b", "c"], "b"), ["b", "a", "c"]);
  assert.equal(remember(Array.from({ length: 10 }, (_, i) => String(i)), "new").length, 8);
});

test("MCP tool names read as sentences", () => {
  assert.equal(sentenceTitle("create_issue"), "Create Issue");
  assert.equal(sentenceTitle("listPullRequests"), "List Pull Requests");
  assert.equal(sentenceTitle("search_in_repo"), "Search in Repo");
  assert.equal(sentenceTitle("get_PR"), "Get PR");
  assert.equal(oneLine("Creates a new issue. Requires write access."), "Creates a new issue");
});

test("every setting is findable and its form validates", () => {
  const ids = new Set();
  for (const setting of SETTINGS) {
    assert.ok(!ids.has(setting.id), setting.id);
    ids.add(setting.id);
    assert.ok(setting.description && setting.pref && setting.section, setting.id);
    const schema = settingSchema(setting);
    if (setting.type === "bool") assert.equal(schema, null);
    else assert.deepEqual(validateValues(schema, { value: setting.default }), {}, setting.id);
  }
  const previews = rankCommands("tab previews", { commands: SETTINGS.map(setting => ({ ...setting, contexts: [], run })) });
  assert.equal(previews[0].command.id, "tab-previews");
  assert.equal(settingLabel(SETTINGS.find(setting => setting.id === "theme"), "dark"), "Dark");
  assert.equal(settingLabel(SETTINGS.find(setting => setting.id === "unload-after"), 30), "30 minutes");
});

test("currency converts with cached rates and only when it reads as money", () => {
  const rates = { date: "2026-12-01", rates: { USD: 1.25, GBP: 0.8, JPY: 150 } };
  assert.equal(currency("100 usd to eur", rates).to, "€80.00");
  assert.equal(currency("$10 in yen", rates).to, "¥1,200");
  assert.equal(currency("100 usd to eur", null), null);
  assert.ok(looksLikeCurrency("20 pounds to dollars"));
  assert.ok(!looksLikeCurrency("5 km to mi"));
  assert.ok(!looksLikeCurrency("100 usd to usd"));
  assert.equal(nativeTool("100 usd to eur", { rates }).tool, "currency");
  assert.equal(nativeTool("100 usd to eur").pending, true, "no rates: says they are not loaded, copies nothing");
});

test("global shortcuts read as macOS menus show them", () => {
  assert.equal(shortcutLabel("cmd+shift+2"), "⇧⌘2");
  assert.equal(shortcutLabel("ctrl+shift+cmd+x"), "⌃⇧⌘X");
  assert.equal(shortcutLabel("alt+cmd+t"), "⌥⌘T");
  assert.equal(shortcutLabel("cmd+space"), "⌘Space");
  assert.equal(shortcutLabel(""), "");
});

test("one search surface: a command you name leads, ahead of searching the web", () => {
  fixtures();
  registerCommand({ id: "tour", title: "Show the Welcome Tour", aliases: ["tutorial", "tour", "onboarding", "welcome", "help"], leadsFor: ["tutorial", "tour", "onboarding", "welcome", "help"], run });
  registerCommand({ id: "today", title: "Open Today", aliases: ["weather", "close all tabs"], group: "Window", run });
  registerCommand({ id: "translate", title: "Translate This Page", aliases: ["translate", "translation"], group: "Window", run });
  const settings = SETTINGS.map(setting => ({ ...setting, id: `setting:${setting.id}`, group: "Settings", contexts: [], weight: -25, setting, run }));
  const commands = [...listCommands(), ...settings];
  const lead = text => leadingCommand(text, rankCommands(text, { commands }))?.command.id ?? null;
  assert.equal(lead("clear all"), "clear-all", "the title starts with what you typed");
  assert.equal(lead("Clear All Tabs"), "clear-all");
  assert.equal(lead("new note"), "note");
  assert.equal(lead("translate"), "translate", "the title leads even when an alias matched better");
  assert.equal(lead("close all tabs"), "today", "an alias of two words or more, exactly");
  assert.equal(lead("tidy"), null, "a one-word alias ranks in the list, not first");
  assert.equal(lead("weather"), null, "so searching for weather still searches the web");
  assert.equal(lead("cl"), null, "two letters are too few");
  assert.equal(lead("tab previews"), "setting:tab-previews", "a setting named exactly");
  assert.equal(lead("tab prev"), null, "a setting only when named exactly");
  for (const word of ["tutorial", "tour", "onboarding", "welcome", "help", "Tutorial", "tut", "onboard"]) assert.equal(lead(word), "tour", word);
});

test("the empty panel: what fits the selection, then destinations and commands together, at most eight", () => {
  fixtures();
  const commands = listCommands();
  const places = Array.from({ length: 10 }, (_, i) => ({ key: `tab:${i}`, title: `Page ${i}` }));
  const plain = emptyRows({ commands, destinations: places, recent: ["note", "clear-all", "gone"], pinned: ["cleanup"] });
  assert.equal(plain.suggested.length, 0);
  assert.equal(plain.recent.length, 8);
  assert.deepEqual(plain.recent.filter(row => row.command).map(row => row.command.id), ["cleanup", "note"], "pinned first, two commands kept");
  assert.equal(plain.recent.filter(row => row.destination).length, 6);
  const selected = emptyRows({ commands, destinations: places, context: { text: "{\"a\":1}" }, recent: ["note"] });
  assert.deepEqual(selected.suggested.map(command => command.id), ["format-json"]);
  assert.equal(selected.suggested.length + selected.recent.length, 8);
  assert.ok(!selected.recent.some(row => row.command?.id === "format-json"), "each command appears once");
  const few = emptyRows({ commands, destinations: places.slice(0, 2), recent: ["note", "clear-all", "cleanup"] });
  assert.deepEqual(few.recent.map(row => row.destination?.key ?? row.command.id), ["tab:0", "tab:1", "note", "clear-all", "cleanup"]);
  assert.deepEqual(emptyRows({ commands }).recent, [], "nothing recent: nothing listed");
});

test("commands rank with tabs, history and notes by how well their name matches", () => {
  const now = Date.now();
  const rows = rankLocal("tidy", [
    { key: "hist:a", kind: "history", title: "Tidy kitchen ideas", url: "https://example.com/tidy", lastUsed: now - 86_400_000 },
    { key: "cmd:cleanup", kind: "command", title: "Clean Up Tabs", relevance: 100 },
    { key: "cmd:other", kind: "command", title: "Other", relevance: 0 },
  ], now);
  assert.deepEqual(rows.map(row => row.key), ["cmd:cleanup", "hist:a"], "an exact alias counts as a match; a command that doesn't match is left out");
});

test("a new Lima Search offers first steps until you've run something", () => {
  const command = id => ({ id, title: id, contexts: [] });
  const commands = [...STARTER_COMMANDS, "note", "clear-all"].map(command);
  assert.deepEqual(starterRows({ commands }).map(item => item.id), ["import-bookmarks", "make-default", "welcome-tour", "settings"]);
  // Already the default browser: that row isn't offered, the others are.
  assert.deepEqual(starterRows({ commands: commands.filter(item => item.id !== "make-default") }).map(item => item.id), ["import-bookmarks", "welcome-tour", "settings"]);
  // Anything recent, pinned or fitting the selection replaces them.
  assert.deepEqual(starterRows({ commands, recent: ["note"] }), []);
  assert.deepEqual(starterRows({ commands, pinned: ["clear-all"] }), []);
  assert.deepEqual(starterRows({ commands, suggested: [command("format-json")] }), []);
  assert.equal(starterRows({ commands, limit: 2 }).length, 2);
});
