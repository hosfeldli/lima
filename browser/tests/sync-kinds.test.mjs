// Sync between Macs: the things that sync, and how a Mac makes a
// linked container match another Mac's.
import assert from "node:assert/strict";
import test from "node:test";
import * as kinds from "../overlay/lima/ui/sync-kinds.sys.mjs";
import { containerChannel, containersForChannel, containerTabRecords, MAX_TREE, isFolderItem, pathKey, planTree, RECORD_KINDS, sameTree, segment,
  segmentLabel, SYNC_KINDS, syncableURL, syncStatusText, tabKey, treeItems } from "../overlay/lima/ui/sync-kinds.sys.mjs";

test("exactly five things can sync, each with a switch, and the record kinds are the runtime's", () => {
  assert.deepEqual(SYNC_KINDS.map(kind => kind.id), ["notebook", "cookbook", "containerTabs", "signIns", "passwords"]);
  assert.equal(SYNC_KINDS.find(kind => kind.id === "containerTabs").title, "Live pages in linked containers");
  // The same list as RecordSync.kinds in native/Sources/LimaRuntime/RecordSync.swift.
  assert.deepEqual(RECORD_KINDS, ["cookbook", "containerTabs", "signIns", "passwords", "macs", "links"]);
  for (const kind of SYNC_KINDS) assert.ok(kind.title && kind.detail, kind.id);
  assert.ok(!SYNC_KINDS.some(kind => /space/i.test(`${kind.title} ${kind.detail}`)), "no kind is about Spaces any more");
  for (const gone of ["SYNC_PREFS", "NEVER_SYNC", "isSyncablePref", "prefRecord", "containerRecords", "cookieRecords", "cookieID", "parseCookieID", "OFF_BY_DEFAULT"]) {
    assert.equal(kinds[gone], undefined, `${gone} is gone with the kinds that used it`);
  }
});

test("only web pages travel as tabs", () => {
  assert.ok(syncableURL("https://mail.example.com/inbox"));
  for (const url of ["file:///Users/ana/plan.txt", "javascript:alert(1)", "about:lima", "https://ana:pw@example.com/", "data:text/html,x", "", null]) {
    assert.equal(syncableURL(url), false, String(url));
  }
  assert.equal(tabKey("https://mail.example.com/", "Work"), "https://mail.example.com/\u0001Work");
});

// MARK: Trees

const folder = (path, collapsed) => ({ folder: true, path, ...(collapsed ? { collapsed } : {}) });
const tab = (url, path = [], extra = {}) => ({ url: `https://${url}/`, title: url, path, ...extra });

test("a tree keeps folders inside folders, which tab is in which, and the order", () => {
  const items = treeItems([
    folder(["Work"]), tab("mail", ["Work"]), folder(["Work", "Clients"], true), tab("acme", ["Work", "Clients"]),
    tab("news"), folder(["Recipes"]), tab("bread", ["Recipes"]),
  ]);
  assert.deepEqual(items.map(item => [isFolderItem(item) ? "folder" : "tab", item.path.join("/"), item.url ?? ""]), [
    ["folder", "Work", ""], ["tab", "Work", "https://mail/"], ["folder", "Work/Clients", ""], ["tab", "Work/Clients", "https://acme/"],
    ["tab", "", "https://news/"], ["folder", "Recipes", ""], ["tab", "Recipes", "https://bread/"]]);
  assert.equal(items[2].collapsed, true);
  assert.ok(!JSON.stringify(items).includes("node"), "nothing but the tree travels");
});

test("two folders with one name, and one page in two folders, both survive", () => {
  const twin = segment("Notes", 1);
  assert.equal(segmentLabel(twin), "Notes");
  const items = treeItems([folder(["Notes"]), tab("a", ["Notes"]), folder([twin]), tab("a", [twin]), tab("a")]);
  assert.equal(new Set(items.map(item => item.key)).size, items.length, "every item has its own key");
  assert.deepEqual(items.filter(item => !isFolderItem(item)).map(item => item.path.map(segmentLabel).join("/")), ["Notes", "Notes", ""]);
});

