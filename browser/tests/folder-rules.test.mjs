import test from "node:test";
import assert from "node:assert/strict";
import { matchesFolderRule, normalizeFolderRule, pickRule, ruleSpecificity } from "../overlay/lima/ui/folder-rules.sys.mjs";

test("a rule can leave out sites and words", () => {
  const rule = normalizeFolderRule({ domain: "example.com", except: " News.Example.com , Draft ,," });
  assert.equal(rule.except, "news.example.com, draft");
  assert.equal(matchesFolderRule({ url: "https://docs.example.com/a", title: "Guide" }, rule), true);
  assert.equal(matchesFolderRule({ url: "https://news.example.com/a", title: "Story" }, rule), false);
  assert.equal(matchesFolderRule({ url: "https://www.news.example.com/a", title: "Story" }, rule), false);
  assert.equal(matchesFolderRule({ url: "https://docs.example.com/draft-2", title: "Guide" }, rule), false);
  assert.equal(matchesFolderRule({ url: "https://docs.example.com/b", title: "My DRAFT plan" }, rule), false);
  assert.deepEqual(normalizeFolderRule({ title: "x" }), { domain: "", address: "", title: "x" });
  assert.throws(() => normalizeFolderRule({ domain: "a.com", except: Array.from({ length: 21 }, (_, i) => `w${i}`).join(",") }));
});

test("when rules overlap, the narrowest one files the tab and equal ones file nothing", () => {
  const site = { folder: "Example", rule: normalizeFolderRule({ domain: "example.com" }) };
  const docs = { folder: "Docs", rule: normalizeFolderRule({ domain: "docs.example.com" }) };
  const path = { folder: "API", rule: normalizeFolderRule({ address: "https://docs.example.com/api/*" }) };
  const title = { folder: "Reading", rule: normalizeFolderRule({ title: "guide" }) };
  assert.equal(pickRule([site, docs]).chosen.folder, "Docs");
  assert.equal(pickRule([docs, path, site]).chosen.folder, "API");
  assert.equal(pickRule([site, title]).chosen.folder, "Reading");
  assert.equal(pickRule([site]).chosen.folder, "Example");
  assert.equal(pickRule([]).chosen, null);
  const twin = { folder: "Also Example", rule: normalizeFolderRule({ domain: "example.com" }) };
  const tie = pickRule([site, twin]);
  assert.equal(tie.chosen, null);
  assert.deepEqual(tie.conflict.map(match => match.folder).sort(), ["Also Example", "Example"]);
  assert.ok(ruleSpecificity(path.rule) > ruleSpecificity(title.rule) && ruleSpecificity(title.rule) > ruleSpecificity(docs.rule)
    && ruleSpecificity(docs.rule) > ruleSpecificity(site.rule));
});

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
