/* Fuzz and property tests: thousands of generated inputs (from a fixed seed,
 * so a failure repeats) for the note format, Folder Rules, the calculator,
 * table formulas and the link cleaner. Each checks a property that must
 * hold for every input, not one example: nothing throws, round trips are
 * stable, and answers agree with an independent model. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { calculate, evaluate } from "../overlay/lima/ui/calculator.sys.mjs";
import { matchesFolderRule, normalizeFolderRule, pickRule, ruleSpecificity } from "../overlay/lima/ui/folder-rules.sys.mjs";
import { cleanLink, TRACKING_PARAMS } from "../overlay/lima/ui/formatter.sys.mjs";
import { parseNote, SCHEMA_SPEC, serializeNote } from "../overlay/lima/ui/note-format.sys.mjs";
import { CalcGraph } from "../overlay/lima/ui/calc-graph.sys.mjs";
import { evaluateTable } from "../overlay/lima/ui/rich-content.js";

const RUNS = Number(process.env.LIMA_FUZZ_RUNS ?? 400);

/** A small seeded generator (mulberry32). */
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
  return { next, int, pick };
}

// MARK: Note format

// Pages have Web Crypto; Yjs (in the same bundle) reads it as it loads.
const sandbox = vm.createContext({ console, crypto: globalThis.crypto, navigator: undefined, document: undefined });
vm.runInContext(readFileSync(new URL("../overlay/lima/ui/vendor/prosemirror.js", import.meta.url), "utf8"), sandbox);
const PM = vm.runInContext("LimaProseMirror", sandbox);
const schema = new PM.Schema(SCHEMA_SPEC);
const open = markdown => {
  const parsed = parseNote(markdown);
  const nodes = parsed.blocks.map(block => schema.nodeFromJSON(block.json));
  const doc = schema.node("doc", null, nodes.length ? nodes : [schema.node("paragraph")]);
  doc.check();
  return { parsed, nodes, doc };
};

function noteSource(r) {
  const words = ["plan", "Lima", "x", "*bold*", "**strong**", "`code`", "[[Link]]", "[a](https://a.example/)", "{{n := 3}}", "{{n * 2}}",
    "~~gone~~", "é", "😀", "a|b", "\\", "#", "_", "<b>", "&amp;", "![p](lima-attachment:abc)", "  "];
  const line = () => Array.from({ length: r.int(0, 6) }, () => r.pick(words)).join(" ");
  const blocks = [
    () => line(), () => `# ${line()}`, () => `## ${line()}`, () => `- ${line()}\n- ${line()}`, () => `1. ${line()}\n2. ${line()}`,
    () => `- [ ] ${line()}\n- [x] ${line()}`, () => `> ${line()}`, () => "```js\n" + line() + "\n```", () => "---",
    () => `| A | B |\n| --- | --- |\n| ${line().replace(/\|/g, "")} | =A2 |`, () => "```calculator\n{\"title\": \"T\", \"rows\": []}\n```",
    () => `  - ${line()}`, () => "\t" + line(), () => r.pick(["\r\n", "\n\n\n", "```", "|", "- [", "{{", "[["]),
  ];
  return Array.from({ length: r.int(0, 8) }, () => r.pick(blocks)()).join(r.pick(["\n\n", "\n", "\r\n\r\n"]));
}

test("any Markdown opens as a valid document and saves back unchanged without edits", () => {
  const r = rng(0x11a);
  for (let i = 0; i < RUNS; i++) {
    const markdown = noteSource(r);
    let opened;
    assert.doesNotThrow(() => { opened = open(markdown); }, `parse: ${JSON.stringify(markdown)}`);
    const { parsed, nodes, doc } = opened;
    assert.equal(serializeNote(doc, parsed, nodes), markdown, `untouched round trip: ${JSON.stringify(markdown)}`);
    // A fresh save is a fixed point: saving what it wrote writes the same again.
    const fresh = serializeNote(doc);
    assert.equal(serializeNote(open(fresh).doc), fresh, `fresh save is stable: ${JSON.stringify(markdown)}`);
  }
});

test("random bytes never break the note parser", () => {
  const r = rng(7);
  const alphabet = "ab #*_`[]()!|-{}:=<>\n\r\t\\~>1.$%😀é";
  for (let i = 0; i < RUNS; i++) {
    const text = Array.from({ length: r.int(0, 120) }, () => alphabet[r.int(0, alphabet.length - 1)]).join("");
    assert.doesNotThrow(() => open(text), JSON.stringify(text));
  }
});

