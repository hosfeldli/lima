/* Search and ⌘K coverage: website shortcuts and keywords, time in a query,
 * intent, rank fusion, every visible action reachable from ⌘K, shortcuts
 * that don't collide, and every Search setting findable from Search.
 *
 *   node --test browser/tests/search-commands.test.mjs */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { commandScore } from "../overlay/lima/ui/commands.sys.mjs";
import { TRANSFORMS } from "../overlay/lima/ui/formatter.sys.mjs";
import {
  classifyIntent, formatShortcuts, fuseRanks, likeTerms, parseShortcuts, parseTimeFilter, shortcutMatch,
} from "../overlay/lima/ui/search-ranking.sys.mjs";
import { SETTING_ACTIONS, SETTINGS, settingById, settingsMatching } from "../overlay/lima/ui/settings-index.sys.mjs";

const source = path => readFileSync(new URL(`../overlay/lima/${path}`, import.meta.url), "utf8");

test("website shortcuts open a site or fill in what you type", () => {
  const shortcuts = parseShortcuts("gh github.com\nw https://en.wikipedia.org/wiki/%s\nbad line\nGH duplicate.com\njs javascript:alert(1)\nmail mail.google.com");
  assert.deepEqual(shortcuts.map(item => item.keyword), ["gh", "w", "mail"]);
  assert.equal(formatShortcuts(shortcuts), "gh github.com\nw en.wikipedia.org/wiki/%s\nmail mail.google.com");
  assert.deepEqual(shortcutMatch("gh", { shortcuts }), { kind: "site", keyword: "gh", url: "https://github.com" });
  assert.deepEqual(shortcutMatch("GH", { shortcuts }), { kind: "site", keyword: "gh", url: "https://github.com" });
  assert.equal(shortcutMatch("w lima browser", { shortcuts }).url, "https://en.wikipedia.org/wiki/lima+browser");
  assert.equal(shortcutMatch("w", { shortcuts }).url, "https://en.wikipedia.org/");
  // A shortcut without %s and more words is an ordinary search.
  assert.equal(shortcutMatch("gh issues", { shortcuts }), null);
  assert.equal(shortcutMatch("github", { shortcuts }), null);
  const engine = { name: "Wikipedia" };
  assert.deepEqual(shortcutMatch("@wikipedia lima", { engines: [{ keyword: "@wikipedia", engine }] }), { kind: "engine", keyword: "@wikipedia", engine, query: "lima" });
  assert.equal(shortcutMatch("@wikipedia", { engines: [{ keyword: "@wikipedia", engine }] }), null);
  // Yours win over a bookmark keyword, which wins over an engine's.
  const bookmarks = [{ keyword: "gh", url: "https://gitlab.com" }, { keyword: "d", url: "https://duckduckgo.com/?q=%s" }];
  assert.equal(shortcutMatch("gh", { shortcuts, bookmarks }).url, "https://github.com");
  assert.equal(shortcutMatch("d cats", { shortcuts, bookmarks, engines: [{ keyword: "d", engine }] }).url, "https://duckduckgo.com/?q=cats");
});

test("a time at either end of a query narrows history and notes", () => {
  const now = new Date(2026, 11, 3, 15, 30); // Thursday 3 December 2026, 3:30 pm local
  const day = (y, m, d) => +new Date(y, m, d);
  assert.deepEqual(parseTimeFilter("github yesterday", now), { text: "github", since: day(2026, 11, 2), until: day(2026, 11, 3), label: "Yesterday" });
  assert.deepEqual(parseTimeFilter("yesterday", now), { text: "", since: day(2026, 11, 2), until: day(2026, 11, 3), label: "Yesterday" });
  assert.equal(parseTimeFilter("recipes last week", now).since, day(2026, 10, 23));
  assert.equal(parseTimeFilter("recipes last week", now).until, day(2026, 10, 30));
  assert.equal(parseTimeFilter("from last month docs", now).since, day(2026, 10, 1));
  assert.equal(parseTimeFilter("pdf 3 days ago", now).since, day(2026, 10, 30));
  assert.equal(parseTimeFilter("article on monday", now).since, day(2026, 10, 30));
  assert.equal(parseTimeFilter("thursday notes", now).since, day(2026, 10, 26), "a weekday means the last one, not today");
  assert.equal(parseTimeFilter("this morning", now).label, "This morning");
  assert.equal(parseTimeFilter("past 10 days", now).since, +now - 10 * 86_400_000);
  for (const plain of ["today show tickets", "github", "monday.com", "the day after tomorrow", "weekday"]) {
    const found = parseTimeFilter(plain, now);
    if (plain === "today show tickets") assert.equal(found.text, "show tickets", "found, but Search also keeps the whole query");
    else assert.equal(found, null, plain);
  }
});

