// The Cookbook on the phone: Lima's cookbook, recipe and recipe-tips modules,
// composed the way the Mac's cookbook.js page uses them. Nothing is reworked.
import { CHAPTERS, chapterOf, contents, cookSequence, factsLine, partsLine, recordFromRecipe, searchRecipes } from "./shared/cookbook.sys.mjs";
import { convertIngredient, durationText, formatQuantity, scaleIngredient, shoppingList, stepTimers, substitution, typicalTimer } from "./shared/recipe.sys.mjs";
import { bakingTips, stepHints, weighIngredient } from "./shared/recipe-tips.sys.mjs";

/** The chapters with their recipes, newest first, each recipe's facts line,
 * and every chapter name there is (his own included). */
export function library(records) {
  const { chapters } = contents(records);
  return {
    chapters: chapters.map(({ name, ids }) => ({ name, ids })),
    facts: Object.fromEntries(records.map(record => [record.id, factsLine(record)])),
    chapterOf: Object.fromEntries(records.map(record => [record.id, chapterOf(record)])),
    names: [...new Set([...CHAPTERS, ...records.map(chapterOf)])],
  };
}

/** A recipe found on a page, as the Cookbook keeps it. */
export const record = (recipe, now = Date.now()) => recordFromRecipe(recipe, { now });

/** Recipes matching `query`, best first: [{ id, matched, score }]. */
export const search = (records, query, limit = 40) =>
  searchRecipes(records, query, { limit }).map(({ record, matched, score }) => ({ id: record.id, matched, score }));

// As cookbook.js: written servings, the servings wanted, the steps and ingredients.
const written = record => Math.max(1, Number(record.recipe?.servings) || 4);
const servingsOf = record => Math.max(1, Number(record.state?.servings) || written(record));
const stepsOf = record => (record.recipe?.steps ?? []).map(step => typeof step === "string" ? { text: step } : step).filter(step => typeof step?.text === "string")
  .map(step => ({ ...step, timers: Array.isArray(step.timers) ? step.timers : stepTimers(step.text) }));
const ingredientsOf = record => (record.recipe?.ingredients ?? []).filter(item => item && typeof item === "object");
const recipeData = record => ({ ...record.recipe, steps: stepsOf(record), ingredients: ingredientsOf(record) });

function amountOf(record, item) {
  if (item.quantity == null) return null;
  const scaled = scaleIngredient(item, servingsOf(record) / written(record));
  const shown = record.state?.system === "cups" ? convertIngredient(scaled, "us") : weighIngredient(scaled);
  const amount = formatQuantity(shown.quantity, shown.unit) + (shown.max != null ? `–${formatQuantity(shown.max, shown.unit)}` : "");
  return { amount: [amount, shown.unit].filter(Boolean).join(" "), gentle: !!scaled.gentle };
}

// `index` is the timer's place in the step's own times, unfiltered (a typical
// time is 0): with the recipe id and step it is the timer's id on every device
// (timer-sync.sys.mjs).
const timerOf = (timer, index, typical = false) => ({
  index, seconds: Math.max(1, Math.round(timer.minutes * 60)), maxSeconds: timer.max ? Math.round(timer.max * 60) : null,
  label: typical ? timer.label : durationText(timer.minutes) + (timer.max ? `–${durationText(timer.max)}` : "") + (timer.perSide ? " per side" : ""),
  typical, passive: !!timer.passive,
});

/** Everything the recipe view and cooking mode show, scaled and measured as
 * the record's state says (servings, grams or cups). */
export function view(record) {
  const recipe = record.recipe ?? {};
  const ingredients = [];
  let group = null;
  ingredientsOf(record).forEach((item, index) => {
    if (item.kind === "group") { ingredients.push({ group: item.name }); return; }
    if (item.group && item.group !== group) ingredients.push({ group: item.group });
    group = item.group ?? group;
    const shown = amountOf(record, item);
    ingredients.push(shown
      ? { index, amount: shown.amount, name: `${item.name}${item.note ? `, ${item.note}` : ""}`, gentle: shown.gentle, swap: substitution(item.name) }
      : { index, amount: "", name: item.text ?? item.name, gentle: false, swap: null });
  });
  const steps = stepsOf(record);
  const order = record.state?.order ?? [];
  return {
    id: record.id, title: record.title || recipe.title || "Recipe", facts: factsLine(record),
    description: recipe.description ?? "", image: typeof recipe.image === "string" && /^https:/.test(recipe.image) ? recipe.image : "",
    source: recipe.source ?? {}, author: recipe.author ?? "",
    written: written(record), servings: servingsOf(record), system: record.state?.system === "cups" ? "cups" : "grams",
    ingredients,
    steps: steps.map((step, index) => {
      const timers = step.timers.map((timer, at) => ({ timer, at })).filter(({ timer }) => !timer.optional && !timer.within && timer.minutes > 0)
        .slice(0, 3).map(({ timer, at }) => timerOf(timer, at));
      const typical = timers.length ? null : typicalTimer(step.text, undefined, { next: steps[index + 1]?.text ?? "" });
      return { index, text: step.text, section: step.section ?? "", timers: typical ? [timerOf(typical, 0, true)] : timers };
    }),
    sequence: cookSequence(recipeData(record), order),
    parts: partsLine(recipeData(record), order),
  };
}

/** Cook along's hints and tips beside step `index`: [{ title, text }], at most three. */
export function hints(record, index, done = []) {
  const recipe = recipeData(record);
  const sequence = cookSequence(recipe, record.state?.order ?? []);
  const tips = [...stepHints(recipe, index, { sequence, done }), ...bakingTips(recipe, index)];
  return tips.slice(0, 3).map(tip => ({ title: tip.title ?? "", text: tip.text ?? String(tip) }));
}

/** One shopping list from recipes, each at the servings it's set to. */
export function shopping(records) {
  return shoppingList(records.map(record => ({
    ingredients: ingredientsOf(record).filter(item => item.kind !== "group"),
    factor: servingsOf(record) / written(record),
    system: record.state?.system === "cups" ? "us" : "metric",
  })));
}
