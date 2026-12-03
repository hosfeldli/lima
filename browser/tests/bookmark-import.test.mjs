import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  BROWSERS, chromiumProfiles, countBookmarks, folderTitle, importableURL, parseArcSidebar, parseBinaryPlist, parseChromium,
  parseProfilesIni, parseSafari, placesTree, planMerge, PLACES_SQL,
} from "../overlay/lima/ui/bookmark-import.sys.mjs";

/* Lima's bookmark import reads each browser's own format into one tree,
 * never writes to it, and adds nothing twice to the same folder. */

const fixture = name => new URL(`./fixtures/import/${name}`, import.meta.url);
const chrome = "home/Library/Application Support/Google/Chrome";
const titles = nodes => nodes.map(node => (node.children ? [node.title, titles(node.children)] : node.title));

test("Chromium: the bar at the top level, other bookmarks in a folder, browser pages and empty folders left out", () => {
  const tree = parseChromium(readFileSync(fixture(`${chrome}/Default/Bookmarks`), "utf8"));
  assert.deepEqual(titles(tree), ["Example", "Example again", ["Reading", ["MDN"]], ["Other bookmarks", ["Wikipedia"]]]);
  assert.equal(tree[0].url, "https://example.com/");
  assert.equal(countBookmarks(tree), 4);
});

test("Chromium profiles are listed by the names in Local State", () => {
  const state = readFileSync(fixture(`${chrome}/Local State`), "utf8");
  assert.deepEqual(chromiumProfiles(state, ["Default", "Profile 1", "System Profile"]),
    [{ dir: "Default", name: "Personal" }, { dir: "Profile 1", name: "Work" }]);
  // Without Local State: the usual folders, and Opera's single root profile.
  assert.deepEqual(chromiumProfiles(null, ["Profile 2", "Default", "Crashpad"]).map(profile => profile.dir), ["Default", "Profile 2"]);
  assert.deepEqual(chromiumProfiles("not json", [""]), [{ dir: "", name: "Default" }]);
});

test("Safari: a binary plist, with Favorites first and the menu and Reading List as folders", () => {
  const bytes = readFileSync(fixture("safari-Bookmarks.plist"));
  assert.equal(parseBinaryPlist(bytes).WebBookmarkType, "WebBookmarkTypeList");
  const tree = parseSafari(bytes);
  assert.deepEqual(titles(tree), ["Apple", ["Café reading", ["Le Monde"]], ["Bookmarks Menu", ["WebKit"]], ["Reading List", ["Later"]]]);
  assert.equal(tree[0].url, "https://www.apple.com/");
  assert.throws(() => parseSafari(Buffer.from("<?xml version")), /binary property list/);
});

test("Firefox and Zen: places.sqlite rows into a tree without tags, separators or saved searches", () => {
  const db = new DatabaseSync(fixture("places.sqlite").pathname, { readOnly: true });
  try {
    const rows = db.prepare(PLACES_SQL).all();
    const tree = placesTree(rows);
    assert.deepEqual(titles(tree), ["Mozilla", ["Browsers", ["Zen"]], ["Bookmarks Menu", ["Add-ons"]], ["Mobile Bookmarks", ["Phone"]]]);
    assert.equal(countBookmarks(tree), 4);
  } finally { db.close(); }
});

test("profiles.ini lists each profile and its path", () => {
  const profiles = parseProfilesIni("[General]\nStartWithLastProfile=1\n\n[Profile1]\nName=dev\nIsRelative=0\nPath=/tmp/dev\n\n[Profile0]\nName=default-release\nIsRelative=1\nPath=Profiles/abc.default-release\nDefault=1\n\n[Install123]\nDefault=Profiles/abc.default-release\n");
  assert.deepEqual(profiles, [
    { name: "dev", path: "/tmp/dev", relative: false, isDefault: false },
    { name: "default-release", path: "Profiles/abc.default-release", relative: true, isDefault: true },
  ]);
});

test("Arc: Favorites, then each space's pinned tabs and folders; open tabs and empty spaces left out", () => {
  const tree = parseArcSidebar(readFileSync(fixture("arc-StorableSidebar.json"), "utf8"));
  assert.deepEqual(titles(tree), [["Favorites", ["Mail"]], ["Home", ["News, renamed", ["Recipes", ["Soup"]]]], ["Work", ["Board"]]]);
  assert.equal(tree[1].children[1].children[0].url, "https://recipes.example/soup");
  assert.deepEqual(parseArcSidebar("{}"), []);
});

test("only real addresses are imported", () => {
  for (const url of ["https://a.com", "http://b.org/x", "file:///Users/x/a.html", "javascript:alert(1)"]) assert.equal(importableURL(url), true, url);
  for (const url of ["chrome://settings", "place:sort=8", "about:blank", "edge://favorites", "", null, "https://"]) assert.equal(importableURL(url), false, String(url));
});

test("merging skips addresses already in the same folder, and merges folders with the same name", () => {
  const incoming = [{ title: folderTitle("Chrome"), children: [
    { title: "A", url: "https://a.com/" }, { title: "B", url: "https://b.com/" },
    { title: "Reading", children: [{ title: "C", url: "https://c.com/" }, { title: "A", url: "https://a.com/" }] },
  ] }];
  // First import: one new folder, nothing skipped except repeats inside it.
  const first = planMerge("toolbar", [], [{ title: "X", children: [{ title: "A", url: "https://a.com/" }, { title: "A2", url: "https://a.com/" }] }]);
  assert.equal(first.skipped, 1);
  assert.deepEqual(first.batches.map(batch => [batch.parentGuid, countBookmarks(batch.children)]), [["toolbar", 1]]);
  // Again into an existing import folder that already has A, and Reading with C.
  const existing = [{ guid: "f", title: folderTitle("Chrome"), type: "text/x-moz-place-container", children: [
    { guid: "a", title: "A", uri: "https://a.com/" },
    { guid: "r", title: "Reading", type: "text/x-moz-place-container", children: [{ guid: "c", title: "C", uri: "https://c.com/" }] },
  ] }];
  const again = planMerge("toolbar", existing, incoming);
  assert.equal(again.skipped, 2);
  assert.deepEqual(again.batches.map(batch => [batch.parentGuid, titles(batch.children)]), [["r", ["A"]], ["f", ["B"]]]);
});

test("every browser in the list has a place to look", () => {
  assert.deepEqual(BROWSERS.map(browser => browser.id), ["safari", "chrome", "arc", "brave", "edge", "vivaldi", "opera", "firefox", "zen"]);
  for (const browser of BROWSERS) assert.ok(browser.file || browser.root, browser.id);
});
