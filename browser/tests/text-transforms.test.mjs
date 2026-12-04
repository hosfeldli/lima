import assert from "node:assert/strict";
import test from "node:test";
import { transformsFor } from "../overlay/lima/ui/text-transforms.sys.mjs";

const pick = (text, id) => transformsFor(text, { limit: 40 }).find(item => item.id === id)?.text;

test("only transformations that change the text are offered", () => {
  const ids = transformsFor("hello", { limit: 40 }).map(item => item.id);
  assert.ok(ids.includes("upper") && ids.includes("title"));
  assert.ok(!ids.includes("lower"), "already lowercase");
  assert.ok(!ids.includes("json") && !ids.includes("url-decode") && !ids.includes("sort"));
  assert.deepEqual(transformsFor("   "), []);
});

test("case, lines and whitespace", () => {
  assert.equal(pick("the quick (brown) fox", "title"), "The Quick (Brown) Fox");
  assert.equal(pick("HELLO there. how ARE you?", "sentence"), "Hello there. How are you?");
  assert.equal(pick("Order Total amount", "camel"), "orderTotalAmount");
  assert.equal(pick("Order Total amount", "snake"), "order_total_amount");
  assert.equal(pick("Order Total amount", "kebab"), "order-total-amount");
  assert.equal(pick("pear\napple\nitem 10\nitem 9", "sort"), "apple\nitem 9\nitem 10\npear");
  assert.equal(pick("a\nb\na\nb", "dedupe"), "a\nb");
  assert.equal(pick("  two  spaces   here \n", "trim"), "two spaces here");
  assert.equal(pick("first line\n  second line", "one-line"), "first line second line");
});

test("JSON, links and encodings", () => {
  assert.equal(pick('{"b":1,"a":[1,2]}', "json"), '{\n  "b": 1,\n  "a": [\n    1,\n    2\n  ]\n}');
  assert.equal(pick('{\n "a": 1\n}', "json-min"), '{"a":1}');
  assert.equal(pick("caf%C3%A9+au+lait", "url-decode"), "café au lait");
  assert.equal(pick("a b&c", "url-encode"), "a%20b%26c");
  assert.equal(pick("https://example.com/p?id=4&utm_source=x&fbclid=y", "clean-link"), "https://example.com/p?id=4");
  assert.equal(pick("aGVsbG8gd29ybGQ=", "base64-decode"), "hello world");
  assert.equal(pick("hello world", "base64-encode"), "aGVsbG8gd29ybGQ=");
  assert.equal(pick("notbase64!!", "base64-decode"), undefined);
});
