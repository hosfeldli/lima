/* The evaluation harness for Cleanup grouping and Lima Search ranking.
 *
 *   node browser/tests/learning-eval.mjs            # score, and fail below the floors
 *   node browser/tests/learning-eval.mjs --tune     # also sweep the thresholds
 *   node browser/tests/learning-eval.mjs --json     # scores as JSON
 *
 * Replays the synthetic sessions in browser/tests/eval/ through the code the
 * browser runs (tab-categories / tab-semantic for the broom, search-ranking
 * for the panel) and scores them:
 *   - Cleanup grouping: pairwise precision, recall and F1 against the groups
 *     a careful person would make (two tabs either share a group or don't).
 *   - Search: nDCG@8 (the panel's eight rows) and the share of queries whose
 *     best answer is first.
 * The floors in browser/tests/eval/baseline.json are what the code scored
 * when they were set; CI fails when a score falls more than `tolerance`
 * below one. Raise a floor when a change clearly improves its score. The
 * native half (hybrid note search, learned placements, the language
 * model's tab similarity) is native/Tests/LimaSearchTests/EvaluationTests.swift. */

import { readFileSync, writeFileSync } from "node:fs";
import { categorize } from "../overlay/lima/ui/tab-categories.sys.mjs";
import { DEFAULT_THRESHOLDS, WORDS_ONLY_THRESHOLDS, similarityFrom, similarityText } from "../overlay/lima/ui/tab-semantic.sys.mjs";
import { rankLocal } from "../overlay/lima/ui/search-ranking.sys.mjs";

const here = new URL("./eval/", import.meta.url);
const load = name => JSON.parse(readFileSync(new URL(name, here), "utf8"));
const NOW = Date.UTC(2026, 11, 4, 12);
const DAY = 86_400_000;

// MARK: Cleanup grouping

/** Tabs of a session, ready for the broom. */
export function sessionTabs(session) {
  return session.tabs.map(([group, url, title], index) => ({ id: `${index}`, url, title, group, temporary: true, lastAccessed: NOW - index * 60_000 }));
}

/** Pairwise counts for one session: pairs a person groups together (`gold`),
 * pairs Cleanup put together (`made`), and both (`agreed`). */
export function pairCounts(tabs, groups) {
  const madeOf = new Map();
  groups.forEach(([, list], index) => { for (const tab of list) madeOf.set(tab.id, index); });
  let gold = 0, made = 0, agreed = 0;
  for (let i = 0; i < tabs.length; i++) {
    for (let j = i + 1; j < tabs.length; j++) {
      const a = tabs[i], b = tabs[j];
      const together = a.group !== "-" && a.group === b.group;
      const placed = madeOf.has(a.id) && madeOf.get(a.id) === madeOf.get(b.id);
      gold += together;
      made += placed;
      agreed += together && placed;
    }
  }
  return { gold, made, agreed };
}

const f1 = ({ gold, made, agreed }) => {
  const precision = made ? agreed / made : 1;
  const recall = gold ? agreed / gold : 1;
  return { precision, recall, f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0 };
};

/** Cleanup's grouping score over every session. `meaning: false` is the
 * site-and-category rules alone. */
export function cleanupScore({ meaning = true, model = false, thresholds = undefined } = {}) {
  const total = { gold: 0, made: 0, agreed: 0 };
  const sessions = [];
  const recorded = model ? modelScores() : null;
  for (const session of load("cleanup-sessions.json").sessions) {
    const tabs = sessionTabs(session);
    const scores = recorded?.[session.name] ? { ids: tabs.map(tab => tab.id), scores: recorded[session.name] } : {};
    const groups = categorize(tabs, new Set(), meaning ? { similar: similarityFrom(tabs, { ...scores, wordsWeight: thresholds?.wordsWeight }), thresholds } : {});
    const counts = pairCounts(tabs, groups);
    for (const key in total) total[key] += counts[key];
    sessions.push({ name: session.name, ...f1(counts), groups: groups.map(([label, list]) => `${label} (${list.length})`) });
  }
  return { ...f1(total), sessions };
}

