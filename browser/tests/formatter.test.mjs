/* The formatter and text utilities behind ⌘K, Search, clipboard history,
 * the Notebook and MCP (ui/formatter.sys.mjs).
 *
 *   node --test browser/tests/formatter.test.mjs */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  TRANSFORMS, base64Decode, base64Encode, cleanLink, convertCase, csvTable, dedupeLines, diffLines, formatJSON, formatMarkup, formatSQL,
  hashText, createHash, inspectURL, parseJSON, parseTimestamp, parseYAML, qrMatrix, qrSVG, quickTransform, regexMatches, runTransform, sortLines,
  suggestTransforms, textStats, timestampTable, toYAML, transformForm, unifiedDiff, cleanWhitespace,
} from "../overlay/lima/ui/formatter.sys.mjs";
import { nativeTool } from "../overlay/lima/ui/search-tools.sys.mjs";

test("JSON formats, minifies, sorts keys and says where it breaks", () => {
  assert.equal(formatJSON('{"b":1,"a":[1,2]}'), '{\n  "a": [\n    1,\n    2\n  ],\n  "b": 1\n}');
  assert.equal(formatJSON('{"b":1,"a":2}', { sortKeys: false, minify: true }), '{"b":1,"a":2}');
  assert.equal(formatJSON('{"a":1}', { indent: "tab" }), '{\n\t"a": 1\n}');
  assert.throws(() => parseJSON('{\n  "a": 1\n  "b": 2}'), /line 3, column 3/);
  assert.throws(() => parseJSON('{"a": 1,}'), /trailing comma/);
  assert.throws(() => parseJSON("{'a': 1}"), /double quotes/);
  assert.throws(() => parseJSON("   "), /no JSON/);
  assert.match(runTransform("json-validate", "[1,2,3]").text, /Valid JSON · Array · 3 items/);
  const inspected = runTransform("json-inspect", '{"a":{"b":[1]}}');
  assert.deepEqual(inspected.tree, { a: { b: [1] } });
});

test("YAML and JSON convert both ways and round-trip", () => {
  const value = { name: "Lima", version: 6, ok: true, none: null, tags: ["a", "b: c", "", "yes", "1.0"], nested: { list: [{ x: 1, y: [1, 2] }, [3, 4], []], empty: {} },
    multi: "line one\nline two\n", quote: "it's", url: "https://x.example/a#b", date: "2026-12-03" };
  assert.deepEqual(parseYAML(toYAML(value)), value);
  assert.deepEqual(parseYAML(`# settings
a: 1 # trailing comment
b:
  - x
  - y: 2
    z: [1, "two", {k: v}]
c: |
  hello
  world
d: >-
  folded
  text
e: 'it''s'
f:
- 1
- 2
g: ~
h: 0x1F
`), { a: 1, b: ["x", { y: 2, z: [1, "two", { k: "v" }] }], c: "hello\nworld\n", d: "folded text", e: "it's", f: [1, 2], g: null, h: 31 });
  assert.deepEqual(parseYAML("---\na: 1\n---\nb: 2\n"), [{ a: 1 }, { b: 2 }]);
  assert.throws(() => parseYAML("a: &anchor 1\nb: *anchor"), /anchors/);
  assert.throws(() => parseYAML("a:\n\tb: 1"), /tabs/);
  assert.equal(runTransform("yaml-to-json", "a: [1, 2]").text, '{\n  "a": [\n    1,\n    2\n  ]\n}');
});

test("XML is checked and indented; HTML is indented forgivingly and keeps scripts and pre as they are", () => {
  assert.equal(formatMarkup('<?xml version="1.0"?><root><a x="1>2">hi</a><b><c/><d>text</d></b></root>'),
    '<?xml version="1.0"?>\n<root>\n  <a x="1>2">hi</a>\n  <b>\n    <c/>\n    <d>text</d>\n  </b>\n</root>');
  assert.throws(() => formatMarkup("<a><b></a>"), /<\/a> should be <\/b> \(line 1, column 7\)/);
  assert.throws(() => formatMarkup("<a>"), /never closed/);
  assert.throws(() => formatMarkup("<a/><b/>"), /one root/);
  const html = formatMarkup("<ul><li>a<li>b</ul><pre>  keep\n  this</pre><script>if (a<b) x()</script>", { html: true });
  assert.match(html, /<ul>\n  <li>\n    a\n  <li>\n    b\n<\/ul>/);
  assert.match(html, /<pre> {2}keep\n {2}this<\/pre>/);
  assert.match(html, /if \(a<b\) x\(\)/);
});

