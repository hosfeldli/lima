/* The visual revision diff: what changed inside a paragraph, word by word.
 * The runtime splits two versions into paragraphs and pairs them
 * (NoteRevisions.swift, `notes.revisionDiff`), so a restore and an app over
 * MCP (`notes_revisions`, `notes_restore_paragraph`) see the same pieces;
 * this marks the words. Pure: `browser/tests` runs it in Node. */

/** Words and the spaces between them, as tokens. */
export const tokens = text => String(text ?? "").match(/\s+|[\p{L}\p{N}_'’-]+|[^\s\p{L}\p{N}]/gu) ?? [];

/** Word by word, what changed from `before` to `after`:
 * [{ kind: "same" | "added" | "removed", text }], neighbours of a kind merged. */
export function wordDiff(before, after) {
  const a = tokens(before), b = tokens(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const midA = a.slice(start, endA), midB = b.slice(start, endB);
  const out = [];
  const push = (kind, text) => {
    if (!text) return;
    if (out.at(-1)?.kind === kind) out.at(-1).text += text;
    else out.push({ kind, text });
  };
  push("same", a.slice(0, start).join(""));
  if (midA.length * midB.length > 1_000_000) {
    push("removed", midA.join(""));
    push("added", midB.join(""));
  } else {
    const table = Array.from({ length: midA.length + 1 }, () => new Uint32Array(midB.length + 1));
    for (let i = midA.length - 1; i >= 0; i--) {
      for (let j = midB.length - 1; j >= 0; j--) table[i][j] = midA[i] === midB[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
    let i = 0, j = 0;
    while (i < midA.length || j < midB.length) {
      if (i < midA.length && j < midB.length && midA[i] === midB[j]) { push("same", midA[i]); i++; j++; }
      // What went comes before what replaced it.
      else if (i < midA.length && (j >= midB.length || table[i + 1][j] >= table[i][j + 1])) push("removed", midA[i++]);
      else push("added", midB[j++]);
    }
  }
  push("same", a.slice(endA).join(""));
  return out;
}

/** How much of a paragraph changed, 0–1, so small edits read as edits and
 * rewrites as a removed and an added paragraph. */
export function changeRatio(before, after) {
  const parts = wordDiff(before, after);
  const changed = parts.filter(part => part.kind !== "same").reduce((sum, part) => sum + part.text.trim().length, 0);
  const total = Math.max(1, String(before ?? "").trim().length + String(after ?? "").trim().length);
  return Math.min(1, changed / total);
}

/** A hunk's one-line summary for the list: "Changed", "Added" or "Removed"
 * and the first words. */
export function hunkLabel(hunk) {
  const words = String(hunk.after ?? hunk.before ?? "").replace(/\s+/g, " ").trim();
  const verb = { changed: "Changed", added: "Added", removed: "Removed" }[hunk.kind] ?? "Same";
  return `${verb}: ${words.length > 60 ? `${words.slice(0, 59)}…` : words || "an empty line"}`;
}
