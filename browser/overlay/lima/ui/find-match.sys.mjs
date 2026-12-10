/* Find (⌘F): the matching behind Lima's find pill, shared by web pages
 * (LimaFindChild), notes (note-find.js), find in all tabs and the tests.
 *
 * Four switches, remembered per site (LimaFind):
 *   caseSensitive  "Aa"   Apple ≠ apple
 *   wholeWord      "W"    "cat" doesn't find "concatenate"
 *   regex          ".*"   the query is a JavaScript regular expression
 *   ignoreAccents  "é=e"  "resume" finds "résumé" (on by default, as in Safari)
 *
 * Offsets are always in the original text, so a match maps straight back to
 * the page, the PDF or the note it came from. Nothing here keeps any text. */
import { linkTarget } from "./markdown-link.sys.mjs";

export const DEFAULT_OPTIONS = Object.freeze({ caseSensitive: false, wholeWord: false, regex: false, ignoreAccents: true });
export const OPTION_NAMES = Object.freeze(["caseSensitive", "wholeWord", "regex", "ignoreAccents"]);
/** More than this many matches shows as "2000+". */
export const MATCH_LIMIT = 2000;

/** Only the four known switches, as booleans, defaults filled in. */
export function normalizeOptions(options = {}) {
  const out = {};
  for (const name of OPTION_NAMES) out[name] = typeof options?.[name] === "boolean" ? options[name] : DEFAULT_OPTIONS[name];
  return out;
}

const MARK = /\p{M}/u;

/** `text` without accents and other combining marks ("Résumé" → "Resume"),
 * with `map[i]`, the original offset of folded character i, and
 * `map[folded.length] === text.length`. Letters that decompose
 * (é, ñ, å, ﬁ stays ﬁ) lose only their marks. */
export function foldAccents(text) {
  const source = String(text ?? "");
  // Plain ASCII has nothing to fold: the common case costs one test.
  if (!/[^\u0000-\u007f]/.test(source)) {
    return { text: source, map: null };
  }
  let folded = "";
  const map = [];
  for (let i = 0; i < source.length;) {
    const code = source.codePointAt(i);
    const char = String.fromCodePoint(code);
    const width = char.length;
    let base = char;
    if (code > 0x7f) base = [...char.normalize("NFD")].filter(part => !MARK.test(part)).join("");
    for (let j = 0; j < base.length; j++) {
      folded += base[j];
      map.push(i);
    }
    i += width;
  }
  map.push(source.length);
  return { text: folded, map };
}

/** The original offset for a folded one. */
const unfold = (map, offset) => (map ? map[offset] : offset);
/** The original end for a folded end: just past the original character
 * that gave the last folded one (all of it, when it folded to several). */
function unfoldEnd(map, end) {
  if (!map) return end;
  let next = end;
  while (next < map.length - 1 && map[next] === map[end - 1]) next++;
  return map[next];
}

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const WORD = "[\\p{L}\\p{N}_]";

/** The regular expression for a query, or { error } for a regex that doesn't
 * compile. Accents are folded from the query as they are from the text. */
export function compileQuery(query, options = {}) {
  const opts = normalizeOptions(options);
  let source = String(query ?? "");
  if (!source) return { regexp: null, options: opts };
  if (opts.ignoreAccents) source = foldAccents(source).text;
  // A space in a plain find matches any run of spaces and line breaks, as
  // the page shows them (a page's source wraps lines where you see one space).
  let pattern = opts.regex ? source : escape(source).replace(/\s+/g, "\\s+");
  if (opts.wholeWord) pattern = `(?<!${WORD})(?:${pattern})(?!${WORD})`;
  const flags = `gu${opts.caseSensitive ? "" : "i"}${opts.regex ? "m" : ""}`;
  try {
    return { regexp: new RegExp(pattern, flags), options: opts };
  } catch (error) {
    // A pattern valid without the u flag (such as "\-") still works.
    if (opts.regex) {
      try { return { regexp: new RegExp(pattern.replace(/\\p\{[^}]*\}/g, "\\w"), flags.replace("u", "")), options: opts }; } catch {}
    }
    return { regexp: null, options: opts, error: String(error?.message ?? error).replace(/^Invalid regular expression: /, "") };
  }
}

/** Every match of `query` in `text`, as { start, end } in `text`'s offsets.
 * Empty matches (a regex like "a*") are skipped. */
