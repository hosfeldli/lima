/* Teaching Lima Search from a miss: pure rules, no Gecko APIs, so
 * `browser/tests/search-teach.test.mjs` runs them in Node.
 *
 * A lesson (stored encrypted in the runtime, LimaLearning/Lessons.swift) is
 * an instruction you gave on purpose: "for these words, this comes first"
 * (Teach Lima) or "for these words, not this" (Not This). It isn't a
 * learned weight, so it never decays and works with learning off.
 *
 * Close variants of the words you taught count too: the same words in any
 * order, plurals ("taxes" for "tax"), one slip in a longer word ("recipt"),
 * and, for a first place only, the words you're still typing ("2026 ta"). */

import { normalizeURL } from "./search-ranking.sys.mjs";

/** How close a query is to a taught one: exact, same words, one slip, still typing. */
export const MATCH = Object.freeze({ exact: 1, words: 0.95, slip: 0.8, typing: 0.7 });
/** A first place shows from "still typing"; Not This only for the words themselves. */
export const PIN_AT = MATCH.typing;
export const SINK_AT = MATCH.slip;
/** Kinds of result Search can be taught. */
const TEACHABLE = new Set(["tab", "history", "bookmark", "note", "recipe", "file", "app", "command", "setting"]);
const STOP = new Set(["a", "an", "the", "my", "of", "for", "to", "in", "on", "and", "at", "by", "with", "from", "is"]);