/** What the Mac's language model (TabSimilarity) scored for each session,
 * recorded by the native evaluation (TabSimilarityTests.swift with
 * LIMA_EVAL_RECORD=1), so Node scores Cleanup as it runs with the model.
 * A session whose texts changed since recording is left out. */
export function modelScores() {
  let file;
  try { file = load("cleanup-model-scores.json"); } catch { return {}; }
  const texts = cleanupTexts();
  return Object.fromEntries(file.sessions
    .filter(entry => entry.scores && JSON.stringify(entry.texts) === JSON.stringify(texts[entry.name]))
    .map(entry => [entry.name, entry.scores]));
}

/** What the model reads for each session's tabs, in row order. */
export function cleanupTexts() {
  return Object.fromEntries(load("cleanup-sessions.json").sessions.map(session => [session.name, sessionTabs(session).map(similarityText)]));
}

// MARK: Search ranking

/** Discounted cumulative gain of graded results, best first. */
export function dcg(grades) {
  return grades.reduce((sum, grade, index) => sum + (2 ** grade - 1) / Math.log2(index + 2), 0);
}

/** nDCG@k for a ranked list of keys against graded relevance. */
export function ndcg(ranked, relevant, k = 8) {
  const ideal = dcg(Object.values(relevant).sort((a, b) => b - a).slice(0, k));
  return ideal ? dcg(ranked.slice(0, k).map(key => relevant[key] ?? 0)) / ideal : 1;
}

/** Notes reach the panel only when the runtime's index finds them, so a
 * note joins a query's candidates when every word of the query starts a
 * word of its title (as FTS5 prefix matching does). */
export function noteHit(query, note) {
  const words = String(note.title).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return query.toLowerCase().split(/\s+/).filter(Boolean).every(term => words.some(word => word.startsWith(term)));
}

export function searchScore({ k = 8 } = {}) {
  const { items, queries } = load("search-queries.json");
  const pool = items.map(({ days, ...item }) => ({ ...item, lastUsed: NOW - days * DAY }));
  const rows = queries.map(({ q, relevant }) => {
    const candidates = pool.filter(item => item.kind !== "note" || noteHit(q, item));
    const ranked = rankLocal(q, candidates, NOW, k).map(item => item.key);
    const best = Math.max(...Object.values(relevant));
    return { q, ndcg: ndcg(ranked, relevant, k), first: (relevant[ranked[0]] ?? 0) === best, ranked: ranked.slice(0, 4) };
  });
  const mean = list => list.reduce((sum, value) => sum + value, 0) / (list.length || 1);
  return { ndcg: mean(rows.map(row => row.ndcg)), firstRight: mean(rows.map(row => +row.first)), queries: rows };
}

// MARK: Tuning

/** Every combination of the meaning pass's thresholds near today's, scored. */
export function tuneCleanup({ model = false } = {}) {
  const start = model ? DEFAULT_THRESHOLDS : WORDS_ONLY_THRESHOLDS;
  const around = (value, step) => [-2, -1, 0, 1, 2].map(n => Math.round((value + n * step) * 100) / 100).filter(v => v > 0);
  const results = [];
  for (const join of around(start.join, 0.05))
    for (const gather of around(start.gather, 0.05))
      for (const lateJoin of around(start.lateJoin, 0.04))
        for (const wordsWeight of around(start.wordsWeight, 0.1)) {
          const thresholds = { ...start, join, gather, lateJoin, wordsWeight };
          const { f1: score, precision, recall } = cleanupScore({ thresholds, model });
          results.push({ thresholds, f1: score, precision, recall });
        }
  return results.sort((a, b) => b.f1 - a.f1);
}

// MARK: Running

