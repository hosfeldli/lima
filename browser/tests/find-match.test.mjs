// Find (⌘F): the pure matching behind the find pill (ui/find-match.sys.mjs).
import assert from "node:assert/strict";
import test from "node:test";
import {
  compileQuery, countLabel, decodeOptions, DEFAULT_OPTIONS, encodeOptions, findMatches, firstFrom, foldAccents, joinSegments, locate,
  matchesMarkdown, optionsForSite, rememberSite, replacementFor, sentenceAround, siteKey, snippet, textFragmentURL,
} from "../overlay/lima/ui/find-match.sys.mjs";

const texts = (text, query, options) => findMatches(text, query, options).map(({ start, end }) => text.slice(start, end));

test("plain find ignores case unless Aa is on", () => {
  assert.deepEqual(texts("Apple apple APPLE", "apple"), ["Apple", "apple", "APPLE"]);
  assert.deepEqual(texts("Apple apple APPLE", "apple", { caseSensitive: true }), ["apple"]);
  // Regex characters are literal in a plain find.
  assert.deepEqual(texts("a.b axb a.b", "a.b"), ["a.b", "a.b"]);
  assert.deepEqual(texts("cost (USD) $5", "(USD) $5"), ["(USD) $5"]);
  // A space finds the spaces and line breaks a page's source wraps with.
  assert.deepEqual(texts("hello\n    world, hello world", "hello world"), ["hello\n    world", "hello world"]);
});

test("whole word skips matches inside longer words", () => {
  const text = "cat concatenate cat's scatter Cat_ cat9 cat";
  assert.deepEqual(texts(text, "cat", { wholeWord: true }), ["cat", "cat", "cat"]);
  assert.equal(texts(text, "cat").length, 7);
  // Letters beyond ASCII are word characters too.
  assert.deepEqual(texts("café cafés", "café", { wholeWord: true, ignoreAccents: false }), ["café"]);
  assert.deepEqual(texts("über überall", "über", { wholeWord: true }), ["über"]);
});

test("regex finds patterns, with groups, case and word switches", () => {
  const text = "Order 42 shipped on 2026-12-09; order 7 is late.";
  assert.deepEqual(texts(text, "\\d{4}-\\d{2}-\\d{2}", { regex: true }), ["2026-12-09"]);
  assert.deepEqual(texts(text, "order \\d+", { regex: true }), ["Order 42", "order 7"]);
  assert.deepEqual(texts(text, "order \\d+", { regex: true, caseSensitive: true }), ["order 7"]);
  assert.deepEqual(texts(text, "o\\w+", { regex: true, wholeWord: true }), ["Order", "on", "order"]);
  // ^ and $ work per line.
  assert.deepEqual(texts("one\ntwo\nthree", "^t\\w+", { regex: true }), ["two", "three"]);
  // Empty matches are skipped instead of looping.
  assert.deepEqual(texts("aaa b", "a*", { regex: true }), ["aaa"]);
});

test("a broken regex reports why and matches nothing", () => {
  const compiled = compileQuery("(unclosed", { regex: true });
  assert.equal(compiled.regexp, null);
  assert.match(compiled.error, /group|parenthes|terminated/i);
  assert.deepEqual(findMatches("(unclosed", "(unclosed", { regex: true }), []);
  // The same text is fine as a plain find.
  assert.deepEqual(texts("(unclosed", "(unclosed"), ["(unclosed"]);
});

test("accents fold both ways while ignoring accents", () => {
  assert.deepEqual(texts("Résumé, resume, RESUMÉ", "resume"), ["Résumé", "resume", "RESUMÉ"]);
  assert.deepEqual(texts("Résumé, resume", "résumé"), ["Résumé", "resume"]);
  assert.deepEqual(texts("Résumé, resume", "résumé", { ignoreAccents: false }), ["Résumé"]);
  assert.deepEqual(texts("São Paulo, Zürich, Ångström, niño", "angstrom"), ["Ångström"]);
  assert.deepEqual(texts("São Paulo, Zürich, niño", "nino"), ["niño"]);
  // Already-decomposed text keeps its marks inside the match.
  const decomposed = "Café open";
  assert.deepEqual(texts(decomposed, "cafe"), ["Café"]);
  // Offsets after folded letters still point at the original text.
  const text = "ééé abc";
  assert.deepEqual(findMatches(text, "abc"), [{ start: 4, end: 7 }]);
  // Accents with regex and whole word.
  assert.deepEqual(texts("crème brûlée, creme", "cr[eè]me", { regex: true }), ["crème", "creme"]);
  assert.deepEqual(texts("élan élans", "elan", { wholeWord: true }), ["élan"]);
  // Characters outside the BMP keep their offsets.
  assert.deepEqual(findMatches("😀 café", "cafe"), [{ start: 3, end: 7 }]);
});

