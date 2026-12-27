import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { CHAPTERS, FIRST_PAGE, chapterOf, contents, cookSequence, cookingNow, drawingOf, factsLine, isRecipeNote, partsLine, pickDrawing, recipeBlock,
  recipeId, recordFromNote, recordFromRecipe, runKey, searchRecipes, spreadOf, spreads } from "../overlay/lima/ui/cookbook.sys.mjs";
import { DRAWINGS, DRAWING_IDS, KINDS, drawing } from "../overlay/lima/ui/cookbook-drawings.sys.mjs";
import { PANTRY, TOOL_DRAWINGS, pantryDrawing, pantryFor, toolsFor } from "../overlay/lima/ui/cookbook-pantry.sys.mjs";
import { bakingTips, gramsOf, isBaking, stepHints, weighIngredient } from "../overlay/lima/ui/recipe-tips.sys.mjs";
import { parseIngredient, recipeFrom, recipeMarkdown, scaleIngredient } from "../overlay/lima/ui/recipe.sys.mjs";
import { detectRecipe } from "../overlay/lima/ui/recipe-detect.sys.mjs";
import { parseHTML } from "./mini-dom.mjs";

const page = (name, dir = "") => detectRecipe(parseHTML(readFileSync(new URL(`./fixtures/recipes/${dir}${name}`, import.meta.url), "utf8")), { url: `https://recipes.example/${name}` });

