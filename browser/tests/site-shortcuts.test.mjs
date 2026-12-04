import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_SHORTCUTS, normalizeAddress, normalizeShortcut, parseShortcuts, shortAddress, shortcutURL, withShortcut, withoutShortcut,
} from "../overlay/lima/ui/site-shortcuts.sys.mjs";

test("a shortcut is one short word, any case", () => {
  assert.equal(normalizeShortcut(" GH "), "gh");
  assert.equal(normalizeShortcut("my-mail_2"), "my-mail_2");
  assert.equal(normalizeShortcut("café"), "café");
  for (const bad of ["", "two words", "-gh", "a".repeat(25), "gh.com", "@gh", null]) assert.equal(normalizeShortcut(bad), null, String(bad));
});

test("an address gets https and must be a website", () => {
  assert.equal(normalizeAddress("github.com"), "https://github.com/");
  assert.equal(normalizeAddress("https://github.com/notifications"), "https://github.com/notifications");
  assert.equal(normalizeAddress("localhost:3000"), "http://localhost:3000/");
  for (const bad of ["github", "javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "two words.com", ""]) {
    assert.equal(normalizeAddress(bad), null, bad);
  }
});

test("only the whole entry opens a shortcut", () => {
  const saved = JSON.stringify({ gh: "github.com", Mail: "https://mail.google.com/" });
  assert.equal(shortcutURL("gh", saved), "https://github.com/");
  assert.equal(shortcutURL("  GH ", saved), "https://github.com/");
  assert.equal(shortcutURL("mail", saved), "https://mail.google.com/");
  assert.equal(shortcutURL("gh issues", saved), null);
  assert.equal(shortcutURL("ghx", saved), null);
  assert.equal(shortcutURL("constructor", saved), null);
  assert.equal(shortcutURL("gh", "not json"), null);
});

test("adding, replacing and removing keep the list valid", () => {
  let list = withShortcut({}, "gh", "github.com");
  list = withShortcut(list, "GH", "github.com/pulls");
  assert.deepEqual(list, { gh: "https://github.com/pulls" });
  assert.throws(() => withShortcut(list, "two words", "a.com"), /one short word/);
  assert.throws(() => withShortcut(list, "x", "javascript:alert(1)"), /web address/);
  assert.deepEqual(withoutShortcut(list, "Gh"), {});
  const full = Object.fromEntries(Array.from({ length: MAX_SHORTCUTS }, (_, i) => [`s${i}`, `site${i}.com`]));
  assert.throws(() => withShortcut(full, "one-more", "a.com"), /up to/);
  assert.equal(Object.keys(parseShortcuts({ ...full, extra: "b.com" })).length, MAX_SHORTCUTS);
  assert.deepEqual(parseShortcuts({ ok: "a.com", "bad word": "b.com", bad: "nothing" }), { ok: "https://a.com/" });
});

test("addresses show without https and www", () => {
  assert.equal(shortAddress("https://www.github.com/"), "github.com");
  assert.equal(shortAddress("https://github.com/pulls?q=1"), "github.com/pulls?q=1");
});