test("SQL is re-indented with capitalized keywords, never run", () => {
  const sql = formatSQL("select a, count(*) from t left join u on t.id = u.id where a = 1 and b in (select id from v) order by a desc limit 5");
  assert.equal(sql, ["SELECT", "  a,", "  COUNT(*)", "FROM t", "LEFT JOIN u", "  ON t.id = u.id", "WHERE a = 1", "  AND b IN (", "    SELECT", "      id",
    "    FROM v", "  )", "ORDER BY", "  a DESC", "LIMIT 5"].join("\n"));
  assert.match(formatSQL("select 'it''s -- not a comment' as x"), /'it''s -- not a comment'/);
  assert.match(formatSQL("drop table users; select 1", { uppercase: false }), /^drop table users;\n\nselect\n {2}1$/);
});

test("CSV reads quotes, newlines in fields and other delimiters", () => {
  const table = csvTable('name,notes\n"Lima, browser","line one\nline two"\nZen,"say ""hi"""\n');
  assert.deepEqual(table.columns, ["name", "notes"]);
  assert.deepEqual(table.rows, [["Lima, browser", "line one\nline two"], ["Zen", 'say "hi"']]);
  assert.deepEqual(csvTable("a;b\n1;2").rows, [["1", "2"]]);
  assert.deepEqual(csvTable("a\tb\n1\t2\n3").rows, [["1", "2"], ["3", ""]]);
  assert.equal(runTransform("csv-table", "a,b\n1,2\n3,4").title, "2 rows · 2 columns");
});

test("diffs mark added and removed lines", () => {
  const lines = diffLines("a\nb\nc\nd", "a\nB\nc\nd\ne");
  assert.deepEqual(lines.map(line => line.op), ["same", "add", "remove", "same", "same", "add"]);
  assert.equal(unifiedDiff(lines, 0), "+ B\n- b\n⋯\n+ e");
  assert.equal(runTransform("diff", "same", { other: "same" }).title, "No differences");
  assert.equal(runTransform("diff", "a\nb", { other: "a\nc" }).title, "1 added · 1 removed");
});

test("case, whitespace, sorting and duplicates", () => {
  assert.equal(convertCase("parseHTTPResponse2 value", "snake"), "parse_http_response2_value");
  assert.equal(convertCase("hello world-foo_bar", "camel"), "helloWorldFooBar");
  assert.equal(convertCase("hello world", "pascal"), "HelloWorld");
  assert.equal(convertCase("Hello World", "kebab"), "hello-world");
  assert.equal(convertCase("max retries", "constant"), "MAX_RETRIES");
  assert.equal(convertCase("the QUICK fox. a dog", "sentence"), "The quick fox. A dog");
  assert.equal(convertCase("the quick-brown fox", "title"), "The Quick-Brown Fox");
  assert.equal(convertCase("first name\nlast name", "camel"), "firstName\nlastName");
  assert.equal(cleanWhitespace("  a  b \t\n\n\n\nc\u00a0d\u200b  \n"), "  a b\n\nc d");
  assert.equal(sortLines("b\na10\na2\nA1"), "A1\na2\na10\nb");
  assert.equal(sortLines("b\na\nc", { order: "za" }), "c\nb\na");
  assert.equal(sortLines("b\na\nB", { unique: true }), "a\nb");
  assert.deepEqual(dedupeLines("a\nb\na\n\n\nB", { ignoreCase: true }), { text: "a\nb\n\n", removed: 2 });
});

