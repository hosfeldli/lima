/* The Cookbook's model: a recipe as the Cookbook keeps it, its chapter and
 * drawing, the contents with page numbers, search, the move from recipe
 * notes, and the order Cook along takes a recipe's parts in. No Gecko or
 * DOM APIs, so `browser/tests` runs it in Node; the page is cookbook.js, the
 * store is Cookbook.swift and the browser's side is LimaCookbook.sys.mjs.
 *
 * A record:
 *   { id, title, chapter ("" = picked for you), drawing ("" = picked),
 *     note (his own note on it), photo (a picture he added, or an attached
 *     one from a note), recipe (recipe.sys.mjs `recipeFrom`), state
 *     { servings, system: "grams" | "cups", checked, done, order, step },
 *     savedAt, updatedAt, cookedAt (ms), fromNote (the note it moved from) } */
import { DRAWINGS, KINDS, drawing } from "./cookbook-drawings.sys.mjs";
import { durationText, partLabel, recipeParts } from "./recipe.sys.mjs";

/** His chapters, in the book's order; recipes he files elsewhere add more. */
export const CHAPTERS = Object.freeze(["Breads", "Bakes and sweets", "Weeknight", "Soups and stews", "Weekend cooking", "Saved from the web, to try"]);
/** Recipes on a chapter's page: two to a page. */
export const PER_PAGE = 2;
/** The contents spread is pages 1 and 2; chapters start on page 3. */
export const FIRST_PAGE = 3;

const words = value => String(value ?? "");
const list = value => [].concat(value ?? []).map(words);

/** The ingredients' names: the Cookbook's list has only those. */
const ingredientsOf = recipe => recipe?.ingredients?.map(item => words(item.name ?? item.text)) ?? list(recipe?.ingredientNames);

/** The drawing among `drawings` for a recipe, from its category, title,
 * keywords and first ingredients (each drawing's words; a match in the
 * category or title counts most, and a particular dish named in the title
 * beats the kind of dish it is). */
function pickFrom(drawings, recipe) {
  const appendix = recipe?.appendix ?? {};
  const title = words(recipe?.title);
  const ingredients = ingredientsOf(recipe);
  const sources = [
    [list(appendix.course).join(" "), 3], [title, 3], [list(appendix.keywords).join(" "), 2],
    [list(appendix.cuisine).join(" "), 1], [ingredients.slice(0, 6).join(" "), 1],
  ];
  let best = null, bestScore = 0;
  for (const entry of drawings) {
    let score = 0;
    // A particular dish goes by its name: baguettes in the ingredients don't make one.
    if (entry.like) score = entry.words.test(title) ? 10 : 0;
    else for (const [text, weight] of sources) if (text && entry.words.test(text)) score += weight;
    if (!score) continue;
    score += entry.weight / 10;
    if (score > bestScore) { best = entry; bestScore = score; }
  }
  if (best) return best.id;
  const flour = ingredients.some(name => /\bflour\b/i.test(name));
  const sugar = ingredients.some(name => /\bsugar\b/i.test(name));
  return flour && sugar ? "cake" : flour ? "bread" : "stew";
}

/** The drawing Lima picks for a recipe. */
export const pickDrawing = recipe => pickFrom(DRAWINGS, recipe);

const SWEET = new Set(["pie", "tart", "cake", "cupcake", "cookies", "brownies", "icecream", "pancakes"]);

/** The recipe's drawing: his choice, else the one picked for it. Recipes
 * saved when there were thirty kept the one Lima picked then as if he had
 * chosen it; those take today's pick. */
export function drawingOf(record) {
  const recipe = record?.recipe ?? {};
  const kept = record?.drawing;
  return drawing(kept && kept !== pickFrom(KINDS, recipe) ? kept : pickDrawing(recipe)).id;
}

/** The chapter a recipe is in: his choice, else from its kind and time. */
export function chapterOf(record) {
  if (record?.chapter) return record.chapter;
  const shown = drawing(drawingOf(record));
  const kind = shown.like || shown.id;
  if (kind === "bread" || kind === "focaccia") return "Breads";
  if (SWEET.has(kind) && kind !== "pancakes") return "Bakes and sweets";
  if (["soup", "stew", "curry"].includes(kind)) return "Soups and stews";
  if (!record?.cookedAt && record?.recipe?.source?.url) return "Saved from the web, to try";
  const minutes = record?.recipe?.totalMinutes || 0;
  return minutes && minutes > 60 ? "Weekend cooking" : "Weeknight";
}

/** The contents: chapters in the book's order with their recipes (newest
 * first) and the page each starts on, and every page after the contents. */
