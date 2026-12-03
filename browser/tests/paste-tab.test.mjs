import assert from "node:assert/strict";
import test from "node:test";
import { MAX_LINKS, asAddress, pasteTarget } from "../overlay/lima/LimaPasteTab.sys.mjs";

test("a copied link opens, with https added to a bare address", () => {
  assert.deepEqual(pasteTarget("  https://example.com/a?b=1#c \n"), { links: ["https://example.com/a?b=1#c"] });
  assert.deepEqual(pasteTarget("example.com/page"), { links: ["https://example.com/page"] });
  assert.deepEqual(pasteTarget("<https://example.com>"), { links: ["https://example.com/"] });
  assert.equal(asAddress("localhost:8080/x"), "https://localhost:8080/x");
  assert.equal(asAddress("192.168.1.10"), "https://192.168.1.10/");
  assert.equal(asAddress("bücher.de"), "https://xn--bcher-kva.de/");
});

test("a list of links opens each one, up to a limit", () => {
  assert.deepEqual(pasteTarget("https://a.com\nhttps://b.com https://a.com"), { links: ["https://a.com/", "https://b.com/"] });
  const many = Array.from({ length: 30 }, (_, index) => `https://site${index}.com`).join("\n");
  assert.equal(pasteTarget(many).links.length, MAX_LINKS);
});

test("anything else is searched, and unsafe schemes never open", () => {
  assert.deepEqual(pasteTarget("best  pizza\nnear me"), { search: "best pizza near me" });
  assert.deepEqual(pasteTarget("hello"), { search: "hello" });
  assert.deepEqual(pasteTarget("see https://a.com"), { search: "see https://a.com" });
  for (const text of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,hi", "mailto:a@b.com"]) {
    assert.equal(asAddress(text), null, text);
    assert.ok(pasteTarget(text).search, text);
  }
  assert.equal(pasteTarget("   \n "), null);
  assert.equal(pasteTarget("x".repeat(5000)).search.length, 1000);
});
