// Cleanup acts on what you reviewed (changeFromKey), and the folder panel's
// rows (panelItems, panelPlace).
import assert from "node:assert/strict";
import test from "node:test";
import { analyze, changeFromKey, changeKey, panelItems } from "../overlay/lima/ui/tab-cleanup.sys.mjs";

const NOW = Date.UTC(2026, 11, 8);
const tab = (id, url, extra = {}) => ({ id, url, title: url, lastAccessed: NOW - 3_600_000, ...extra });

test("a change's key turns back into the change it names", () => {
  const changes = [
    { action: "close", tabId: "a", url: "https://x.example/", keepTabId: "b" },
    { action: "group", tabId: "c", url: "https://gh.example/1", destination: "Gh", parent: "folder-1" },
    { action: "rename", tabId: "d", url: "https://y.example/", destination: "Shorter" },
    { action: "mergeFolder", folderId: "f2", into: "f1" },
    { action: "file", tabId: "e", url: "https://z.example/", into: "f3", destination: "Z" },
  ];
  for (const change of changes) {
    const back = changeFromKey(changeKey(change));
    assert.equal(changeKey(back), changeKey(change));
    assert.equal(back.action, change.action);
  }
  // A file change's key doesn't carry the folder's name; its target does.
  assert.equal(changeFromKey(changeKey(changes[4])).into, "f3");
});

test("anything that isn't a change's key is refused", () => {
  for (const key of ["", "nope", "{}", "[]", JSON.stringify(["explode", "a", null, null, null, null, null]),
    JSON.stringify(["close", null, null, null, null, null, null]), JSON.stringify(["close", 5, null, null, null, null, null]),
    JSON.stringify(["close", "a", null, null, null, null, null, null, "extra"])]) {
    assert.equal(changeFromKey(key), null, key);
  }
});

test("the folder panel lists each change, and one row per new folder", () => {
  const tabs = [tab("1", "https://dup.example/a", { folderId: "w", folder: "Work" }), tab("2", "https://dup.example/a", { folderId: "w", folder: "Work", lastAccessed: NOW }),
    tab("3", "https://gh.example/1", { folderId: "w", folder: "Work" }), tab("4", "https://gh.example/2", { folderId: "w", folder: "Work" }),
    tab("5", "https://other.example/", { folderId: "w", folder: "Work" })];
  const { suggestions } = analyze(tabs, { now: NOW, scope: "w", scopeLabel: "Work" });
  const items = panelItems(suggestions);
  const folder = items.find(item => item.id.startsWith("group:"));
  assert.ok(folder, JSON.stringify(items));
  assert.equal(folder.title, "New folder: Gh");
  assert.equal(folder.detail, "2 tabs from gh.example");
  assert.deepEqual(folder.tabIds.sort(), ["3", "4"]);
  assert.equal(folder.keys.length, 2);
  const close = items.find(item => item.group === "duplicates");
  assert.equal(close.action, "Close");
  assert.deepEqual(close.tabIds, ["1"]);
  assert.equal(close.keys.length, 1);
  // Duplicates come before new folders, as in Review.
  assert.ok(items.indexOf(close) < items.indexOf(folder));
});

test("a new folder of one tab is never offered", () => {
  const suggestions = [{ id: "related", changes: [{ action: "group", tabId: "1", destination: "Solo", reason: "2 open tabs are from solo.example" }] }];
  assert.deepEqual(panelItems(suggestions), []);
});