test("a tree leaves out what can't travel or has no folder to go in", () => {
  const items = treeItems([
    tab("ok"), { url: "file:///etc/hosts", path: [] }, tab("orphan", ["Missing"]), folder(["A", "B"]), folder([""]),
    folder(Array.from({ length: 9 }, (_, i) => `F${i}`)), { folder: true, path: [] },
  ]);
  assert.deepEqual(items.map(item => item.url ?? item.path.join("/")), ["https://ok/"]);
});

test("making a tree match: folders parents first, open or closed, tabs added, moved, removed only when named", () => {
  const local = treeItems([folder(["Work"]), tab("mail", ["Work"]), tab("old"), tab("mine"), folder(["Empty"]), folder(["Empty", "Inner"])]);
  const synced = {
    items: treeItems([folder(["Work"], true), folder(["Work", "Clients"]), tab("acme", ["Work", "Clients"]), tab("mail"), folder(["Recipes"]), tab("bread", ["Recipes"])]),
    removed: [tabKey("https://old/"), "\u0004Empty", "\u0004Empty\u0001Inner", tabKey("https://never-here/")],
  };
  const plan = planTree(local, synced);
  assert.deepEqual(plan.folders.map(item => item.path.join("/")), ["Recipes", "Work/Clients"].sort((a, b) => a.split("/").length - b.split("/").length));
  assert.deepEqual(plan.collapse.map(item => item.path.join("/")), ["Work"]);
  assert.deepEqual(plan.add.map(item => item.url), ["https://acme/", "https://bread/"]);
  assert.deepEqual(plan.move.map(item => [item.url, item.path.join("/")]), [["https://mail/", ""]]);
  assert.deepEqual(plan.remove, [tabKey("https://old/")], "a tab added here meanwhile (mine) stays");
  assert.deepEqual(plan.removeFolders, ["\u0004Empty\u0001Inner", "\u0004Empty"], "deepest first");
  assert.deepEqual([...plan.order.keys()], ["", pathKey(["Work"]), pathKey(["Work", "Clients"]), pathKey(["Recipes"])]);
  assert.deepEqual(plan.order.get(""), ["\u0004Work", tabKey("https://mail/"), "\u0004Recipes"]);
});

test("a tree from an older Mac, with no folders named, lands at the root", () => {
  const plan = planTree([], { items: [{ key: tabKey("https://a/"), url: "https://a/", title: "A" }] });
  assert.deepEqual(plan.add.map(item => item.path ?? []), [[]]);
});

// What the runtime does with two lists (RecordSync.mergeLists), and what a
// Mac does with a tree it took in (LimaSync applyTree), to show two Macs end
// with one tree and stop sending.
function mergeLists(newer, older) {
  const olderByKey = new Map((older.items ?? []).map(item => [item.key, item]));
  const gone = new Set(newer.removed ?? []), keys = new Set(), out = [];
  for (const item of newer.items ?? []) if (!keys.has(item.key)) { keys.add(item.key); out.push(item); }
  for (const item of older.items ?? []) if (!gone.has(item.key) && !keys.has(item.key) && olderByKey.has(item.key)) { keys.add(item.key); out.push(item); }
  const removed = [...new Set([...(newer.removed ?? []), ...(older.removed ?? [])])].filter(key => !keys.has(key));
  return { items: out, removed };
}

/** A Mac's tree after applying `synced` the way applyTree does: the synced
 * items in their order and folders, then this Mac's items the other didn't
 * have or remove, in each folder after them. */
