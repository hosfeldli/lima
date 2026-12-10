/* Fuzz tests for everything in Lima's pages that reads files and addresses
 * from outside: the document viewers (CSV, spreadsheets, EPUB packages),
 * the ZIP listing and entry names, the recipe parser, the Markdown renderer,
 * link and page identity, and URL handling (site names, redaction, site
 * fixes, the remote switch). Inputs come from a seeded generator (mulberry32)
 * mixing noise with mutations of real inputs, so a failure repeats with the
 * same seed. Each test checks properties that hold for every input: nothing
 * throws, nothing hangs, and results stay inside their rules (a ZIP entry
 * name never climbs out of its folder, a redacted line never keeps an
 * address, a site name is always a host).
 *
 * The native parsers are fuzzed in native/Tests/LimaRuntimeTests/ParserFuzzTests.swift. */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { columnIndex, documentKind, epubPackagePath, extensionOf, parseDelimited, parsePackage, parseSharedStrings, parseSheet, parseWorkbook,
  safeEntryName, sortRows, tableMarkdown, zipListing, zipResolve, chapterTitle, xmlText } from "../overlay/lima/ui/documents.sys.mjs";
import { decodeEntities, minutes, parseIngredient, recipeFrom, stepTimers } from "../overlay/lima/ui/recipe.sys.mjs";
import { scrubDetail, siteName } from "../overlay/lima/ui/report-issue.sys.mjs";
import { articleSite, canonicalFor } from "../overlay/lima/ui/page-identity.sys.mjs";
import { fixFor, withDomain } from "../overlay/lima/ui/site-health.sys.mjs";
import { parseSiteFixes, sharePayload } from "../overlay/lima/ui/site-fixes.sys.mjs";
import { parseSwitches } from "../overlay/lima/ui/flags.sys.mjs";
import { redactFrame } from "../overlay/lima/ui/traces.sys.mjs";
import { markdownCells, markdownTableAt } from "../overlay/lima/ui/rich-content.js";

const RUNS = Number(process.env.LIMA_FUZZ_RUNS ?? 500);
const SEED = Number(process.env.LIMA_FUZZ_SEED ?? 0x5eed);

function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = list => list[int(0, list.length - 1)];
  const CHARS = [..."<>\"'=/&#;:.,-_%@[]{}()\\|*`~!?+$^ \n\t\r\0abcXYZ019éß漢🙂\u202e\ufeff"];
  const noise = (max = 120) => Array.from({ length: int(0, max) }, () => pick(CHARS)).join("");
  const mutate = text => {
    let out = [...String(text)];
    for (let i = int(1, 6); i > 0; i--) {
      const at = int(0, out.length);
      const kind = int(0, 2);
      if (kind === 0) out.splice(at, 0, ...noise(10));
      else if (kind === 1) out.splice(at, int(1, 5));
      else out[Math.min(at, out.length - 1)] = pick(CHARS);
    }
    return out.join("");
  };
  return { next, int, pick, noise, mutate };
}

const r = rng(SEED);
const input = (samples, max) => (r.next() < 0.3 ? r.noise(max) : r.mutate(r.pick(samples)));
const bounded = (fn, ms = 250) => {
  const start = performance.now();
  const value = fn();
  assert.ok(performance.now() - start < ms, "no input takes long");
  return value;
};

