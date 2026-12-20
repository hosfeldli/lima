// Sync between Macs: what each kind holds, which settings may travel, and
// how a Mac applies lists and folders another Mac changed.
import assert from "node:assert/strict";
import test from "node:test";
import { containerRecords, folderID, folderRecords, isSyncablePref, NEVER_SYNC, parseFolderID, planFolders, planList, prefRecord,
  RECORD_KINDS, SYNC_KINDS, SYNC_PREFS, syncableURL, syncStatusText, tabItems, tabKey } from "../overlay/lima/ui/sync-kinds.sys.mjs";

test("every kind has a switch, and the record kinds are the runtime's", () => {
  assert.deepEqual(SYNC_KINDS.map(kind => kind.id), ["notebook", "folders", "essentials", "pinned", "folderRules", "settings", "learning", "containers", "cookbook"]);
  // The same list as RecordSync.kinds in native/Sources/LimaRuntime/RecordSync.swift.
  assert.deepEqual(RECORD_KINDS, ["folders", "essentials", "pinned", "folderRules", "settings", "learning", "containers", "cookbook"]);
  for (const kind of SYNC_KINDS) assert.ok(kind.title && kind.detail, kind.id);
  assert.match(SYNC_KINDS.find(kind => kind.id === "containers").detail, /never their cookies/i);
});

test("only listed settings sync, and never a security or privacy one", () => {
  for (const name of SYNC_PREFS) {
    assert.ok(name.startsWith("lima."), name);
    assert.ok(!NEVER_SYNC.test(name), `${name} is on the list but looks security-sensitive`);
    assert.ok(isSyncablePref(name), name);
  }
  for (const name of ["lima.lock.enabled", "lima.censor.on", "lima.vault.lockMinutes", "lima.blockedSites", "lima.adblock.allow", "lima.adblock.enabled",
    "lima.google.clientSecret", "lima.privacy.forgetOnClose", "lima.learning.enabled", "lima.handoff.enabled", "lima.containers", "lima.folders.rules",
    "lima.search.sources.files", "lima.mini.restoreFocus", "browser.startup.page", "network.cookie.cookieBehavior", "signon.rememberSignons"]) {
    assert.equal(isSyncablePref(name), false, name);
  }
  assert.deepEqual(prefRecord("bool", true), { type: "bool", value: true });
  assert.deepEqual(prefRecord("int", 28), { type: "int", value: 28 });
  assert.equal(prefRecord("int", 2.5), null);
  assert.equal(prefRecord("bool", "yes"), null);
  assert.equal(prefRecord("string", "x".repeat(5000)), null);
  assert.equal(prefRecord("complex", {}), null);
});

test("only web pages travel as pinned tabs or Essentials", () => {
  assert.ok(syncableURL("https://mail.example.com/inbox"));
  for (const url of ["file:///Users/ana/plan.txt", "javascript:alert(1)", "about:lima", "https://ana:pw@example.com/", "data:text/html,x", "", null]) {
    assert.equal(syncableURL(url), false, String(url));
  }
  const items = tabItems([
    { url: "https://mail.example.com/", title: "Mail" },
    { url: "https://mail.example.com/", title: "Mail again" },
    { url: "https://mail.example.com/", title: "Work mail", container: "Work" },
    { url: "file:///etc/hosts", title: "Hosts" },
    { url: "https://docs.example.com/", title: "Docs", folder: folderID("Home", ["Work"]) },
  ]);
  assert.deepEqual(items.map(item => item.key), [tabKey("https://mail.example.com/"), tabKey("https://mail.example.com/", "Work"), tabKey("https://docs.example.com/")]);
  assert.equal(items[1].container, "Work");
  assert.equal(items[2].folder, folderID("Home", ["Work"]));
});

test("applying a synced list adds what's missing and removes only what it says was removed", () => {
  const local = tabItems([{ url: "https://a.example/" }, { url: "https://b.example/" }, { url: "https://mine.example/" }]);
  const synced = { items: tabItems([{ url: "https://b.example/" }, { url: "https://c.example/", folder: "Home\u0001Work" }]),
    removed: [tabKey("https://a.example/"), tabKey("https://gone.example/")] };
  const plan = planList(local, synced);
  assert.deepEqual(plan.add.map(item => item.url), ["https://c.example/"]);
  assert.deepEqual(plan.remove, [tabKey("https://a.example/")], "a tab pinned here meanwhile (mine) stays");
  assert.deepEqual(plan.move, []);
  const moved = planList(tabItems([{ url: "https://b.example/" }]), { items: tabItems([{ url: "https://b.example/", folder: "Home\u0001Work" }]) });
  assert.deepEqual(moved.move.map(item => item.folder), ["Home\u0001Work"]);
  assert.deepEqual(planList(local, null), { add: [], remove: [], move: [] });
});

test("folders are named by their Space and path, made parents first, and removed only when empty", () => {
  const id = folderID("Home", ["Work", "Clients"]);
  assert.deepEqual(parseFolderID(id), { space: "Home", path: ["Work", "Clients"] });
  const records = folderRecords([{ space: "Home", path: ["Work"], collapsed: true }, { space: "Home", path: ["Work", "Clients"] }, { space: "Home", path: [""] }]);
  assert.deepEqual(records.map(record => record.i), [folderID("Home", ["Work"]), id]);
  assert.equal(records[0].v.collapsed, true);
  const plan = planFolders([folderID("Home", ["Old"]), folderID("Home", ["Busy"])], [
    { i: id, v: { space: "Home", path: ["Work", "Clients"] } },
    { i: folderID("Home", ["Work"]), v: { space: "Home", path: ["Work"] } },
    { i: folderID("Home", ["Old"]), v: null },
    { i: folderID("Home", ["Busy"]), v: null },
  ], new Set([folderID("Home", ["Old"])]));
  assert.deepEqual(plan.create.map(change => change.v.path.join("/")), ["Work", "Work/Clients"]);
  assert.deepEqual(plan.remove, [folderID("Home", ["Old"])], "a deleted folder with tabs in it here stays");
});

test("containers travel as names, colours and icons only", () => {
  const records = containerRecords([{ name: " Work ", color: "blue", icon: "fingerprint", userContextId: 7, cookies: "secret" }, { name: "" }]);
  assert.deepEqual(records, [{ i: "Work", v: { name: "Work", color: "blue", icon: "fingerprint" } }]);
  assert.ok(!JSON.stringify(records).includes("secret"));
});

test("Settings → Sync says where things stand", () => {
  assert.match(syncStatusText({ available: false }), /iCloud Drive/);
  assert.match(syncStatusText({ paired: false }), /off/);
  assert.match(syncStatusText({ paired: true, otherMacs: 1 }), /1 other Mac\./);
  assert.match(syncStatusText({ paired: true, otherMacs: 2, lastPull: 1000 }, 1000 + 5 * 60_000), /2 other Macs\. Last checked 5 min ago/);
});