const isMain = import.meta.url === new URL(process.argv[1], "file://").href;
if (isMain) {
  const args = new Set(process.argv.slice(2));
  const baseline = load("baseline.json");
  const rules = cleanupScore({ meaning: false });
  const cleanup = cleanupScore();
  const recorded = Object.keys(modelScores()).length;
  const withModel = cleanupScore({ model: true });
  const search = searchScore();
  const scores = {
    "cleanup.f1": cleanup.f1, "cleanup.precision": cleanup.precision, "cleanup.recall": cleanup.recall,
    "cleanup.rulesOnly.f1": rules.f1, "cleanup.model.f1": withModel.f1, "cleanup.model.precision": withModel.precision,
    "search.ndcg@8": search.ndcg, "search.firstRight": search.firstRight,
  };
  if (args.has("--json")) console.log(JSON.stringify({ scores, cleanup, search }, null, 2));
  else {
    const pct = value => `${(value * 100).toFixed(1)}%`;
    console.log("Cleanup grouping (pairwise, 6 sessions):");
    console.log(`  rules alone        F1 ${pct(rules.f1)}  (precision ${pct(rules.precision)}, recall ${pct(rules.recall)})`);
    console.log(`  + shared words     F1 ${pct(cleanup.f1)}  (precision ${pct(cleanup.precision)}, recall ${pct(cleanup.recall)})`);
    console.log(`  + the Mac's model  F1 ${pct(withModel.f1)}  (precision ${pct(withModel.precision)}, recall ${pct(withModel.recall)}; recorded scores for ${recorded} of 6 sessions)`);
    for (const session of withModel.sessions) console.log(`    ${session.name.padEnd(36)} F1 ${pct(session.f1)}  ${session.groups.join(", ")}`);
    console.log(`Lima Search (${search.queries.length} queries): nDCG@8 ${search.ndcg.toFixed(3)}, best answer first ${pct(search.firstRight)}`);
    for (const row of search.queries.filter(row => row.ndcg < 0.8)) console.log(`    weak: “${row.q}” nDCG ${row.ndcg.toFixed(2)} → ${row.ranked.join(", ")}`);
  }
  if (args.has("--tune")) {
    for (const model of [false, true]) {
      console.log(`Best meaning-pass thresholds ${model ? "with the model's recorded scores" : "with shared words alone"}:`);
      for (const row of tuneCleanup({ model }).slice(0, 6))
        console.log(`  F1 ${(row.f1 * 100).toFixed(1)}% (P ${(row.precision * 100).toFixed(1)}%, R ${(row.recall * 100).toFixed(1)}%)  ${JSON.stringify(row.thresholds)}`);
    }
  }
  if (args.has("--write-texts")) {
    // What the native recorder reads (TabSimilarityTests, LIMA_EVAL_RECORD=1).
    const texts = cleanupTexts();
    const sessions = load("cleanup-sessions.json").sessions.map(session => ({ name: session.name,
      groups: session.tabs.map(([group]) => group), texts: texts[session.name], scores: null }));
    writeFileSync(new URL("cleanup-model-scores.json", here), JSON.stringify({ comment: "TabSimilarity scores for cleanup-sessions.json, recorded on a Mac by `LIMA_EVAL_RECORD=1 swift test --package-path native --filter cleanupSessions`. Regenerate the texts first with `node browser/tests/learning-eval.mjs --write-texts`.", sessions }, null, 1) + "\n");
    console.log("Wrote the texts to browser/tests/eval/cleanup-model-scores.json; record the scores natively.");
  }
  if (args.has("--write-baseline")) {
    const floors = Object.fromEntries(Object.entries(scores).map(([key, value]) => [key, Math.floor(value * 1000) / 1000]));
    writeFileSync(new URL("baseline.json", here), JSON.stringify({ ...baseline, floors }, null, 2) + "\n");
    console.log("Wrote the floors to browser/tests/eval/baseline.json.");
  }
  const failed = Object.entries(baseline.floors).filter(([key, floor]) => !(scores[key] >= floor - baseline.tolerance));
  for (const [key, floor] of failed) console.error(`FAIL ${key}: ${scores[key]?.toFixed(3)} is below its floor ${floor} (tolerance ${baseline.tolerance}).`);
  if (failed.length) process.exit(1);
}
