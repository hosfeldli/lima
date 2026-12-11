// Speed and network (round 8, G1–G9 and E15): the pure decisions behind
// background work, parallel downloads, the back-forward cache, network
// recovery, pre-warming, the tab in front, instant restore, preloading and
// crashed tabs. The packaged checks exercise them in Lima.
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register("./resource-loader.mjs", import.meta.url);
globalThis.ChromeUtils ??= { defineESModuleGetters() {}, importESModule: () => ({}), generateQI: () => () => {} };
globalThis.ChromeUtils.generateQI ??= () => () => {};
globalThis.Services ??= { prefs: { getBoolPref: (_n, f) => f, getIntPref: (_n, f) => f, getStringPref: (_n, f) => f } };
globalThis.JSWindowActorChild ??= class {};
globalThis.JSWindowActorParent ??= class {};

const { mayRun, LOW_BATTERY_PERCENT } = await import("../overlay/lima/LimaBackground.sys.mjs");
const { planSegments, rangeValidator, parseContentRange, eligible, retryDelay } = await import("../overlay/lima/LimaParallelDownloads.sys.mjs");
const { summarize, siteOf } = await import("../overlay/lima/LimaBFCache.sys.mjs");
const { pageReasons } = await import("../overlay/lima/actors/LimaBFCacheChild.sys.mjs");
const { netErrorCode, worthRecovering, retryOrder } = await import("../overlay/lima/LimaNetworkRecovery.sys.mjs");
const { chooseNext } = await import("../overlay/lima/LimaPrewarm.sys.mjs");
const { priorityFor } = await import("../overlay/lima/LimaForegroundFirst.sys.mjs");
const { mayKeep } = await import("../overlay/lima/LimaInstantRestore.sys.mjs");
const { mayPrerender } = await import("../overlay/lima/LimaPrerender.sys.mjs");
const { crashSite, shouldReload, AGAIN_WITHIN_MS } = await import("../overlay/lima/LimaTabCrash.sys.mjs");

test("background work waits for an idle Mac on power with a charged battery", () => {
  const idle = { idleSeconds: 120, idleNeeded: 60 };
  assert.deepEqual(mayRun({ ...idle, power: {} }), { ok: true, reason: "" });
  assert.equal(mayRun({ idleSeconds: 5, idleNeeded: 60, power: {} }).reason, "in use");
  assert.equal(mayRun({ ...idle, power: { onBattery: true, batteryPercent: 90 } }).reason, "on battery");
  assert.equal(mayRun({ ...idle, power: { lowPower: true } }).reason, "Low Power Mode");
  // A light job may run on a charged battery, never on a low one.
  assert.equal(mayRun({ ...idle, needsPower: false, power: { onBattery: true, batteryPercent: 80 } }).ok, true);
  assert.equal(mayRun({ ...idle, needsPower: false, power: { onBattery: true, batteryPercent: LOW_BATTERY_PERCENT - 1 } }).reason, "low battery");
  // Charging (on power) with a low battery is fine.
  assert.equal(mayRun({ ...idle, power: { onBattery: false, batteryPercent: 10 } }).ok, true);
});

test("a download is split into ordered ranges that cover every byte", () => {
  const total = 24 * 1024 * 1024 + 7;
  const segments = planSegments(total, 4);
  assert.equal(segments.length, 4);
  assert.equal(segments[0].start, 0);
  assert.equal(segments.at(-1).end, total - 1);
  for (let i = 1; i < segments.length; i++) assert.equal(segments[i].start, segments[i - 1].end + 1);
  assert.equal(planSegments(1500 * 1024, 4).length, 1); // too small to split usefully
  assert.deepEqual(planSegments(0), []);
});

test("ranges are only trusted with a strong validator and a matching Content-Range", () => {
  assert.equal(rangeValidator('"abc"', ""), '"abc"');
  assert.equal(rangeValidator('W/"abc"', ""), null);
  assert.equal(rangeValidator('W/"abc"', "Wed, 21 Oct 2015 07:28:00 GMT"), "Wed, 21 Oct 2015 07:28:00 GMT");
  assert.equal(rangeValidator("", "not a date"), null);
  assert.deepEqual(parseContentRange("bytes 100-199/1000"), { start: 100, end: 199, total: 1000 });
  assert.deepEqual(parseContentRange("bytes 0-9/*"), { start: 0, end: 9, total: null });
  assert.equal(parseContentRange("items 0-9/10"), null);
});