export function contents(records) {
  const byChapter = new Map();
  for (const record of [...records].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))) {
    const name = chapterOf(record);
    if (!byChapter.has(name)) byChapter.set(name, []);
    byChapter.get(name).push(record);
  }
  const names = [...CHAPTERS.filter(name => byChapter.has(name)), ...[...byChapter.keys()].filter(name => !CHAPTERS.includes(name)).sort()];
  const chapters = [], pages = [];
  for (const name of names) {
    const recipes = byChapter.get(name);
    chapters.push({ name, page: FIRST_PAGE + pages.length, count: recipes.length, drawing: drawingOf(recipes[0]), ids: recipes.map(record => record.id) });
    for (let at = 0; at < recipes.length; at += PER_PAGE) pages.push({ number: FIRST_PAGE + pages.length, chapter: name, first: at === 0, records: recipes.slice(at, at + PER_PAGE) });
  }
  return { chapters, pages };
}

/** The spreads after the contents: [[left, right]] (right may be null). */
export function spreads(pages) {
  const out = [];
  for (let at = 0; at < pages.length; at += 2) out.push([pages[at], pages[at + 1] ?? null]);
  return out;
}

/** The spread that holds page `number` (0 is the contents). */
export const spreadOf = number => number < FIRST_PAGE ? 0 : 1 + Math.floor((number - FIRST_PAGE) / 2);

/** "3 hours · 8 slices · from the New York Times". */
export function factsLine(record) {
  const recipe = record?.recipe ?? {};
  const minutes = recipe.totalMinutes || ((recipe.prepMinutes || 0) + (recipe.cookMinutes || 0)) || 0;
  const amount = recipe.yieldText || (recipe.servings ? `${recipe.servings} serving${recipe.servings === 1 ? "" : "s"}` : "");
  const from = recipe.source?.site ? `from ${recipe.source.site}` : record?.fromNote ? "from your Notebook" : "";
  return [minutes ? durationText(minutes) : "", amount, from].filter(Boolean).join(" · ");
}

/* ---------- Search ---------- */