test("folding keeps a map back to the original text", () => {
  const { text, map } = foldAccents("aé😀b");
  assert.equal(text, "ae😀b");
  assert.deepEqual(map, [0, 1, 2, 2, 4, 5]);
  assert.equal(foldAccents("plain").map, null);
});

test("matches stop at the limit", () => {
  const text = "x ".repeat(5000);
  assert.equal(findMatches(text, "x").length, 2000);
  assert.equal(findMatches(text, "x", {}, { limit: 10 }).length, 10);
});

test("replace fills in regex groups; plain replace is literal", () => {
  assert.equal(replacementFor("2026-12-09", "(\\d+)-(\\d+)-(\\d+)", { regex: true }, "$3/$2/$1"), "09/12/2026");
  assert.equal(replacementFor("Order", "order", { regex: true }, "[$&]"), "[Order]");
  assert.equal(replacementFor("cat", "cat", {}, "$1 dog"), "$1 dog");
});

test("text pieces join with breaks between blocks and map back", () => {
  const pieces = [{ text: "Hello ", block: 1 }, { text: "world", block: 1 }, { text: "Next", block: 2 }];
  const { text, starts } = joinSegments(pieces);
  assert.equal(text, "Hello world\nNext");
  const lengths = pieces.map(piece => piece.text.length);
  assert.deepEqual(locate(starts, lengths, 6), [1, 0]);
  assert.deepEqual(locate(starts, lengths, 11, true), [1, 5]);
  assert.deepEqual(locate(starts, lengths, 12), [2, 0]);
  assert.deepEqual(locate(starts, lengths, 3), [0, 3]);
  // A match across two pieces of one block: "lo wor".
  const [match] = findMatches(text, "lo wor");
  assert.deepEqual([locate(starts, lengths, match.start), locate(starts, lengths, match.end, true)], [[0, 3], [1, 3]]);
  // Never across blocks.
  assert.deepEqual(findMatches(text, "worldNext"), []);
});

test("snippets show words around the match, within its paragraph", () => {
  const text = "First paragraph here.\nThe quick brown fox jumps over the lazy dog and keeps running far away.\nLast.";
  const start = text.indexOf("fox");
  const parts = snippet(text, start, start + 3, 16);
  assert.equal(parts.match, "fox");
  assert.ok(parts.before.endsWith("brown "), parts.before);
  assert.ok(!parts.before.includes("paragraph"));
  assert.ok(parts.after.startsWith(" jumps"));
  assert.ok(parts.after.endsWith("…"));
  const short = snippet("Just fox.", 5, 8);
  assert.deepEqual(short, { before: "Just ", match: "fox", after: "." });
});

test("the sentence around a match", () => {
  const text = "Intro line. Cats sleep 16 hours a day! Dogs don't.\nA new paragraph about cats";
  assert.equal(sentenceAround(text, text.indexOf("16"), text.indexOf("16") + 2), "Cats sleep 16 hours a day!");
  assert.equal(sentenceAround(text, text.lastIndexOf("cats"), text.length), "A new paragraph about cats");
  assert.equal(sentenceAround("He said “stop.” Then left.", 9, 13), "He said “stop.”");
  const long = `${"word ".repeat(200)}needle ${"word ".repeat(200)}`;
  const at = long.indexOf("needle");
  const sentence = sentenceAround(long, at, at + 6, 120);
  assert.ok(sentence.includes("needle") && sentence.length <= 130, sentence);
});