// MARK: Folder Rules

const HOSTS = ["example.com", "docs.example.com", "a.b.example.com", "example.org", "github.com", "gist.github.com", "xn--bcher-kva.example"];

test("a domain rule matches exactly its site and the sites under it", () => {
  const r = rng(42);
  for (let i = 0; i < RUNS; i++) {
    const domain = r.pick(HOSTS), host = r.pick(HOSTS);
    const rule = normalizeFolderRule({ domain: r.pick([domain, domain.toUpperCase(), `${domain}.`]) });
    const url = `${r.pick(["https", "http"])}://${r.pick([host, host.toUpperCase()])}/${r.pick(["", "a", "a/b?c=1"])}`;
    const expected = host === domain || host.endsWith(`.${domain}`);
    assert.equal(matchesFolderRule({ url, title: "t" }, rule), expected, `${url} vs ${domain}`);
    // Never a non-web page, whatever the rule.
    assert.equal(matchesFolderRule({ url: `file:///${host}/x`, title: "" }, rule), false);
  }
});

test("URL patterns are wildcards, never regular expressions, and stay fast", () => {
  const r = rng(99);
  const parts = ["https://", "example.com", "/", "*", "a", ".", "(", "+", "?", "[", "**", "x=1"];
  for (let i = 0; i < RUNS; i++) {
    const address = Array.from({ length: r.int(1, 8) }, () => r.pick(parts)).join("");
    let rule;
    try { rule = normalizeFolderRule({ address }); } catch { continue; }
    const url = `https://example.com/${"a".repeat(r.int(0, 2000))}`;
    const start = performance.now();
    const matched = matchesFolderRule({ url, title: "" }, rule);
    assert.ok(performance.now() - start < 50, `pattern ${address} took too long`);
    // A pattern without * matches only that exact address.
    if (!address.includes("*")) assert.equal(matched, url === address);
    // A pattern that's only the URL itself with * between every piece still matches it.
  }
  assert.equal(matchesFolderRule({ url: "https://example.com/aaaa", title: "" }, normalizeFolderRule({ address: "https://example.com/*a*a*a*" })), true);
});

test("an exception always wins, and the narrowest rule is chosen", () => {
  const r = rng(5);
  for (let i = 0; i < RUNS; i++) {
    const host = r.pick(HOSTS);
    const word = r.pick(["draft", "invoice", "travel"]);
    const rule = normalizeFolderRule({ domain: host, except: word });
    assert.equal(matchesFolderRule({ url: `https://${host}/`, title: `My ${word} page` }, rule), false);
    const rules = Array.from({ length: r.int(1, 4) }, (_, n) => ({ folder: n, rule: normalizeFolderRule(r.pick([{ domain: host }, { title: word }, { address: `https://${host}/*` }])) }));
    const { chosen, conflict } = pickRule(rules);
    const best = Math.max(...rules.map(item => ruleSpecificity(item.rule)));
    const tied = rules.filter(item => ruleSpecificity(item.rule) === best).length;
    if (tied > 1) assert.equal(chosen, null, "equally narrow rules file nothing");
    else assert.equal(ruleSpecificity(chosen.rule), best);
    if (rules.length === 1) assert.equal(conflict, null);
  }
});

// MARK: Calculator

/** An expression and its value, built together so the value is known. */
function expression(r, depth = 0) {
  if (depth > 3 || r.next() < 0.3) {
    const value = r.int(0, 999) / r.pick([1, 1, 10, 100]);
    return [String(value), value];
  }
  const [a, x] = expression(r, depth + 1), [b, y] = expression(r, depth + 1);
  const op = r.pick(["+", "-", "*", "/"]);
  if (op === "/" && y === 0) return [`(${a}) + (${b})`, x + y];
  const value = { "+": x + y, "-": x - y, "*": x * y, "/": x / y }[op];
  return [`(${a}) ${op} (${b})`, value];
}

