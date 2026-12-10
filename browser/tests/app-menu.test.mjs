import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { APP_MENU, BUTTON_LABEL, DROPPED, SUBMENUS, TOOLS, ZOOM, isTitleCase, itemIds, shownIn, zoomLabel }
  from "../overlay/lima/ui/app-menu.sys.mjs";

const icons = JSON.parse(readFileSync(new URL("../overlay/lima/ui/icons.json", import.meta.url), "utf8"));
const all = [...APP_MENU.flatMap(group => group.items), ...Object.values(SUBMENUS).flat(), ...Object.values(ZOOM)];

test("the Lima Menu is five calm groups, with the items Liam kept", () => {
  assert.deepEqual(APP_MENU.map(group => group.group), ["new", "lima", "library", "page", "app"]);
  const labels = APP_MENU.flatMap(group => group.items.map(item => item.label));
  for (const label of ["New Tab", "New Window", "New Private Window", "New Mini Lima", "New Tab in Container", "Lima Search", "Notebook",
    "Browsing Rewind", "Clean Up Tabs…", "Clear All Tabs", "Bookmarks", "History", "Downloads", "Passwords", "Extensions and Themes",
    "Find in Page…", "Translate Page", "Zoom", "Print…", "Save Page As…", "Inspect Page", "More Tools", "Settings…", "Help", "Quit Lima"]) {
    assert.ok(labels.includes(label), `${label} is in the menu`);
  }
  for (const group of APP_MENU) assert.ok(group.items.length >= 4 && group.items.length <= 6, `${group.group} is a short group`);
  assert.equal(BUTTON_LABEL, "Lima Menu");
});

test("every item does exactly one thing, with a Lima icon and a Title Case label", () => {
  const ids = itemIds();
  assert.equal(new Set(ids).size, ids.length, "ids are unique");
  for (const item of all) {
    if (item.kind === "zoom") continue;
    const ways = ["command", "lima", "run", "submenu"].filter(way => item[way]);
    assert.equal(ways.length, 1, `${item.label} has one way to run`);
    assert.ok(isTitleCase(item.label), `${item.label} is Title Case`);
    if (item.icon) assert.ok(icons[item.icon], `${item.label}'s icon ${item.icon} is in icons.json`);
  }
  assert.deepEqual(Object.keys(SUBMENUS).sort(), ["bookmarks", "help", "history"]);
  assert.deepEqual(TOOLS.map(tool => tool.label), ["Task Manager", "Web Developer Tools", "Browser Console", "Responsive Design Mode", "Page Source"]);
  for (const tool of TOOLS) assert.ok(tool.menu && tool.key && isTitleCase(tool.label), tool.label);
});

test("Lima's own versions answer where Lima has one", () => {
  const byId = Object.fromEntries(all.filter(item => item.id).map(item => [item.id, item]));
  assert.equal(byId.find.command, "cmd_find", "⌘F's command: Lima's find pill");
  assert.equal(byId.downloads.command, "cmd_limaDownloads", "⌘J's Downloads panel");
  assert.equal(byId.inspect.command, "View:PageInfo", "⌘I: Inspect Page");
  assert.equal(byId.search.command, "cmd_limaCommands");
  assert.equal(byId.settings.run, "settings");
  assert.equal(byId["report-issue"].lima, "report-issue");
  assert.equal(byId.notebook.lima, "notebook");
  assert.equal(byId.rewind.lima, "rewind");
});

test("private windows leave out what Lima Search leaves out there", () => {
  const hidden = APP_MENU.flatMap(group => group.items).filter(item => !shownIn(item, { isPrivate: true })).map(item => item.id);
  assert.deepEqual(hidden.sort(), ["cleanup", "new-container-tab", "new-mini", "notebook", "rewind"]);
  assert.ok(APP_MENU.flatMap(group => group.items).every(item => shownIn(item)));
});

test("dropped items say why, and where each still is", () => {
  assert.ok(DROPPED.length >= 5);
  for (const { item, why } of DROPPED) assert.ok(item && why.length > 20, item);
  assert.ok(DROPPED.some(entry => /Sync and Save Data/.test(entry.item)));
  assert.ok(DROPPED.some(entry => /Customize Toolbar/.test(entry.item)));
});

test("the zoom reads as a percentage", () => {
  assert.equal(zoomLabel(1), "100%");
  assert.equal(zoomLabel(1.1), "110%");
  assert.equal(zoomLabel(0.9000001), "90%");
  assert.equal(zoomLabel(undefined), "100%");
  assert.equal(isTitleCase("New Tab in Container"), true);
  assert.equal(isTitleCase("New tab"), false);
});