test("intent is classified without a model", () => {
  assert.equal(classifyIntent("github.com"), "navigate");
  assert.equal(classifyIntent("2 + 2", { answer: true }), "calculate");
  assert.equal(classifyIntent("how do I cook rice"), "question");
  assert.equal(classifyIntent("lima browser?"), "question");
  assert.equal(classifyIntent("new note"), "command");
  assert.equal(classifyIntent("format json"), "command");
  assert.equal(classifyIntent("recipes"), "lookup");
  assert.equal(classifyIntent("is"), "lookup", "one word isn't a question");
});

test("reciprocal rank fusion rewards agreement between rankings", () => {
  const bm25 = [{ key: "a" }, { key: "b" }, { key: "c" }];
  const trigram = [{ key: "b" }, { key: "d" }, { key: "a" }];
  assert.deepEqual(fuseRanks([bm25, trigram]).map(entry => entry.item.key), ["b", "a", "d", "c"]);
  assert.deepEqual(likeTerms("Lima  github lima x"), ["github", "lima", "x"]);
});

/* Every action you can see in a menu, the sidebar or the toolbar has a ⌘K
 * command. Labels come from the sources, so a new menu item without a
 * command fails here. */
function commandNames() {
  // Commands registered from their own modules count too.
  const text = ["LimaCommands.sys.mjs", "LimaReading.sys.mjs", "LimaSendTo.sys.mjs", "LimaSnooze.sys.mjs", "LimaFormatter.sys.mjs", "LimaShelf.sys.mjs"].map(source).join("\n");
  const names = [];
  for (const block of text.split(/\n\s*\{ id: "/).slice(1)) {
    const title = block.match(/title: "([^"]+)"/)?.[1];
    const aliases = [...(block.match(/aliases: \[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(match => match[1]);
    if (title) names.push({ title, aliases, suffix: null, description: block.match(/description: "([^"]+)"/)?.[1] });
  }
  for (const transform of TRANSFORMS) names.push({ title: transform.title, aliases: transform.aliases, description: transform.description });
  names.push({ title: "Hash a File…", aliases: [] });
  return names;
}

function visibleActions() {
  const labels = new Set();
  for (const file of ["LimaSidebar.sys.mjs", "LimaSidebarPlaces.sys.mjs", "LimaSidebarOrganize.sys.mjs", "LimaFolderMenu.sys.mjs", "LimaCopyLink.sys.mjs"]) {
    let text = "";
    try { text = source(file); } catch { continue; }
    for (const match of text.matchAll(/item\("lima-[^"]+", "([^"]+)"/g)) labels.add(match[1]);
    for (const match of text.matchAll(/setAttribute\("label", "([^"]+)"\)/g)) labels.add(match[1]);
    for (const match of text.matchAll(/\["[a-z]+", "([^"]+…?)", "[a-z-]+", /g)) labels.add(match[1]);
  }
  return [...labels];
}

// Actions on the one folder or tab you right-clicked. ⌘K offers the same
// thing for the tab you're on or the tabs you selected, under the name given.
const ON_A_TARGET = {
  "Add to the bar": "A heading in More's menu over the tools you took out, not an action",
  "Archive": "Archive a folder from its menu; ⌘K → Clean Up Tabs archives what's done",
  "Close Folder and Tabs": "Folder-only; ⌘K → Clear All Tabs closes temporary tabs",
  "Delete Container…": "Container-only: asks, from the container's own menu",
  "Flatten": "Folder-only structure edit",
  "Folder Color": "Folder-only appearance",
  "Make Temporary": "Folder-only: turns its tabs temporary",
  "New Tab in Folder": "Folder-only; ⌘K → New Tab",
  "Rewind": "The toolbar button for Browsing Rewind (⌘K → Browsing Rewind)",
};

test("every menu, sidebar and toolbar action has a ⌘K command", () => {
  const names = commandNames();
  const best = label => {
    const clean = label.replace(/…$/, "");
    return Math.max(...names.map(command => commandScore(clean, command).score));
  };
  const actions = visibleActions();
  assert.ok(actions.length >= 20, `found ${actions.length} actions`);
  const missing = actions.filter(label => !ON_A_TARGET[label] && best(label) < 62);
  assert.deepEqual(missing, [], `no ⌘K command for: ${missing.join(", ")}`);
});

test("no two commands or Lima keys share a shortcut", () => {
  const text = source("LimaCommands.sys.mjs");
  const shortcuts = [...text.matchAll(/shortcut: "([^"]+)"/g)].map(match => match[1]);
  const repeated = shortcuts.filter((value, index) => shortcuts.indexOf(value) !== index);
  assert.deepEqual(repeated, []);
  const keys = [...source("LimaShortcuts.sys.mjs").matchAll(/key: "([^"]+)", modifiers: "([^"]+)"/g)].map(match => `${match[2]}+${match[1].toUpperCase()}`);
  assert.deepEqual(keys.filter((value, index) => keys.indexOf(value) !== index), []);
  // Each key Lima adds and a command names agrees on what it shows.
  const symbol = { accel: "⌘", alt: "⌥", shift: "⇧", control: "⌃" };
  const shown = keys.map(key => { const [mods, letter] = key.split("+"); return ["control", "alt", "shift", "accel"].filter(mod => mods.split(",").includes(mod)).map(mod => symbol[mod]).join("") + letter; });
  for (const label of ["⌥⌘N", "⌥⌘S", "⌃⌘H", "⇧⌘V"]) assert.ok(shown.includes(label) && shortcuts.includes(label), label);
  // Automations refuse a shortcut another key already uses (shortcutOwner).
  assert.match(source("LimaAutomations.sys.mjs"), /function shortcutOwner\(win, label, ignoreId = null\)/);
});

test("every Search setting can be found and changed from Search", () => {
  const parent = source("actors/LimaParent.sys.mjs");
  const block = parent.slice(parent.indexOf('case "browsingPrefs"'), parent.indexOf('case "themeChanged"'));
  const prefs = [...block.matchAll(/\["((?:lima|browser)\.[\w.]+)"/g)].map(match => match[1]);
  const indexed = new Set(SETTINGS.map(setting => setting.pref));
  // Lists edited in their own Settings controls, found by their section's words.
  const lists = new Set(["lima.search.cleanEngines", "lima.rewind.thumbnailExclusions", "lima.sites.shortcuts"]);
  const unfindable = [...new Set(prefs)].filter(pref => !indexed.has(pref) && !lists.has(pref));
  assert.deepEqual(unfindable, []);
  for (const setting of SETTINGS) assert.ok(setting.title && setting.section && setting.pref, setting.id);
});

test("everyday browser words find their command or setting", () => {
  // What someone from Safari or Chrome types first (the usability review's list).
  const names = [...commandNames(), ...SETTINGS, ...SETTING_ACTIONS];
  const expected = {
    "pin": "Pin Tab", "pin tab": "Pin Tab", "unpin": "Unpin Tab", "split view": "Split View", "essentials": "Add to Shelf",
    "add to shelf": "Add to Shelf", "print": "Print…", "zoom in": "Zoom In", "zoom out": "Zoom Out", "actual size": "Actual Size",
    "extensions": "Extensions and Themes", "clear history": "Clear Recent History…", "clear browsing data": "Clear Recent History…",
    "keyboard shortcuts": "Keyboard Shortcuts", "default browser": "Default Browser", "search engine": "Search Engine",
    "duckduckgo": "Search Engine", "downloads folder": "Save Downloads To", "spaces": "Spaces Are Folders and Containers",
    "workspace": "Spaces Are Folders and Containers", "tab history": "Tab History",
  };
  for (const [query, title] of Object.entries(expected)) {
    const scored = names.map(command => ({ title: command.title, score: commandScore(query, command).score }));
    const best = Math.max(...scored.map(entry => entry.score));
    const mine = scored.find(entry => entry.title === title);
    assert.ok(mine, `${title} exists`);
    assert.ok(mine.score >= 80 && mine.score === best, `${query}: ${title} scores ${mine.score}, best ${best} (${scored.filter(entry => entry.score === best).map(entry => entry.title)})`);
  }
  // A picker opens its own row in Settings.
  for (const action of SETTING_ACTIONS) assert.equal(settingById(action.id), action);
  const panel = source("LimaSearchPanel.sys.mjs");
  assert.match(panel, /SETTING_ACTIONS\.map\(action => \(\{ id: `setting:\$\{action\.id\}`/);
  assert.match(panel, /&setting=\$\{encodeURIComponent\(action\.id\)\}/);
  // Zen's own commands do the work.
  const commands = source("LimaCommands.sys.mjs");
  for (const id of ["cmd_zenTogglePinTab", "cmd_zenNewEmptySplit", "cmd_zenSplitViewUnsplit", "cmd_print", "cmd_fullZoomEnlarge", "cmd_fullZoomReduce", "cmd_fullZoomReset", "Tools:Addons", "Tools:Sanitize"]) {
    assert.ok(commands.includes(`"${id}"`), id);
  }
  assert.match(commands, /gZenPinnedTabManager\?\.addToEssentials/);
});

test("Settings' search knows a setting by its other names", () => {
  const ids = text => settingsMatching(text).map(setting => setting.id);
  assert.ok(ids("cookies").includes("cookies"));
  assert.ok(ids("dark mode").includes("theme"));
  assert.ok(ids("duckduckgo").includes("search-engine"));
  assert.ok(ids("downloads folder").includes("download-folder"));
  assert.deepEqual(ids(""), []);
  assert.deepEqual(ids("zzqx"), []);
  // Every word has to match, as in the search box.
  assert.ok(!ids("cookies zzqx").length);
});