/** The words of a query: lower case, without accents, letters and numbers. */
export function lessonWords(text) {
  const words = String(text ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const kept = words.filter(word => !STOP.has(word));
  return kept.length ? kept : words;
}

/** A light English stem: plurals only ("taxes" → "tax", "notes" → "note"). */
export function stem(word) {
  if (word.length <= 3 || /\d/.test(word)) return word;
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (/(?:ss|us|is)$/.test(word)) return word;
  if (/(?:s|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s")) return word.slice(0, -1);
  return word;
}

/** One slip: a letter added, missing, changed or two swapped (words of five or more). */
function oneSlip(a, b) {
  if (a === b || Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return long.slice(i + 1) === short.slice(i);
}

/** How close `query` is to the taught `lesson` query, 0 to 1 (MATCH). */
export function lessonMatch(query, lesson) {
  const typed = lessonWords(query);
  const taught = lessonWords(lesson);
  if (!typed.length || !taught.length) return 0;
  if (typed.join(" ") === taught.join(" ")) return MATCH.exact;
  if (typed.length !== taught.length) return 0;
  const a = typed.map(stem);
  const b = taught.map(stem);
  if ([...a].sort().join(" ") === [...b].sort().join(" ")) return MATCH.words;
  let slips = 0;
  if (a.every((word, i) => word === b[i] || (oneSlip(word, b[i]) && ++slips))) return slips === 1 ? MATCH.slip : 0;
  // Typing it again: the words so far, and the start of the last (at least
  // three letters and two fifths of it).
  const last = typed.length - 1;
  const partial = typed[last];
  if (a.slice(0, last).every((word, i) => word === b[i]) && partial.length >= 3 && partial.length * 5 >= taught[last].length * 2
      && taught[last].startsWith(partial)) return MATCH.typing;
  return 0;
}

/** A target, comparable: addresses by Search's own page key. */
export function targetKey(target) {
  const value = String(target ?? "");
  return value.startsWith("url:") ? `url:${normalizeURL(value.slice(4))}` : value;
}

/** What a result points at, as a lesson stores it, or null. */
export function targetOf(item) {
  if (!item || item.info || item.inline && !item.cmd && !item.setting) return null;
  if (item.noteId) return `note:${item.noteId}`;
  if (item.setting?.id) return `command:setting:${item.setting.id}`;
  if (item.cmd?.id && !item.cmd.mcp) return `command:${item.cmd.id}`;
  if (item.kind === "file" && item.path) return `file:${item.path}`;
  if (item.kind === "app" && item.appPath) return `app:${item.appPath}`;
  if (/^https?:\/\//i.test(item.url ?? "")) return `url:${item.url}`;
  return null;
}

/** Whether a row can be taught or sunk: a place you'd open, not the web
 * search, an answer, a suggestion or a row that only says something. */
export function teachable(item) {
  if (!item || item.info || item.teach || item.ai) return false;
  const kind = item.kind ?? String(item.key ?? "").split(":")[0];
  if (!TEACHABLE.has(kind) && !item.switchTo) return false;
  return !!targetOf(item);
}

/** Where a result lives, in words: "Notes ▸ Finance ▸ 2026 taxes",
 * "irs.gov ▸ Get your tax record". */
export function placeOf(item, { folder = null } = {}) {
  const title = String(item?.title ?? "").trim();
  const kind = item?.kind ?? "";
  if (item?.noteId) return ["Notes", ...String(folder ?? item.folder ?? "").split("/").filter(Boolean), title].join(" ▸ ");
  if (item?.setting) return `Settings ▸ ${title}`;
  if (item?.cmd) return `Commands ▸ ${title}`;
  if (kind === "file") return `Files ▸ ${title}`;
  if (kind === "app") return `Apps ▸ ${title}`;
  let host = "";
  try { host = new URL(item?.url).host.replace(/^www\./, ""); } catch {}
  return host && title && title !== item?.url ? `${host} ▸ ${title}` : host || title;
}

/** The kind of result a lesson remembers (for its icon later). */
export function sourceOf(item) {
  if (item?.noteId) return "note";
  if (item?.setting) return "setting";
  if (item?.cmd) return "command";
  if (item?.switchTo) return "tab";
  const kind = item?.kind ?? "";
  return TEACHABLE.has(kind) ? kind : "page";
}

/** The lesson `learning.teach` takes for `item` and `query`. */
export function lessonFor(item, query, { kind = "first", folder = null } = {}) {
  const target = targetOf(item);
  if (!target || !lessonWords(query).length) return null;
  return { kind, query: String(query).trim().slice(0, 120), target, title: String(item.title ?? "").trim().slice(0, 120),
    place: placeOf(item, { folder }).slice(0, 160), source: sourceOf(item) };
}

/** The first place you taught for `query`, or null: the closest, then the
 * newest. `exists(lesson)` can rule out one whose note or command is gone. */
export function pinFor(query, lessons, { exists = () => true } = {}) {
  let best = null;
  for (const lesson of lessons ?? []) {
    if (lesson?.kind !== "first") continue;
    const score = lessonMatch(query, lesson.query);
    if (score < PIN_AT || !exists(lesson)) continue;
    if (!best || score > best.score || (score === best.score && (lesson.at ?? 0) > (best.lesson.at ?? 0))) best = { lesson, score };
  }
  if (!best) return null;
  // Not This for the words themselves outranks a first place from a variant.
  const sunk = sunkFor(query, lessons);
  return sunk.has(targetKey(best.lesson.target)) ? null : best;
}

/** Targets you said Not This to for `query` (or close variants of it). */
export function sunkFor(query, lessons) {
  const out = new Set();
  for (const lesson of lessons ?? []) {
    if (lesson?.kind === "not" && lessonMatch(query, lesson.query) >= SINK_AT) out.add(targetKey(lesson.target));
  }
  return out;
}

/** Whether a row is one you sank for this query. */
export function isSunk(item, sunk) {
  if (!sunk?.size) return false;
  const target = targetOf(item);
  return !!target && sunk.has(targetKey(target));
}

/** Rows in their order, with the sunk ones moved below the rest. */
export function sinkRows(rows, sunk) {
  if (!sunk?.size) return rows;
  const kept = [];
  const sank = [];
  for (const row of rows) (isSunk(row, sunk) ? sank : kept).push(row);
  return sank.length ? [...kept, ...sank.map(row => ({ ...row, sunk: true }))] : rows;
}

/** When "Not what you're looking for?" ends the list: a query worth
 * teaching (not an address, a calculation or a command), everything has
 * answered, and nothing is waiting below (scrolled to the end, or it all
 * fits). Never in a private window or a scope. */
export function offerTeach({ text = "", settled = false, hidden = 0, isPrivate = false, target = null, view = false, address = false } = {}) {
  const query = String(text).trim();
  if (isPrivate || view || address || !settled || hidden > 0) return false;
  // A first place leads Search's own list, so it's taught from there.
  if (target) return false;
  if (query.length < 2 || query.length > 120 || /^[=>]/.test(query)) return false;
  return lessonWords(query).length > 0;
}

const quote = text => {
  const value = String(text ?? "").trim();
  return `“${value.length > 40 ? `${value.slice(0, 39)}…` : value}”`;
};

/** The toast after teaching, and the sentence Settings and Today show. */
export function taughtText(lesson) {
  const place = lesson?.place || lesson?.title || "";
  return lesson?.kind === "not" ? `Not this for ${quote(lesson.query)}: ${place}` : `Taught: ${quote(lesson?.query)} → ${place}`;
}
