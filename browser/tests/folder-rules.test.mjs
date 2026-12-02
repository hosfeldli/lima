import test from "node:test";
import assert from "node:assert/strict";
import { matchesFolderRule, normalizeFolderRule } from "../overlay/lima/ui/folder-rules.sys.mjs";

test("folder rules combine host boundaries, URL wildcards and title text", () => {
  const rule = normalizeFolderRule({ domain: " Example.com. ", address: "https://*/docs/*#usage", title: " API  " });
  assert.equal(matchesFolderRule({ url: "https://docs.example.com/docs/Index#usage", title: "API reference" }, rule), true);
  assert.equal(matchesFolderRule({ url: "https://notexample.com/docs/Index#usage", title: "API reference" }, rule), false);
  assert.equal(matchesFolderRule({ url: "https://example.com.invalid/docs/Index#usage", title: "API reference" }, rule), false);
  assert.equal(matchesFolderRule({ url: "https://example.com/docs/Index#other", title: "API reference" }, rule), false);
  assert.equal(matchesFolderRule({ url: "https://example.com/docs/Index#usage", title: "Release notes" }, rule), false);
});

test("folder rules require meaningful filters and only match web pages", () => {
  assert.throws(() => normalizeFolderRule({}));
  assert.throws(() => normalizeFolderRule({ address: "***" }));
  assert.throws(() => normalizeFolderRule({ domain: "https://example.com/path" }));
  const rule = normalizeFolderRule({ title: "Reference" });
  assert.equal(matchesFolderRule({ title: "Reference", url: "about:lima?view=notes" }, rule), false);
  const literal = normalizeFolderRule({ address: "https://example.com/a?x=1" });
  assert.equal(matchesFolderRule({ url: "https://example.com/a?x=1" }, literal), true);
  assert.equal(matchesFolderRule({ url: "https://example.com/a?x=11" }, literal), false);
});