const fold = text => String(text ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/** Recipes matching `query`, best first: every word must match somewhere;
 * the title counts most, then ingredients, then chapter, kind and words,
 * then his note and the site. An empty query lists the newest first.
 * Returns [{ record, score, matched }], `matched` the best field. */
export function searchRecipes(records, query, { limit = 50 } = {}) {
  const terms = fold(query).split(/[^\p{L}\d]+/u).filter(term => term.length > 1 || /\d/.test(term));
  const out = [];
  for (const record of records) {
    const recipe = record.recipe ?? {};
    const fields = [
      ["title", fold(record.title ?? recipe.title), 10],
      ["ingredient", fold([...(recipe.ingredientNames ?? []), ...(recipe.ingredients ?? []).map(item => item.name ?? item.text)].join(" · ")), 4],
      ["chapter", fold([chapterOf(record), drawing(drawingOf(record)).label, ...list(recipe.appendix?.course), ...list(recipe.appendix?.cuisine), ...list(recipe.appendix?.keywords)].join(" ")), 2],
      ["note", fold([record.note, recipe.source?.site, recipe.author, recipe.description].join(" ")), 1],
    ];
    let score = 0, matched = "";
    let all = true;
    for (const term of terms) {
      let best = 0, field = "";
      for (const [name, text, weight] of fields) {
        if (!text) continue;
        const at = text.search(new RegExp(`(^|[^\\p{L}\\d])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "u"));
        if (at < 0) continue;
        const value = weight * (at === 0 ? 1.5 : 1);
        if (value > best) { best = value; field = name; }
      }
      if (!best) { all = false; break; }
      score += best;
      if (!matched || field === "title") matched = field;
    }
    if (!all) continue;
    out.push({ record, score: score + (record.cookedAt ? 0.5 : 0), matched: matched || "recent" });
  }
  out.sort((a, b) => b.score - a.score || (b.record.updatedAt ?? 0) - (a.record.updatedAt ?? 0));
  return out.slice(0, limit);
}

/* ---------- New recipes and recipe notes ---------- */

/** A recipe's id: its title as words, then a few random letters. */
export function recipeId(title, random = Math.random) {
  const slug = fold(title).replace(/[^\p{L}\d]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "recipe";
  const tail = Array.from({ length: 6 }, () => "abcdefghjkmnpqrstuvwxyz23456789"[Math.floor(random() * 31)]).join("");
  return `${slug}-${tail}`;
}

/** A recipe read from a page, as the Cookbook keeps it. */
export function recordFromRecipe(recipe, { id = recipeId(recipe?.title ?? "Recipe"), now = Date.now(), note = "" } = {}) {
  const { detectedFrom, ...clean } = recipe ?? {};
  return { id, title: clean.title || "Recipe", chapter: "", drawing: "", note, recipe: clean, state: {}, savedAt: now };
}

const RECIPE_BLOCK = /```recipe[^\n]*\n([\s\S]*?)\n```/;

/** The recipe block in a note's Markdown, or null. */
export function recipeBlock(markdown) {
  const match = String(markdown ?? "").match(RECIPE_BLOCK);
  if (!match) return null;
  try {
    const block = JSON.parse(match[1]);
    return block && Array.isArray(block.ingredients) && Array.isArray(block.steps) ? block : null;
  } catch {
    return null;
  }
}

/** Whether a note is a saved recipe: a recipe block, and either filed under
 * Recipes or written the way Save Recipe wrote them ("Saved from …"). */
export function isRecipeNote(note, { inRecipes = false } = {}) {
  if (!recipeBlock(note?.markdown)) return false;
  return inRecipes || /^\s*Saved (from|recipe)\b/.test(String(note?.markdown ?? ""));
}

/** A recipe note as a Cookbook recipe: its block, its title, what he wrote
 * under "My notes" (or anywhere outside the block), and how he left it. */
export function recordFromNote(note, { now = Date.now() } = {}) {
  const markdown = String(note?.markdown ?? "");
  const block = recipeBlock(markdown);
  if (!block) return null;
  const { state = {}, ...recipe } = block;
  const title = String(note.title || recipe.title || "Recipe").trim();
  const after = markdown.replace(RECIPE_BLOCK, "\u0000").split("\u0000")[1] ?? "";
  const mine = after.replace(/^\s*##\s*My notes\s*$/im, "").trim();
  const before = markdown.split(RECIPE_BLOCK)[0].replace(/^\s*Saved (from \[[^\]]*\]\([^)]*\)|recipe)(, by [^\n]*)?\.?\s*$/im, "").trim();
  const record = recordFromRecipe({ ...recipe, title }, { id: `note-${String(note.id).replace(/[^\w-]/g, "").slice(0, 60)}`, now, note: [before, mine].filter(Boolean).join("\n\n") });
  record.savedAt = Number(note.createdAt) || Number(note.created) || now;
  record.state = {
    servings: Number(state.servings) || undefined, system: state.system === "us" ? "cups" : "grams",
    checked: Array.isArray(state.checked) ? state.checked : [], done: Array.isArray(state.done) ? state.done : [],
  };
  if (state.favorite) record.favorite = true;
  if (state.rating) record.rating = Number(state.rating) || 0;
  if (typeof recipe.image === "string" && recipe.image.startsWith("lima-attachment:")) record.photo = recipe.image;
  record.fromNote = String(note.id);
  return record;
}

/* ---------- Cook along ---------- */

/** The order Cook along takes the steps in: the parts in `order` (part
 * names), then any left, each part's steps in the recipe's order. */
export function cookSequence(recipe, order = []) {
  const steps = recipe?.steps ?? [];
  const parts = recipeParts(recipe);
  if (!parts.length || !order?.length) return steps.map((_, index) => index);
  const named = order.map(name => parts.find(part => part.name === name)).filter(Boolean);
  const rest = parts.filter(part => !named.includes(part));
  // Steps before the first part ("Getting started") stay first.
  const start = rest.filter(part => !part.name);
  return [...start, ...named, ...rest.filter(part => part.name)].flatMap(part => part.steps);
}

/** "Crust, then filling" or "Dough, filling, then glaze". */
export function partsLine(recipe, order = []) {
  const parts = recipeParts(recipe).filter(part => part.name);
  if (parts.length < 2) return "";
  const sequence = cookSequence(recipe, order);
  const names = parts.slice().sort((a, b) => sequence.indexOf(a.steps[0]) - sequence.indexOf(b.steps[0])).map(part => partLabel(part.name));
  const tail = names.slice(1).map(name => name.toLowerCase());
  return names.length === 2 ? `${names[0]}, then ${tail[0]}` : `${[names[0], ...tail.slice(0, -1)].join(", ")}, then ${tail.at(-1)}`;
}

/** The run a recipe's Cook along uses (LimaRecipeTimers keys runs by this). */
export const runKey = id => `cookbook:${id}`;

/** What's cooking now, for the contents' note: the first Cook along run on
 * a Cookbook recipe, its step and the time left on its soonest timer. */
export function cookingNow(snapshot, records, now = Date.now()) {
  for (const run of snapshot?.runs ?? []) {
    const id = run.cookbook || (String(run.recipe).startsWith("cookbook:") ? String(run.recipe).slice(9) : "");
    const record = records.find(entry => entry.id === id);
    if (!record) continue;
    const timers = (snapshot.timers ?? []).filter(timer => timer.recipe === run.recipe && timer.state === "running");
    const left = timers.length ? Math.min(...timers.map(timer => Math.max(0, timer.endsAt - now))) : null;
    return { id, title: record.title, step: run.step, steps: run.steps, left };
  }
  return null;
}