function applied(local, synced) {
  const plan = planTree(local, synced);
  const want = new Set(synced.items.map(item => item.key));
  const gone = new Set([...plan.remove, ...plan.removeFolders]);
  const extra = local.filter(item => !want.has(item.key) && !gone.has(item.key));
  const out = [];
  const place = item => {
    const parent = pathKey(isFolderItem(item) ? item.path.slice(0, -1) : item.path);
    let at = out.length;
    for (let i = out.length - 1; i >= 0; i--) {
      const other = out[i];
      const inside = pathKey(other.path).startsWith(parent) && (parent === "" || pathKey(other.path) === parent || pathKey(other.path).startsWith(`${parent}\u0001`));
      if (parent === "" || inside || pathKey(other.path) === parent) { at = i + 1; break; }
    }
    out.splice(at, 0, item);
  };
  for (const item of synced.items) out.push(item);
  for (const item of extra) place(item);
  return out;
}

class Mac {
  constructor(name, rows) { this.name = name; this.local = treeItems(rows); this.table = null; this.sentAs = null; this.t = 0; this.sends = 0; this.lastSeen = null; }
  /** Publish: only when the tree changed here since it was last sent or taken in; the runtime then sends only if it differs from its table. */
  publish(clock) {
    const seen = JSON.stringify(this.local);
    if (seen === this.lastSeen) return null;
    this.lastSeen = seen;
    if (this.table && JSON.stringify(this.table.v.items) === seen) return null;
    const before = new Set((this.table?.v.items ?? []).map(item => item.key));
    const now = new Set(this.local.map(item => item.key));
    const removed = [...new Set([...(this.table?.v.removed ?? []), ...[...before].filter(key => !now.has(key))])].filter(key => !now.has(key));
    this.table = { t: clock, d: this.name, v: { items: this.local, removed } };
    this.sends++;
    return this.table;
  }
  pull(record) {
    if (!record) return false;
    const mine = this.table;
    const newer = !mine || record.t > mine.t || (record.t === mine.t && record.d > mine.d);
    const merged = !mine ? record : newer ? { ...record, v: mergeLists(record.v, mine.v) } : { ...mine, v: mergeLists(mine.v, record.v) };
    if (mine && JSON.stringify(merged) === JSON.stringify(mine)) return false;
    this.table = merged;
    const unsent = this.lastSeen !== JSON.stringify(this.local);
    this.local = applied(this.local, merged.v);
    if (!unsent) this.lastSeen = JSON.stringify(this.local);
    return true;
  }
}

/** Both Macs answer each push, as the relay makes them, until neither sends. */
function settle(a, b, rounds = 20) {
  let clock = 1, quiet = 0, last = a.publish(clock++);
  let from = a, to = b;
  for (let i = 0; i < rounds && quiet < 2; i++) {
    to.pull(last);
    const answer = to.publish(clock++);
    quiet = answer ? 0 : quiet + 1;
    last = answer ?? from.table;
    [from, to] = [to, from];
  }
  return quiet >= 2;
}

test("two Macs with different trees end with one, in the same order and folders, and stop sending", () => {
  const a = new Mac("A", [folder(["Work"]), tab("mail", ["Work"]), tab("x"), tab("y")]);
  const b = new Mac("B", [tab("z"), folder(["Recipes"], true), tab("bread", ["Recipes"]), tab("y")]);
  assert.ok(settle(a, b), "the two Macs went quiet");
  assert.ok(sameTree(a.local, { items: b.local }), `A ${JSON.stringify(a.local.map(item => item.key))}\nB ${JSON.stringify(b.local.map(item => item.key))}`);
  assert.ok(a.sends + b.sends <= 3, `sends: ${a.sends + b.sends}`);
  for (const key of ["\u0004Work", "\u0004Recipes", tabKey("https://mail/"), tabKey("https://bread/"), tabKey("https://z/")]) {
    assert.ok(a.local.some(item => item.key === key), key);
  }
  assert.equal(a.local.find(item => item.key === tabKey("https://bread/")).path.join("/"), "Recipes", "bread stays in its folder");
  assert.equal(a.local.find(item => item.key === "\u0004Recipes").collapsed, true);
});