export function findMatches(text, query, options = {}, { limit = MATCH_LIMIT } = {}) {
  const compiled = typeof query === "object" && query?.regexp !== undefined ? query : compileQuery(query, options);
  const { regexp } = compiled;
  if (!regexp || !text) return [];
  const original = String(text);
  const { text: haystack, map } = compiled.options.ignoreAccents ? foldAccents(original) : { text: original, map: null };
  const matches = [];
  regexp.lastIndex = 0;
  for (let found; (found = regexp.exec(haystack)) && matches.length < limit;) {
    if (!found[0].length) {
      regexp.lastIndex = found.index + 1;
      continue;
    }
    const start = unfold(map, found.index);
    const end = unfoldEnd(map, found.index + found[0].length);
    matches.push({ start, end });
  }
  return matches;
}

/** What a replace puts in place of one match: the replacement as typed, or
 * for a regex, with $1, $& and $<name> filled in from that match. */
export function replacementFor(matchText, query, options, replacement) {
  const opts = normalizeOptions(options);
  const text = String(replacement ?? "");
  if (!opts.regex) return text;
  const { regexp } = compileQuery(query, { ...opts, ignoreAccents: false });
  if (!regexp) return text;
  const single = new RegExp(regexp.source, regexp.flags.replace("g", ""));
  return single.test(matchText) ? matchText.replace(single, text) : text;
}

// MARK: Pages as text

/** Text pieces joined in order, with a line break between pieces from
 * different blocks so a match never runs from one paragraph into the next.
 * Returns the text and each piece's start, for `locate`. */
export function joinSegments(segments) {
  let text = "";
  const starts = [];
  let lastBlock;
  for (const segment of segments) {
    const value = String(segment.text ?? "");
    if (text && segment.block !== lastBlock && !text.endsWith("\n")) text += "\n";
    lastBlock = segment.block;
    starts.push(text.length);
    text += value;
  }
  return { text, starts };
}

/** Which piece an offset falls in, and where in it: [index, offset]. An
 * offset at a piece's end belongs to that piece when `end` is set (so a
 * match ending a text node ends there, not at the next one's start). */
export function locate(starts, lengths, offset, end = false) {
  let low = 0;
  let high = starts.length - 1;
  let found = 0;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (end ? starts[mid] < offset : starts[mid] <= offset) { found = mid; low = mid + 1; } else high = mid - 1;
  }
  const local = offset - starts[found];
  // A start on the line break between pieces moves to the next piece.
  if (!end && local >= lengths[found] && found + 1 < starts.length) return [found + 1, 0];
  return [found, Math.min(Math.max(0, local), lengths[found])];
}

const space = text => text.replace(/\s+/g, " ");

/** The words around a match, for the result list: { before, match, after },
 * cut at word boundaries with "…" where text was left out. */
export function snippet(text, start, end, radius = 48) {
  const source = String(text ?? "");
  let from = Math.max(0, start - radius);
  let to = Math.min(source.length, end + radius);
  // Not across a paragraph.
  const breakBefore = source.lastIndexOf("\n", start - 1);
  if (breakBefore >= from) from = breakBefore + 1;
  const breakAfter = source.indexOf("\n", end);
  if (breakAfter !== -1 && breakAfter < to) to = breakAfter;
  if (from > 0 && from > breakBefore + 1) {
    const cut = source.indexOf(" ", from);
    if (cut !== -1 && cut < start) from = cut + 1;
  }
  if (to < source.length && to !== breakAfter) {
    const cut = source.lastIndexOf(" ", to);
    if (cut > end) to = cut;
  }
  const lead = from > 0 && source[from - 1] !== "\n" ? "…" : "";
  const tail = to < source.length && source[to] !== "\n" ? "…" : "";
  return {
    before: lead + space(source.slice(from, start)).trimStart(),
    match: space(source.slice(start, end)),
    after: space(source.slice(end, to)).trimEnd() + tail,
  };
}

/** The sentence a match is in (for Save Matches to Notebook), at most
 * `max` characters, trimmed to words around the match if longer. */
