import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { createPagePrefs } from "../overlay/lima/ui/page-prefs.sys.mjs";

/** Timers that fire only when told to. */
function clock() {
  let next = 1;
  const waiting = new Map();
  return {
    setTimer: run => { waiting.set(next, run); return next++; },
    clearTimer: id => waiting.delete(id),
    fire() { const runs = [...waiting.values()]; waiting.clear(); for (const run of runs) run(); },
  };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test("typing is saved once, with the latest text", async () => {
  const time = clock();
  const prefs = createPagePrefs(time);
  const saved = [];
  await prefs.load({ load: async () => ({}), save: async (...args) => saved.push(args) });
  for (const text of ["h", "he", "hey"]) prefs.set("draft", text);
  assert.deepEqual(saved, []);
  time.fire();
  await settle();
  assert.deepEqual(saved, [["draft", "hey"]]);
});

test("what you typed while loading wins and is saved", async () => {
  const time = clock();
  const prefs = createPagePrefs(time);
  const saved = [];
  let finish;
  const loading = prefs.load({ load: () => new Promise(resolve => { finish = resolve; }), save: async (...args) => saved.push(args) });
  await settle();
  prefs.set("draft", "new");
  finish({ draft: "old", view: "grid" });
  await loading;
  await prefs.flush();
  assert.equal(prefs.get("draft"), "new");
  assert.equal(prefs.get("view"), "grid");
  assert.deepEqual(saved.at(-1), ["draft", "new"]);
});

test("the page opens when loading is slow or fails", async () => {
  const time = clock();
  const slow = createPagePrefs(time);
  let finish;
  const loading = slow.load({ load: () => new Promise(resolve => { finish = resolve; }), save: async () => {} });
  await settle();
  time.fire();
  await loading;
  assert.equal(slow.get("view", "list"), "list");
  finish({ view: "grid" });
  await settle();
  assert.equal(slow.get("view", "list"), "grid");

  const failing = createPagePrefs(clock());
  await failing.load({ load: async () => { throw new Error("offline"); }, save: async () => {} });
  failing.set("view", "grid");
  assert.equal(failing.get("view"), "grid");
});

test("a failed save is tried again, and an older save never lands last", async () => {
  const prefs = createPagePrefs(clock());
  const saved = [];
  let fail = true;
  let release;
  await prefs.load({ load: async () => ({}), save: async (key, value) => {
    if (fail) { fail = false; throw new Error("busy"); }
    if (value === "two") await new Promise(resolve => { release = resolve; });
    saved.push(value);
  } });
  prefs.set("draft", "one");
  await prefs.flush();
  assert.deepEqual(saved, []);
  prefs.set("draft", "two");
  const first = prefs.flush();
  await settle();
  prefs.set("draft", "three");
  const second = prefs.flush();
  release();
  await Promise.all([first, second]);
  assert.deepEqual(saved, ["two", "three"]);
});

test("another page's change never replaces unsaved text", async () => {
  const prefs = createPagePrefs(clock());
  await prefs.load({ load: async () => ({ draft: "old" }), save: async () => {} });
  prefs.update("draft", "elsewhere");
  assert.equal(prefs.get("draft"), "elsewhere");
  prefs.set("draft", "mine");
  prefs.update("draft", "elsewhere again");
  assert.equal(prefs.get("draft"), "mine");
  await prefs.flush();
  prefs.update("draft", null);
  assert.equal(prefs.get("draft", ""), "");
});

test("no page uses storage that about: pages don't have", () => {
  const ui = new URL("../overlay/lima/ui/", import.meta.url);
  const using = readdirSync(ui).filter(name => /\.m?js$/.test(name) && !["bundle.js", "page-prefs.sys.mjs"].includes(name))
    .filter(name => /\b(localStorage|sessionStorage)\b/.test(readFileSync(new URL(name, ui), "utf8")));
  assert.deepEqual(using, []);
});