test("only large, ranged, unencoded GET downloads outside private windows go parallel", () => {
  const good = { url: "https://example.com/f.zip", acceptRanges: "bytes", validator: '"v1"', total: 50e6 };
  assert.equal(eligible(good).ok, true);
  assert.equal(eligible({ ...good, isPrivate: true }).reason, "private window");
  assert.equal(eligible({ ...good, method: "POST" }).reason, "not a GET");
  assert.equal(eligible({ ...good, acceptRanges: "none" }).reason, "no ranges");
  assert.equal(eligible({ ...good, contentEncoding: "gzip" }).reason, "encoded");
  assert.equal(eligible({ ...good, validator: null }).reason, "no validator");
  assert.equal(eligible({ ...good, total: 1e6 }).reason, "small");
  assert.equal(eligible({ ...good, status: 206 }).reason, "status 206");
  assert.equal(eligible({ ...good, enabled: false }).reason, "off");
  assert.deepEqual([1, 2, 3, 6, 10].map(retryDelay), [1000, 2000, 4000, 30000, 30000]);
});

test("back-forward cache misses are summarized by site with readable reasons", () => {
  assert.deepEqual(pageReasons({ unloadListener: true, noStore: true }), ["unload-handler", "no-store"]);
  assert.deepEqual(pageReasons({}), []);
  assert.equal(siteOf("https://www.example.com/a?b=c"), "example.com");
  const lines = summarize({ "a.com": { hits: 1, misses: 3, reasons: { "unload-handler": 3 } }, "b.com": { hits: 4, misses: 0, reasons: {} },
    "c.com": { hits: 0, misses: 1, reasons: { unknown: 1 } } });
  assert.deepEqual(lines, ["a.com: 3 of 4 missed (an unload handler)", "c.com: 1 of 1 missed (a reason the page doesn't show)"]);
  assert.ok(lines.every(line => !line.includes("?") && !line.includes("/")));
});

test("network recovery retries only network error tabs, the one in front first, never a form", () => {
  assert.equal(netErrorCode("about:neterror?e=connectionFailure&u=http%3A//x/"), "connectionFailure");
  assert.equal(netErrorCode("about:certerror?e=nssBadCert"), null);
  assert.equal(netErrorCode("https://example.com/"), null);
  assert.equal(worthRecovering("wake_notification"), true);
  assert.equal(worthRecovering("network:link-status-changed", "down"), false);
  assert.equal(worthRecovering("network:link-status-changed", "changed"), true);
  assert.equal(worthRecovering("network:offline-status-changed", "online"), true);
  const order = retryOrder([
    { tab: "a", code: "dnsNotFound", selected: false }, { tab: "b", code: "netTimeout", selected: true },
    { tab: "c", code: "connectionFailure", post: true }, { tab: "d", code: "blockedByPolicy" }]);
  assert.deepEqual(order, ["b", "a"]);
});

test("the tab to pre-warm is a recent unloaded web tab, learned revisits breaking ties", () => {
  const now = Date.now();
  const tabs = [
    { tab: 1, url: "https://a.com", lastAccessed: now - 1000, unloaded: true },
    { tab: 2, url: "https://b.com", lastAccessed: now - 2000, unloaded: true, score: 0.9 },
    { tab: 3, url: "https://c.com", lastAccessed: now, unloaded: false },
    { tab: 4, url: "about:blank", lastAccessed: now, unloaded: true },
    { tab: 5, url: "https://e.com", lastAccessed: now, unloaded: true, selected: true },
  ];
  assert.equal(chooseNext(tabs).tab, 2);
  assert.equal(chooseNext(tabs.map(entry => ({ ...entry, score: 0 }))).tab, 1);
  assert.equal(chooseNext([]), null);
});