test("regular expressions are limited and report their groups", () => {
  const out = regexMatches("(\\w)(\\d)", "", "a1 b2 c");
  assert.deepEqual(out.matches.map(match => [match.match, match.index, match.groups]), [["a1", 0, ["a", "1"]], ["b2", 3, ["b", "2"]]]);
  assert.equal(regexMatches("o", "", "foo boo", { replace: "0" }).replaced, "f00 b00");
  assert.equal(regexMatches("x*", "", "a".repeat(1000)).matches.length, 500);
  assert.equal(regexMatches("x*", "", "a".repeat(1000)).truncated, true);
  assert.throws(() => regexMatches("(", "", "x"), /isn't valid/);
  assert.throws(() => regexMatches("a", "", "x".repeat(300_000)), /too long/);
  assert.equal(runTransform("regex", "a1", { pattern: "\\d" }).title, "1 match");
  assert.throws(() => runTransform("regex", "a1", {}), /Pattern is needed/);
});

test("Base64 and URLs encode, decode and inspect", () => {
  assert.equal(base64Encode("héllo"), "aMOpbGxv");
  assert.equal(base64Encode("?>?", { urlSafe: true }), "Pz4_");
  assert.equal(base64Decode("aMOpbGxv").text, "héllo");
  assert.equal(base64Decode("aMOpbGxv\n").text, "héllo");
  assert.equal(base64Decode("Pz4_").text, "?>?");
  assert.equal(base64Decode("/w==").binary, true);
  assert.throws(() => base64Decode("not base64!"), /isn't Base64/);
  assert.equal(runTransform("url-decode", "caf%C3%A9%20au%20lait").text, "café au lait");
  assert.equal(runTransform("url-decode", "a+b").text, "a b");
  assert.equal(runTransform("url-decode", "100%").text, "100%");
  assert.equal(runTransform("url-encode", "a b&c").text, "a%20b%26c");
  const parts = inspectURL("https://ex.com/a%20b?q=caf%C3%A9&utm_source=x#frag");
  assert.deepEqual(parts.rows, [["Scheme", "https"], ["Host", "ex.com"], ["Path", "/a b"], ["? q", "café"], ["? utm_source", "x"], ["Fragment", "frag"],
    ["Without tracking", "https://ex.com/a%20b?q=caf%C3%A9#frag"]]);
  assert.deepEqual(cleanLink("https://ex.com/?id=7&fbclid=abc&utm_medium=e"), { url: "https://ex.com/?id=7", removed: ["fbclid", "utm_medium"] });
  assert.equal(cleanLink("https://ex.com/?gclid=1").url, "https://ex.com/");
});

test("hashes match the published test vectors", () => {
  assert.equal(hashText("abc", "md5"), "900150983cd24fb0d6963f7d28e17f72");
  assert.equal(hashText("abc", "sha1"), "a9993e364706816aba3e25717850c26c9cd0d89d");
  assert.equal(hashText("abc", "sha256"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(hashText("", "md5"), "d41d8cd98f00b204e9800998ecf8427e");
  assert.equal(hashText("", "sha256"), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(hashText("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", "sha256"), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  // Fed in uneven pieces, a hash is the same as all at once (file hashing).
  const bytes = new TextEncoder().encode("x".repeat(10_000));
  const pieces = createHash("sha1");
  for (let i = 0; i < bytes.length; i += 777) pieces.update(bytes.subarray(i, i + 777));
  assert.equal(pieces.digest(), hashText("x".repeat(10_000), "sha1"));
});

test("QR codes pick the smallest version and draw their fixed patterns", () => {
  // Every size decodes with Apple's Vision framework (checked when the encoder was written).
  assert.equal(qrMatrix("HELLO WORLD").length, 21);
  assert.equal(qrMatrix("https://lima.example/path?q=1").length, 29);
  assert.equal(qrMatrix("z".repeat(2300)).length, 177);
  assert.throws(() => qrMatrix("z".repeat(3000)), /too long/);
  const modules = qrMatrix("Lima");
  const finder = [[1, 1, 1, 1, 1, 1, 1], [1, 0, 0, 0, 0, 0, 1], [1, 0, 1, 1, 1, 0, 1]];
  for (const [y, row] of finder.entries()) assert.deepEqual(modules[y].slice(0, 7).map(Number), row);
  assert.equal(modules[13][8], true, "the dark module");
  assert.match(qrSVG("Lima"), /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 29 29"/);
  assert.match(runTransform("qr", "https://lima.example").image, /^data:image\/svg\+xml;base64,/);
});

test("text statistics and timestamps", () => {
  const stats = Object.fromEntries(textStats("Hello world. This is Lima!\n\nNew para.").rows);
  assert.equal(stats.Words, "7");
  assert.equal(stats.Sentences, "3");
  assert.equal(stats.Paragraphs, "2");
  const now = new Date("2026-12-03T12:00:00Z");
  assert.equal(parseTimestamp("1700000000").toISOString(), "2023-11-14T22:13:20.000Z");
  assert.equal(parseTimestamp("1700000000000").toISOString(), "2023-11-14T22:13:20.000Z");
  assert.equal(parseTimestamp("1700000000000000").toISOString(), "2023-11-14T22:13:20.000Z");
  assert.equal(parseTimestamp("now", now), now);
  const rows = Object.fromEntries(timestampTable("2026-12-02T12:00:00Z", { now, zone: "UTC" }).rows);
  assert.equal(rows["Unix seconds"], "1796212800");
  assert.equal(rows.Relative, "1 day ago");
  assert.throws(() => timestampTable("soon"), /isn't a time/);
});

test("Search answers transform keywords and stays silent for ordinary searches", () => {
  assert.equal(quickTransform("sha256 hello").title, "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
  assert.equal(quickTransform("md5 hello").title, "5d41402abc4b2a76b9719d911017c592");
  assert.equal(quickTransform("base64 hello").title, "aGVsbG8=");
  assert.equal(quickTransform("base64 decode aGVsbG8=").title, "hello");
  assert.equal(quickTransform("url decode a%20b").title, "a b");
  assert.equal(quickTransform("snake case Hello World").title, "hello_world");
  assert.equal(quickTransform("unix 1700000000").title, "2023-11-14T22:13:20.000Z");
  assert.equal(nativeTool("camel case first name").title, "firstName");
  for (const ordinary of ["snake game", "camel toe", "dot net framework", "base64", "md5", "unix history", "constant velocity", "url shortener"]) {
    assert.equal(nativeTool(ordinary), null, ordinary);
  }
});

test("every transform has a form, runs from its registry entry, and is offered to apps over MCP", () => {
  for (const transform of TRANSFORMS) {
    const form = transformForm(transform);
    assert.ok(form.properties.text, transform.id);
    assert.ok(transform.title && transform.description && transform.aliases?.length, transform.id);
  }
  const swift = readFileSync(new URL("../../native/Sources/LimaRuntime/MCPToolCatalog.swift", import.meta.url), "utf8");
  const listed = JSON.parse(`[${swift.match(/static let transforms = \[([^\]]+)\]/)[1]}]`);
  assert.deepEqual(listed, TRANSFORMS.map(transform => transform.id));
  assert.deepEqual(suggestTransforms('{"a":1}').slice(0, 2), ["json-format", "json-inspect"]);
  assert.deepEqual(suggestTransforms("https://ex.com/?utm_source=x").slice(0, 3), ["clean-link", "url-inspect", "qr"]);
  assert.ok(suggestTransforms("SELECT * FROM t").includes("sql-format"));
});

test("the whole engine stays fast on large input", () => {
  const big = JSON.stringify(Array.from({ length: 20_000 }, (_, i) => ({ id: i, name: `item ${i}`, tags: ["a", "b"] })));
  for (const [name, run, budget] of [
    ["format 1.4 MB of JSON", () => formatJSON(big), 1500],
    ["hash 1 MB", () => hashText("x".repeat(1_000_000), "sha256"), 1500],
    ["diff 2,000 lines", () => diffLines(Array.from({ length: 2000 }, (_, i) => `line ${i}`).join("\n"), Array.from({ length: 2000 }, (_, i) => `line ${i % 7 ? i : -i}`).join("\n")), 2500],
  ]) {
    const start = performance.now();
    run();
    assert.ok(performance.now() - start < budget, `${name} took ${performance.now() - start} ms`);
  }
});
