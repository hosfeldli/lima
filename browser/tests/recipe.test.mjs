import assert from "node:assert/strict";
import test from "node:test";
import { convertIngredient, findRecipes, formatQuantity, ingredientLine, minutes, parseIngredient, recipeFrom, scaleIngredient, shoppingList, stepMinutes, substitution } from "../overlay/lima/ui/recipe.sys.mjs";

test("ingredients keep their quantity, unit, measure and notes", () => {
  assert.deepEqual(parseIngredient("2 1/2 cups (300 g) all-purpose flour, sifted"),
    { text: "2 1/2 cups (300 g) all-purpose flour, sifted", quantity: 2.5, max: null, unit: "cup", kind: "volume", name: "all-purpose flour", note: "300 g; sifted" });
  assert.equal(parseIngredient("200g butter").unit, "g");
  assert.equal(parseIngredient("½ tsp salt").quantity, 0.5);
  assert.equal(parseIngredient("1½ tbsp. olive oil").quantity, 1.5);
  assert.equal(parseIngredient("4 eggs").kind, "count");
  assert.equal(parseIngredient("2-3 cloves garlic").max, 3);
  assert.equal(parseIngredient("Salt to taste").quantity, null);
  assert.equal(parseIngredient("1 large onion").name, "large onion", "a size isn't a unit");
});

test("scaling is linear except for seasoning and leavening", () => {
  assert.equal(scaleIngredient(parseIngredient("400 g flour"), 2).quantity, 800);
  const salt = scaleIngredient(parseIngredient("1 tsp salt"), 2);
  assert.ok(salt.gentle && salt.quantity > 1 && salt.quantity < 2, "salt grows more slowly");
  assert.ok(scaleIngredient(parseIngredient("2 tsp baking powder"), 3).gentle);
});

test("metric and US conversions pick sensible units", () => {
  assert.equal(ingredientLine(convertIngredient(parseIngredient("1 cup milk"), "metric")), "235 ml milk");
  assert.equal(ingredientLine(convertIngredient(parseIngredient("454 g butter"), "us")), "1 lb butter");
  assert.equal(ingredientLine(convertIngredient(parseIngredient("15 ml olive oil"), "us")), "1 tbsp olive oil");
  assert.equal(ingredientLine(convertIngredient(parseIngredient("1 tsp salt"), "metric")), "1 tsp salt", "spoons stay spoons");
  assert.equal(ingredientLine(convertIngredient(parseIngredient("6 tbsp butter"), "metric")), "90 ml butter");
  assert.equal(ingredientLine(convertIngredient(parseIngredient("4 eggs"), "us")), "4 eggs", "counts aren't converted");
  assert.equal(formatQuantity(1 / 3), "⅓");
  assert.equal(formatQuantity(1.5), "1½");
});

test("schema.org recipes come out clean, with times and step timers", () => {
  const data = [{ "@context": "https://schema.org", "@graph": [{ "@type": "WebPage" }, {
    "@type": ["Recipe"], name: "Homemade pasta", author: { "@type": "Person", name: "Ada" }, recipeYield: ["4 servings"], totalTime: "PT45M",
    recipeIngredient: ["400 g flour", "4 eggs"], recipeInstructions: [{ "@type": "HowToStep", text: "Knead until smooth." }, { "@type": "HowToStep", text: "Rest the dough for 30 minutes." }],
  }] }];
  const [found] = findRecipes(data);
  const recipe = recipeFrom(found, "https://www.example.com/pasta");
  assert.equal(recipe.title, "Homemade pasta");
  assert.equal(recipe.author, "Ada");
  assert.equal(recipe.servings, 4);
  assert.equal(recipe.totalMinutes, 45);
  assert.equal(recipe.source.site, "example.com");
  assert.deepEqual(recipe.steps.map(step => step.minutes), [null, 30]);
  assert.equal(minutes("PT1H30M"), 90);
  assert.equal(stepMinutes("Bake 25-30 minutes at 400°F"), 30);
});

test("a shopping list adds up the same ingredient across recipes", () => {
  const list = shoppingList([{ ingredients: [parseIngredient("200 g flour"), parseIngredient("2 eggs")] }, { ingredients: [parseIngredient("300 g flour"), parseIngredient("1 egg")] }]);
  assert.deepEqual(list, ["500 g flour", "3 eggs"]);
  assert.match(substitution("buttermilk"), /lemon/);
});
