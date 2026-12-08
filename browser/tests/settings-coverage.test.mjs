/* Every Firefox and Zen setting has a home in Lima's Settings (round 7).
 * fixtures/preferences-inventory.json is every preference about:preferences
 * and Zen's settings window use (browser/scripts/preferences_inventory.py);
 * each needs a control, an existing Lima control, or a written reason it
 * isn't offered. docs/architecture/settings-coverage.md must list them all. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  BROWSER_ACTIONS, BROWSER_SETTINGS, EXISTING, homeOf, limaSectionForPane, limaSettingsURL, prefValue, readBrowserSetting, writeBrowserSetting,
} from "../overlay/lima/ui/browser-settings.sys.mjs";
import { SETTINGS, settingLabel, settingSchema } from "../overlay/lima/ui/settings-index.sys.mjs";
import { SETTINGS_SECTIONS } from "../overlay/lima/ui/settings-sections.sys.mjs";
import { validateValues } from "../overlay/lima/ui/schema-form.sys.mjs";

const read = path => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const inventory = JSON.parse(read("./fixtures/preferences-inventory.json"));
const prefs = Object.keys(inventory.prefs);
const sections = new Set(SETTINGS_SECTIONS.map(([id]) => id));

test("every preference in the inventory has a home or a reason", () => {
  assert.ok(prefs.length > 250, `the inventory looks too small (${prefs.length})`);
  const homeless = prefs.filter(pref => !homeOf(pref));
  assert.deepEqual(homeless, [], "Give each a control in browser-settings.sys.mjs, or a reason in NOT_OFFERED");
  for (const pref of prefs) {
    const home = homeOf(pref);
    if (home.excluded) assert.ok(home.excluded.length >= 10, `${pref}: say why it isn't offered`);
    else assert.ok(sections.has(home.section), `${pref}: unknown Settings group ${home.section}`);
  }
  const counts = { offered: 0, existing: 0, excluded: 0 };
  for (const pref of prefs) { const home = homeOf(pref); counts[home.excluded ? "excluded" : home.existing ? "existing" : "offered"]++; }
  console.log(`settings coverage: ${prefs.length} preferences (Zen ${inventory.zen}, Firefox ${inventory.firefox}): ${counts.offered} new controls, ${counts.existing} Lima controls, ${counts.excluded} not offered`);
});

test("the coverage document lists every preference", () => {
  const doc = read("../../docs/architecture/settings-coverage.md");
  const missing = prefs.filter(pref => !doc.includes(`\`${pref}\``));
  assert.deepEqual(missing, [], "Run `node browser/scripts/settings_coverage_doc.mjs` to rewrite the table");
});

test("browser settings are well formed, findable in Search and in a real group", () => {
  const ids = new Set(SETTINGS.map(setting => setting.id));
  assert.equal(ids.size, SETTINGS.length, "ids are unique across Lima's and the browser's settings");
  for (const setting of BROWSER_SETTINGS) {
    assert.ok(sections.has(setting.section), setting.id);
    assert.ok(setting.title && setting.description && setting.card, setting.id);
    assert.ok(!EXISTING[setting.pref], `${setting.pref} has two homes`);
    assert.ok(ids.has(setting.id), `${setting.id} isn't in Lima Search`);
    const schema = settingSchema(setting);
    if (setting.type === "bool") assert.equal(schema, null, setting.id);
    else if (setting.type !== "color") assert.deepEqual(validateValues(schema, { value: setting.default }), {}, setting.id);
    assert.ok(settingLabel(setting, setting.default) !== undefined, setting.id);
  }
  for (const action of BROWSER_ACTIONS) assert.ok(sections.has(action.section) && action.title && action.action, action.id);
});

test("switches on number preferences and inverted ones read and write the right values", () => {
  const store = new Map();
  const prefs = {
    getBoolPref: (name, fallback) => store.has(name) ? store.get(name) : fallback,
    getIntPref: (name, fallback) => store.has(name) ? store.get(name) : fallback,
    getStringPref: (name, fallback) => store.has(name) ? store.get(name) : fallback,
    setBoolPref: (name, value) => { assert.equal(typeof value, "boolean"); store.set(name, value); },
    setIntPref: (name, value) => { assert.ok(Number.isInteger(value)); store.set(name, value); },
    setStringPref: (name, value) => { assert.equal(typeof value, "string"); store.set(name, value); },
    prefIsLocked: name => name === "locked.pref",
  };
  const restore = BROWSER_SETTINGS.find(setting => setting.id === "restore-session");
  assert.equal(readBrowserSetting(prefs, restore), true);
  assert.equal(writeBrowserSetting(prefs, restore, false), false);
  assert.equal(store.get("browser.startup.page"), 1);
  const background = BROWSER_SETTINGS.find(setting => setting.id === "switch-to-new-tab");
  writeBrowserSetting(prefs, background, true);
  assert.equal(store.get("browser.tabs.loadInBackground"), false);
  const cookies = BROWSER_SETTINGS.find(setting => setting.id === "cookies");
  assert.throws(() => prefValue(cookies, 9));
  assert.equal(writeBrowserSetting(prefs, cookies, "4"), 4);
  assert.throws(() => prefValue(BROWSER_SETTINGS.find(setting => setting.id === "home-page"), "a\nb"));
  assert.equal(prefValue(BROWSER_SETTINGS.find(setting => setting.id === "process-limit"), 40), 8);
  assert.throws(() => writeBrowserSetting(prefs, { ...restore, pref: "locked.pref" }, true), /keeps this setting/);
});

test("Firefox's and Zen's settings pages land on the matching Lima group", () => {
  assert.equal(limaSectionForPane("panePrivacy"), "privacy");
  assert.equal(limaSectionForPane("privacy-permissions"), "privacy");
  assert.equal(limaSectionForPane("#search"), "browsing");
  assert.equal(limaSectionForPane("paneSync"), "data");
  assert.equal(limaSectionForPane("links"), "browsing");
  assert.equal(limaSectionForPane("shortcuts"), "shortcuts");
  assert.equal(limaSectionForPane(undefined), null);
  assert.equal(limaSettingsURL("privacy"), "about:lima?view=integrations&section=privacy");
  // The toolbar's and the app menu's Settings go through openPreferences, which Lima routes.
  const route = read("../overlay/lima/LimaSettingsRoute.sys.mjs");
  assert.match(route, /win\.openPreferences = /);
  assert.match(route, /zen\.open = /);
  assert.match(read("../overlay/lima/LimaWindow.sys.mjs"), /LimaSettingsRoute\.install\(win\)/);
});

test("no shortcut opens Firefox's bookmark or Library windows", () => {
  const shortcuts = read("../overlay/lima/LimaShortcuts.sys.mjs");
  for (const id of ["addBookmarkAsKb", "bookmarkAllTabsKb", "viewBookmarksSidebarKb", "viewBookmarksToolbarKb", "manBookmarkKb", "showAllHistoryKb", "key_gotoHistory", "key_openDownloads"]) {
    assert.match(shortcuts, new RegExp(`${id}: \\{ key: null, modifiers: null \\}`), id);
  }
  assert.match(shortcuts, /lima-key-downloads/);
  const help = read("../../site/help/getting-started.md");
  for (const key of ["⌘D", "⌘B", "⇧⌘B", "⇧⌘O", "⌘Y", "⇧⌘H"]) assert.ok(help.includes(key), `help mentions ${key}`);
});
