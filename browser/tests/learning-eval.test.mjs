import assert from "node:assert/strict";
import test from "node:test";
import { dcg, ndcg, noteHit, pairCounts } from "./learning-eval.mjs";
import { DEFAULT_THRESHOLDS, similarityFrom, WORDS_ONLY_THRESHOLDS } from "../overlay/lima/ui/tab-semantic.sys.mjs";

test("nDCG is 1 for the ideal order and falls as the best answer sinks", () => {
  const relevant = { a: 3, b: 2, c: 1 };
  assert.equal(ndcg(["a", "b", "c"], relevant), 1);
  assert.ok(ndcg(["c", "b", "a"], relevant) < 1);
  assert.ok(ndcg(["x", "a", "b", "c"], relevant) < ndcg(["a", "x", "b", "c"], relevant));
  assert.equal(ndcg([], relevant), 0);
  assert.equal(dcg([3]), 7);
});

test("pairwise counts compare Cleanup's groups with a person's", () => {
  const tabs = [{ id: "1", group: "a" }, { id: "2", group: "a" }, { id: "3", group: "b" }, { id: "4", group: "-" }];
  // Cleanup put 1, 2 and 3 together and left 4 loose.
  const counts = pairCounts(tabs, [["Group", [tabs[0], tabs[1], tabs[2]]]]);
  assert.deepEqual(counts, { gold: 1, made: 3, agreed: 1 });
  // A tab that belongs nowhere is never "together" with another loose one.
  assert.deepEqual(pairCounts([{ id: "1", group: "-" }, { id: "2", group: "-" }], []), { gold: 0, made: 0, agreed: 0 });
});

test("a note joins Search's candidates only when the index would find it", () => {
  assert.ok(noteHit("lisb", { title: "Lisbon itinerary" }));
  assert.ok(noteHit("lisbon it", { title: "Lisbon itinerary" }));
  assert.ok(!noteHit("lisbon flights", { title: "Lisbon itinerary" }));
});

test("without the Mac's model, the meaning pass uses the thresholds tuned for words alone", () => {
  const tabs = [{ id: "a", url: "https://a.com/", title: "One" }, { id: "b", url: "https://b.com/", title: "Two" }];
  assert.equal(similarityFrom(tabs).thresholds, WORDS_ONLY_THRESHOLDS);
  assert.equal(similarityFrom(tabs, { ids: ["a", "b"], scores: [0.1] }).thresholds, DEFAULT_THRESHOLDS);
  assert.ok(WORDS_ONLY_THRESHOLDS.wordsWeight > DEFAULT_THRESHOLDS.wordsWeight);
});