test("the document viewers read any CSV, spreadsheet XML and EPUB package without throwing", () => {
  const csv = ["a,b,c\n1,2,3\n", "\"quoted, comma\",\"x\"\"y\"\n", "a\tb\n1\t2", "a;b;c\r\n1;2;3"];
  const sheet = [`<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>2</v></c></row></sheetData></worksheet>`];
  const shared = [`<sst><si><t>Hello</t></si><si><r><t>A</t></r><r><t>B</t></r></si></sst>`];
  const workbook = [`<workbook><sheets><sheet name="One" sheetId="1" r:id="rId1"/></sheets></workbook>`];
  const rels = [`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`];
  const opf = [`<package><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine><metadata><dc:title>T</dc:title></metadata></package>`];
  for (let i = 0; i < RUNS; i++) {
    const rows = bounded(() => parseDelimited(input(csv, 200)));
    assert.ok(Array.isArray(rows));
    tableMarkdown(rows, 20);
    sortRows(rows, 0, r.next() < 0.5);
    const strings = parseSharedStrings(input(shared, 200));
    const parsed = bounded(() => parseSheet(input(sheet, 300), strings, { maxRows: 50, maxColumns: 20 }));
    assert.ok(!parsed || !Array.isArray(parsed.rows ?? parsed) || (parsed.rows ?? parsed).length <= 50);
    parseWorkbook(input(workbook, 200), input(rels, 200));
    const container = input([`<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`], 150);
    epubPackagePath(container);
    parsePackage(input(opf, 300), "OEBPS/content.opf");
    chapterTitle(input(["<h1>Chapter</h1><p>x</p>"], 100), "Fallback");
    xmlText(r.noise(60));
    columnIndex(r.noise(4));
    documentKind(r.noise(30));
    extensionOf(r.noise(30));
  }
});

test("ZIP entries never name a place outside their folder", () => {
  const names = ["docs/readme.md", "../../etc/passwd", "/abs/path", "a/./b/../c.txt", "C:\\evil.txt", "ok.txt"];
  for (let i = 0; i < RUNS * 2; i++) {
    const name = input(names, 60);
    if (safeEntryName(name)) {
      assert.ok(!name.startsWith("/") && !name.split("/").includes("..") && !name.includes("\0"), `${JSON.stringify(name)} counted as safe`);
    }
    const resolved = zipResolve(input(["OEBPS/content.opf"], 40), input(["ch1.xhtml", "../images/a.png"], 40));
    assert.ok(resolved == null || typeof resolved === "string");
    zipListing(Array.from({ length: r.int(0, 8) }, () => ({ name: input(names, 40), size: r.int(-5, 1e9), directory: r.next() < 0.2 })));
  }
});

test("the recipe parser takes any ingredient line, step or recipe data", () => {
  const lines = ["2 1/2 cups flour", "1½ tbsp sugar, divided", "salt to taste", "3-4 large eggs (beaten)", "200g butter"];
  const steps = ["Bake for 25-30 minutes", "Simmer 1 hour 15 min", "Rest overnight", "Cook for 5 to 7 mins"];
  for (let i = 0; i < RUNS; i++) {
    const ingredient = bounded(() => parseIngredient(input(lines, 80)));
    assert.ok(ingredient && typeof ingredient === "object");
    for (const timer of bounded(() => stepTimers(input(steps, 120))) ?? []) assert.ok(!(timer.minutes < 0));
    minutes(input(["PT1H30M", "PT25M", "P1DT2H"], 20));
    decodeEntities(input(["&amp;&lt;b&gt;&#39;&#x1F600;&nbsp;"], 60));
    const data = { "@type": r.pick(["Recipe", ["Recipe"], "Thing", 7]), name: r.noise(30),
      recipeIngredient: Array.from({ length: r.int(0, 5) }, () => input(lines, 40)),
      recipeInstructions: r.pick([input(steps, 60), [{ "@type": "HowToStep", text: input(steps, 60) }], null, 3]),
      totalTime: input(["PT45M"], 10), recipeYield: r.pick(["4", ["2", "4 servings"], 0, null]) };
    bounded(() => recipeFrom(data, r.pick(["https://example.com/r", r.noise(20)])));
  }
});

