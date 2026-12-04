/* Table recalculation on a 1,000-row table with a total: the first full
 * calculation, and editing one cell, which recalculates only that row's
 * total and the sum. A regression gate in CI: one edit stays under 25 ms (about 3 ms on an M-series Mac)
 * and touches 3 cells. */
import { CalcGraph } from "../overlay/lima/ui/calc-graph.sys.mjs";
import { evaluateTable } from "../overlay/lima/ui/rich-content.js";

const rows = [["Item", "Qty", "Price", "Total"]];
for (let i = 0; i < 1000; i++) rows.push([`Item ${i}`, String(1 + (i % 7)), String((i % 13) + 0.5), "=qty * price"]);
rows.push(["Sum", "", "", "=sum(D2:D1001)"]);

const graph = new CalcGraph();
let start = performance.now();
const first = evaluateTable(rows, {}, graph);
const full = performance.now() - start;

const samples = [];
let touched = 0;
for (let i = 0; i < 60; i++) {
  rows[1 + (i * 37) % 1000][1] = String(2 + (i % 9));
  start = performance.now();
  touched = evaluateTable(rows, {}, graph).recomputed.length;
  samples.push(performance.now() - start);
}
samples.sort((a, b) => a - b);
const p95 = samples[Math.floor(samples.length * 0.95)];
console.log(`1,000 rows: first calculation ${full.toFixed(1)} ms (${first.recomputed.length} cells); one edit p50 ${samples[30].toFixed(2)} ms, p95 ${p95.toFixed(2)} ms, ${touched} cells`);
if (touched !== 3) { console.error(`one edit recalculated ${touched} cells; expected 3`); process.exitCode = 1; }
if (p95 >= 25) { console.error(`one edit took ${p95.toFixed(2)} ms at p95; the budget is 25 ms`); process.exitCode = 1; }
