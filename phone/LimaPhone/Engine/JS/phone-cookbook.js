// The Cookbook's list on the phone: Lima's cookbook and recipe modules,
// composed the way the Mac's cookbook.js page uses them. Nothing is reworked.
// A recipe itself is the Mac's own page (cookbook.js, Cookbook/RecipePage.swift).
import { CHAPTERS, chapterOf, contents, factsLine, recordFromRecipe, searchRecipes } from "./shared/cookbook.sys.mjs";
import { shoppingList } from "./shared/recipe.sys.mjs";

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

// As cookbook.js: written servings, the servings wanted and the ingredients.
const written = record => Math.max(1, Number(record.recipe?.servings) || 4);
const servingsOf = record => Math.max(1, Number(record.state?.servings) || written(record));
const ingredientsOf = record => (record.recipe?.ingredients ?? []).filter(item => item && typeof item === "object");

/** One shopping list from recipes, each at the servings it's set to. */
export function shopping(records) {
  return shoppingList(records.map(record => ({
    ingredients: ingredientsOf(record).filter(item => item.kind !== "group"),
    factor: servingsOf(record) / written(record),
    system: record.state?.system === "cups" ? "us" : "metric",
  })));
}
