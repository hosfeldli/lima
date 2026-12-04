/* Web highlights: where a passage is on a page, described the way W3C Web
 * Annotation selectors describe it, and found again when the page has
 * changed. Pure (no DOM), so `browser/tests` runs it in Node.
 *
 * A selector is { exact, prefix, suffix, start, end }: a TextQuoteSelector
 * (the passage with up to 32 characters either side) and a
 * TextPositionSelector (its offsets in the page's text). Anchoring tries the
 * position, then every exact occurrence scored by its context, then a fuzzy
 * match that tolerates small edits. */

const CONTEXT = 32;

/** The address a page's highlights belong to: http(s) only, without the
 * fragment. Null for anything else (private pages never get this far). */
export function pageKey(url) {
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) return null;
    parsed.hash = "";
    return parsed.href;
  } catch { return null; }
}

/** The selector for `text.slice(start, end)`. */
export function describe(text, start, end) {
  return {
    exact: text.slice(start, end),
    prefix: text.slice(Math.max(0, start - CONTEXT), start),
    suffix: text.slice(end, end + CONTEXT),
    start, end,
  };
}

/** How many characters `a` and `b` share at their ends (`fromEnd`) or starts. */
function shared(a, b, fromEnd) {
  let n = 0;
  const max = Math.min(a.length, b.length);
  while (n < max && (fromEnd ? a[a.length - 1 - n] === b[b.length - 1 - n] : a[n] === b[n])) n++;
  return n;
}

function contextScore(text, at, selector) {
  const before = text.slice(Math.max(0, at - CONTEXT), at);
  const after = text.slice(at + selector.exact.length, at + selector.exact.length + CONTEXT);
  const context = shared(before, selector.prefix ?? "", true) + shared(after, selector.suffix ?? "", false);
  // Nearer the old position breaks ties.
  return context - Math.abs(at - (selector.start ?? at)) / Math.max(1, text.length);
}

/** Where `selector` is in `text` now: { start, end, how } with `how` one of
 * "position", "quote" or "fuzzy", or null when it can't be found. */
export function anchor(text, selector) {
  const exact = selector?.exact ?? "";
  if (!exact || !text) return null;
  const { start, end } = selector;
  if (Number.isInteger(start) && text.slice(start, end) === exact) return { start, end, how: "position" };
  let best = null;
  for (let at = text.indexOf(exact), count = 0; at !== -1 && count < 2000; at = text.indexOf(exact, at + 1), count++) {
    const score = contextScore(text, at, selector);
    if (!best || score > best.score) best = { at, score };
  }
  if (best) return { start: best.at, end: best.at + exact.length, how: "quote" };
  const found = exact.length <= 64 ? approximate(text, exact, selector) : chunked(text, exact, selector);
  return found ? { ...found, how: "fuzzy" } : null;
}

/** Edit distance between two strings (short ones). */
export function distance(a, b) {
  if (!a.length || !b.length) return Math.max(a.length, b.length);
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return previous[b.length];
}

/* Short passages: the substring with the fewest edits (Sellers), allowing
 * about one edit in five characters. */
function approximate(text, exact, selector) {
  if (text.length > 400_000) return null;
  const limit = Math.max(1, Math.floor(exact.length / 5));
  const m = exact.length;
  let column = Array.from({ length: m + 1 }, (_, i) => i);
  const ends = [];
  for (let j = 1; j <= text.length; j++) {
    const next = [0];
    for (let i = 1; i <= m; i++) next[i] = Math.min(column[i] + 1, next[i - 1] + 1, column[i - 1] + (exact[i - 1] === text[j - 1] ? 0 : 1));
    column = next;
    if (column[m] <= limit) ends.push({ end: j, cost: column[m] });
  }
  if (!ends.length) return null;
  const lowest = Math.min(...ends.map(entry => entry.cost));
  let best = null;
  for (const { end, cost } of ends) {
    if (cost !== lowest) continue;
    // The start that makes the cheapest match ending here.
    let pick = null;
    for (let from = Math.max(0, end - m - limit); from <= end - Math.max(1, m - limit); from++) {
      const d = distance(text.slice(from, end), exact);
      if (d === cost && (!pick || end - from > pick.end - pick.start)) pick = { start: from, end };
    }
    if (!pick) continue;
    const score = contextScore(text, pick.start, selector);
    if (!best || score > best.score) best = { ...pick, score };
  }
  return best ? { start: best.start, end: best.end } : null;
}

/* Long passages: pieces of 16 characters vote for where the passage
 * starts; the winner must collect a third of the votes and read at least
 * three-quarters the same. */
function chunked(text, exact, selector) {
  const size = 16;
  const votes = new Map();
  let pieces = 0;
  for (let offset = 0; offset + size <= exact.length; offset += size) {
    pieces++;
    const piece = exact.slice(offset, offset + size);
    for (let at = text.indexOf(piece), count = 0; at !== -1 && count < 50; at = text.indexOf(piece, at + 1), count++) {
      const start = at - offset;
      // Nearby starts (an insertion or deletion shifts them) vote together.
      const key = Math.round(start / 8);
      const entry = votes.get(key) ?? { count: 0, starts: [] };
      entry.count++;
      entry.starts.push(start);
      votes.set(key, entry);
    }
  }
  let winner = null;
  for (const entry of votes.values()) if (!winner || entry.count > winner.count) winner = entry;
  if (!winner || winner.count < Math.max(2, pieces / 3)) return null;
  const start = Math.max(0, Math.min(...winner.starts));
  // The end: where the passage's last piece is, or its length on.
  const tail = exact.slice(-size);
  const tailAt = text.indexOf(tail, start);
  const end = tailAt !== -1 && tailAt - start < exact.length * 1.5 ? tailAt + size : Math.min(text.length, start + exact.length);
  const found = text.slice(start, end);
  if (found.length > 4000 || exact.length > 4000) return similarEnough(found, exact) ? { start, end } : null;
  return 1 - distance(found, exact) / Math.max(found.length, exact.length) >= 0.75 ? { start, end } : null;
}

/** For very long passages: the share of 4-letter shingles they have in common. */
function similarEnough(a, b) {
  const grams = text => { const set = new Set(); for (let i = 0; i + 4 <= text.length; i++) set.add(text.slice(i, i + 4)); return set; };
  const x = grams(a), y = grams(b);
  let common = 0;
  for (const gram of x) if (y.has(gram)) common++;
  return common / Math.max(1, Math.max(x.size, y.size)) >= 0.75;
}

/** A link that opens the page at the passage (a text fragment), for notes
 * made from highlights. */
export function fragmentLink(page, exact) {
  const words = String(exact).trim().split(/\s+/);
  const encode = value => encodeURIComponent(value).replace(/-/g, "%2D");
  const fragment = words.length > 8 ? `${encode(words.slice(0, 4).join(" "))},${encode(words.slice(-4).join(" "))}` : encode(words.join(" "));
  return `${page}#:~:text=${fragment}`;
}
