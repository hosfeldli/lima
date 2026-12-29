import { folderName, knownName } from "./tab-cleanup.sys.mjs";

/* The broom's second pass: tabs the site-and-category rules leave loose
 * join the group they're most like, or gather with each other, by meaning.
 * How alike two tabs are comes from the words they share and, when your Mac
 * has it, its own English language model (TabSimilarity in the runtime),
 * which reads only titles and addresses, on this Mac. Group names are
 * always words from the tabs' own titles or the names of their sites, never
 * generated text. Pure (no Gecko APIs), so `browser/tests` runs it in Node. */

/** A loose tab joins a group when it's at least this like the group. */
export const JOIN = 0.3;
/** Loose tabs gather into a new group when at least this alike on average… */
export const GATHER = 0.25;
/** …and no two of them less than this, so one tab can't chain two topics. */
export const GATHER_FLOOR = 0.1;
/** What's still loose afterwards joins its closest group from here. */
export const LATE_JOIN = 0.22;
/** How much shared title words count, beside the model's score. */
export const WORDS_WEIGHT = 0.7;
/** All of them, as the evaluation harness (browser/tests/learning-eval.mjs)
 * scores and tunes them. */
export const DEFAULT_THRESHOLDS = Object.freeze({ join: JOIN, gather: GATHER, gatherFloor: GATHER_FLOOR, lateJoin: LATE_JOIN, wordsWeight: WORDS_WEIGHT });
/** When the Mac's model isn't there, shared words are all there is, so they
 * count for more and a tab joins a group on less. Tuned on the harness's
 * sessions: F1 58.9% → 79.3% without the model; with the model these would
 * cost 4.5 points, so they apply only without it. */
export const WORDS_ONLY_THRESHOLDS = Object.freeze({ ...DEFAULT_THRESHOLDS, join: 0.25, lateJoin: 0.14, wordsWeight: 0.9 });

const STOP = new Set(`the and for with how what why when where who your you this that from are was were new best top about into page home
official site online free more all our its has have will can not but use using get one two three four five six seven eight nine ten
here there out over under after before than then them they their his her him she not yes off per via vs any each most some such only
also just like make made way ways day days week weeks year years today now time times guide review reviews video videos watch photo photos
news blog post posts article articles story stories read login sign signin account dashboard settings search results untitled tab loading
inbox open view item items list lists amp com org net www html htm php index http https beginner beginners learn learning tutorial
introduction intro help how what classic cheap study plan tips free right need want vs`.split(/\s+/));

const SEPARATOR = /\s+[|·•–—:-]\s+|\s+[|·•–—]\s*|\s*[|·•–—]\s+/;
const fold = text => String(text ?? "").normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();
const hostOf = url => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };

/** A tab's site as people call it: "YouTube", "Smittenkitchen". */
export function siteTitle(url) {
  const host = hostOf(url);
  return host ? knownName(host) ?? folderName(host) : "";
}

/** The title without the site's name, which the icon already shows. */
function ownTitle(tab) {
  // A page that hasn't loaded is still called this, which says nothing of it.
  if (/^\s*new tab\s*$/i.test(tab.title ?? "")) return "";
  const host = hostOf(tab.url);
  const names = new Set([host, siteTitle(tab.url), ...host.split(".")].map(fold).filter(name => name.length > 1));
  const parts = String(tab.title ?? "").replace(/^\(\d[\d.,]*\+?\)\s*/, "").split(SEPARATOR).map(part => part.trim()).filter(Boolean);
  const kept = parts.filter(part => !names.has(fold(part)) && ![...names].some(name => fold(part).includes(name) && fold(part).length - name.length < 6));
  return (kept.length ? kept : parts).join(" ");
}

const stem = word => word.length > 4 && word.endsWith("ies") ? `${word.slice(0, -3)}y`
  : word.length > 3 && word.endsWith("s") && !/(ss|us|is)$/.test(word) ? word.slice(0, -1) : word;

