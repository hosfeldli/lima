/* Recipes in parts: every way sites publish a recipe's sections (JSON-LD
 * HowToSection, nested and wrapped; heading steps; plugin markup from WP
 * Recipe Maker, Tasty and Mediavine; headings only; microdata; pages with
 * both) must come out with each ingredient in its group and each step in
 * its section, and no heading left over as an ingredient or a step. The
 * pages and what each should give are in fixtures/recipes/sections. */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { detectRecipe } from "../overlay/lima/ui/recipe-detect.sys.mjs";
import { recipeParts, sectionName } from "../overlay/lima/ui/recipe.sys.mjs";
import { parseHTML } from "./mini-dom.mjs";

const DIR = new URL("./fixtures/recipes/sections/", import.meta.url);
const EXPECTED = JSON.parse(readFileSync(new URL("expected.json", DIR), "utf8"));

/** [[name, count]] runs, in order. */
const runs = values => values.reduce((out, value) => {
  if (out.length && out.at(-1)[0] === value) out.at(-1)[1] += 1;
  else out.push([value, 1]);
  return out;
}, []);

for (const [name, want] of Object.entries(EXPECTED)) {
  test(`sections: ${name}`, () => {
    const page = parseHTML(readFileSync(new URL(name, DIR), "utf8"));
    const recipe = detectRecipe(page, { url: `https://recipes.example/${name}` });
    assert.ok(recipe, "recognized");
    assert.equal(recipe.title, want.title);
    const ingredients = recipe.ingredients.filter(item => item.kind !== "group");
    assert.equal(recipe.ingredients.length, ingredients.length, "group headings aren't left as ingredients");
    assert.equal(ingredients.length, want.ingredients, JSON.stringify(ingredients.map(item => item.text)));
    assert.deepEqual(runs(ingredients.map(item => item.group ?? "")), want.groups);
    assert.equal(recipe.steps.length, want.steps, JSON.stringify(recipe.steps.map(step => step.text)));
    assert.deepEqual(runs(recipe.steps.map(step => step.section ?? "")), want.sections);
    const sections = new Set(recipe.steps.map(step => (step.section ?? "").toLowerCase()));
    assert.ok(recipe.steps.every(step => step.text.length > 12 && !sections.has(step.text.replace(/:$/, "").toLowerCase())), "no heading left as a step");
  });
}

test("section names are tidied: colons, numbering, wrappers, capitals, generic names", () => {
  assert.equal(sectionName("For the crust:"), "For the crust");
  assert.equal(sectionName("1. Fruit"), "Fruit");
  assert.equal(sectionName("Part 3: Custard"), "Custard");
  assert.equal(sectionName("— Fruit —"), "Fruit");
  assert.equal(sectionName("**Custard**"), "Custard");
  assert.equal(sectionName("CRUMBLE TOPPING"), "Crumble topping");
  assert.equal(sectionName("Cake ingredients"), "Cake");
  assert.equal(sectionName("Ingredients for the biscuits"), "Biscuits");
  assert.equal(sectionName("Instructions"), "");
  assert.equal(sectionName("Method:"), "");
  assert.equal(sectionName("Maple Pecan Granola", "Maple Pecan Granola"), "");
});

test("a recipe's parts: its sections in order with their steps and ingredients", () => {
  const page = parseHTML(readFileSync(new URL("headings-per-part.html", DIR), "utf8"));
  const recipe = detectRecipe(page, { url: "https://recipes.example/quiche" });
  const parts = recipeParts(recipe);
  assert.deepEqual(parts.map(part => [part.name, part.steps, part.ingredients.length]), [["For the crust", [0, 1], 4], ["For the filling", [2, 3, 4], 5]]);
  assert.equal(parts[0].label, "Crust");
  assert.deepEqual(recipeParts({ steps: [{ text: "Mix." }, { text: "Bake." }], ingredients: [] }), [], "a recipe without sections has no parts");
});

// What 100 real recipe pages taught (browser/tests/recipe-real-sites.test.mjs); each page is a short hand-written one.
const read = (body, head = "") => detectRecipe(parseHTML(`<!DOCTYPE html><html><head><title>Test</title>${head}</head><body>${body}</body></html>`), { url: "https://recipes.example/test" });
const ld = recipe => `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "Recipe", ...recipe })}</script>`;
const groupsOf = recipe => runs(recipe.ingredients.filter(item => item.kind !== "group").map(item => item.group ?? ""));
const card = `<h1>Lemon Tart</h1>
  <h2>Ingredients</h2><h3>Pastry</h3><ul><li>200 g flour</li><li>100 g butter</li></ul><h3>Filling</h3><ul><li>3 lemons</li><li>4 eggs</li></ul>
  <h2>Method</h2><ol><li>Rub the butter into the flour and chill 30 minutes.</li><li>Whisk the lemons and eggs and bake 25 minutes.</li></ol>`;

