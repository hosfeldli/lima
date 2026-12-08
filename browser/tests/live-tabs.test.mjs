// Live tabs: the options for the items Zen's live folders keep up to date.
import assert from "node:assert/strict";
import test from "node:test";
import { INTERVAL_CHOICES, LIVE_PREFS, MAX_ITEM_CHOICES, UNLOAD_CHOICES, arrivedIds, intervalMs, limitItems, paused, shouldUnload } from "../overlay/lima/ui/live-tabs.sys.mjs";
import { SETTINGS } from "../overlay/lima/ui/settings-index.sys.mjs";

const items = ["a", "b", "c", "d"].map(id => ({ id, url: `https://feed.example/${id}`, title: id }));

test("live folders check between every 5 minutes and once a day", () => {
  assert.equal(intervalMs(30), 30 * 60_000);
  assert.equal(intervalMs(1), 5 * 60_000);
  assert.equal(intervalMs(99999), 1440 * 60_000);
  assert.equal(intervalMs("nonsense"), 30 * 60_000);
});

test("a live folder shows at most the items you chose, in the feed's order", () => {
  assert.deepEqual(limitItems(items, 2).map(item => item.id), ["a", "b"]);
  assert.equal(limitItems(items, 0), items);
  // A failed check (Zen passes an error id) is left alone.
  assert.equal(limitItems("zen-live-folder-failed-fetch", 2), "zen-live-folder-failed-fetch");
});

test("only items that weren't there before and weren't dismissed are new", () => {
  const shown = ["f:a", "f:b"];
  assert.deepEqual(arrivedIds(items, { shown, dismissed: ["f:d"], folderId: "f" }), ["f:c"]);
  // A live folder's first fill isn't news.
  assert.deepEqual(arrivedIds(items, { shown: [], folderId: "f" }), []);
  assert.deepEqual(arrivedIds("zen-live-folder-failed-fetch", { shown, folderId: "f" }), []);
});

test("an item you've left unloads only after the time you chose, and never in use", () => {
  const now = 10 * 60_000;
  const left = { selected: false, loaded: true, leftAt: 1, now, afterMinutes: 5 };
  assert.equal(shouldUnload(left), true);
  assert.equal(shouldUnload({ ...left, afterMinutes: 0 }), false);
  assert.equal(shouldUnload({ ...left, now: 4 * 60_000 }), false);
  for (const busy of [{ selected: true }, { loaded: false }, { playing: true }, { inCall: true }, { leftAt: 0 }]) {
    assert.equal(shouldUnload({ ...left, ...busy }), false, JSON.stringify(busy));
  }
});

test("checking pauses only while Lima saves energy and the option is on", () => {
  assert.equal(paused({ pauseOnBattery: true, saving: true }), true);
  assert.equal(paused({ pauseOnBattery: false, saving: true }), false);
  assert.equal(paused({ pauseOnBattery: true, saving: false }), false);
});

test("every live tab option is a setting Search can find, with matching defaults and choices", () => {
  const byPref = new Map(SETTINGS.map(setting => [setting.pref, setting]));
  for (const [pref, fallback] of Object.values(LIVE_PREFS)) {
    const setting = byPref.get(pref);
    assert.ok(setting, pref);
    assert.equal(setting.default, fallback, pref);
    assert.equal(setting.section, "organization", pref);
  }
  const choices = pref => byPref.get(pref).choices.map(([value]) => value);
  assert.deepEqual(choices(LIVE_PREFS.interval[0]), INTERVAL_CHOICES.map(([value]) => value));
  assert.deepEqual(choices(LIVE_PREFS.maxItems[0]), MAX_ITEM_CHOICES.map(([value]) => value));
  assert.deepEqual(choices(LIVE_PREFS.unloadAfter[0]), UNLOAD_CHOICES.map(([value]) => value));
});