test("site names, redaction and page identity hold for any address", () => {
  const urls = ["https://www.example.com/a/b?token=secret#x", "http://user:pw@shop.example.co.uk:8080/path", "file:///Users/me/Secret.pdf",
    "javascript:alert(1)", "data:text/html,<b>x</b>", "https://xn--bcher-kva.example/", "ftp://files.example.org/x"];
  for (let i = 0; i < RUNS * 2; i++) {
    const url = input(urls, 80);
    const site = siteName(url);
    assert.ok(site === "" || !/[/?#@\s:]/.test(site), `${JSON.stringify(url)} → ${site}`);
    const line = `opened ${url} for me@example.com in /Users/someone/Documents`;
    const scrubbed = bounded(() => scrubDetail(line));
    assert.ok(!/\b(?:https?|wss?|ftp|file):\/\/\S/i.test(scrubbed), `kept an address: ${scrubbed}`);
    assert.ok(!scrubbed.includes("me@example.com") && !scrubbed.includes("/Users/someone"));
    articleSite(url);
    canonicalFor(url, { canonical: input(urls, 40), ogURL: r.noise(30) });
    withDomain(r.noise(40), siteName(url), r.next() < 0.5);
    fixFor({ "example.com": { changes: ["dns"] } }, input(["shop.example.com"], 30));
  }
});

test("a shared site fix is only ever a host and known changes, whatever arrives", () => {
  for (let i = 0; i < RUNS; i++) {
    const payload = sharePayload(input(["www.example.com", "localhost", "10.0.0.1"], 40), [r.pick(["dns", "tracking", "adblock", "connections", r.noise(6)])]);
    if (payload) {
      assert.deepEqual(Object.keys(payload).sort(), ["fix", "site"]);
      assert.match(payload.site, /^[a-z0-9.-]+$/);
    }
    let list = null;
    try { list = JSON.parse(input([`{"schemaVersion":1,"serial":2,"sites":{"example.com":{"fix":"dns+tracking"}}}`], 80)); } catch {}
    const parsed = parseSiteFixes(list);
    for (const [host, entry] of Object.entries(parsed?.sites ?? {})) {
      assert.match(host, /^[a-z0-9.-]+$/);
      assert.ok(entry.changes.length > 0);
    }
  }
});

test("the remote switch keeps only well-formed names from any file", () => {
  for (let i = 0; i < RUNS; i++) {
    let value = null;
    try { value = JSON.parse(input([`{"schemaVersion":1,"serial":4,"features":{"slow-traces":"off","x":{"state":"on","macs":["0a1b2c3d"]}},"rules":["search-clean/google/ads"]}`], 100)); } catch {}
    const parsed = parseSwitches(value);
    for (const [name, entry] of Object.entries(parsed?.features ?? {})) {
      assert.match(name, /^[a-z0-9][a-z0-9-]*$/);
      assert.ok(["on", "off"].includes(entry.state));
    }
    for (const rule of parsed?.rules ?? []) assert.ok(!/[\r\n]/.test(rule));
    const frame = redactFrame(input(["fn (https://mail.example.com/app.js?token=x:1:2)", "relayout (resource://lima/LimaWindow.sys.mjs:12:3)"], 60));
    assert.ok(frame == null || !/https?:|token=/.test(frame), `kept an address: ${frame}`);
  }
});

test("Markdown tables and cells parse from any text", () => {
  const tables = ["| a | b |\n|---|---|\n| 1 | 2 |", "a | b\n--|--\n1 | 2", "| x |\n|:-:|\n| \\| |"];
  for (let i = 0; i < RUNS; i++) {
    const text = input(tables, 120);
    markdownCells(text.split("\n")[0]);
    bounded(() => markdownTableAt(text.split("\n"), 0));
  }
});

// The Markdown renderer (lib.js) builds DOM nodes: a small stand-in DOM is
// enough to run it in Node, and every node it makes is checked for links
// and attributes that could run script.
class Node {
  constructor(tag) { this.tagName = String(tag).toUpperCase(); this.localName = String(tag).toLowerCase(); this.children = []; this.attributes = {};
    this.style = {}; this.dataset = {}; this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false }; this._text = ""; }
  append(...nodes) { for (const node of nodes) if (node != null && node !== false) this.children.push(typeof node === "string" ? new Text(node) : node); }
  prepend(...nodes) { this.append(...nodes); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  appendChild(node) { this.append(node); return node; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }
  hasAttribute(name) { return name in this.attributes; }
  toggleAttribute(name, on) { if (on) this.attributes[name] = ""; else delete this.attributes[name]; }
  addEventListener() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return null; }
  get childNodes() { return this.children; }
  get firstChild() { return this.children[0] ?? null; }
  get lastChild() { return this.children.at(-1) ?? null; }
  get lastElementChild() { return [...this.children].reverse().find(child => child instanceof Node) ?? null; }
  set textContent(value) { this.children = []; this._text = String(value); }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(""); }
  set className(value) { this.attributes.class = String(value); }
  get className() { return this.attributes.class ?? ""; }
  set innerHTML(_value) { throw new Error("markdown() must never set innerHTML"); }
  set href(value) { this.attributes.href = String(value); }
  get href() { return this.attributes.href ?? ""; }
  *walk() { yield this; for (const child of this.children) if (child instanceof Node) yield* child.walk(); }
}
class Text { constructor(text) { this.textContent = String(text); this.nodeType = 3; } }