test("requests for the tab in front go up; other tabs' go down, and wait while it loads", () => {
  const front = new Set([7]);
  assert.equal(priorityFor({ browserId: 7, front, frontLoading: false }), "raise");
  assert.equal(priorityFor({ browserId: 9, front, frontLoading: true }), "pause");
  assert.equal(priorityFor({ browserId: 9, front, frontLoading: true, kept: new Set([9]) }), ""); // music or a call
  assert.equal(priorityFor({ browserId: 9, front, frontLoading: false }), "lower");
  assert.equal(priorityFor({ browserId: 0, front, frontLoading: true }), "");
  assert.equal(priorityFor({ browserId: 9, front, frontLoading: true, download: true }), "");
});

test("instant restore keeps no copy of private, sensitive or excluded pages", () => {
  const base = { enabled: true, isPrivate: false, url: "https://news.example.com/story" };
  assert.equal(mayKeep(base), true);
  assert.equal(mayKeep({ ...base, enabled: false }), false);
  assert.equal(mayKeep({ ...base, isPrivate: true }), false);
  // Remember what you read's container rules: the vault, throwaway and excluded containers.
  assert.equal(mayKeep({ ...base, container: 4, vault: 4 }), false);
  assert.equal(mayKeep({ ...base, container: 3, throwaway: [3] }), false);
  assert.equal(mayKeep({ ...base, container: 5, excludedContainers: [5] }), false);
  assert.equal(mayKeep({ ...base, container: 2, excludedContainers: [5], throwaway: [3] }), true);
  // Its sites: excluded sites, and sign-in, banking and health pages.
  assert.equal(mayKeep({ ...base, excludedSites: ["example.com"] }), false);
  assert.equal(mayKeep({ ...base, url: "https://accounts.example.com/signin" }), false);
  assert.equal(mayKeep({ ...base, url: "https://www.chase.com/" }), false);
  // And Browsing Rewind's excluded sites.
  assert.equal(mayKeep({ ...base, rewindExcluded: ["example.com"] }), false);
  assert.equal(mayKeep({ ...base, url: "file:///Users/x" }), false);
});

test("preloading is same-site, plain links only, never on battery", () => {
  const site = url => new URL(url).hostname.split(".").slice(-2).join(".");
  const base = { from: "https://news.example.com/", site };
  assert.equal(mayPrerender({ ...base, target: "https://news.example.com/story/42" }), true);
  assert.equal(mayPrerender({ ...base, target: "https://other.org/story" }), false);
  assert.equal(mayPrerender({ ...base, target: "https://news.example.com/story/42", onBattery: true }), false);
  assert.equal(mayPrerender({ ...base, target: "https://news.example.com/story/42", isPrivate: true }), false);
  assert.equal(mayPrerender({ ...base, target: "https://news.example.com/story/42", userContextId: 2 }), false);
  for (const path of ["/logout", "/account/sign-out", "/cart/add", "/checkout", "/item/7/delete", "/unsubscribe?list=1",
    "/vote?up=1", "/p?token=abc", "/next#access_token=x", "/settings/reset"]) {
    assert.equal(mayPrerender({ ...base, target: `https://news.example.com${path}` }), false, path);
  }
  assert.equal(mayPrerender({ ...base, target: "https://news.example.com/#top" }), false); // the same page
  assert.equal(mayPrerender({ ...base, target: "https://news.example.com/2026/12/payload-and-orders-of-magnitude" }), true); // words, not parts of words
});

test("a crashed tab reloads once a minute at most, and only its site is recorded", () => {
  assert.equal(crashSite("https://www.example.com/private/path?q=secret"), "example.com");
  assert.equal(crashSite("not a url"), "");
  const now = Date.now();
  assert.equal(shouldReload({ site: "a.com", tabKey: 1, now, recent: [] }), true);
  assert.equal(shouldReload({ site: "a.com", tabKey: 2, now, recent: [{ at: now - 1000, site: "a.com", tabKey: 1 }] }), false);
  assert.equal(shouldReload({ site: "b.com", tabKey: 1, now, recent: [{ at: now - 1000, site: "a.com", tabKey: 1 }] }), false);
  assert.equal(shouldReload({ site: "a.com", tabKey: 1, now, recent: [{ at: now - AGAIN_WITHIN_MS - 1, site: "a.com", tabKey: 1 }] }), true);
});
