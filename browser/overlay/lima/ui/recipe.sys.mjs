/* Recipes: structured from a page's schema.org data (JSON-LD or microdata),
 * scaled and converted on this Mac. No Gecko or DOM APIs, so `browser/tests`
 * runs it in Node; the page actor collects the raw data, Notes renders the
 * ```recipe block (rich-content.js).
 *
 * Quantities keep what they measure: weight, volume or count. Scaling is
 * linear except for seasoning and leavening (which scale more gently and say
 * so); temperatures and times in the steps are never changed. */

const FRACTIONS = { "½": 0.5, "⅓": 1 / 3, "⅔": 2 / 3, "¼": 0.25, "¾": 0.75, "⅕": 0.2, "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875, "⅙": 1 / 6 };

// Units: what they measure and their size in grams or millilitres.
const UNITS = [
  [["g", "gram", "grams", "gr"], "weight", 1],
  [["kg", "kilogram", "kilograms", "kilo", "kilos"], "weight", 1000],
  [["mg", "milligram", "milligrams"], "weight", 0.001],
  [["oz", "ounce", "ounces"], "weight", 28.349523125],
  [["lb", "lbs", "pound", "pounds"], "weight", 453.59237],
  [["ml", "millilitre", "milliliter", "millilitres", "milliliters", "mL"], "volume", 1],
  [["l", "litre", "liter", "litres", "liters", "L"], "volume", 1000],
  [["dl", "decilitre", "deciliter"], "volume", 100],
  [["tsp", "teaspoon", "teaspoons", "t"], "volume", 4.92892159375],
  [["tbsp", "tablespoon", "tablespoons", "tbs", "tbl", "T"], "volume", 14.78676478125],
  [["cup", "cups", "c"], "volume", 236.5882365],
  [["fl oz", "fluid ounce", "fluid ounces", "floz"], "volume", 29.5735295625],
  [["pint", "pints", "pt"], "volume", 473.176473],
  [["quart", "quarts", "qt"], "volume", 946.352946],
  [["gallon", "gallons", "gal"], "volume", 3785.411784],
  [["pinch", "pinches"], "volume", 0.3],
  [["dash", "dashes"], "volume", 0.6],
];
const UNIT = new Map(UNITS.flatMap(([names, kind, size]) => names.map(name => [name, { unit: names[0], kind, size }])));
// Count words that are part of the ingredient ("2 cloves garlic").
const COUNT_WORDS = ["clove", "cloves", "can", "cans", "slice", "slices", "piece", "pieces", "stick", "sticks", "sprig", "sprigs", "bunch", "bunches",
  "head", "heads", "package", "packages", "pkg", "bag", "bags", "jar", "jars", "large", "medium", "small", "whole", "handful", "handfuls"];

/** Seasoning and leavening: scaled more gently, and marked to taste. */
const GENTLE = /\b(salt|pepper|baking (powder|soda)|bicarbonate|yeast|cayenne|chil(i|li|e) (flakes|powder)|paprika|cumin|cinnamon|nutmeg|clove(s)? ground|ground clove|spice|seasoning|extract|vanilla|hot sauce|red pepper flakes)\b/i;

function number(text) {
  const clean = String(text).trim();
  if (FRACTIONS[clean] !== undefined) return FRACTIONS[clean];
  let match = clean.match(/^(\d+)\s*([½⅓⅔¼¾⅕⅛⅜⅝⅞⅙])$/);
  if (match) return Number(match[1]) + FRACTIONS[match[2]];
  match = clean.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (match) return Number(match[1]) + Number(match[2]) / Number(match[3]);
  match = clean.match(/^(\d+)\/(\d+)$/);
  if (match) return Number(match[1]) / Number(match[2]);
  const value = Number(clean.replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

const AMOUNT = String.raw`(?:\d+\s+\d+\/\d+|\d+\/\d+|\d+\s*[½⅓⅔¼¾⅕⅛⅜⅝⅞⅙]|[½⅓⅔¼¾⅕⅛⅜⅝⅞⅙]|\d+(?:[.,]\d+)?)`;

/** "2 1/2 cups (300 g) flour, sifted" → { quantity, unit, kind, name, note }. */
export function parseIngredient(raw) {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const out = { text, quantity: null, max: null, unit: "", kind: "count", name: text, note: "" };
  const match = text.match(new RegExp(`^(${AMOUNT})(?:\\s*(?:-|–|to)\\s*(${AMOUNT}))?\\s*(.*)$`, "i"));
  if (!match) return { ...out, kind: "other" };
  out.quantity = number(match[1]);
  out.max = match[2] ? number(match[2]) : null;
  let rest = match[3];
  // A unit, with or without a space or period ("200g", "1 tbsp.").
  const unit = rest.match(/^(fl\.? oz|fluid ounces?|[a-zA-Z]+)\.?(?=[\s,(]|$)\s*/);
  if (unit) {
    const word = unit[1].replace(/^fl\.? oz$/i, "fl oz");
    const known = UNIT.get(word) ?? UNIT.get(word.toLowerCase());
    if (known && !(word.length === 1 && word !== "T" && word !== "t" && word !== "c" && word !== "g" && word !== "l" && word !== "L")) {
      out.unit = known.unit;
      out.kind = known.kind;
      rest = rest.slice(unit[0].length);
    }
  }
  rest = rest.replace(/^of\s+/i, "");
  // "(300 g)" alternatives and ", sifted" notes.
  const notes = [];
  rest = rest.replace(/\(([^)]*)\)/g, (_, inner) => { notes.push(inner.trim()); return ""; }).replace(/\s+/g, " ").trim();
  const comma = rest.indexOf(",");
  if (comma > 0) { notes.push(rest.slice(comma + 1).trim()); rest = rest.slice(0, comma).trim(); }
  out.name = rest || text;
  out.note = notes.filter(Boolean).join("; ");
  return out;
}

/** ISO 8601 durations ("PT1H30M") or plain text, in minutes. */
export function minutes(value) {
  if (typeof value === "number") return value;
  const text = String(value ?? "");
  const iso = text.match(/^P(?:(\d+)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+)S)?)?$/i);
  if (iso && text !== "P" && text !== "PT") return Math.round((Number(iso[1] ?? 0) * 1440) + Number(iso[2] ?? 0) * 60 + Number(iso[3] ?? 0) + Number(iso[4] ?? 0) / 60) || null;
  return stepMinutes(text);
}

/** The time a step mentions ("simmer for 20 minutes", "1 hour"), in minutes. */
export function stepMinutes(text) {
  const match = String(text ?? "").match(/(\d+(?:\.\d+)?)(?:\s*(?:-|–|to)\s*(\d+(?:\.\d+)?))?\s*(hours?|hrs?|h\b|minutes?|mins?|m\b|seconds?|secs?)/i);
  if (!match) return null;
  const amount = Number(match[2] ?? match[1]);
  const unit = match[3].toLowerCase();
  return unit.startsWith("h") ? amount * 60 : unit.startsWith("s") ? Math.max(1, Math.round(amount / 60)) : amount;
}

const first = value => Array.isArray(value) ? value[0] : value;
const textOf = value => {
  if (value == null) return "";
  if (typeof value === "string") return value.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, "\"").replace(/\s+/g, " ").trim();
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join(", ");
  return textOf(value.name ?? value.text ?? "");
};

