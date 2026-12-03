/* Site settings from ⌘K: reading a site and a permission.
 *
 *   node --test browser/tests/site-permissions.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";

import { matchSite, parseSiteQuery } from "../overlay/lima/ui/site-permissions.sys.mjs";

test("a site plus a permission, in any order", () => {
  assert.deepEqual(parseSiteQuery("meet camera"), { permission: "camera", site: "meet", intent: null });
  assert.deepEqual(parseSiteQuery("camera for meet.google.com"), { permission: "camera", site: "meet.google.com", intent: null });
  assert.deepEqual(parseSiteQuery("notifications github"), { permission: "desktop-notification", site: "github", intent: null });
  assert.deepEqual(parseSiteQuery("block mic on zoom.us"), { permission: "microphone", site: "zoom.us", intent: "block" });
  assert.deepEqual(parseSiteQuery("allow screen sharing for https://meet.google.com/abc"), { permission: "screen", site: "meet.google.com", intent: "allow" });
  assert.deepEqual(parseSiteQuery("site settings"), { siteSettings: true, site: "", intent: null });
  assert.deepEqual(parseSiteQuery("site permissions github"), { siteSettings: true, site: "github", intent: null });
  for (const text of ["camera", "new tab", "screen", "clear all tabs", "meet camera ideas list", "ca"]) assert.equal(parseSiteQuery(text), null, text);
});

test("the site is the host you mean", () => {
  const hosts = ["meet.google.com", "www.github.com", "mail.google.com", "zoom.us"];
  assert.equal(matchSite("meet", hosts), "meet.google.com");
  assert.equal(matchSite("github", hosts), "www.github.com");
  assert.equal(matchSite("github.com", hosts), "www.github.com");
  assert.equal(matchSite("google", hosts), "meet.google.com");
  assert.equal(matchSite("zoom.us", hosts), "zoom.us");
  assert.equal(matchSite("slack", hosts), null);
});