test("a change on one Mac reaches the other once, and a removal there stays removed", () => {
  const a = new Mac("A", [folder(["Work"]), tab("mail", ["Work"]), tab("news")]);
  const b = new Mac("B", []);
  assert.ok(settle(a, b));
  // B moves news into Work and closes mail.
  b.local = treeItems([folder(["Work"]), tab("news", ["Work"])]);
  const sendsBefore = a.sends + b.sends;
  let clock = 100;
  a.pull(b.publish(clock++));
  assert.equal(a.publish(clock++), null, "A doesn't send back what it took in");
  assert.ok(sameTree(a.local, { items: b.local }));
  assert.equal(a.sends + b.sends, sendsBefore + 1);
  assert.ok(!a.local.some(item => item.key === tabKey("https://mail/")), "the closed tab doesn't come back");
});

test("linked containers travel as trees, without the container's name, one container per channel", () => {
  assert.equal(containerChannel("Work", undefined), null);
  assert.equal(containerChannel("Work", { mode: "map", channel: "c:work" }), "c:work");
  const records = containerTabRecords([
    { name: "Bank", choice: { mode: "map", channel: "c:\u0002x" }, rows: [folder(["Statements"]), tab("bank", ["Statements"]), { url: "file:///etc/passwd", path: [] }] },
    { name: "Money", choice: { mode: "map", channel: "c:\u0002x" }, rows: [tab("other")] },
    { name: "Home", choice: { mode: "same" }, rows: [tab("home")] },
    { name: "Main", choice: { mode: "main" }, rows: [tab("main")] },
  ]);
  assert.deepEqual(records.map(record => record.i), ["c:\u0002x"]);
  assert.ok(records[0].l);
  assert.deepEqual(records[0].v.items.map(item => item.url ?? item.path.join("/")), ["Statements", "https://bank/"]);
  assert.equal(records[0].v.items[1].container, undefined);
  assert.deepEqual(containersForChannel([{ name: "A", choice: { mode: "map", channel: "c:w" } }, { name: "B", choice: { mode: "map", channel: "c:w" } }], "c:w").map(c => c.name), ["A"]);
});

test("Settings → Sync says where things stand", () => {
  assert.match(syncStatusText({ available: false }), /isn.t available/);
  assert.match(syncStatusText({ paired: true, reachable: false }), /sync server/);
  assert.equal(syncStatusText({ paired: true, otherMacs: 1 }), "Syncing with 1 other Mac.");
  assert.equal(syncStatusText({ paired: true, otherMacs: 1, phones: 1 }), "Syncing with your iPhone and 1 other Mac.");
  assert.equal(syncStatusText({ paired: true, phones: 1 }), "Syncing with your iPhone.");
  assert.match(syncStatusText({ migrating: true }), /iCloud Drive to Lima/);
  assert.match(syncStatusText({ paired: false }), /off/);
  assert.match(syncStatusText({ paired: true, otherMacs: 1 }), /1 other Mac\./);
  assert.match(syncStatusText({ paired: true, otherMacs: 2, lastPull: 1000 }, 1000 + 5 * 60_000), /2 other Macs\. Last checked 5 min ago/);
});

test("a tree from another Mac is held to what this Mac's own can be", () => {
  const huge = { items: Array.from({ length: 5000 }, (_, n) => ({ key: `t${n}`, url: `https://example.org/${n}`, path: [] })) };
  assert.equal(planTree([], huge).add.length, MAX_TREE, "at most MAX_TREE items");
  const deep = Array.from({ length: 12 }, (_, n) => `f${n}`);
  const odd = { items: [
    { key: "\u0004" + deep.join("\u0001"), folder: true, path: deep },
    { key: "\u0004a\u0001b", folder: true, path: ["a\u0001b"] },
    { key: "\u0004wrong", folder: true, path: ["right"] },
    { key: "x", url: "javascript:alert(1)", path: [] },
    { key: "y", url: "file:///etc/passwd", path: [] },
    { key: "z", url: "https://example.org/" + "a".repeat(9000), path: [] },
    { key: "\u0004Ok", folder: true, path: ["Ok"] },
    { key: "fine", url: "https://example.org/", title: "t".repeat(1000), path: ["Ok"] },
  ] };
  const plan = planTree([], odd);
  assert.deepEqual(plan.folders.map(item => item.path), [["Ok"]], "too deep, a separator in a name, or a key that isn't its path: refused");
  assert.deepEqual(plan.add.map(item => item.key), ["fine"], "web pages only, of a sensible length");
  assert.equal(plan.add[0].title.length, 300);
});

