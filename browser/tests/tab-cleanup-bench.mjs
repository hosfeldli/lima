/* Deterministic cleanup analysis with 10, 50, 200 and 500 synthetic tabs.
 * A regression gate in CI: the roadmap review's budget is Cleanup of 500
 * tabs under 20 ms (measured about 3 ms on an M-series Mac). */
import { analyze, automaticChanges } from "../overlay/lima/ui/tab-cleanup.sys.mjs";
import { categorize } from "../overlay/lima/ui/tab-categories.sys.mjs";

const now = Date.now();
const sites = ["github.com", "docs.swift.org", "example.com", "www.amazon.com", "costco.com"];
const limit = 100;

function makeTabs(count) {
  return Array.from({ length: count }, (_, index) => {
    const day = 86_400_000;
    const page = Math.floor(index / 3);
    const host = sites[page % sites.length];
    const pinned = index % 17 === 0;
    return {
      id: String(index),
      url: "https://" + host + "/page/" + page + "?item=2&utm_source=benchmark#section",
      title: "Page " + page,
      lastAccessed: now - day * (index % 31),
      containerId: page % 3,
      pinned, temporary: !pinned,
      selected: index === 0,
      unsavedInput: index % 19 === 0,
      folderId: pinned ? "saved-" + index % 2 : null,
      grouped: pinned,
    };
  });
}

for (const count of [10, 50, 200, 500]) {
  const tabs = makeTabs(count);
  const options = { now };
  for (let i = 0; i < 12; i++) analyze(tabs, options);

  let changes = 0;
  const samples = [];
  for (let i = 0; i < 100; i++) {
    const start = performance.now();
    analyze(tabs, options);
    const closed = new Set(automaticChanges(tabs, options).map(change => change.tabId));
    const sorted = categorize(tabs.filter(tab => !closed.has(tab.id)));
    samples.push(performance.now() - start);
    changes = closed.size + sorted.reduce((total, [, members]) => total + members.length, 0);
  }
  samples.sort((a, b) => a - b);
  const p95 = samples[94];
  console.log(count + " tabs, " + changes + " actions, p50 " + samples[49].toFixed(2) + " ms, p95 " + p95.toFixed(2) + " ms");
  if (count === 200 && p95 >= limit) process.exitCode = 1;
  if (count === 500 && p95 >= 20) { console.error(`500 tabs took ${p95.toFixed(2)} ms at p95; the budget is 20 ms`); process.exitCode = 1; }
}