test("source links scroll to the sentence with a text fragment", () => {
  assert.equal(textFragmentURL("https://example.com/a#old", "Cats sleep a lot"), "https://example.com/a#:~:text=Cats%20sleep%20a%20lot");
  const long = "one two three four five six seven eight nine ten eleven twelve";
  assert.equal(textFragmentURL("https://example.com/", long), "https://example.com/#:~:text=one%20two%20three%20four,nine%20ten%20eleven%20twelve");
  assert.equal(textFragmentURL("https://e.com/", "well-known, a&b"), "https://e.com/#:~:text=well%2Dknown%2C%20a%26b");
  assert.equal(textFragmentURL("about:lima?note=1", "x"), "about:lima?note=1");
});

test("saved matches become a list with source links", () => {
  const markdown = matchesMarkdown("cats", [{ title: "Cat facts", url: "https://example.com/cats", sentences: ["Cats sleep.", "Cats sleep.", "Cats purr *loudly*."] }],
    { date: new Date("2026-12-09T12:00:00") });
  assert.match(markdown, /^Sentences matching “cats”, saved December 9, 2026\./);
  assert.match(markdown, /From \[Cat facts\]\(https:\/\/example.com\/cats\)/);
  assert.equal(markdown.match(/^- /gm).length, 2);
  assert.match(markdown, /- Cats purr \\\*loudly\\\*\. \(\[source\]\(https:\/\/example.com\/cats#:~:text=Cats%20purr%20\*loudly\*\.\)\)/);
  const many = matchesMarkdown("x", [{ title: "A", url: "https://a.example/", sentences: ["x one"] }, { title: "B", url: "https://b.example/", sentences: ["x two"] },
    { title: "C", url: "https://c.example/", sentences: [] }]);
  assert.match(many, /## \[A\]/);
  assert.match(many, /## \[B\]/);
  assert.doesNotMatch(many, /## \[C\]/);
});

test("switches are remembered per site, newest first, defaults forgotten", () => {
  assert.equal(siteKey("https://www.example.com/a?b"), "example.com");
  assert.equal(siteKey("about:lima?note=abc"), "about:lima?notes");
  assert.equal(siteKey("about:lima?view=document&path=x"), "about:lima?document");
  assert.equal(siteKey("file:///Users/x/a.pdf"), "file:");
  assert.equal(siteKey("not a url"), "");
  let store = rememberSite({}, "example.com", { caseSensitive: true }, { now: 1 });
  store = rememberSite(store, "other.org", { regex: true, ignoreAccents: false }, { now: 2 });
  assert.deepEqual(Object.keys(store), ["other.org", "example.com"]);
  assert.deepEqual(optionsForSite(store, "example.com"), { ...DEFAULT_OPTIONS, caseSensitive: true });
  assert.deepEqual(optionsForSite(store, "other.org"), { ...DEFAULT_OPTIONS, regex: true, ignoreAccents: false });
  assert.deepEqual(optionsForSite(store, "new.site"), DEFAULT_OPTIONS);
  store = rememberSite(store, "example.com", DEFAULT_OPTIONS, { now: 3 });
  assert.deepEqual(Object.keys(store), ["other.org"]);
  let many = {};
  for (let i = 0; i < 10; i++) many = rememberSite(many, `s${i}.com`, { wholeWord: true }, { now: i, max: 4 });
  assert.deepEqual(Object.keys(many), ["s9.com", "s8.com", "s7.com", "s6.com"]);
  assert.deepEqual(decodeOptions(encodeOptions({ wholeWord: true })), { ...DEFAULT_OPTIONS, wholeWord: true });
  assert.deepEqual(decodeOptions("junk"), DEFAULT_OPTIONS);
});

test("the count reads like Safari's", () => {
  assert.equal(countLabel(2, 41), "3 of 41");
  assert.equal(countLabel(0, 0), "No matches");
  assert.equal(countLabel(4, 2000), "5 of 2000+");
  assert.equal(countLabel(-1, 7), "7 found");
  assert.equal(countLabel(0, 0, { query: false }), "");
});

test("a new search starts from what you're looking at", () => {
  assert.equal(firstFrom([10, 500, 900], 400), 1);
  assert.equal(firstFrom([10, 50], 400), 0);
  assert.equal(firstFrom([], 0), 0);
});