test("over a hundred drawings, each two layers: a wash and 1.7 px ink lines", () => {
  assert.ok(DRAWINGS.length >= 100, `${DRAWINGS.length} drawings`);
  assert.equal(KINDS.length, 30);
  for (const entry of DRAWINGS) if (entry.like) assert.ok(KINDS.some(kind => kind.id === entry.like), `${entry.id} is like ${entry.like}`);
  assert.equal(new Set(DRAWING_IDS).size, DRAWINGS.length, "ids are unique");
  for (const entry of DRAWINGS) {
    assert.match(entry.wash.light, /^#[0-9a-f]{6}$/i, entry.id);
    assert.match(entry.wash.dark, /^#[0-9a-f]{6}$/i, entry.id);
    assert.match(entry.blob, /^M[\d\s.,a-z-]+z$/i, `${entry.id} wash`);
    assert.ok(entry.lines.length >= 2 && entry.lines.every(path => /^M[\d\s.,a-zA-Z-]+$/.test(path)), `${entry.id} lines`);
    // Every number in the box: 180 × 120.
    for (const path of [entry.blob, ...entry.lines]) {
      const absolute = path.match(/[ML]\s*-?\d+(\.\d+)?\s+-?\d+(\.\d+)?/g) ?? [];
      for (const point of absolute) {
        const [x, y] = point.slice(1).trim().split(/\s+/).map(Number);
        assert.ok(x >= 0 && x <= 180 && y >= 0 && y <= 120, `${entry.id}: ${point}`);
      }
    }
  }
  assert.equal(drawing("nope").id, "bread", "an unknown drawing falls back to the loaf");
});

test("each recipe gets the drawing its category and words call for", () => {
  const cases = [
    [{ title: "Brown Butter Apple Pie" }, "applepie"], [{ title: "Overnight Focaccia" }, "focaccia"], [{ title: "Sourdough boule" }, "bread"],
    [{ title: "Chocolate Layer Cake with Ganache Drip" }, "chocolatecake"], [{ title: "Brown Butter Chocolate Chip Cookies" }, "cookies"],
    [{ title: "My Weeknight Black Bean Soup" }, "soup"], [{ title: "Grandma Ruth's Banana Bread" }, "bananabread"], [{ title: "Smash Burgers" }, "burger"], [{ title: "Sour cherry pie" }, "cherrypie"],
    [{ title: "Pan bagnat", ingredients: [{ name: "baguette" }] }, "bread"], [{ title: "Easy chicken korma" }, "curry"], [{ title: "Creamy Tuscan Chicken Pasta" }, "pasta"],
    [{ title: "Sheet Pan Pizza" }, "pizza"], [{ title: "Lemon ricotta pancakes with blueberry compote" }, "pancakes"],
    [{ title: "Charred Corn Salad", appendix: { course: ["Salad"] } }, "salad"], [{ title: "Pork and Cabbage Dumplings" }, "dumplings"],
    [{ title: "Crunchy Taco Salad", appendix: { course: ["Tacos"] } }, "tacos"], [{ title: "Shakshuka with Feta" }, "eggs"],
    [{ title: "Classic Guacamole" }, "guacamole"], [{ title: "Blueberry Oat Muffins" }, "cupcake"], [{ title: "Rhubarb compote", appendix: { keywords: ["jam"] } }, "preserves"],
    [{ title: "Something", ingredients: [{ name: "flour" }, { name: "sugar" }] }, "cake"], [{ title: "Something" }, "stew"],
  ];
  for (const [recipe, want] of cases) assert.equal(pickDrawing(recipe), want, recipe.title);
  assert.equal(drawingOf({ drawing: "fish", recipe: { title: "Pie" } }), "fish", "his choice wins");
  assert.equal(drawingOf({ drawing: "bread", recipe: { title: "Banana bread" } }), "bananabread", "the one picked for it when there were thirty gives way to today's");
  assert.equal(drawingOf({ drawing: "cake", recipe: { title: "Banana bread" } }), "cake", "one he chose stays");
  assert.equal(recordFromRecipe({ title: "Banana bread", ingredients: [], steps: [] }).drawing, "", "a new recipe's is picked as it's shown");
});

test("ingredients and tools have small drawings of their own", () => {
  const all = [...PANTRY, ...TOOL_DRAWINGS];
  assert.ok(all.length >= 50, `${all.length}`);
  assert.equal(new Set(all.map(entry => entry.id)).size, all.length);
  for (const entry of all) {
    assert.match(entry.blob, /^M[\d\s.,a-z-]+z$/i, entry.id);
    assert.ok(entry.lines.length >= 2 && entry.lines.every(path => /^M[\d\s.,a-zA-Z-]+$/.test(path)), entry.id);
    for (const point of [entry.blob, ...entry.lines].flatMap(path => path.match(/[ML]\s*-?\d+(\.\d+)?\s+-?\d+(\.\d+)?/g) ?? [])) {
      assert.ok(point.slice(1).trim().split(/\s+/).map(Number).every(at => at >= 0 && at <= 64), `${entry.id}: ${point}`);
    }
  }
  const cases = [["2 large eggs", "egg"], ["egg noodles", "pasta"], ["unsalted butter", "butter"], ["peanut butter", "nuts"], ["coconut milk", "coconut"], ["chicken stock", undefined],
    ["freshly ground black pepper", "salt"], ["red bell pepper", "pepper"], ["garlic cloves", "garlic"], ["cloves garlic, minced", "garlic"], ["bread flour", "flour"], ["butternut squash", "pumpkin"],
    ["cream cheese", "cheese"], ["cherry tomatoes", "tomato"], ["olive oil", "oil"], ["sweet potatoes", "pumpkin"], ["baking soda", undefined], ["very ripe bananas", "banana"], ["red wine vinegar", undefined], ["green beans", "peas"]];
  for (const [text, want] of cases) assert.equal(pantryDrawing(text)?.id, want, text);
  const recipe = { ingredients: ["flour", "salt", "bananas", "eggs", "ripe bananas"].map(name => ({ name })), steps: [{ text: "Preheat the oven." }, { text: "Whisk the eggs in a bowl." }] };
  assert.deepEqual(pantryFor(recipe).map(entry => entry.id), ["banana", "egg", "flour", "salt"], "each once, the everyday ones last");
  assert.equal(pantryFor(recipe, 2).length, 2);
  assert.deepEqual(toolsFor(recipe).map(entry => entry.id), ["oven", "whisk", "bowl"]);
  assert.deepEqual([pantryFor({}), toolsFor(null)], [[], []]);
});

test("chapters come from the kind of dish, whether it's been cooked, and time", () => {
  const record = (title, extra = {}) => ({ id: title, title, ...extra, recipe: { title, source: { url: "https://x.example/" }, ...extra.recipe } });
  assert.equal(chapterOf(record("Rosemary focaccia")), "Breads");
  assert.equal(chapterOf(record("Sour cherry pie")), "Bakes and sweets");
  assert.equal(chapterOf(record("Chicken noodle soup")), "Soups and stews");
  assert.equal(chapterOf(record("Tomato and corn salad")), "Saved from the web, to try", "never cooked, from the web");
  assert.equal(chapterOf(record("Tomato and corn salad", { cookedAt: 1, recipe: { totalMinutes: 20 } })), "Weeknight");
  assert.equal(chapterOf(record("Braised short ribs", { cookedAt: 1, drawing: "steak", recipe: { totalMinutes: 210 } })), "Weekend cooking");
  assert.equal(chapterOf(record("Anything", { chapter: "Mom's" })), "Mom's", "his own chapter");
});

test("the contents list chapters in the book's order with the page each starts on", () => {
  const records = [
    { id: "a", title: "Focaccia", updatedAt: 3, recipe: { title: "Focaccia" } },
    { id: "b", title: "Country loaf", updatedAt: 5, recipe: { title: "Country loaf" } },
    { id: "c", title: "Rye bread", updatedAt: 1, recipe: { title: "Rye bread" } },
    { id: "d", title: "Apple pie", updatedAt: 2, recipe: { title: "Apple pie" } },
    { id: "e", title: "Gran's stew", chapter: "Family", updatedAt: 4, recipe: { title: "Gran's stew" } },
  ];
  const { chapters, pages } = contents(records);
  assert.deepEqual(chapters.map(chapter => [chapter.name, chapter.page, chapter.count]), [["Breads", 3, 3], ["Bakes and sweets", 5, 1], ["Family", 6, 1]]);
  assert.deepEqual(chapters[0].ids, ["b", "a", "c"], "newest first");
  assert.deepEqual(pages.map(entry => [entry.number, entry.chapter, entry.records.length]), [[3, "Breads", 2], [4, "Breads", 1], [5, "Bakes and sweets", 1], [6, "Family", 1]]);
  assert.deepEqual(spreads(pages).map(([left, right]) => [left.number, right?.number ?? null]), [[3, 4], [5, 6]]);
  assert.equal(spreadOf(1), 0);
  assert.equal(spreadOf(FIRST_PAGE), 1);
  assert.equal(spreadOf(6), 2);
  assert.deepEqual(contents([]).chapters, []);
  assert.ok(CHAPTERS.includes("Saved from the web, to try"));
});

test("search finds recipes by title, ingredient, chapter and note, best first", () => {
  const records = [
    { id: "pie", title: "Sour cherry pie", note: "Mom's lattice", updatedAt: 1, recipe: { title: "Sour cherry pie", ingredientNames: ["sour cherries", "butter"] } },
    { id: "salad", title: "Cherry tomato salad", updatedAt: 2, recipe: { title: "Cherry tomato salad", ingredientNames: ["cherry tomatoes", "basil"] } },
    { id: "bread", title: "Focaccia", updatedAt: 3, recipe: { title: "Focaccia", ingredientNames: ["bread flour", "olive oil", "rosemary"] } },
  ];
  assert.deepEqual(searchRecipes(records, "cherry").map(hit => hit.record.id), ["salad", "pie"].sort((a, b) => (a === "salad" ? -1 : 1)), "both have it in the title");
  assert.deepEqual(searchRecipes(records, "rosemary").map(hit => [hit.record.id, hit.matched]), [["bread", "ingredient"]]);
  assert.deepEqual(searchRecipes(records, "lattice").map(hit => hit.record.id), ["pie"]);
  assert.deepEqual(searchRecipes(records, "breads").map(hit => hit.record.id), ["bread"], "the chapter");
  assert.deepEqual(searchRecipes(records, "cherry butter").map(hit => hit.record.id), ["pie"], "every word must match");
  assert.deepEqual(searchRecipes(records, "").map(hit => hit.record.id), ["bread", "salad", "pie"], "no query: newest first");
  assert.deepEqual(searchRecipes(records, "crème").map(hit => hit.record.id), []);
});

test("a recipe from a page becomes a Cookbook record with an id, a drawing and its facts", () => {
  const recipe = page("tasty-groups.html", "sections/");
  const record = recordFromRecipe(recipe, { now: 1000, id: recipeId(recipe.title, () => 0) });
  assert.equal(record.id, "brown-butter-lemon-bars-aaaaaa");
  assert.equal(record.drawing, "", "picked as it's shown");
  assert.equal(drawingOf(record), "lemonbars");
  assert.equal(drawingOf({ ...record, recipe: { title: record.title, ingredientNames: record.recipe.ingredients.map(item => item.name ?? item.text) } }), "lemonbars", "the same in the list, which has only names");
  assert.equal(record.savedAt, 1000);
  assert.equal(record.recipe.detectedFrom, undefined);
  assert.match(factsLine(record), /^1 h 5 min · 16 bars · from recipes\.example$/);
});

test("recipe notes move into the Cookbook with their notes and how they were left", () => {
  const recipe = recipeFrom({ name: "Focaccia", recipeIngredient: ["500 g flour", "10 g salt"], recipeInstructions: ["Mix the flour and salt with water.", "Bake for 25 minutes."] },
    "https://flour.example/focaccia");
  const block = { ...recipe, state: { servings: 6, system: "us", done: [0], checked: [1], favorite: true } };
  const { title, detectedFrom, ...rest } = block;
  const markdown = recipeMarkdown(recipe).replace(/```recipe\n.*\n```/, `\`\`\`recipe\n${JSON.stringify(rest)}\n\`\`\``) + "Less salt next time.\n";
  const note = { id: "n-1", title: "Focaccia", markdown, createdAt: 77 };
  assert.ok(isRecipeNote(note));
  assert.ok(!isRecipeNote({ markdown: "Just a note" }));
  assert.ok(!isRecipeNote({ markdown: "```recipe\nnot json\n```" }, { inRecipes: true }));
  assert.ok(isRecipeNote({ markdown: "My own\n```recipe\n" + JSON.stringify({ ingredients: [], steps: [] }) + "\n```" }, { inRecipes: true }), "filed under Recipes is enough");
  const record = recordFromNote(note, { now: 5 });
  assert.equal(record.id, "note-n-1", "the same note always gives the same recipe");
  assert.equal(record.title, "Focaccia");
  assert.equal(record.note, "Less salt next time.");
  assert.equal(record.fromNote, "n-1");
  assert.equal(record.savedAt, 77);
  assert.deepEqual([record.state.servings, record.state.system, record.state.done, record.state.checked], [6, "cups", [0], [1]]);
  assert.equal(record.favorite, true);
  assert.equal(record.recipe.state, undefined);
  assert.equal(record.recipe.steps.length, 2);
  assert.equal(recipeBlock("no block"), null);
});

test("Cook along takes a recipe's parts in the order he picks", () => {
  const recipe = page("headings-per-part.html", "sections/");
  assert.deepEqual(cookSequence(recipe), [0, 1, 2, 3, 4]);
  assert.deepEqual(cookSequence(recipe, ["For the filling", "For the crust"]), [2, 3, 4, 0, 1]);
  assert.equal(partsLine(recipe), "Crust, then filling");
  assert.equal(partsLine(recipe, ["For the filling"]), "Filling, then crust");
  const three = page("wprm-groups.html", "sections/");
  assert.equal(partsLine(three, ["Sauce"]), "Sauce, chicken, then serve");
  assert.equal(partsLine({ steps: [{ text: "Mix it all." }] }), "");
});

test("the cooking-now note: the recipe, its step and the soonest timer", () => {
  const records = [{ id: "pie", title: "Sour cherry pie" }];
  const snapshot = { runs: [{ recipe: runKey("pie"), cookbook: "pie", step: 3, steps: 9 }],
    timers: [{ recipe: runKey("pie"), state: "running", endsAt: 10_000 + 760_000 }, { recipe: runKey("pie"), state: "paused", remainingMs: 5 }] };
  assert.deepEqual(cookingNow(snapshot, records, 10_000), { id: "pie", title: "Sour cherry pie", step: 3, steps: 9, left: 760_000 });
  assert.equal(cookingNow({ runs: [], timers: [] }, records), null);
});

test("weights over cups: a cup of flour reads as grams", () => {
  assert.equal(Math.round(gramsOf(parseIngredient("1 cup all-purpose flour")).grams), 125);
  assert.equal(Math.round(gramsOf(parseIngredient("1/2 cup brown sugar")).grams), 107);
  assert.equal(gramsOf(parseIngredient("2 eggs")), null);
  const flour = weighIngredient(parseIngredient("2 1/2 cups flour"));
  assert.deepEqual([Math.round(flour.quantity), flour.unit, flour.weighed], [313, "g", true]);
  assert.equal(weighIngredient(parseIngredient("1 tsp baking powder")).unit, "tsp", "a spoonful stays a spoonful");
  assert.equal(weighIngredient(parseIngredient("1 cup milk")).unit, "g", "milk is weighed too");
  assert.equal(weighIngredient(parseIngredient("1 cup (200 g) packed brown sugar")).quantity, 200, "the page's grams over the table's");
  assert.equal(scaleIngredient(parseIngredient("1 cup (200 g) sugar"), 2).grams, 400, "scaled with the rest");
});

test("baking tips sit beside the step they apply to", () => {
  const pie = page("jsonld-heading-steps.html", "sections/");
  assert.ok(isBaking(pie));
  const kinds = index => bakingTips(pie, index).map(tip => tip.kind);
  // The page gives "2 1/2 cups (315 g) flour": no weighing tip, it says so already.
  assert.deepEqual(kinds(0), ["butter"], "the flour step: keep the butter cold");
  const cups = { ...pie, ingredients: pie.ingredients.map(item => ({ ...item, grams: undefined })) };
  assert.equal(bakingTips(cups, 0)[0].kind, "weigh", "cups alone: weigh them");
  assert.ok(kinds(2).includes("rest"), "chilling the dough: why it rests");
  assert.ok(kinds(5).includes("oven"), "the bake: oven notes");
  assert.match(bakingTips(pie, 5).find(tip => tip.kind === "oven").text, /425°F is 220°C; with a fan, set 200°C/);
  assert.ok(kinds(6).includes("cool"), "cooling before slicing");
  const rolls = page("wprm-html-groups.html", "sections/");
  assert.ok(bakingTips(rolls, 1).some(tip => tip.kind === "proof"), "a rise: proofing");
  const salad = page("mediavine-groups.html", "sections/");
  assert.equal(isBaking(salad), false);
  assert.deepEqual(salad.steps.map((_, index) => bakingTips(salad, index)).flat(), [], "no baking tips for a salad");
  assert.ok(pie.steps.every((_, index) => bakingTips(pie, index).length <= 2), "two at most");
});

test("hints at each step: what to start while it waits, what to look for, the oven ahead", () => {
  const quiche = page("headings-per-part.html", "sections/");
  const hints = index => stepHints(quiche, index);
  assert.ok(hints(0).some(hint => hint.kind === "meanwhile" && /start the filling/.test(hint.text)), JSON.stringify(hints(0)));
  assert.ok(hints(2).some(hint => hint.kind === "uses" && /leeks/.test(hint.text)));
  const pie = page("jsonld-heading-steps.html", "sections/");
  assert.ok(stepHints(pie, 4).some(hint => hint.kind === "ahead" && /425°F now: step 6 bakes/.test(hint.text)), JSON.stringify(stepHints(pie, 4)));
  assert.ok(stepHints(pie, 5).some(hint => hint.kind === "look" && /bubbling/.test(hint.text)));
  const untimed = { steps: [{ text: "Cook the onion until soft and translucent." }], ingredients: [parseIngredient("1 onion")] };
  assert.ok(stepHints(untimed, 0).some(hint => hint.kind === "typical"));
  assert.ok(quiche.steps.every((_, index) => stepHints(quiche, index).length <= 3));
});
