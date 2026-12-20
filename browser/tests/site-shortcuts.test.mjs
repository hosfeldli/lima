import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_SHORTCUTS, fillShortcut, normalizeAddress, normalizeShortcut, parseShortcuts, shortAddress, shortcutTarget, shortcutTitle, shortcutURL,
  splitShortcut, withShortcut, withoutShortcut,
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

test("only the whole entry, or the word and a slash, opens a shortcut", () => {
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

const SAVED = JSON.stringify({
  gh: "github.com", go: "go.example.com", yt: "youtube.com", g: "www.google.com", w: "en.wikipedia.org",
  wk: "https://en.wikipedia.org/wiki/%s", docs: "https://example.com/docs/?v=2", find: "https://example.com/search?q=",
  npm: "npmjs.com", pulls: "github.com/pulls",
});

test("word/rest splits on the first slash only", () => {
  assert.deepEqual(splitShortcut("gh/hosfeldli/lima"), { word: "gh", rest: "hosfeldli/lima" });
  assert.deepEqual(splitShortcut(" GH/ "), { word: "gh", rest: "" });
  assert.equal(splitShortcut("gh"), null);
  assert.equal(splitShortcut("/gh"), null);
  assert.equal(splitShortcut("gh.com/x"), null);
  assert.equal(splitShortcut("two words/x"), null);
});

test("word/rest appends a path for most sites", () => {
  assert.equal(shortcutURL("gh/hosfeldli/lima", SAVED), "https://github.com/hosfeldli/lima");
  assert.equal(shortcutURL("GH/HosfeldLi/Lima", SAVED), "https://github.com/HosfeldLi/Lima", "the rest keeps its case");
  assert.equal(shortcutURL("go/standup", SAVED), "https://go.example.com/standup");
  assert.equal(shortcutURL("gh/", SAVED), "https://github.com/");
  assert.equal(shortcutURL("gh//x", SAVED), "https://github.com/x");
  assert.equal(shortcutURL("pulls/123", SAVED), "https://github.com/pulls/123");
  assert.equal(shortcutURL("gh/search?q=lima#top", SAVED), "https://github.com/search?q=lima#top");
  assert.equal(shortcutURL("docs/guide", SAVED), "https://example.com/docs/guide?v=2", "the saved query stays when the rest has none");
  assert.equal(shortcutURL("gh/a b", SAVED), "https://github.com/a%20b");
  assert.equal(shortcutURL("npm/react", SAVED), "https://npmjs.com/package/react");
  assert.equal(shortcutURL("ghx/foo", SAVED), null);
  assert.equal(shortcutURL("gh/../../etc", SAVED), "https://github.com/etc", "can't leave the site");
});

test("word/rest searches on search-style sites", () => {
  assert.equal(shortcutURL("yt/lo-fi beats", SAVED), "https://youtube.com/results?search_query=lo-fi+beats");
  assert.equal(shortcutURL("g/what is lima", SAVED), "https://www.google.com/search?q=what+is+lima");
  assert.equal(shortcutURL("w/Ada Lovelace", SAVED), "https://en.wikipedia.org/w/index.php?search=Ada+Lovelace");
  assert.equal(shortcutURL("wk/Ada Lovelace", SAVED), "https://en.wikipedia.org/wiki/Ada+Lovelace");
  assert.equal(shortcutURL("wk/", SAVED), "https://en.wikipedia.org/");
  assert.equal(shortcutURL("find/a&b", SAVED), "https://example.com/search?q=a%26b");
  assert.equal(shortcutURL("yt", SAVED), "https://youtube.com/");
});

test("a shortcut result says what it opens", () => {
  assert.equal(shortcutTitle(shortcutTarget("gh/hosfeldli/lima", SAVED)), "gh/hosfeldli/lima → github.com/hosfeldli/lima");
  assert.equal(shortcutTitle(shortcutTarget("yt/cats", SAVED)), "yt/cats → Search youtube.com for “cats”");
  assert.equal(shortcutTitle(shortcutTarget("gh", SAVED)), "gh → github.com");
  assert.equal(shortcutTarget("gh/x", SAVED).kind, "path");
  assert.equal(fillShortcut("https://github.com/", "").kind, "site");
});