test("a recipe card in the page's furniture is still read: aside, ad wrapper, page-builder widget", () => {
  for (const wrap of [[`<aside class="recipe__card">`, "</aside>"], [`<div class="post__body--masthead-layout">`, "</div>"], [`<div class="elementor-widget elementor-widget-text">`, "</div>"],
    [`<div class="post-wrap sidebar-on sidebar-right">`, "</div>"], [`<div class="fixed-ad-container"><main>`, "</main></div>"]]) {
    const recipe = read(`${wrap[0]}${card}${wrap[1]}`);
    assert.ok(recipe, wrap[0]);
    assert.deepEqual(groupsOf(recipe), [["Pastry", 2], ["Filling", 2]], wrap[0]);
    assert.equal(recipe.steps.length, 2, wrap[0]);
  }
  const sidebar = read(`${card}<div class="sidebar-widget"><h3>Popular</h3><ul><li>2 cups sugar</li><li>1 cup cream</li></ul></div>`);
  assert.equal(sidebar.ingredients.filter(item => item.kind !== "group").length, 4, "a real sidebar is still skipped");
});

test("React's streamed page parts, hidden until its script moves them, are the page", () => {
  const recipe = read(`<div hidden id="S:1">${card}</div>`);
  assert.deepEqual(groupsOf(recipe), [["Pastry", 2], ["Filling", 2]]);
});

test("plain paragraphs: group lines, headings, one ingredient per line and steps", () => {
  const recipe = read(`<h1>Lemon Tart</h1><p>Ingredients</p><p>For the pastry</p><p>200 g flour<br>100 g butter</p><p>For the filling</p><p>3 lemons<br>4 eggs</p>
    <p>Method</p><p>Rub the butter into the flour, then chill the pastry for 30 minutes.</p><p>Whisk the lemons and eggs, pour into the case and bake for 25 minutes.</p><p>Leave a comment below!</p>`);
  assert.deepEqual(groupsOf(recipe), [["For the pastry", 2], ["For the filling", 2]]);
  assert.equal(recipe.steps.length, 2, JSON.stringify(recipe.steps.map(step => step.text)));
});

test("structured groups are named from the page even when it abbreviates differently", () => {
  const recipe = read(`${card.replace("100 g butter", "100 g. unsalted butter, cold").replace("<li>200 g flour</li>", "<li>200 grams plain flour</li>")}`,
    ld({ name: "Lemon Tart", recipeIngredient: ["200 g plain flour", "100 g unsalted butter, cold", "3 lemons", "4 eggs"], recipeInstructions: ["Rub the butter into the flour and chill 30 minutes.", "Whisk the lemons and eggs and bake 25 minutes."] }));
  assert.deepEqual(groupsOf(recipe), [["Pastry", 2], ["Filling", 2]]);
});

test("a recipe for a part, published beside the main one, joins it", () => {
  const recipe = read(`<h1>Trifle</h1>`, ld({ name: "Trifle", recipeIngredient: ["1 batch vanilla custard", "300 g sponge"], recipeInstructions: ["Layer the sponge and the vanilla custard; chill 4 hours."] }) +
    ld({ name: "Vanilla Custard", recipeIngredient: ["500 ml milk", "4 egg yolks"], recipeInstructions: ["Heat the milk.", "Whisk in the yolks and cook 5 minutes."] }));
  assert.equal(recipe.ingredients.filter(item => item.group === "Vanilla Custard").length, 2);
  assert.equal(recipe.steps.length, 3);
  assert.equal(recipe.steps.at(-1).section, "Vanilla Custard");
});

test("a structured step the site cut short takes the page's full text", () => {
  const recipe = read(card.replace("Whisk the lemons and eggs and bake 25 minutes.", "Whisk the lemons and eggs, pour into the chilled case, and bake 25 minutes, then cool for 1 hour."),
    ld({ name: "Lemon Tart", recipeIngredient: ["200 g flour", "100 g butter", "3 lemons", "4 eggs"], recipeInstructions: ["Rub the butter into the flour and chill 30 minutes.", "Whisk the lemons and eggs, pour into the chilled case"] }));
  assert.match(recipe.steps[1].text, /cool for 1 hour/);
  assert.deepEqual(recipe.steps[1].timers.map(timer => timer.minutes), [25, 60]);
});
