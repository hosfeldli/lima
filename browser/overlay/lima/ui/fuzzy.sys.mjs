/* Fuzzy matching for the note switcher (⌘P): the letters you type, in
 * order, anywhere in a title, with word starts and runs scoring higher.
 * Pure: `browser/tests` runs it in Node. */

const fold = text => String(text ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** How well `query` matches `text`: null when its letters aren't all there
 * in order, otherwise a score (higher is better) and the matched positions. */
export function fuzzyMatch(query, text) {
  const q = fold(query).replace(/\s+/g, "");
  const t = fold(text);
  if (!q) return { score: 0, positions: [] };
  // A plain substring is the best match: earlier and at a word start, better.
  const at = t.indexOf(fold(query).trim());
  if (at >= 0 && fold(query).trim()) {
    const length = fold(query).trim().length;
    const start = at === 0 ? 40 : /[\s\-_/.(]/.test(t[at - 1]) ? 25 : 0;
    return { score: 100 + start + length * 4 - at * 0.5 - (t.length - length) * 0.05, positions: Array.from({ length }, (_, i) => at + i) };
  }
  const positions = [];
  let score = 0, from = 0, run = 0;
  for (const char of q) {
    const found = t.indexOf(char, from);
    if (found < 0) return null;
    const wordStart = found === 0 || /[\s\-_/.(]/.test(t[found - 1]);
    run = positions.length && found === positions.at(-1) + 1 ? run + 1 : 0;
    score += 1 + (wordStart ? 6 : 0) + run * 3 - Math.min(found - from, 10) * 0.3;
    positions.push(found);
    from = found + 1;
  }
  return { score: score - t.length * 0.02, positions };
}

/** Notes for the switcher: with no query, the ones you opened or edited
 * most recently first; with a query, the best matches, recent ones first
 * among close scores. `recent` is note ids, most recent first. */
export function rankNotes(notes, query, { recent = [], limit = 50 } = {}) {
  const live = (notes ?? []).filter(note => !note.trashed);
  const recency = id => { const at = recent.indexOf(id); return at === -1 ? Infinity : at; };
  const byTime = (a, b) => recency(a.id) - recency(b.id) || (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0);
  if (!String(query ?? "").trim()) return live.sort(byTime).slice(0, limit).map(note => ({ note, positions: [] }));
  const scored = [];
  for (const note of live) {
    const title = note.title || "Untitled";
    const match = fuzzyMatch(query, title) ?? (note.folder ? fuzzyMatch(query, `${note.folder} ${title}`) : null);
    if (!match) continue;
    // Recently used notes win close calls.
    const boost = recency(note.id) === Infinity ? 0 : Math.max(0, 8 - recency(note.id));
    scored.push({ note, positions: fuzzyMatch(query, title)?.positions ?? [], score: match.score + boost });
  }
  return scored.sort((a, b) => b.score - a.score || byTime(a.note, b.note)).slice(0, limit).map(({ note, positions }) => ({ note, positions }));
}

/** Remembers a note as just opened: most recent first, at most 30. */
export const rememberNote = (recent, id) => [id, ...(recent ?? []).filter(entry => entry !== id)].slice(0, 30);
