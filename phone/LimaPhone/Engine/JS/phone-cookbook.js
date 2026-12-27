// The Cookbook's list on the phone: Lima's cookbook and recipe modules,
// composed the way the Mac's cookbook.js page uses them. Nothing is reworked.
// A recipe itself is the Mac's own page (cookbook.js, Cookbook/RecipePage.swift).
import { CHAPTERS, chapterOf, contents, cookSequence, factsLine, recordFromRecipe, searchRecipes } from "./shared/cookbook.sys.mjs";
import { convertIngredient, formatQuantity, scaleIngredient, shoppingList, stepTimers, typicalTimer } from "./shared/recipe.sys.mjs";
import { weighIngredient } from "./shared/recipe-tips.sys.mjs";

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

/* ---------- Siri (Siri/CookVoice.swift) ---------- */

const UNITS = {
  g: "gram", kg: "kilogram", ml: "milliliter", l: "liter", oz: "ounce", "fl oz": "fluid ounce", lb: "pound",
  tbsp: "tablespoon", tsp: "teaspoon", cup: "cup", quart: "quart", gallon: "gallon", pint: "pint",
};
const FRACTIONS = { "½": "a half", "¼": "a quarter", "¾": "three quarters", "⅓": "a third", "⅔": "two thirds", "⅛": "an eighth" };
const sayNumber = text => {
  const [, whole, glyph] = String(text).match(/^(\d*)([½¼¾⅓⅔⅛])$/) ?? [];
  return !glyph ? String(text) : whole ? `${whole} and ${FRACTIONS[glyph]}` : FRACTIONS[glyph];
};
/** "tbsp" → "tablespoon" or "tablespoons"; a unit this doesn't know stays as it is. */
const sayUnit = (unit, one) => UNITS[unit] ? UNITS[unit] + (one ? "" : "s") : unit;

/** A step as it's read aloud: short measures in full ("2 tbsp" → "2 tablespoons"). */
export const spoken = text => String(text ?? "").replace(/\s+/g, " ").trim()
  .replace(/(\d+\s\d\/\d|\d+(?:[.,/]\d+)?\s?[½¼¾⅓⅔⅛]?|[½¼¾⅓⅔⅛])(\s?)(fl oz|tbsps?|tsps?|kg|ml|oz|lbs?|g|l)\b\.?(?=[\s,;:)]|$)/gi, (all, amount, gap, unit) => {
    const known = unit.toLowerCase().replace(/^(tbsp|tsp|lb)s$/, "$1");
    const one = /^(1|1\/\d|[½¼¾⅓⅔⅛])$/.test(amount.trim());
    // A stop after the measure that ended the sentence stays one.
    return `${amount.trim()} ${sayUnit(known, one)}${all.endsWith(".") && known.length === 1 ? "." : ""}`;
  });

/** One ingredient's amount as the recipe page shows it (cookbook.js `amountOf`),
 * at the servings and in the measures it's set to, said in words. */
function sayAmount(record, item) {
  if (item.quantity == null) return "";
  const scaled = scaleIngredient(item, servingsOf(record) / written(record));
  const shown = record.state?.system === "cups" ? convertIngredient(scaled, "us") : weighIngredient(scaled);
  const low = formatQuantity(shown.quantity, shown.unit), high = shown.max == null ? "" : formatQuantity(shown.max, shown.unit);
  const one = !high && (shown.quantity <= 1 || low === "1");
  return [high ? `${sayNumber(low)} to ${sayNumber(high)}` : sayNumber(low), shown.unit ? sayUnit(shown.unit, one) : ""].filter(Boolean).join(" ")
    // "a half cup", "a half of a cup": the first is how it's said.
    .trim();
}

/** Everything Siri needs to cook a recipe with you: the steps in the order Cook
 * along takes them, each with the timer its page offers (cookbook.js `stepTimer`),
 * and the ingredients, one entry for each name however many lines it has. */
export function cookPlan(record) {
  const steps = (record.recipe?.steps ?? []).map(step => typeof step === "string" ? { text: step } : step).filter(step => typeof step?.text === "string")
    .map(step => ({ ...step, timers: Array.isArray(step.timers) ? step.timers : stepTimers(step.text) }));
  const ingredients = ingredientsOf(record);
  const byName = new Map();
  for (const item of ingredients) {
    if (item.kind === "group") continue;
    const name = String(item.name || item.text || "").replace(/\s+/g, " ").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (!byName.has(key)) byName.set(key, { name, amounts: [] });
    byName.get(key).amounts.push(sayAmount(record, item));
  }
  return {
    order: cookSequence({ ...record.recipe, steps, ingredients }, record.state?.order ?? []),
    steps: steps.map(step => {
      const own = step.timers[0], timer = own ?? typicalTimer(step.text);
      return { text: step.text, say: spoken(step.text), timer: timer ? { minutes: timer.minutes, label: timer.label, typical: !own } : null };
    }),
    ingredients: [...byName.values()],
  };
}

/** The shopping list's lines, read aloud. */
export const spokenAll = lines => lines.map(spoken);
