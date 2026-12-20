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