/** Every schema.org Recipe in parsed JSON-LD objects (or @graph lists). */
export function findRecipes(objects) {
  const out = [];
  const visit = (node, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 6 || out.length > 5) return;
    if (Array.isArray(node)) { for (const item of node) visit(item, depth + 1); return; }
    const type = [].concat(node["@type"] ?? []).map(String);
    if (type.some(entry => /(^|\/)Recipe$/i.test(entry))) out.push(node);
    for (const key of ["@graph", "mainEntity", "itemListElement", "item"]) if (node[key]) visit(node[key], depth + 1);
  };
  visit(objects);
  return out;
}

/** A clean recipe from schema.org data found on `url`. */
export function recipeFrom(data, url) {
  const steps = [];
  const addSteps = value => {
    if (!value) return;
    if (typeof value === "string") { for (const line of value.split(/\n+|(?<=\.)\s+(?=\d+\.\s)/)) if (textOf(line)) steps.push(textOf(line).replace(/^\d+[.)]\s*/, "")); return; }
    if (Array.isArray(value)) { for (const item of value) addSteps(item); return; }
    if (value["@type"] === "HowToSection" || value.itemListElement) { addSteps(value.itemListElement); return; }
    addSteps(value.text ?? value.name);
  };
  addSteps(data.recipeInstructions);
  const yieldText = textOf(first(data.recipeYield) ?? "");
  const servings = Math.max(1, Math.min(100, Math.round(Number(yieldText.match(/\d+/)?.[0] ?? 4))));
  let site = "";
  try { site = new URL(url).host.replace(/^www\./, ""); } catch {}
  const image = first(data.image);
  return {
    title: textOf(data.name) || "Recipe",
    author: textOf(first(data.author)),
    source: { url: /^https?:/.test(url ?? "") ? url : "", site },
    image: typeof image === "string" ? image : image?.url ?? "",
    description: textOf(data.description).slice(0, 600),
    servings,
    prepMinutes: minutes(data.prepTime), cookMinutes: minutes(data.cookTime), totalMinutes: minutes(data.totalTime),
    ingredients: [].concat(data.recipeIngredient ?? data.ingredients ?? []).map(textOf).filter(Boolean).slice(0, 80).map(parseIngredient),
    steps: steps.slice(0, 60).map(text => ({ text, minutes: stepMinutes(text) })),
    nutrition: data.nutrition?.calories ? { calories: textOf(data.nutrition.calories), estimate: true } : null,
  };
}

