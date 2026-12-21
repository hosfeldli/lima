#!/usr/bin/env node
/* Typical step times: how long recipes take for each cue a sentence can wait
 * for ("until golden", "until doubled"), from sentences that do give a time.
 * Reads the test set (browser/tests/fixtures/recipes/step-times.json), every
 * recipe page in browser/tests/fixtures/recipes, and the numbers learned from
 * real recipe pages (browser/tests/fixtures/recipes/real-site-times.json: a
 * cue and its minutes per sentence, never the page's text). Writes the middle
 * half of the times per cue to ui/recipe-typical-times.sys.mjs.
 *
 * The real pages' numbers come only from the sites `learnsFrom` picks; the
 * other sites' pages are held out, so recipe-real-sites.test.mjs checks the
 * table on recipes it never saw. `--real` relearns them from the cached pages
 * (browser/.cache/recipe-corpus, see `make recipe-sites`); `--check` only
 * compares.
 *
 *   node browser/scripts/recipe_typical_times.mjs [--real] [--check] */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { STORAGE, sentenceCue, stepSentences, stepTimers } from "../overlay/lima/ui/recipe.sys.mjs";
import { detectRecipe } from "../overlay/lima/ui/recipe-detect.sys.mjs";
import { parseHTML } from "../tests/mini-dom.mjs";

const FIXTURES = new URL("../tests/fixtures/recipes/", import.meta.url);
const OUT = new URL("../overlay/lima/ui/recipe-typical-times.sys.mjs", import.meta.url);
const REAL = new URL("real-site-times.json", FIXTURES);
const CACHE = new URL("../.cache/recipe-corpus/", import.meta.url);

/** Every step of the test set and the fixture pages: { text, source }. */
export function steps() {
  const out = JSON.parse(readFileSync(new URL("step-times.json", FIXTURES), "utf8")).steps;
  for (const dir of ["", "sections/"]) {
    for (const name of readdirSync(new URL(dir, FIXTURES)).filter(file => file.endsWith(".html")).sort()) {
      const recipe = detectRecipe(parseHTML(readFileSync(new URL(dir + name, FIXTURES), "utf8")), { url: `https://fixture.example/${name}` });
      for (const step of recipe?.steps ?? []) out.push({ text: step.text, source: `fixture:${dir}${name}` });
    }
  }
  return out;
}

/** A site's pages teach the table, or are held out to test it: about two
 * sites in three teach. A hash of the site's name, so the split never follows
 * how well a site's pages read. */
export function learnsFrom(site) {
  let hash = 2166136261;
  for (const char of String(site)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return hash % 3 !== 0;
}

/** The [cue, minutes] each sentence of a step gives: one with a single time and a cue. */
export function sentenceTimes(text) {
  const out = [];
  for (const sentence of stepSentences(text)) {
    if (STORAGE.test(sentence)) continue;
    const timers = stepTimers(sentence).filter(timer => !timer.optional && !timer.clock && !timer.within);
    const cue = timers.length === 1 ? sentenceCue(sentence) : null;
    if (!cue) continue;
    const [timer] = timers;
    const minutes = (timer.upTo ? timer.minutes : (timer.minutes + (timer.max ?? timer.minutes)) / 2) * (timer.perSide ? 2 : 1);
    out.push([cue, Math.round(minutes * 10) / 10]);
  }
  return out;
}

/** The learned numbers from real pages: [[id, cue, minutes]]. */
export function realTimes() {
  return existsSync(REAL) ? JSON.parse(readFileSync(REAL, "utf8")).times : [];
}

/** Relearns realTimes from the cached real pages of the sites that teach. */
export function learnReal() {
  const manifest = JSON.parse(readFileSync(new URL("real-sites.json", FIXTURES), "utf8"));
  const times = [];
  for (const want of manifest.recipes.filter(recipe => learnsFrom(recipe.site))) {
    const page = new URL(`${want.id}.html`, CACHE);
    if (!existsSync(page)) throw new Error(`${want.id} isn't cached: run make recipe-sites`);
    const recipe = detectRecipe(parseHTML(readFileSync(page, "utf8")), { url: want.url });
    for (const step of recipe?.steps ?? []) for (const [cue, minutes] of sentenceTimes(step.text)) times.push([want.id, cue, minutes]);
  }
  return times;
}

const quantile = (sorted, q) => {
  const at = (sorted.length - 1) * q, low = Math.floor(at), high = Math.ceil(at);
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
};

/** { cue: { minutes, low, high, count } } from the steps and the real pages' numbers. */
export function table(list = steps(), real = realTimes()) {
  const byCue = new Map();
  const add = (cue, minutes) => {
    if (!byCue.has(cue)) byCue.set(cue, []);
    byCue.get(cue).push(minutes);
  };
  for (const { text } of list) for (const [cue, minutes] of sentenceTimes(text)) add(cue, minutes);
  for (const [, cue, minutes] of real) add(cue, minutes);
  const out = {};
  for (const [cue, values] of [...byCue].sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = values.sort((a, b) => a - b);
    const round = value => Math.round(value * 10) / 10;
    out[cue] = { minutes: round(quantile(sorted, 0.5)), low: round(quantile(sorted, 0.25)), high: round(quantile(sorted, 0.75)), count: sorted.length };
  }
  return out;
}

export function source(list = steps(), real = realTimes()) {
  const written = list.filter(step => step.source === "lima-written").length;
  const pages = new Set(real.map(([id]) => id)).size;
  return `// Generated by browser/scripts/recipe_typical_times.mjs from ${list.length} recipe steps
// (${written} written for Lima's test set, ${list.length - written} from the recipe pages in
// browser/tests/fixtures/recipes) and ${real.length} timed sentences of ${pages} real recipe
// pages (browser/tests/fixtures/recipes/real-site-times.json). Each cue: the
// median minutes, the middle half (low, high) and how many sentences gave a
// time. Don't edit by hand.
export const TYPICAL_TIMES = ${JSON.stringify(table(list, real), null, 1)};
`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let real = realTimes();
  if (process.argv.includes("--real")) {
    real = learnReal();
    writeFileSync(REAL, `${JSON.stringify({
      about: "Numbers learned from real recipe pages by browser/scripts/recipe_typical_times.mjs --real: [page id, cue, minutes] for each sentence that gives one time and waits for a cue. Only the sites learnsFrom() picks; the others are held out. No page text.",
      times: real,
    }, null, 0).replace(/\],\[/g, "],\n[")}\n`);
    console.log(`learned ${real.length} times from ${new Set(real.map(([id]) => id)).size} pages`);
  }
  const text = source(steps(), real);
  if (process.argv.includes("--check")) {
    if (readFileSync(OUT, "utf8") !== text) { console.error("recipe-typical-times.sys.mjs is out of date: run node browser/scripts/recipe_typical_times.mjs"); process.exit(1); }
    console.log("ok");
  } else {
    writeFileSync(OUT, text);
    console.log(`wrote ${OUT.pathname}`);
  }
}