test("the calculator agrees with arithmetic on generated sums", () => {
  const r = rng(2026);
  let checked = 0;
  for (let i = 0; i < RUNS; i++) {
    const [text, expected] = expression(r);
    if (text.length > 200 || !Number.isFinite(expected) || Math.abs(expected) > 1e12) continue;
    const value = calculate(text);
    if (value === null) continue; // a lone literal isn't a sum
    checked++;
    assert.ok(Math.abs(value - expected) <= 1e-9 * Math.max(1, Math.abs(expected)), `${text} = ${value}, expected ${expected}`);
  }
  assert.ok(checked > RUNS / 2, `only ${checked} expressions were checked`);
});

test("the calculator never throws or hangs on junk", () => {
  const r = rng(3);
  const pieces = ["1", "2.5", "+", "-", "*", "/", "^", "(", ")", "%", "sqrt", "pi", "e", " ", "in", "hex", "km", "to", "mi", "$", ",", "!", "1e999", "0x", "0b2"];
  for (let i = 0; i < RUNS * 2; i++) {
    const text = Array.from({ length: r.int(0, 30) }, () => r.pick(pieces)).join(r.pick(["", " "]));
    const start = performance.now();
    let result;
    assert.doesNotThrow(() => { result = evaluate(text); }, text);
    assert.ok(performance.now() - start < 50, `${text} took too long`);
    if (result) assert.ok(Number.isFinite(result.value), `${text} gave ${result.value}`);
  }
});

// MARK: Table formulas

test("incremental recalculation always matches a calculation from scratch", () => {
  const r = rng(11);
  for (let run = 0; run < RUNS / 4; run++) {
    const width = r.int(2, 4), height = r.int(2, 6);
    const letters = "ABCD".slice(0, width);
    const cell = () => r.next() < 0.6 ? String(r.int(-9, 9)) : `=${r.pick([...letters])}${r.int(2, height + 1)} ${r.pick(["+", "*", "-"])} ${r.int(1, 3)}`;
    const rows = [Array.from({ length: width }, (_, c) => `H${c}`), ...Array.from({ length: height }, () => Array.from({ length: width }, cell))];
    const graph = new CalcGraph();
    evaluateTable(rows, {}, graph);
    for (let edit = 0; edit < 6; edit++) {
      rows[r.int(1, height)][r.int(0, width - 1)] = cell();
      const live = evaluateTable(rows, {}, graph);
      const fresh = evaluateTable(rows, {});
      assert.deepEqual(live.values, fresh.values, JSON.stringify(rows));
      assert.deepEqual(live.errors.map(row => row.map(error => error?.startsWith("Circular") ?? error)),
        fresh.errors.map(row => row.map(error => error?.startsWith("Circular") ?? error)), JSON.stringify(rows));
    }
  }
});

// MARK: Link cleaner

test("cleaning a link removes only tracking parameters, and cleaning twice changes nothing", () => {
  const r = rng(8);
  const tracking = ["utm_source", "utm_medium", "fbclid", "gclid", "msclkid", "mc_eid", "_ga", "igshid"];
  const kept = ["id", "q", "page", "ref", "si", "utm", "tag", "v"];
  for (let i = 0; i < RUNS; i++) {
    const params = Array.from({ length: r.int(0, 6) }, () => [r.pick([...tracking, ...kept]), r.pick(["1", "a b", "é", "", "x&y"])]);
    const url = new URL(`https://${r.pick(HOSTS)}/${r.pick(["", "p", "a/b"])}`);
    for (const [key, value] of params) url.searchParams.append(key, value);
    if (r.next() < 0.3) url.hash = r.pick(["top", "utm_source=x", "a?b"]);
    const out = cleanLink(url.href);
    const cleaned = new URL(out.url);
    assert.deepEqual([...cleaned.searchParams.keys()].filter(key => TRACKING_PARAMS.test(key)), [], out.url);
    assert.deepEqual([...cleaned.searchParams].filter(([key]) => !TRACKING_PARAMS.test(key)), [...url.searchParams].filter(([key]) => !TRACKING_PARAMS.test(key)));
    assert.equal(cleaned.hash, url.hash, "the fragment stays");
    assert.equal(cleaned.host + cleaned.pathname, url.host + url.pathname);
    assert.equal(cleanLink(out.url).url, out.url, "cleaning is idempotent");
    assert.deepEqual(new Set(out.removed), new Set(params.map(([key]) => key).filter(key => TRACKING_PARAMS.test(key))));
  }
  assert.equal(cleanLink("not a link"), null);
});
