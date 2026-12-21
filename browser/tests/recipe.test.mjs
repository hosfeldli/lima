import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { announceOnce, convertIngredient, formatQuantity, ingredientLine, minutes, parseIngredient, recipeFrom, recipeTimeline, scaleIngredient, shoppingList, stepMinutes, stepTimers, substitution, timelineSegments } from "../overlay/lima/ui/recipe.sys.mjs";
import { detectRecipe, findRecipes, parseJSONLD } from "../overlay/lima/ui/recipe-detect.sys.mjs";
import { parseHTML } from "./mini-dom.mjs";

test("ingredients keep their quantity, unit, measure and notes", () => {
  assert.deepEqual(parseIngredient("2 1/2 cups (300 g) all-purpose flour, sifted"),
    { text: "2 1/2 cups (300 g) all-purpose flour, sifted", quantity: 2.5, max: null, unit: "cup", kind: "volume", name: "all-purpose flour", note: "300 g; sifted", grams: 300 });
  // "1 cup plus 2 tablespoons": one amount; the page's own grams are kept.
  const plus = parseIngredient("1½ cups plus 1 Tbsp. (200 g) all-purpose flour");
  assert.equal(plus.quantity, 1.5625);
  assert.equal(plus.name, "all-purpose flour");
  assert.equal(plus.grams, 200);
  assert.equal(parseIngredient("¾ cup (1½ sticks; 169 g) unsalted butter, divided").grams, 169);
  assert.equal(parseIngredient("2 cups (480ml) milk").grams, undefined, "millilitres aren't grams");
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

/* Saved recipe pages, one per common way sites publish recipes. Each must
 * come out with the right title, yield, times, ingredients and steps. */
const FIXTURES = {
  "wprm-yoast-graph.html": { from: "json-ld", title: "Creamy Tuscan Chicken Pasta", servings: 4, prep: 10, cook: 25, total: 35, author: "Maya Ortiz",
    ingredients: [11, "12 oz penne pasta", "3 cups baby spinach"], steps: [5, "Bring a large pot", "Stir in the parmesan"], sections: ["Chicken", "Sauce"],
    appendix: { equipment: ["12-inch skillet", "Large pot"], cuisine: ["Italian"], rating: { value: 4.9, count: 212 }, storage: /keeps in the fridge/, substitutions: /shrimp/ } },
  "tasty-broken-json.html": { from: "json-ld", title: "Brown Butter Chocolate Chip Cookies", servings: 24, yield: "24 cookies", prep: 20, cook: 20, total: 160, author: "Jess O’Neill",
    ingredients: [9, "1 cup (226g) unsalted butter", "1 1/2 cups (255g) semisweet chocolate chips"], steps: [6, "Brown the butter", "Sprinkle with flaky salt"],
    appendix: { equipment: ["Stand mixer", "2 rimmed baking sheets"], storage: /airtight/, rating: { value: 4.9, count: 96 } } },
  "news-cooking-array.html": { from: "json-ld", title: "Miso-Butter Roast Chicken With Acorn Squash Panzanella", servings: 4, prep: null, cook: null, total: 105,
    author: "Priya Natarajan and Sam Keller", ingredients: [17, "1 (3½–4-lb.) whole chicken", "2 tsp. white wine vinegar"], steps: [7, "Pat chicken dry", "Whisk flour into the drippings"],
    appendix: { cuisine: ["Japanese"], notes: /toast it in the oven/, storage: /2 days ahead/, nutrition: 10 } },
  "broadcaster-main-entity.html": { from: "json-ld", title: "Easy chicken korma", servings: 4, prep: 10, cook: 30, total: 40, author: "Anjali Mehra",
    ingredients: [12, "1 onion, chopped", "toasted flaked almonds, to serve"], steps: [4, "Put the onion, garlic and ginger", "Remove the pan from the heat"],
    difficulty: "Easy", appendix: { diet: ["Gluten free"], storage: /freeze in portions/, rating: { value: 4.5, count: 861 } } },
  "food-lab-cdata.html": { from: "json-ld", title: "Foolproof Pan Pizza", servings: 2, prep: 15, cook: 20, total: 540, author: "Kenji Alvarez",
    ingredients: [8, "2 cups (10 ounces; 280g) all-purpose or bread flour", "2 ounces (55g) sliced pepperoni (optional)"], steps: [5, "Combine flour, salt, yeast", "Loosen the pizzas"],
    appendix: { equipment: ["Two 10-inch cast iron skillets"], storage: /refrigerated for up to 3 days/, notes: /bread flour gives/ } },
  "microdata-classic.html": { from: "microdata", title: "Grandma Ruth's Banana Bread", servings: 1, yield: "1 loaf (10 slices)", prep: 15, cook: 60, total: 75, author: "Ruth Halvorsen",
    ingredients: [8, "3 very ripe bananas, mashed", "1 1/2 cups all-purpose flour"], steps: [5, "Preheat the oven to 350°F", "Cool in the pan for 10 minutes"],
    appendix: { rating: { value: 4.6, count: 1284 }, storage: /freeze for 3 months/ } },
  "rdfa-lite.html": { from: "rdfa", title: "Shakshuka with Feta", servings: 4, prep: 10, cook: 25, total: null, author: "Leila Haddad",
    ingredients: [9, "2 tbsp olive oil", "100 g feta, crumbled"], steps: [5, "Heat the oil in a deep skillet", "Scatter with feta"],
    appendix: { equipment: ["12-inch skillet with a lid"], cuisine: ["Middle Eastern"], course: ["Breakfast"] } },
  "blog-no-schema.html": { from: "page", title: "My Weeknight Black Bean Soup", servings: 6, prep: 15, cook: 40, total: null, author: "Tom Becker",
    ingredients: [11, "2 tablespoons olive oil", "Sour cream and cilantro, for serving"], steps: [5, "Heat the olive oil", "Stir in the lime juice"],
    appendix: { storage: /keeps in the fridge for 4 days/, substitutions: /No immersion blender/ } },
  "blog-paragraph-steps.html": { from: "page", title: "Blueberry Oat Muffins", servings: 12, yield: "12 muffins", prep: null, cook: null, total: 35,
    ingredients: [10, "1 cup rolled oats", "1 1/4 cups blueberries, fresh or frozen"], steps: [5, "Soak the oats in the buttermilk", "Cool in the tin"], appendix: { notes: /Frozen blueberries/ } },
  "string-instructions.html": { from: "json-ld", title: "Slow-Cooker Beef Ragù", servings: 8, prep: 25, cook: 480, total: 505, author: "Daniela Russo",
    ingredients: [11, "2 tbsp olive oil", "Parmesan & pappardelle, to serve"], steps: [5, "Heat the oil in a large frying pan", "Shred the beef"],
    appendix: { equipment: ["Slow cooker (at least 5 litres)", "Large frying pan"] } },
  "carousel-and-sections.html": { from: "json-ld", title: "Lemon ricotta pancakes with blueberry compote", servings: 4, prep: 15, cook: 25, total: null, author: "Brunch Club Test Kitchen",
    ingredients: [11, "250 g ricotta", "Greek yoghurt, to serve"], steps: [5, "Put the blueberries", "Serve stacked"], sections: ["For the compote", "For the pancakes"],
    appendix: { diet: ["Vegetarian"], substitutions: /cottage cheese/ } },
  "plugin-markup-only.html": { from: "page", title: "Overnight Focaccia", servings: 12, yield: "12 squares", prep: 20, cook: 25, total: null, author: "Hannah Lindqvist",
    ingredients: [7, "500 g bread flour", "2 sprigs rosemary"], steps: [5, "Whisk the flour, salt and yeast", "Bake for 25 minutes"],
    appendix: { equipment: ["9x13-inch metal pan"], storage: /Reheat leftovers/, nutrition: 1 } },
  "partial-schema.html": { from: "json-ld", title: "Classic Guacamole", servings: 2, yield: "2 cups", prep: null, cook: null, total: 10,
    ingredients: [7, "3 ripe avocados", "3 tbsp chopped cilantro"], steps: [4, "Halve the avocados", "Press plastic wrap"] },
};

const fixture = name => parseHTML(readFileSync(new URL(`./fixtures/recipes/${name}`, import.meta.url), "utf8"));

for (const [name, want] of Object.entries(FIXTURES)) {
  test(`recognizes ${name}`, () => {
    const recipe = detectRecipe(fixture(name), { url: `https://recipes.example/${name}` });
    assert.ok(recipe, "recognized");
    assert.equal(recipe.detectedFrom, want.from);
    assert.equal(recipe.title, want.title);
    assert.equal(recipe.servings, want.servings);
    assert.equal(recipe.yieldText, want.yield ?? "");
    assert.deepEqual([recipe.prepMinutes, recipe.cookMinutes, recipe.totalMinutes], [want.prep, want.cook, want.total]);
    if (want.author) assert.equal(recipe.author, want.author);
    const [count, firstIngredient, lastIngredient] = want.ingredients;
    assert.equal(recipe.ingredients.length, count);
    assert.equal(recipe.ingredients[0].text, firstIngredient);
    assert.equal(recipe.ingredients.at(-1).text, lastIngredient);
    const [steps, firstStep, lastStep] = want.steps;
    assert.equal(recipe.steps.length, steps);
    assert.ok(recipe.steps[0].text.startsWith(firstStep), recipe.steps[0].text);
    assert.ok(recipe.steps.at(-1).text.startsWith(lastStep), recipe.steps.at(-1).text);
    assert.ok(recipe.steps.every(step => step.text.length > 10 && !/<|&[a-z]+;/.test(step.text)), "steps are clean text");
    if (want.sections) assert.deepEqual([...new Set(recipe.steps.map(step => step.section))], want.sections);
    if (want.difficulty) assert.equal(recipe.difficulty.label, want.difficulty);
    for (const [key, value] of Object.entries(want.appendix ?? {})) {
      const got = recipe.appendix[key];
      if (value instanceof RegExp) assert.ok(got.some(line => value.test(line)), `${key}: ${JSON.stringify(got)}`);
      else if (key === "nutrition") assert.equal(got?.rows.length, value);
      else assert.deepEqual(got, value, key);
    }
  });
}

test("pages that only mention food aren't recipes", () => {
  assert.equal(detectRecipe(fixture("not-a-recipe-article.html"), { url: "https://news.example/budget" }), null);
  assert.equal(detectRecipe(fixture("not-a-recipe-product.html"), { url: "https://shop.example/ketchup" }), null);
});

test("JSON-LD as sites publish it: broken, wrapped, referenced", () => {
  assert.equal(parseJSONLD('{"name": "A\nB", "x": [1, 2,],}').name, "A\nB");
  assert.equal(parseJSONLD("//<![CDATA[\n{\"a\": 1}\n//]]>").a, 1);
  assert.equal(parseJSONLD("<!--\n{\"a\": 2}\n-->").a, 2);
  const [recipe] = findRecipes({ "@graph": [{ "@id": "#p", "@type": "Person", name: "Ada" }, { "@type": "schema:Recipe", name: "Bread", author: { "@id": "#p" } }] });
  assert.equal(recipe.author.name, "Ada");
});

test("step timers read the durations cooks write", () => {
  const one = text => stepTimers(text).map(({ minutes, max, passive, perSide }) => ({ minutes, max, passive, perSide }));
  assert.deepEqual(one("Simmer for 20 minutes."), [{ minutes: 20, max: null, passive: false, perSide: false }]);
  assert.deepEqual(one("Let the dough rise for 1 to 2 hours."), [{ minutes: 60, max: 120, passive: true, perSide: false }]);
  assert.deepEqual(one("Chill overnight."), [{ minutes: 480, max: 720, passive: true, perSide: false }]);
  assert.deepEqual(one("Sear for 5 to 6 minutes per side"), [{ minutes: 5, max: 6, passive: false, perSide: true }]);
  assert.equal(one("Rest for at least 8 hours and up to 24 hours")[0].max, 1440);
  assert.equal(one("Bake for 50 minutes to 1 hour")[0].max, 60);
  assert.equal(one("Cook for 1 hour 30 minutes")[0].minutes, 90);
  assert.equal(one("Whisk for 30 seconds")[0].minutes, 0.5);
  assert.equal(one("Cook for an hour and a half")[0].minutes, 90);
  assert.deepEqual(one("About 30 minutes before baking, preheat the oven."), [], "a lead time isn't a timer");
  assert.deepEqual(one("Cut into 1-inch pieces and heat to 350°F."), []);
  assert.equal(minutes("1 hr 15 mins"), 75);
  assert.equal(minutes("P0DT8H0M"), 480);
});

test("the timeline overlaps what can happen meanwhile", () => {
  const timeline = recipeTimeline({ totalMinutes: null, steps: [
    { text: "Salt the chicken and let it sit for 1 hour." },
    { text: "Meanwhile, cut the squash into wedges and toss with butter." },
    { text: "Roast for 45 minutes." },
    { text: "About 10 minutes before the chicken is done, warm the plates." },
  ] });
  const [rest, meanwhile, roast, plates] = timeline.entries;
  assert.ok(rest.passive && rest.duration === 60);
  assert.ok(meanwhile.start < rest.end, "meanwhile runs during the rest");
  assert.equal(roast.start, 60);
  assert.equal(plates.start, 95, "a lead step finishes as the step before does");
  assert.equal(timeline.total, 105);
  assert.ok(timeline.handsOff >= 90);
});

test("the timeline is one line of steps in order, each sized to its time", () => {
  const timeline = recipeTimeline({ totalMinutes: null, steps: [
    { text: "Salt the chicken and let it sit for 1 hour." },
    { text: "Meanwhile, cut the squash into wedges and toss with butter." },
    { text: "Roast for 45 minutes." },
    { text: "About 10 minutes before the chicken is done, warm the plates." },
  ] });
  const segments = timelineSegments(timeline);
  assert.deepEqual(segments.map(segment => segment.index), [0, 1, 2, 3], "in step order, no lanes");
  assert.ok(Math.abs(segments.reduce((sum, segment) => sum + segment.share, 0) - 1) < 1e-9, "together they fill the line");
  assert.equal(segments[0].kind, "passive");
  assert.ok(segments[2].share > segments[1].share, "a 45-minute roast is longer than a few minutes' prep");
  assert.ok(segments[0].share < 0.6, "a long hands-off stretch doesn't squeeze the rest away");
  assert.deepEqual(timelineSegments({ entries: [] }), []);
});

test("a site announces a recipe at most once a day", () => {
  const first = announceOnce({ "old.example": "2026-12-03" }, "food.example", "2026-12-04");
  assert.equal(first.allowed, true);
  assert.deepEqual(first.record, { "food.example": "2026-12-04" }, "yesterday's sites are forgotten");
  assert.equal(announceOnce(first.record, "food.example", "2026-12-04").allowed, false);
  assert.equal(announceOnce(first.record, "other.example", "2026-12-04").allowed, true);
  assert.equal(announceOnce(first.record, "food.example", "2026-12-05").allowed, true);
  assert.equal(announceOnce({}, "", "2026-12-04").allowed, false);
});

test("Cook along sizes a step by its length, so a long one wraps and scrolls in its card", async () => {
  const { stepSize } = await import("../overlay/lima/ui/recipe.sys.mjs");
  assert.equal(stepSize("Simmer for 20 minutes."), "short");
  assert.equal(stepSize("x".repeat(260)), "long");
  assert.equal(stepSize("x".repeat(900)), "very-long");
  assert.equal(stepSize(undefined), "short");
});

test("steps without a time get a typical one from the test set of recipe steps", async () => {
  const { typicalTimer, timeCue, recipeTimeline } = await import("../overlay/lima/ui/recipe.sys.mjs");
  const { TYPICAL_TIMES } = await import("../overlay/lima/ui/recipe-typical-times.sys.mjs");
  const { steps, source, realTimes, learnsFrom } = await import("../scripts/recipe_typical_times.mjs");
  const set = steps();
  assert.ok(set.length >= 300, `${set.length} steps in the set`);
  assert.ok(set.every(step => step.source === "lima-written" || step.source.startsWith("fixture:")), "every step says where it came from");
  // The real pages give numbers only, and only from the sites that teach: the others are held out.
  const real = realTimes();
  const manifest = JSON.parse(readFileSync(new URL("./fixtures/recipes/real-sites.json", import.meta.url), "utf8"));
  const site = new Map(manifest.recipes.map(recipe => [recipe.id, recipe.site]));
  assert.ok(real.length >= 100 && real.every(([id, cue, minutes]) => learnsFrom(site.get(id)) && typeof cue === "string" && minutes > 0), "learned from the teaching sites only");
  assert.ok(manifest.recipes.some(recipe => !learnsFrom(recipe.site)), "some sites are held out");
  assert.equal(readFileSync(new URL("../overlay/lima/ui/recipe-typical-times.sys.mjs", import.meta.url), "utf8"), source(set, real), "the table is up to date");
  assert.equal(timeCue("Cook the onion until soft and translucent."), "translucent");
  assert.equal(timeCue("Bake until golden."), "golden-bake");
  const onion = typicalTimer("Cook the onion until soft and translucent.");
  assert.ok(onion.typical && onion.minutes >= 4 && onion.minutes <= TYPICAL_TIMES.translucent.high, JSON.stringify(onion));
  assert.equal(onion.cue, "translucent");
  const rise = typicalTimer("Cover and leave until doubled.");
  assert.ok(rise.passive && rise.minutes >= 30, "a rise is hands-off and long");
  assert.equal(typicalTimer("Simmer for 20 minutes."), null, "a step that gives a time keeps its own");
  assert.equal(typicalTimer("Serve with lemon wedges."), null, "no cue, no guess");
  const timeline = recipeTimeline({ steps: [{ text: "Cook the onion until soft and translucent." }, { text: "Serve with lemon wedges." }] });
  // A wait a recipe leaves untimed is likely a short one: the timeline takes the low end of the typical times.
  assert.equal(timeline.entries[0].duration, Math.round(TYPICAL_TIMES.translucent.low), "the timeline uses the typical time");
});

test("how long a recipe keeps is never a timer or part of its time", () => {
  for (const text of ["Store in an airtight container for up to 2 days.", "The cookies keep for up to 5 days at room temperature.",
    "Make ahead: the dough can be refrigerated for up to 3 days.", "Leftovers keep in the fridge for 2 days.", "Wrapped well, the loaf freezes for up to 3 months."])
    assert.deepEqual(stepTimers(text), [], text);
  assert.deepEqual(stepTimers("Let cool in the pan for 10 minutes, then store covered for up to 2 days.").map(timer => timer.minutes), [10]);
  // Real waits stay.
  for (const [text, least] of [["Keep stirring for 5 minutes.", 5], ["Bake for the last 10 minutes uncovered.", 10], ["Use store-bought dough; bake 20 minutes.", 20],
    ["Make the dough up to 2 days ahead, then let it rise for 1 hour.", 60], ["Freeze until firm, about 4 hours.", 240]])
    assert.deepEqual(stepTimers(text).map(timer => timer.minutes), [least], text);
  const brownies = { steps: ["Heat the oven to 350°F.", "Mix the batter.", "Bake for 25 minutes.", "Cool for 1 hour.", "Store in an airtight container for up to 2 days."].map(text => ({ text })) };
  assert.ok(recipeTimeline(brownies).total < 120, `${recipeTimeline(brownies).total} minutes`);
});

test("an optional ceiling counts as the least time: at least 4 hours or up to 2 days", () => {
  const [chill] = stepTimers("Refrigerate for at least 4 hours or up to 2 days.");
  assert.equal(chill.minutes, 240);
  assert.equal(chill.max, 2880);
  assert.equal(stepMinutes("Refrigerate for at least 4 hours or up to 2 days."), 240);
  assert.equal(recipeTimeline({ steps: [{ text: "Refrigerate for at least 4 hours or up to 2 days." }] }).total, 240);
  // A plain range still counts as its middle.
  assert.equal(recipeTimeline({ steps: [{ text: "Let rise 1 to 2 hours, until doubled." }] }).total, 90);
});

// What 100 real recipe pages taught (browser/tests/recipe-real-sites.test.mjs); each snippet is hand-written.
const leastOf = text => stepTimers(text).map(timer => timer.minutes);
const totalOf = (...texts) => recipeTimeline({ steps: texts.map(text => ({ text })) }).total;

test("a step about storing or making ahead has no timers", () => {
  for (const text of ["Storage: wrap the cake and keep it for up to 3 days.", "Leftovers: chill for up to 4 days.", "Make ahead: shape the rolls and refrigerate for up to 18 hours.",
    "To freeze: wrap tightly and freeze for up to 2 months.", "Do ahead: the sauce keeps for 1 week.", "Let soften before using if refrigerated longer than overnight."])
    assert.deepEqual(stepTimers(text), [], text);
  assert.deepEqual(leastOf("Cover and keep at 75°F for 5 to 6 hours."), [300], "a warm spot to keep it at is a wait, not storage");
});

test("a wait's ceiling, preference or restatement joins it", () => {
  assert.equal(totalOf("Chill for at least 2 hours, or for up to about 5 days."), 120);
  assert.equal(totalOf("Rest 1 hour, but no more than 3 hours."), 60);
  assert.equal(totalOf("Chill at least 2 hours, preferably overnight."), 120);
  assert.equal(totalOf("Marinate overnight in the fridge (minimum 12 hours, maximum 24 hours)."), 720);
  assert.deepEqual(leastOf("Cover and chill. The dough keeps up to 3 days."), [], "a lone 'up to' days is how long it keeps");
  assert.equal(totalOf("Chill at least 1 hour or up to 3 days. If you chill it for 3 days, let it warm a bit."), 60, "a ceiling said again is not a wait");
});

test("times that look back on a wait are not more waiting", () => {
  assert.deepEqual(leastOf("Bake 45 minutes. During the 45-minute bake, make the glaze."), [45]);
  assert.equal(totalOf("Bake for 2 hours, then another 1 hour. It's rare to need the full 3 hours."), 180);
  assert.equal(totalOf("Roast 2 hours, then 30 minutes uncovered (so 2 1/2 hours in total)."), 150);
  assert.equal(totalOf("Braise 2 hours. Add more time, 30 minutes at a time, if needed."), 120);
  assert.equal(totalOf("Bake for an hour; after about 40 minutes, cover with foil."), 60, "a checkpoint inside the bake");
  assert.equal(totalOf("Bake 1 hour. Rotate the pan 20 minutes into baking."), 60);
});

test("two ways to cook the same thing count once", () => {
  const [slow] = stepTimers("Cover and cook on low for 8-10 hours, or on high for 4 hours.");
  assert.equal(slow.minutes, 240);
  assert.equal(slow.max, 600);
  assert.equal(stepTimers("Cover and cook on low for 8-10 hours, or on high for 4 hours.").length, 1);
});

test("a wait the cook may skip leaves the recipe's time", () => {
  assert.ok(totalOf("Sandwich the shells. They will improve with an overnight rest in the fridge.") < 60);
  assert.ok(totalOf("Pour the syrup over. Let rest 30 minutes. You can cover and refrigerate overnight.") <= 31);
  assert.equal(totalOf("Cool for 3 hours or overnight, around 10 hours."), 390, "the overnight end of a range, said in hours");
});

test("word numbers: one and a quarter hours, another hour", () => {
  const [boil] = stepTimers("Simmer for one and a quarter to one and a half hours.");
  assert.equal(boil.minutes, 75);
  assert.equal(boil.max, 90);
  assert.deepEqual(leastOf("Let the shaped dough proof for another hour."), [60]);
});

test("a schedule's clock times give the waits between them", () => {
  const [night] = stepTimers("Retard 9 p.m. to 7 a.m.: refrigerate the shaped loaves.");
  assert.equal(night.minutes, 600);
  const steps = ["Levain (8:00 a.m.): mix and leave.", "Mix (12:00 p.m.): add the water.", "Bulk (1:00 p.m.): fold and rest.", "Shape (5:00 p.m.): shape and chill.", "Bake (Day Two, 9:00 a.m.): bake 45 minutes."];
  const timeline = recipeTimeline({ steps: steps.map(text => ({ text })) });
  assert.equal(timeline.entries[3].duration, 960, "5 p.m. to 9 a.m. the next day");
  assert.ok(timeline.total >= 1500 && timeline.total <= 1560, `${timeline.total}`);
});

test("a step's name leads its text, and its time is not counted twice", () => {
  const recipe = recipeFrom({ "@type": "Recipe", name: "Loaf", recipeIngredient: ["500 g flour"], recipeInstructions: [{ "@type": "HowToStep", name: "Final proof (2 hours)", text: "Cover and proof 2 hours, until puffy." }] });
  assert.match(recipe.steps[0].text, /^Final proof \(2 hours\): Cover/);
  assert.deepEqual(recipe.steps[0].timers.map(timer => timer.minutes), [120]);
});

test("a summary of the method is a note, not more steps", () => {
  const recipe = recipeFrom({ "@type": "Recipe", name: "Meringues", recipeIngredient: ["4 egg whites"], recipeInstructions: [
    { "@type": "HowToSection", name: "Abbreviated recipe", itemListElement: [{ "@type": "HowToStep", text: "Whip, pipe, bake 1 1/2 hours, cool 3 hours." }] },
    { "@type": "HowToSection", name: "Meringue", itemListElement: [{ "@type": "HowToStep", text: "Whip the whites." }, { "@type": "HowToStep", text: "Bake for 1 1/2 hours." }] }] });
  assert.equal(recipe.steps.length, 2);
  assert.ok(recipeTimeline(recipe).total < 120);
});