export function sentenceAround(text, start, end, max = 320) {
  const source = String(text ?? "");
  const boundary = /[.!?。！？](?=["'”’)\]]*(\s|$))|\n/g;
  let from = 0;
  for (let found; (found = boundary.exec(source)) && found.index < start;) from = found.index + found[0].length;
  boundary.lastIndex = Math.max(end, from);
  const after = boundary.exec(source);
  let to = after ? after.index + (after[0] === "\n" ? 0 : 1) : source.length;
  // Closing quotes and brackets stay with their sentence.
  while (to < source.length && /["'”’)\]]/.test(source[to])) to++;
  let sentence = space(source.slice(from, to)).trim();
  if (sentence.length > max) {
    const parts = snippet(source, start, end, Math.floor((max - (end - start)) / 2));
    sentence = `${parts.before}${parts.match}${parts.after}`.trim();
  }
  return sentence;
}

/** A link to `url` that scrolls to `text` (a text fragment, which Lima and
 * other browsers follow), for http(s) pages; otherwise the page itself. */
export function textFragmentURL(url, text) {
  let parsed;
  try { parsed = new URL(url); } catch { return String(url ?? ""); }
  if (!/^https?:$/.test(parsed.protocol)) return parsed.href;
  const words = space(String(text ?? "")).trim().split(" ").filter(Boolean);
  if (!words.length) return parsed.href;
  const encode = part => encodeURIComponent(part).replace(/-/g, "%2D").replace(/,/g, "%2C").replace(/&/g, "%26");
  const target = words.length > 10
    ? `${encode(words.slice(0, 4).join(" "))},${encode(words.slice(-4).join(" "))}`
    : encode(words.join(" "));
  parsed.hash = "";
  return `${parsed.href}#:~:text=${target}`;
}

const mdEscape = text => String(text ?? "").replace(/([\\`*_[\]<>|])/g, "\\$1");

/** Save Matches to Notebook: each source's matching sentences as a list,
 * each with a link back to where it was. `sources` is
 * [{ title, url, sentences: [string] }]. */
export function matchesMarkdown(query, sources, { date = new Date() } = {}) {
  const when = date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  const lines = [`Sentences matching “${mdEscape(query)}”, saved ${when}.`, ""];
  const many = sources.length > 1;
  for (const source of sources) {
    const seen = new Set();
    const sentences = source.sentences.filter(sentence => sentence && !seen.has(sentence) && seen.add(sentence));
    if (!sentences.length) continue;
    const title = mdEscape(source.title || source.url || "Untitled");
    if (many) lines.push(`## [${title}](${linkTarget(source.url)})`, "");
    else lines.push(`From [${title}](${linkTarget(source.url)})`, "");
    for (const sentence of sentences) lines.push(`- ${mdEscape(sentence)} ([source](${linkTarget(textFragmentURL(source.url, sentence))}))`);
    lines.push("");
  }
  return lines.join("\n").trim() + "\n";
}

// MARK: Remembered per site

/** The site a page's switches are kept for: its host (without www.), the
 * file or Lima page kind otherwise, or "" for none. */
export function siteKey(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return ""; }
  if (/^https?:$/.test(parsed.protocol)) return parsed.hostname.replace(/^www\./, "");
  if (parsed.protocol === "file:") return "file:";
  if (parsed.protocol === "about:") {
    const view = parsed.searchParams.get("view") ?? (parsed.searchParams.has("note") ? "notes" : "");
    return `${parsed.protocol}${parsed.pathname}${view ? `?${view}` : ""}`;
  }
  return "";
}

/** Options as four letters ("ciwa" style flags) and back, to keep prefs small. */
export const encodeOptions = options => OPTION_NAMES.map(name => (normalizeOptions(options)[name] ? "1" : "0")).join("");
export const decodeOptions = flags => normalizeOptions(/^[01]{4}$/.test(flags ?? "")
  ? Object.fromEntries(OPTION_NAMES.map((name, i) => [name, flags[i] === "1"])) : {});

/** The remembered switches with `site`'s updated, newest first, at most
 * `max` sites. A site set back to the defaults is forgotten. */
export function rememberSite(store, site, options, { max = 300, now = Date.now() } = {}) {
  const next = { ...(store && typeof store === "object" ? store : {}) };
  if (!site) return next;
  delete next[site];
  const flags = encodeOptions(options);
  if (flags !== encodeOptions(DEFAULT_OPTIONS)) next[site] = [flags, now];
  const entries = Object.entries(next).sort((a, b) => (b[1]?.[1] ?? 0) - (a[1]?.[1] ?? 0)).slice(0, max);
  return Object.fromEntries(entries);
}

/** The switches remembered for `site`, or the defaults. */
export function optionsForSite(store, site) {
  const entry = store?.[site];
  return Array.isArray(entry) ? decodeOptions(entry[0]) : normalizeOptions();
}

/** "3 of 41", "2000+" past the limit, "No matches", or "" for no query. */
export function countLabel(index, total, { query = true, limit = MATCH_LIMIT } = {}) {
  if (!query) return "";
  if (!total) return "No matches";
  const shown = total >= limit ? `${limit}+` : String(total);
  return index >= 0 ? `${index + 1} of ${shown}` : `${shown} found`;
}

/** The match to start from: the first at or below `top` (the top of what
 * you're looking at), or the first of all. `positions` are in page order. */
export function firstFrom(positions, top) {
  const index = positions.findIndex(y => y >= top);
  return index === -1 ? 0 : index;
}