/** The words a tab's title is about, as { stem: surface form }. */
export function titleWords(tab) {
  const words = new Map();
  for (const raw of ownTitle(tab).match(/[\p{L}][\p{L}\p{N}'’]*/gu) ?? []) {
    const word = raw.replace(/['’]s?$/u, "");
    const lower = word.toLowerCase();
    if (lower.length < 3 || STOP.has(lower)) continue;
    if (!words.has(stem(lower))) words.set(stem(lower), word);
  }
  return words;
}

/** Words from the address's path ("/technology/browsers.html" → technology, browser). */
function pathWords(url) {
  let path = "";
  try { path = decodeURIComponent(new URL(url).pathname); } catch { return []; }
  return (path.toLowerCase().match(/[a-z]{3,20}/g) ?? []).filter(word => !STOP.has(word)).map(stem);
}

/** What the Mac's language model reads for a tab: the words its title is
 * about (filler like "best" or "for beginners" left out), its site's name
 * and the words in its address. */
export function similarityText(tab) {
  const title = [...titleWords(tab).values()].join(" ") || ownTitle(tab);
  const words = [...new Set(pathWords(tab.url))].slice(0, 8).join(" ");
  return [title, siteTitle(tab.url), words].filter(Boolean).join(". ").slice(0, 300);
}

/** A tab's topic words, weighted: its title's count fully, its address's
 * by half. */
function topicWords(tab) {
  const words = new Map();
  for (const word of pathWords(tab.url)) words.set(word, 0.5);
  for (const word of titleWords(tab).keys()) words.set(word, 1);
  return words;
}

/** How many topic words two tabs share, 0–1. `rarity(word)` weighs a word
 * by how few of the tabs use it (1 when there's nothing to compare). */
export function wordOverlap(a, b, rarity = () => 1) {
  const left = topicWords(a), right = topicWords(b);
  if (!left.size || !right.size) return 0;
  const norm = words => Math.sqrt([...words].reduce((sum, [word, weight]) => sum + (weight * rarity(word)) ** 2, 0));
  let shared = 0;
  for (const [word, weight] of left) if (right.has(word)) shared += weight * right.get(word) * rarity(word) ** 2;
  return shared / (norm(left) * norm(right) || 1);
}

/** How much each word says among `tabs`: 1 for a word only two of them
 * share, less for words many use, and little for a word only one tab has,
 * which can't tie it to another. */
function rarities(tabs) {
  const counts = new Map();
  for (const tab of tabs) for (const word of topicWords(tab).keys()) counts.set(word, (counts.get(word) ?? 0) + 1);
  const total = Math.max(tabs.length, 2);
  const scale = Math.log(1 + total / 2);
  return word => (counts.get(word) ?? 0) < 2 ? 0.6 : Math.log(1 + total / counts.get(word)) / scale;
}

/** A similarity function over tab ids: the model's `scores` (row order,
 * i < j, for `ids`) when there are any, plus shared words. */
export function similarityFrom(tabs, { ids = [], scores = [], wordsWeight = undefined } = {}) {
  const thresholds = scores.length ? DEFAULT_THRESHOLDS : WORDS_ONLY_THRESHOLDS;
  wordsWeight ??= thresholds.wordsWeight;
  const index = new Map(ids.map((id, position) => [id, position]));
  const byId = new Map(tabs.map(tab => [tab.id, tab]));
  const rarity = rarities(tabs);
  const count = ids.length;
  const cache = new Map();
  const similar = (a, b) => {
    if (a === b) return 1;
    const key = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
    if (cache.has(key)) return cache.get(key);
    let i = index.get(a), j = index.get(b);
    if (i > j) [i, j] = [j, i];
    const model = i !== undefined && j !== undefined && scores.length ? scores[i * count - (i * (i + 1)) / 2 + (j - i - 1)] ?? 0 : 0;
    const left = byId.get(a), right = byId.get(b);
    const value = Math.max(0, model) + (left && right ? wordsWeight * wordOverlap(left, right, rarity) : 0);
    cache.set(key, value);
    return value;
  };
  // The thresholds gatherLoose uses with it, unless it's given others.
  similar.thresholds = thresholds;
  return similar;
}

const average = (tab, list, similar) => list.length ? list.reduce((sum, other) => sum + similar(tab.id, other.id), 0) / list.length : 0;

/** The group a tab is most like, if it's like it enough and clearly more
 * than the next. */
function closest(tab, groups, similar, threshold) {
  const scored = groups.map(group => [group, average(tab, group.list, similar)]).sort((a, b) => b[1] - a[1]);
  const [best, next] = scored;
  if (!best || best[1] < threshold || (next && best[1] - next[1] < 0.02)) return null;
  return best[0];
}

/** A name for tabs gathered by meaning: a word most of their titles share,
 * else their site's name, else their two sites' names. */
export function clusterName(list) {
  const counts = new Map();
  for (const tab of list) {
    for (const [key, surface] of titleWords(tab)) {
      const entry = counts.get(key) ?? { count: 0, forms: new Map() };
      entry.count++;
      entry.forms.set(surface, (entry.forms.get(surface) ?? 0) + 1);
      counts.set(key, entry);
    }
  }
  const needed = Math.max(2, Math.ceil(list.length / 2));
  const shared = [...counts].filter(([, entry]) => entry.count >= needed)
    .sort((a, b) => b[1].count - a[1].count || b[0].length - a[0].length || a[0].localeCompare(b[0]));
  if (shared.length) {
    const forms = [...shared[0][1].forms].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
    const word = forms[0][0];
    // A name of two words ("San Francisco") stays whole when the titles share it.
    // Only a word before it counts ("Dune: Part Two" stays "Dune").
    const pairs = new Map();
    for (const tab of list) {
      const words = ownTitle(tab).match(/[\p{L}][\p{L}\p{N}]*/gu) ?? [];
      const seen = new Set();
      for (let index = 0; index + 1 < words.length; index++) {
        const pair = `${words[index]} ${words[index + 1]}`;
        if (words[index + 1].toLowerCase() !== word.toLowerCase() || seen.has(pair.toLowerCase())) continue;
        if (words.slice(index, index + 2).some(part => STOP.has(part.toLowerCase()) || part.length < 3)) continue;
        seen.add(pair.toLowerCase());
        pairs.set(pair.toLowerCase(), { pair, count: (pairs.get(pair.toLowerCase())?.count ?? 0) + 1 });
      }
    }
    const whole = [...pairs.values()].find(entry => entry.count >= needed && /^\p{Lu}/u.test(entry.pair));
    if (whole) return whole.pair;
    return word === word.toLowerCase() ? word[0].toUpperCase() + word.slice(1) : word;
  }
  const sites = [];
  for (const tab of list) {
    const name = siteTitle(tab.url);
    if (name && !sites.includes(name)) sites.push(name);
  }
  return sites.length === 1 ? sites[0] : sites.slice(0, 2).join(" & ");
}

/** Gathers what's left loose. `groups` are [{ label, list }] (changed in
 * place as tabs join), `loose` the tabs no rule placed, `similar(a, b)` how
 * alike two tab ids are. Returns the new groups, [{ label, list }]; tabs
 * that fit nowhere stay loose. */
export function gatherLoose(groups, loose, similar, thresholds = similar.thresholds ?? DEFAULT_THRESHOLDS) {
  const { join, gather, gatherFloor, lateJoin } = { ...DEFAULT_THRESHOLDS, ...thresholds };
  let left = [...loose];
  // Each loose tab joins the group it's most like.
  const joins = left.map(tab => [tab, closest(tab, groups, similar, join)]);
  for (const [tab, group] of joins) if (group) group.list.push(tab);
  left = joins.filter(([, group]) => !group).map(([tab]) => tab);
  // The rest gather with each other: the two most alike clusters merge
  // while they're alike enough on average and every pair a little alike.
  let clusters = left.map(tab => [tab]);
  const link = (a, b) => {
    let sum = 0, least = Infinity;
    for (const x of a) for (const y of b) { const score = similar(x.id, y.id); sum += score; least = Math.min(least, score); }
    return least >= gatherFloor ? sum / (a.length * b.length) : 0;
  };
  for (;;) {
    let best = null;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const score = link(clusters[i], clusters[j]);
        if (score >= gather && (!best || score > best.score)) best = { i, j, score };
      }
    }
    if (!best) break;
    clusters[best.i] = [...clusters[best.i], ...clusters[best.j]];
    clusters.splice(best.j, 1);
  }
  const made = [];
  const byLabel = new Map(groups.map(group => [group.label, group]));
  for (const list of clusters.filter(list => list.length >= 2)) {
    const label = clusterName(list);
    if (!label) continue;
    const same = byLabel.get(label);
    if (same) { same.list.push(...list); continue; }
    const group = { label, list };
    byLabel.set(label, group);
    made.push(group);
  }
  // Anything still alone goes to the group it's closest to, if any is close.
  const placed = new Set([...groups, ...made].flatMap(group => group.list));
  const everything = [...groups, ...made];
  for (const tab of left.filter(tab => !placed.has(tab))) {
    const group = closest(tab, everything, similar, lateJoin);
    if (group) group.list.push(tab);
  }
  return made;
}
