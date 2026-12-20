import assert from "node:assert/strict";
import test from "node:test";
import { applyChosen, applyFix, checkable, issueAt, kindLabel, shiftIssues, withoutIgnored } from "../overlay/lima/ui/grammar.sys.mjs";

const text = "This are a test of teh checker.";
const issues = [
  { start: 5, length: 3, message: "Use is", kind: "Agreement", replacements: ["is"] },
  { start: 19, length: 3, message: "Did you mean the?", kind: "Spelling", replacements: ["the"] },
];

test("only ordinary text fields are checked", () => {
  assert.ok(checkable({ tag: "textarea" }));
  assert.ok(checkable({ tag: "input", type: "text" }));
  assert.ok(checkable({ tag: "div", editable: true }));
  for (const type of ["password", "email", "number", "url"]) assert.ok(!checkable({ tag: "input", type }), type);
  assert.ok(!checkable({ tag: "textarea", spellcheck: false }), "code editors turn spellcheck off");
  assert.ok(!checkable({ tag: "input", type: "text", autocomplete: "username" }));
  assert.ok(!checkable({ tag: "textarea", readOnly: true }));
  assert.ok(!checkable({ tag: "div", editable: false }));
});

test("fixes apply at UTF-16 offsets, and chosen fixes apply together", () => {
  assert.equal(applyFix(text, issues[0], "is"), "This is a test of teh checker.");
  assert.equal(applyChosen(text, issues, { 0: "is", 1: "the" }), "This is a test of the checker.");
  assert.equal(applyChosen(text, issues, { 1: "the" }), "This are a test of the checker.");
  const emoji = "🙂 teh end";
  assert.equal(applyFix(emoji, { start: 3, length: 3 }, "the"), "🙂 the end");
});

test("issues follow an edit, and ones it touched wait for the next check", () => {
  const typed = "Well, " + text;
  assert.deepEqual(shiftIssues(issues, text, typed).map(issue => issue.start), [11, 25]);
  const fixed = applyFix(text, issues[0], "is");
  const after = shiftIssues(issues, text, fixed);
  assert.equal(after.length, 1);
  assert.equal(fixed.slice(after[0].start, after[0].start + after[0].length), "teh");
  assert.equal(issueAt(issues, 20)?.kind, "Spelling");
  assert.equal(issueAt(issues, 12), null);
});

test("ignored words stay quiet and kinds read plainly", () => {
  assert.deepEqual(withoutIgnored(issues, text, new Set(["teh"])).map(issue => issue.start), [5]);
  assert.equal(kindLabel(issues[1]), "Spelling");
  assert.equal(kindLabel(issues[0]), "Grammar");
  assert.equal(kindLabel({ kind: "RepeatedWords" }), "Repeated word");
});
