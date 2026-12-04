import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_LISTS, LIST_CHOICES, blockedFromTitle, chosenLists, extensionRequestAllowed, filterAssets, isAllowed, managedPolicy,
  parseAllowList, siteHost, withSite,
} from "../overlay/lima/ui/adblock.sys.mjs";

test("a site is a host name from whatever was typed or pasted", () => {
  assert.equal(siteHost(" https://www.Example.com/a?b "), "www.example.com");
  assert.equal(siteHost("example.com:8080/path"), "example.com");
  assert.equal(siteHost("*.news.example.org"), "news.example.org");
  for (const bad of ["", "not a site", "-bad.com", "a..b", "javascript:alert(1)", null]) assert.equal(siteHost(bad), null, String(bad));
});

test("the allow list is unique, sorted and covers subdomains", () => {
  const allow = parseAllowList("b.com\nhttps://a.com/x, b.com junk!");
  assert.deepEqual(allow, ["a.com", "b.com"]);
  assert.ok(isAllowed(allow, "shop.a.com"));
  assert.ok(!isAllowed(allow, "a.com.evil.net"));
});

test("the site switch adds a site, and turning blocking back on removes it and its parent", () => {
  assert.deepEqual(withSite([], "www.news.com", true), ["www.news.com"]);
  assert.deepEqual(withSite(["news.com", "z.com"], "www.news.com", false), ["z.com"]);
  assert.deepEqual(withSite(["z.com"], "nonsense here", true), ["z.com"]);
});

test("every list is on by default, and choices keep a known order", () => {
  assert.deepEqual(DEFAULT_LISTS, LIST_CHOICES.map(list => list.id));
  assert.deepEqual(chosenLists(["servers", "ads", "unknown"]), ["ads", "servers"]);
  assert.deepEqual(chosenLists("trackers,ads"), ["ads", "trackers"]);
});

test("EasyList and EasyPrivacy are the defaults, with uBO's unbreak fixes always on", () => {
  const assets = filterAssets(DEFAULT_LISTS);
  for (const asset of ["easylist", "easyprivacy", "ublock-filters", "ublock-unbreak", "user-filters"]) assert.ok(assets.includes(asset), asset);
  assert.ok(filterAssets(["ads"]).includes("ublock-unbreak"));
  assert.ok(!filterAssets(["ads"]).includes("easyprivacy"));
});

test("uBO's admin settings: no updates of its own, no dashboard, Lima's lists and allow list", () => {
  const policy = managedPolicy({ lists: ["ads"], allow: ["shop.com"] });
  assert.deepEqual(policy.userSettings.find(([name]) => name === "autoUpdate"), ["autoUpdate", "false"]);
  assert.deepEqual(policy.userSettings.find(([name]) => name === "contextMenuEnabled"), ["contextMenuEnabled", "false"]);
  // Pre-connecting (hover and Lima Search) stays on.
  assert.deepEqual(policy.userSettings.find(([name]) => name === "prefetchingDisabled"), ["prefetchingDisabled", "false"]);
  assert.equal(policy.disableDashboard, true);
  assert.deepEqual(policy.toAdd.trustedSiteDirectives, ["shop.com"]);
  assert.equal(JSON.parse(policy.adminSettings).netWhitelist, "chrome-extension-scheme\nmoz-extension-scheme");
  // A change of lists changes uBO's user filters, so it rebuilds its engine.
  assert.notDeepEqual(policy.toOverwrite.filters, managedPolicy({ lists: ["ads", "trackers"] }).toOverwrite.filters);
});

test("the count comes from uBO's button title", () => {
  assert.deepEqual(blockedFromTitle("uBlock Origin (14)"), { off: false, count: 14, text: "14" });
  assert.deepEqual(blockedFromTitle("uBlock Origin (1k)"), { off: false, count: 1000, text: "1k" });
  assert.deepEqual(blockedFromTitle("uBlock Origin (off)"), { off: true, count: 0, text: "0" });
  assert.equal(blockedFromTitle("uBlock Origin"), null);
});

test("uBO may read its own files but never reach the network", () => {
  assert.ok(extensionRequestAllowed("moz-extension://abc/assets/thirdparties/easylist/easylist.txt"));
  assert.ok(extensionRequestAllowed("data:text/plain,x"));
  for (const url of ["https://ublockorigin.github.io/uAssets/filters.txt", "http://x.com/list", "wss://x.com"]) assert.ok(!extensionRequestAllowed(url), url);
});