test("a folder's own name can't hold the separators", () => {
  assert.equal(segment("Wo\u0001rk\u0004"), "Work");
  assert.equal(segment("Work", 1), "Work\u00052");
});

test("each Mac says what it syncs, its Lima and when it last changed something", async () => {
  const { kindsOn, macSummary } = await import("../overlay/lima/ui/sync-kinds.sys.mjs");
  assert.deepEqual(kindsOn({ cookbook: false }, true), ["notebook", "containerTabs"]);
  assert.deepEqual(kindsOn({ settings: true, cookies: true, learning: true, containers: true, everything: true }, false), ["cookbook", "containerTabs"],
    "a switch for anything else does nothing");
  const now = Date.UTC(2026, 11, 23, 12);
  const studio = { name: "Studio", me: false, kinds: ["notebook", "cookbook"], version: "6.5.10", containers: ["Work"] };
  assert.deepEqual(macSummary(studio, { connected: true }, now), { name: "Studio", state: "Lima open now", detail: "Lima 6.5.10 · Syncs Notebook and Cookbook · 1 container" });
  assert.equal(macSummary(studio, { last: now - 3 * 3600_000 }, now).state, "Last change 3 h ago");
  assert.equal(macSummary({ ...studio, me: true }, {}, now).name, "Studio (this Mac)");
  assert.match(macSummary({ name: "Old", kinds: null, containers: [] }, {}, now).detail, /Update Lima there/);
  // An older Mac that still says it syncs settings or sign-ins: only what syncs now is named.
  assert.equal(macSummary({ name: "Old", kinds: ["settings", "cookies", "learning", "containers", "containerTabs"], containers: [] }, {}, now).detail,
    "Syncs Live pages in linked containers");
  // Lima for iPhone: named as it calls itself, its own version, no containers.
  const phone = { name: "iPhone", me: false, phone: true, kinds: ["cookbook", "notebook"], version: "1.0", containers: [] };
  assert.deepEqual(macSummary(phone, { last: now - 60_000 }, now), { name: "iPhone", state: "Last change 1 min ago", detail: "Lima for iPhone 1.0 · Syncs Notebook and Cookbook" });
});

test("a kind's switch says which of your other Macs it syncs with", async () => {
  const { kindCoverage } = await import("../overlay/lima/ui/sync-kinds.sys.mjs");
  const me = on => ({ name: "Air", me: true, kinds: on ? ["cookbook"] : [] });
  const studio = { name: "Studio", kinds: ["cookbook"] }, work = { name: "Work", kinds: [] }, old = { name: "Old", kinds: null };
  assert.equal(kindCoverage("cookbook", [me(true)]), "");
  assert.equal(kindCoverage("cookbook", [me(true), old]), "");
  assert.equal(kindCoverage("cookbook", [me(true), studio, work, old]), "Syncs with Studio. Off on Work.");
  assert.equal(kindCoverage("cookbook", [me(true), work]), "On here, but off on Work: turn it on there to sync.");
  assert.equal(kindCoverage("cookbook", [me(false), studio]), "Kept on this Mac. On Studio.");
  assert.equal(kindCoverage("cookbook", [me(false), work]), "Kept on this Mac. Off on your other Macs too.");
  assert.equal(kindCoverage("cookbook", [me(true), studio, { name: "Den", kinds: ["cookbook"] }]), "Syncs with Studio and Den.");
});