async function loadMarkdown() {
  // icons.js is generated by the repack; the renderer needs none of it.
  register("data:text/javascript," + encodeURIComponent(`
    export async function resolve(specifier, context, next) {
      if (specifier.endsWith("/icons.js") || specifier === "./icons.js") return { url: "data:text/javascript,export const ICONS = {};", shortCircuit: true };
      return next(specifier, context);
    }`), import.meta.url);
  const proto = { append() {}, prepend() {}, replaceChildren() {}, before() {}, after() {}, replaceWith() {} };
  Object.assign(globalThis, {
    window: globalThis, Element: function Element() {}, DocumentFragment: function DocumentFragment() {},
    CustomEvent: class { constructor(type) { this.type = type; } }, dispatchEvent() {}, location: { search: "", href: "about:lima" },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }),
    document: { createElement: tag => new Node(tag), createElementNS: (_ns, tag) => new Node(tag), createTextNode: text => new Text(text),
      createDocumentFragment: () => new Node("fragment"), addEventListener() {}, documentElement: new Node("html"), body: new Node("body"),
      querySelector: () => null, querySelectorAll: () => [] },
  });
  Object.assign(globalThis.Element.prototype, proto);
  Object.assign(globalThis.DocumentFragment.prototype, proto);
  return (await import("../overlay/lima/ui/lib.js")).markdown;
}

test("the Markdown renderer turns any text into safe nodes", async () => {
  let markdown;
  try { markdown = await loadMarkdown(); } catch (error) {
    // The renderer's page needs more of a browser than Node offers.
    assert.fail(`lib.js didn't load in the stand-in DOM: ${error.message}`);
  }
  const samples = ["# Title\n\nSome *em* and **strong** text with `code` and [a link](https://example.com).",
    "- [ ] task\n- [x] done\n  - nested\n1. one\n2. two", "> quote\n\n```js\nlet x = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |",
    "[click](javascript:alert(1)) ![img](data:text/html,<script>) <script>alert(1)</script> <img src=x onerror=alert(1)>",
    ":::columns\nleft\n:::column\nright\n:::end"];
  for (let i = 0; i < RUNS; i++) {
    const root = bounded(() => markdown(input(samples, 300), { embeds: r.next() < 0.5, breaks: r.next() < 0.5 }), 500);
    for (const node of root.walk()) {
      assert.notEqual(node.localName, "script", "never a script element");
      for (const [name, value] of Object.entries(node.attributes)) {
        assert.ok(!/^on/i.test(name), `no event handler attributes (${name})`);
        if (["href", "src"].includes(name)) assert.ok(!/^\s*(?:javascript|vbscript|data:text\/html)/i.test(value), `${name}=${value}`);
      }
    }
  }
});