/** One ingredient scaled by `factor` (servings wanted / servings written). */
export function scaleIngredient(ingredient, factor) {
  if (ingredient.quantity == null || factor === 1) return { ...ingredient, gentle: false };
  const gentle = GENTLE.test(ingredient.name);
  // Seasoning and leavening grow more slowly than the rest; taste and adjust.
  const effective = gentle ? factor ** 0.75 : factor;
  const scale = value => value == null ? null : value * effective;
  return { ...ingredient, quantity: scale(ingredient.quantity), max: scale(ingredient.max), gentle };
}

const US_VOLUME = [["gallon", 3785.411784], ["quart", 946.352946], ["cup", 236.5882365], ["tbsp", 14.78676478125], ["tsp", 4.92892159375]];

/** In metric (g, kg, ml, l) or US customary (oz, lb, cups, tbsp, tsp). */
export function convertIngredient(ingredient, system) {
  if (ingredient.quantity == null || !["weight", "volume"].includes(ingredient.kind) || ["pinch", "dash"].includes(ingredient.unit)) return ingredient;
  // Spoons measure the same in both systems; small amounts stay in spoons.
  if (["tsp", "tbsp"].includes(ingredient.unit) && (ingredient.max ?? ingredient.quantity) * (UNIT.get(ingredient.unit)?.size ?? 1) < 60) return ingredient;
  const size = UNIT.get(ingredient.unit)?.size ?? 1;
  const base = ingredient.quantity * size, baseMax = ingredient.max == null ? null : ingredient.max * size;
  const pick = (value, unit, divisor) => ({ ...ingredient, quantity: value / divisor, max: baseMax == null ? null : baseMax / divisor, unit });
  if (system === "metric") {
    if (ingredient.kind === "weight") return base >= 1000 ? pick(base, "kg", 1000) : pick(base, "g", 1);
    return base >= 1000 ? pick(base, "l", 1000) : pick(base, "ml", 1);
  }
  if (ingredient.kind === "weight") return base >= 453.59237 ? pick(base, "lb", 453.59237) : pick(base, "oz", 28.349523125);
  // The largest US measure that gives at least ¼.
  for (const [unit, unitSize] of US_VOLUME) if (base / unitSize >= (unit === "tsp" ? 0 : 0.25)) return pick(base, unit, unitSize);
  return pick(base, "tsp", 4.92892159375);
}

const NICE = [[0, ""], [0.125, "⅛"], [0.25, "¼"], [1 / 3, "⅓"], [0.5, "½"], [2 / 3, "⅔"], [0.75, "¾"], [1, ""]];

