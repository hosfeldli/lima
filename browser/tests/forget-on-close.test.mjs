// Forget on close, per site: the saved list and when a site is forgotten.
import assert from "node:assert/strict";
import test from "node:test";
import { forgetSites, lastTabClosed } from "../overlay/lima/ui/site-info.sys.mjs";

test("the saved list is cleaned, deduplicated and sorted", () => {
  assert.deepEqual(forgetSites('["Shop.example.com", "shop.example.com", "b.co.uk", "", "not a site", "javascript:x", 4]'),
    ["b.co.uk", "shop.example.com"]);
  assert.deepEqual(forgetSites(""), []);
  assert.deepEqual(forgetSites("{broken"), []);
  assert.deepEqual(forgetSites('{"a.com": true}'), []);
});

test("a site is forgotten only when no tab is left on it", () => {
  assert.equal(lastTabClosed("shop.com", ["news.com", "mail.com"]), true);
  assert.equal(lastTabClosed("shop.com", ["shop.com", "news.com"]), false);
  assert.equal(lastTabClosed("shop.com", []), true);
  assert.equal(lastTabClosed(null, []), false);
});
