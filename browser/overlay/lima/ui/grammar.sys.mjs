/* Lima's grammar checker, the pure parts (docs/architecture/grammar.md):
 * which fields are checked, issues after an edit, applying fixes, and the
 * corrected text the system-wide card writes back. No DOM, so
 * browser/tests/grammar.test.mjs runs them in Node. Offsets are UTF-16 code
 * units, as Harper (over LSP) and the DOM both count them. */

/** Text inputs Lima checks; never passwords, numbers, emails or addresses. */
const TEXT_TYPES = new Set(["text", "search", ""]);
export const MAX_TEXT = 20000;
export const MIN_TEXT = 3;

/** Whether a field is one to check, from plain facts about it:
 * { tag, type, editable, spellcheck, autocomplete, readOnly, disabled, length }. */
export function checkable(field) {
  if (!field || field.readOnly || field.disabled) return false;
  // Pages turn spellchecking off for code editors and the like; so do we.
  if (field.spellcheck === false) return false;
  if (/^(off|one-time-code|cc-|username|email|tel|url|current-password|new-password)/i.test(field.autocomplete ?? "") && field.tag === "input") return false;
  if (field.tag === "textarea") return true;
  if (field.tag === "input") return TEXT_TYPES.has(String(field.type ?? "").toLowerCase());
  return !!field.editable;
}

/** Issues still worth showing after the text went from `before` to
 * `after`: those before the change stay, those after it shift, and any the
 * change touched go until the next check. */
export function shiftIssues(issues, before, after) {
  if (before === after) return issues;
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endBefore = before.length, endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) { endBefore--; endAfter--; }
  const delta = endAfter - endBefore;
  return issues.flatMap(issue => {
    const end = issue.start + issue.length;
    if (end <= start) return [issue];
    if (issue.start >= endBefore) return [{ ...issue, start: issue.start + delta }];
    return [];
  });
}

/** The issue under a caret or click, if any. */
export function issueAt(issues, offset) {
  return issues.find(issue => offset >= issue.start && offset <= issue.start + issue.length) ?? null;
}

/** The text with one fix made. */
export function applyFix(text, issue, replacement) {
  return text.slice(0, issue.start) + replacement + text.slice(issue.start + issue.length);
}

/** The text with every chosen fix made ({ index: replacement }), from the
 * end so earlier offsets hold; overlapping fixes keep the first. */
export function applyChosen(text, issues, chosen) {
  const picked = issues.map((issue, index) => ({ issue, replacement: chosen[index] }))
    .filter(item => typeof item.replacement === "string")
    .sort((a, b) => a.issue.start - b.issue.start);
  const kept = [];
  for (const item of picked) {
    const last = kept.at(-1);
    if (!last || item.issue.start >= last.issue.start + last.issue.length) kept.push(item);
  }
  return kept.reverse().reduce((value, item) => applyFix(value, item.issue, item.replacement), text);
}

/** Words you told Lima to ignore don't come back (Harper flags names and
 * jargon as spelling). */
export function withoutIgnored(issues, text, ignored) {
  if (!ignored?.size) return issues;
  return issues.filter(issue => !ignored.has(text.slice(issue.start, issue.start + issue.length).toLowerCase()));
}

/** A short label for an issue's kind ("Spelling", "Grammar"…). */
export function kindLabel(issue) {
  const kind = String(issue?.kind ?? "");
  if (/spell/i.test(kind)) return "Spelling";
  if (/repeat|repetition/i.test(kind)) return "Repeated word";
  if (/capital/i.test(kind)) return "Capitalization";
  if (/punctuat|comma|space/i.test(kind)) return "Punctuation";
  if (/style|wordy|redundan/i.test(kind)) return "Style";
  return "Grammar";
}