/** 0.5 → "½", 1.333 → "1⅓" for US cooks; 412.5 → "413" in metric. */
export function formatQuantity(value, unit = "") {
  if (value == null) return "";
  if (["g", "ml"].includes(unit)) return String(value >= 10 ? Math.round(value / 5) * 5 : Math.round(value * 10) / 10);
  if (["kg", "l"].includes(unit)) return String(Math.round(value * 100) / 100);
  const whole = Math.floor(value + 1e-9);
  const part = value - whole;
  const [near, glyph] = NICE.reduce((best, entry) => Math.abs(entry[0] - part) < Math.abs(best[0] - part) ? entry : best);
  if (Math.abs(near - part) > 0.07 && value < 20) return String(Math.round(value * 100) / 100);
  if (near === 1) return String(whole + 1);
  return whole ? `${whole}${glyph}` : glyph || "0";
}

/** "1½ cups flour, sifted" for one ingredient as shown. */
export function ingredientLine(ingredient) {
  if (ingredient.quantity == null) return ingredient.text;
  const amount = formatQuantity(ingredient.quantity, ingredient.unit) + (ingredient.max != null ? `–${formatQuantity(ingredient.max, ingredient.unit)}` : "");
  return [amount, ingredient.unit, ingredient.name].filter(Boolean).join(" ") + (ingredient.note ? `, ${ingredient.note}` : "");
}

/** Substitutions worth knowing, for common ingredients. */
export const SUBSTITUTIONS = [
  [/\bbuttermilk\b/i, "1 cup milk + 1 tbsp lemon juice or vinegar, rested 5 minutes"],
  [/\beggs?\b/i, "Per egg: 1 tbsp ground flax + 3 tbsp water (for binding, not for rising)"],
  [/\bbutter\b/i, "¾ the amount of a neutral oil (texture changes in baking)"],
  [/\bsour cream\b/i, "Plain Greek yogurt, 1:1"],
  [/\bheavy cream\b|\bdouble cream\b/i, "Coconut cream for a dairy-free version, 1:1"],
  [/\bbreadcrumbs\b/i, "Crushed crackers or rolled oats, 1:1"],
  [/\bfresh herbs?\b|\bfresh (basil|parsley|thyme|oregano|rosemary)\b/i, "Dried herbs at about a third of the amount"],
  [/\bwhite wine\b/i, "Stock with a splash of white wine vinegar"],
  [/\bbrown sugar\b/i, "White sugar + 1 tbsp molasses per cup"],
  [/\bcornstarch\b|\bcornflour\b/i, "Twice the amount of all-purpose flour"],
];
export const substitution = name => SUBSTITUTIONS.find(([pattern]) => pattern.test(name))?.[1] ?? null;

/** One shopping list from several recipes: the same ingredient in the same
 * kind of measure adds up; anything else stays its own line. */
export function shoppingList(recipes) {
  const merged = new Map();
  for (const { ingredients, factor = 1, system = "metric" } of recipes) {
    for (const raw of ingredients) {
      const item = convertIngredient(scaleIngredient(raw, factor), "metric");
      const name = item.name.toLowerCase().replace(/\s+/g, " ").replace(/s$/, "");
      const key = `${name}|${item.quantity == null ? "none" : item.kind}`;
      const existing = merged.get(key);
      if (existing && item.quantity != null && existing.quantity != null) {
        const size = unit => UNIT.get(unit)?.size ?? 1;
        existing.quantity = (existing.quantity * size(existing.unit) + item.quantity * size(item.unit)) / size(existing.unit);
      } else if (!existing) merged.set(key, { ...item, system });
    }
  }
  return [...merged.values()].map(item => ingredientLine(item.system === "us" ? convertIngredient(item, "us") : convertIngredient(item, "metric")));
}

/** The note a recipe becomes: attribution, then the live recipe block. */
export function recipeMarkdown(recipe) {
  const by = [recipe.author && `by ${recipe.author}`, recipe.source.url && `from [${recipe.source.site || "the original"}](${recipe.source.url})`].filter(Boolean).join(" ");
  const lines = [];
  if (recipe.description) lines.push(recipe.description, "");
  if (by) lines.push(`Imported recipe ${by}.`, "");
  lines.push("```recipe", JSON.stringify({ ...recipe, title: undefined, description: undefined }), "```", "", "## My notes", "", "");
  return lines.join("\n");
}
