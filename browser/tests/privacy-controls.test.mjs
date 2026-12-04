/* Settings → Privacy & Security: the permission overview, site defaults
 * and blocked sites.
 *
 *   node --test browser/tests/privacy-controls.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";

import {
  OVERVIEW_TYPES, SITE_DEFAULTS, blockingRule, capabilityChoices, capabilityLabel, endOfDay, excepted, filterSites, groupPermissions, parseBlockList,
} from "../overlay/lima/ui/site-permissions.sys.mjs";

test("every site's permissions, one row per site, private ones left out", () => {
  const sites = groupPermissions([
    { origin: "https://meet.google.com", type: "camera", capability: 1 },
    { origin: "https://meet.google.com", type: "microphone", capability: 1 },
    { origin: "https://www.github.com", type: "desktop-notification", capability: 2 },
    { origin: "https://meet.google.com", type: "desktop-notification", capability: 3 },
    { origin: "https://secret.example", type: "camera", capability: 1, private: true },
    { origin: "moz-extension://abc", type: "camera", capability: 1 },
    { origin: "https://example.com", type: "uitour", capability: 1 },
    { origin: "https://news.example", type: "cookie", capability: 8 },
    { origin: "https://news.example", type: "autoplay-media", capability: 5 },
  ]);
  assert.deepEqual(sites.map(site => site.host), ["www.github.com", "meet.google.com", "news.example"]);
  const meet = sites.find(site => site.host === "meet.google.com");
  assert.deepEqual(meet.permissions.map(item => `${item.label}: ${item.state}`), ["Camera: Allow", "Microphone: Allow", "Notifications: Ask"]);
  const news = sites.find(site => site.host === "news.example");
  assert.deepEqual(news.permissions.map(item => item.state), ["Block Audio and Video", "Allow for This Session"]);
  assert.equal(filterSites(sites, "notifications").length, 2);
  assert.deepEqual(filterSites(sites, "mic").map(site => site.host), ["meet.google.com"]);
  assert.deepEqual(filterSites(sites, "github block").map(site => site.host), ["www.github.com"]);
});

test("choices fit each permission", () => {
  assert.deepEqual(capabilityChoices("camera").map(([, label]) => label), ["Allow", "Ask", "Block"]);
  assert.deepEqual(capabilityChoices("screen").map(([, label]) => label), ["Ask", "Block"]);
  assert.deepEqual(capabilityChoices("trackingprotection"), []);
  assert.equal(capabilityLabel("trackingprotection", 1), "Off for This Site");
  assert.ok(OVERVIEW_TYPES["desktop-notification"]);
  assert.equal(OVERVIEW_TYPES.mcp, undefined, "connected apps' access isn't a site permission");
  for (const item of SITE_DEFAULTS) assert.ok(item.choices.some(([value]) => value === item.fallback), item.key);
});

test("block lists read hosts, and parents block their subdomains", () => {
  assert.deepEqual(parseBlockList("https://www.X.com/feed, news.example.org\n*.reddit.com  not a site  example.com:8080"),
    ["x.com", "news.example.org", "reddit.com", "example.com"]);
  const rules = parseBlockList("x.com reddit.com");
  assert.equal(blockingRule("old.reddit.com", rules), "reddit.com");
  assert.equal(blockingRule("www.x.com", rules), "x.com");
  assert.equal(blockingRule("notx.com", rules), null);
  const now = 1_000_000;
  assert.equal(excepted(new Map([["x.com", now + 1]]), "x.com", now), true);
  assert.equal(excepted(new Map([["x.com", now - 1]]), "x.com", now), false);
  assert.equal(excepted(new Map(), "x.com", now), false);
  const late = new Date(2026, 11, 3, 23, 30);
  assert.equal(new Date(endOfDay(+late)).getDate(), 4);
});
