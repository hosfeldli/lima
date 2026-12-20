// Last-seen tab pictures: which pages may keep one, and the capped cache.
import assert from "node:assert/strict";
import test from "node:test";
import { PictureCache, PREVIEW_BUDGET, PREVIEW_MAX, pictureBytes, previewAllowed } from "../overlay/lima/ui/tab-preview.sys.mjs";

test("only ordinary web pages keep a picture", () => {
  assert.equal(previewAllowed({ url: "https://example.com/article" }), true);
  assert.equal(previewAllowed({ url: "about:lima?note=1" }), false);
  assert.equal(previewAllowed({ url: "file:///Users/me/a.pdf" }), false);
  for (const reason of ["private", "vault", "container", "site", "sensitive", "address"]) {
    assert.equal(previewAllowed({ url: "https://example.com/", reason }), false, reason);
  }
  assert.equal(previewAllowed({ url: "https://bank.example.com/", sensitive: true }), false);
  assert.equal(previewAllowed({ url: "https://example.com/", excluded: true }), false);
});

test("the cache keeps the most recently seen pictures within its count and bytes", () => {
  const cache = new PictureCache({ budget: 100, max: 3 });
  const picture = n => "x".repeat(n / 2);
  cache.set("a", { url: "a", data: picture(20) });
  cache.set("b", { url: "b", data: picture(20) });
  cache.set("c", { url: "c", data: picture(20) });
  cache.get("a");
  cache.set("d", { url: "d", data: picture(20) });
  assert.deepEqual([...cache.entries.keys()], ["c", "a", "d"]);
  cache.set("e", { url: "e", data: picture(60) });
  assert.ok(cache.bytes <= 100);
  assert.equal(cache.get("e").url, "e");
  assert.equal(cache.get("c"), null);
  // Too big for the whole budget: not kept, and nothing else is pushed out for it.
  const size = cache.size;
  assert.equal(cache.set("f", { url: "f", data: picture(200) }), false);
  assert.equal(cache.size, size);
});

test("replacing, deleting and forgetting keep the byte count right", () => {
  const cache = new PictureCache({ budget: 1000, max: 10 });
  cache.set("tab", { url: "https://a.example/", data: "abcd" });
  cache.set("tab", { url: "https://a.example/2", data: "ab" });
  assert.equal(cache.bytes, pictureBytes("ab"));
  cache.set("other", { url: "https://b.example/", data: "abc" });
  cache.forget(entry => entry.url.startsWith("https://a.example"));
  assert.deepEqual([...cache.entries.keys()], ["other"]);
  assert.equal(cache.delete("other"), true);
  assert.equal(cache.bytes, 0);
  assert.equal(cache.delete("other"), false);
});

test("the defaults hold a few hundred small pictures", () => {
  assert.equal(PREVIEW_MAX, 400);
  assert.ok(PREVIEW_BUDGET / (10 * 1024 * 2) >= 300);
});
