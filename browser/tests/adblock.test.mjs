import assert from "node:assert/strict";
import test from "node:test";
import { blockedFromTitle, handoverPolicy, parseAllowList, siteHost } from "../overlay/lima/ui/adblock.sys.mjs";

test("a site is a host name from whatever was typed or pasted", () => {
  assert.equal(siteHost(" https://www.Example.com/a?b "), "www.example.com");
  assert.equal(siteHost("example.com:8080/path"), "example.com");
  assert.equal(siteHost("*.news.example.org"), "news.example.org");
  for (const bad of ["", "not a site", "-bad.com", "a..b", "javascript:alert(1)", null]) assert.equal(siteHost(bad), null, String(bad));
});

test("Lima's old allow list reads unique and sorted", () => {
  assert.deepEqual(parseAllowList("b.com\nhttps://a.com/x, b.com junk!"), ["a.com", "b.com"]);
});

test("the hand-over gives uBlock Origin its own updates, dashboard and menu back, and keeps the allowed sites", () => {
  const policy = handoverPolicy({ allow: ["news.example.com"] });
  const settings = Object.fromEntries(policy.userSettings);
  assert.equal(settings.autoUpdate, "true");
  assert.equal(settings.contextMenuEnabled, "true");
  assert.equal(policy.disableDashboard, false);
  // Nothing about lists: uBO's own choice stands from now on.
  assert.equal(policy.toOverwrite.filterLists, undefined);
  assert.ok(policy.toOverwrite.trustedSiteDirectives.includes("news.example.com"));
  assert.ok(policy.toOverwrite.trustedSiteDirectives.includes("moz-extension-scheme"), "uBO's own pages stay trusted");
});

test("uBlock Origin's count comes from its button title", () => {
  assert.deepEqual(blockedFromTitle("uBlock Origin (14)"), { off: false, count: 14, text: "14" });
  assert.deepEqual(blockedFromTitle("uBlock Origin (1.2k)"), { off: false, count: 1200, text: "1.2k" });
  assert.deepEqual(blockedFromTitle("uBlock Origin (off)"), { off: true, count: 0, text: "0" });
  assert.equal(blockedFromTitle("uBlock Origin"), null);
});
