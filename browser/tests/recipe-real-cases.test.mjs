/* Hand-written cases for each kind of mistake the real recipe pages showed
 * (recipe-real-sites.test.mjs): one short recipe or step per kind, so a rule
 * stays put without the downloaded pages. */
import assert from "node:assert/strict";
import test from "node:test";
import { pieceCount, pieceWork, recipeFrom, recipeParts, recipeTimeline, scheduledOvernights, sentenceCue, stepSentences, stepTimers, typicalTimer } from "../overlay/lima/ui/recipe.sys.mjs";
import { detectRecipe } from "../overlay/lima/ui/recipe-detect.sys.mjs";
import { bakingTips, stepHints } from "../overlay/lima/ui/recipe-tips.sys.mjs";
import { parseHTML } from "./mini-dom.mjs";

const recipe = (steps, ingredients = ["2 cups flour", "1 cup sugar"], extra = {}) => recipeFrom({ "@type": "Recipe", name: "Test", recipeIngredient: ingredients, recipeInstructions: steps, ...extra }, "https://example.com/r");
const labels = text => stepTimers(text).map(timer => timer.label);
const total = (steps, extra) => recipeTimeline(recipe(steps, undefined, extra)).total;

/* ---------- Times in a step ---------- */

test("times that aren't waits: earlier or later, days of work, freezing what's left", () => {
  assert.deepEqual(labels("Bake on day two; a few hours earlier or later is fine."), []);
  assert.deepEqual(labels("Do not fight the dough. It is such a shame to ruin two days of work."), []);
  assert.deepEqual(labels("Croissants we don't eat within a day we freeze."), []);
  assert.deepEqual(labels("After 45 minutes of baking your loaf should be ready."), ["45 minutes"], "minutes of baking are the bake");
});

test("a bulk rise that depends on the season counts its quicker time", () => {
  const steps = ["Mix the dough.", "Let it rise until doubled.", "Note: in the summer, expect ~2-4 hours. In the winter, ~10-12 hours.", "Bake for 40 minutes."];
  const timeline = recipeTimeline(recipe(steps));
  assert.ok(timeline.total < 300, `${timeline.total} min: the summer's 2-4 hours, not both seasons`);
});

test("a part the recipe calls optional adds no time", () => {
  const plain = total([{ "@type": "HowToSection", name: "Dough", itemListElement: [{ "@type": "HowToStep", text: "Mix and knead." }, { "@type": "HowToStep", text: "Bake for 30 minutes." }] }]);
  const withOptional = total([{ "@type": "HowToSection", name: "Dough", itemListElement: [{ "@type": "HowToStep", text: "Mix and knead." }, { "@type": "HowToStep", text: "Bake for 30 minutes." }] },
    { "@type": "HowToSection", name: "Optional step: stretch and fold", itemListElement: [{ "@type": "HowToStep", text: "Do a set of folds 30 minutes in, then 1 hour apart." }] }]);
  assert.equal(withOptional, plain);
});

test("a schedule gives its overnight step the hours between clock times", () => {
  const steps = scheduledOvernights([
    { text: "Mix (Day One, 9:00 a.m.): mix the dough.", timers: [] },
    { text: "Shape (Day One, 1:00 p.m.): shape the bagels.", timers: [] },
    { text: "Retard (Day One, 1:30 p.m.): refrigerate overnight.", timers: stepTimers("refrigerate overnight.") },
    { text: "Boil (Day Two, 9:30 a.m.): boil the bagels.", timers: [] },
  ]);
  assert.equal(steps[2].timers[0].minutes, 1200, "1:30 p.m. to 9:30 a.m. is 20 hours");
});

/* ---------- The timeline ---------- */

test("a part made beside the rest only holds up its own work", () => {
  const aside = total(["Simmer the cranberries in syrup. Let them chill an hour or two, while you prepare the rest of the cake. Drain, roll in sugar and chill 45 minutes.", "Mix the batter.", "Bake for 10 minutes."]);
  assert.ok(aside < 60, `${aside} min: the cranberries chill while the cake is made`);
});

test("a recipe of its own after the method is made during the method's first wait", () => {
  const steps = [
    "Mix the batter.", "Bake for 45 minutes. Let cool completely on a wire rack.", "Spread the Sugared Cranberries over the cake.",
    { "@type": "HowToSection", name: "Sugared Cranberries", itemListElement: [{ "@type": "HowToStep", text: "Toss the cranberries in syrup. Let dry on a rack for 1 hour." }, { "@type": "HowToStep", text: "Roll in sugar and let dry for 1 hour." }] },
  ];
  const timeline = recipeTimeline(recipe(steps));
  assert.ok(timeline.total < 200, `${timeline.total} min: two hours of drying go beside the bake, not after it`);
});

test("'Meanwhile, preheat the oven. Bake…' waits for what came before", () => {
  const timeline = recipeTimeline(recipe(["Let the dough rise for 2 hours.", "Meanwhile, place a rack in the oven; preheat to 350°F. Bake until done, 40 minutes."]));
  assert.ok(timeline.total >= 160, `${timeline.total} min: the bake comes after the rise`);
});

test("notes and do-aheads in the method add no time", () => {
  const base = total(["Mix the batter.", "Bake for 30 minutes."]);
  assert.equal(total(["Mix the batter.", "Bake for 30 minutes.", "Editor's note: This recipe was first published in 2014 and has been updated for style and clarity."]), base);
  const read = recipe(["Mix the batter.", "Bake for 30 minutes.", "Do Ahead: The cake can be baked 2 days ahead; keep it wrapped."]);
  assert.equal(read.steps.length, 2, "a do-ahead note is a note");
  assert.ok(read.appendix.notes.some(note => /^Do Ahead/.test(note)), "kept among the notes");
});

test("an editor's tip inside a step is advice, not work", () => {
  const tip = "Editor's Tip: To seal the crust well, moisten the edge of the bottom crust with water before you place the top crust over it and press the two together firmly with your fingers all the way round.";
  assert.equal(total(["Trim, seal and flute the edges. " + tip, "Bake for 35 minutes."]), total(["Trim, seal and flute the edges.", "Bake for 35 minutes."]));
});

/* ---------- Waits without a time ---------- */

test("what a sentence waits for: its label, its until, and what it waits on", () => {
  assert.equal(sentenceCue("Brown beef: Heat 2 tbsp oil in a large oven-proof pot over high heat."), null, "a step's label and an oven-proof pot are not a bake");
  assert.equal(sentenceCue("Scoop off scum: Bring to a boil on medium-high heat."), "boil");
  assert.equal(sentenceCue("Add the beef back and bring just to a simmer."), "boil", "getting to a simmer is like a boil");
  assert.equal(sentenceCue("Continue simmering until the sauce is creamy."), "creamed", "a simmer lasts until its sign");
  assert.equal(sentenceCue("Leave to set until thickened."), "set");
  assert.equal(sentenceCue("Cook and stir until the onion is tender."), "translucent", "a tender onion is a soft one");
  assert.equal(sentenceCue("Reduce the heat to low."), null, "turning the heat down isn't reducing");
  assert.equal(sentenceCue("When the chicken is cool enough to handle, remove the skin."), "cool");
  assert.equal(sentenceCue("Cook pasta according to package directions."), "pasta");
  assert.equal(sentenceCue("Keep kneading the dough until it feels smooth and elastic."), "knead");
  assert.equal(sentenceCue("Simmer until your desired thickness."), "thickened");
});

test("a typical time reads the step's sentences, not a cue named anywhere", () => {
  assert.equal(typicalTimer("Refrigerate in an airtight container up to 3 days."), null, "storage waits for nothing");
  assert.equal(typicalTimer("Store in the refrigerator."), null);
  assert.equal(typicalTimer("Let it rise in a warm place.", undefined, { next: "Note: in the summer, expect ~2-4 hours. In the winter, ~10-12 hours." }).minutes, 120, "the note right after says how long");
  const batches = typicalTimer("Heat the oil, then brown the meat in batches.");
  const once = typicalTimer("Heat the oil, then brown the meat all over.");
  assert.ok(batches.minutes >= once.minutes * 2, "in batches: done more than once");
  const mixture = typicalTimer("Add in the sugars, stir, then set aside to cool completely.");
  const cake = typicalTimer("Remove the cake from the pan and let it cool completely on a rack.");
  assert.ok(mixture.minutes < cake.minutes, "a bowl of butter and sugar cools faster than a cake");
  assert.notEqual(sentenceCue("While the jam is still warm, brush over the buns and leave to cool."), null, "the jam being warm isn't another wait going on");
});

test("bringing to a boil that the next clause times isn't counted again", () => {
  const timed = total(["Combine sugar and water. Bring to a boil, stirring until the sugar dissolves, then reduce the heat and boil an additional 4 minutes."]);
  const plain = total(["Combine sugar and water. Boil for 4 minutes."]);
  assert.ok(timed - plain <= 3, `${timed} vs ${plain}`);
});

/* ---------- Reading pages ---------- */

test("several sections, one of them 'Preparation': it's a part", () => {
  const read = recipe([{ "@type": "HowToSection", name: "Preparation", itemListElement: [{ "@type": "HowToStep", text: "Thaw the phyllo." }] },
    { "@type": "HowToSection", name: "Assemble the baklava", itemListElement: [{ "@type": "HowToStep", text: "Layer the sheets." }] }]);
  assert.deepEqual(read.steps.map(step => step.section), ["Preparation", "Assemble the baklava"]);
  const alone = recipe([{ "@type": "HowToSection", name: "Preparation", itemListElement: [{ "@type": "HowToStep", text: "Mix." }, { "@type": "HowToStep", text: "Bake." }] }]);
  assert.ok(alone.steps.every(step => !step.section), "alone it only means 'Method'");
});

const page = body => detectRecipe(parseHTML(`<!doctype html><html><body><article><h1>Christmas stollen</h1>${body}</article></body></html>`), { url: "https://example.com/s" });

test("a bold line on its own heads the paragraphs after it", () => {
  const read = page(`<h3>Ingredients</h3><p>250 g flour</p><p>135 g milk</p><p>7 g yeast</p>
    <div><div class="gallery"><p>Photos of the stollen dough</p></div><br /><strong>Before you start</strong></div><p>Prepare your dried fruits by soaking them in hot water for 15 minutes.</p>
    <h3>Making the stollen</h3><p>In a bowl combine the flour, yeast and milk and knead to a smooth dough.</p><p>Cover and let it rest for 30 minutes, then shape the loaf.</p>`);
  assert.ok(read.steps.some(step => step.section === "Before you start"), JSON.stringify(read.steps.map(step => step.section)));
});

test("a pointer to the time table doesn't end the method, and a new day goes on with it", () => {
  const read = page(`<h3>Ingredients</h3><p>500 g flour</p><p>140 g water</p><p>11 g yeast</p>
    <h2>Day 2</h2><p>Roll out the dough and fold it in thirds, then refrigerate for 30 minutes.</p>
    <ul><li>Roll out</li><li>Fold</li></ul><p>Also see complete time table at bottom of page</p><p>Rest the dough between folds if it resists.</p>
    <h2>Day 3</h2><p>Roll the dough into a long strip and cut triangles.</p><p>Proof the croissants for about 2 hours, then bake for 15 minutes.</p>`);
  assert.ok(read.steps.some(step => /Proof the croissants/.test(step.text)), JSON.stringify(read.steps.map(step => step.text.slice(0, 30))));
});

/* ---------- Suggestions ---------- */

test("a page's own grams: no weighing tip, and its weight over Lima's table", () => {
  const given = recipe(["Whisk the flour and sugar together, then bake for 20 minutes."], ["2 cups (240 g) all-purpose flour", "1 cup sugar"]);
  const tips = bakingTips(given, 0).filter(tip => tip.kind === "weigh");
  assert.ok(tips.every(tip => !/flour/.test(tip.text)), JSON.stringify(tips));
  const syrup = recipe(["Combine 1 cup sugar and 1/2 cup honey in a saucepan and bring to a boil."], ["1 cup sugar", "1/2 cup honey", "1 cup walnuts"]);
  assert.equal(bakingTips(syrup, 0)[0]?.kind, "weigh", "a syrup's cup of sugar is weighed too");
});

test("rising and yeast tips only for a yeasted dough", () => {
  const cake = recipe(["Beat the eggs and sugar until doubled in volume.", "Bake until it rises and springs back, 25 minutes."], ["4 eggs", "1 cup sugar", "1 cup flour", "1 tsp baking powder"]);
  assert.ok(cake.steps.every((_, index) => !bakingTips(cake, index).some(tip => tip.kind === "proof")));
  const cookies = recipe(["Cream the butter, add the sourdough discard, then chill the dough until it rises slightly."], ["1/2 cup sourdough discard", "1 tsp baking soda", "2 cups flour"]);
  assert.ok(!bakingTips(cookies, 0).some(tip => tip.kind === "proof"), "discard beside soda doesn't raise cookies");
  const buns = recipe(["Mix the flour, salt, sugar and yeast in a bowl. Pour in the warm milk.", "Leave the dough to rise until puffy."], ["500 g strong bread flour", "7 g yeast", "300 ml milk"]);
  assert.ok(!bakingTips(buns, 0).some(tip => tip.kind === "yeast"), "yeast mixed into the flour needs no warm-water tip");
  assert.ok(bakingTips(buns, 1).some(tip => tip.kind === "proof"), "puffy is a rise");
  const focaccia = recipe(["Combine the water and sugar. Sprinkle the yeast on top and stir again.", "Bake the focaccia for 20 minutes."], ["1 3/4 cups warm water", "1 package active dry yeast", "4 cups flour"]);
  assert.ok(bakingTips(focaccia, 0).some(tip => tip.kind === "yeast"), "yeast into warm water");
});

test("oven tips only for the oven", () => {
  const muffins = recipe(["Preheat a 10-inch cast iron skillet over medium-low heat until drops of water sizzle. Alternatively, preheat an electric griddle to 350°F."], ["2 cups flour", "1 tsp yeast"]);
  assert.ok(!bakingTips(muffins, 0).some(tip => tip.kind === "oven"), "a griddle isn't an oven");
  const cake = recipe(["Bake until a thermometer inserted in the center registers 205°F, 40 minutes."], ["2 cups flour", "1 tsp baking powder"]);
  assert.ok(!bakingTips(cake, 0).some(tip => /205°F/.test(tip.text)), "the inside of the cake isn't the oven");
  const pork = recipe(["Optional crisp pork: place under a broiler or in a preheated 450°F toaster oven until crisp."], ["2 lb pork shoulder", "1 cup flour"]);
  assert.ok(!bakingTips(pork, 0).some(tip => tip.kind === "oven"), "an optional step's oven");
  const stew = recipe(["Cover with the lid and bake at 325˚F oven for 1 hour and 45 minutes."], ["2 lb beef", "2 tbsp flour"]);
  assert.match(bakingTips(stew, 0).find(tip => tip.kind === "oven")?.text ?? "", /325°F is 165°C/, "a ring for a degree sign");
});

test("cooling and resting tips where they belong", () => {
  const cake = recipe(["Bake for 3 hours. Let the cake cool completely, 2 to 3 hours."], ["1 cup flour", "1 tsp baking powder"]);
  assert.ok(bakingTips(cake, 0).some(tip => tip.kind === "cool"), "a cake cooling completely");
  const crust = recipe(["Bake the crust for 10 minutes. Cool on a wire rack while preparing the filling."], ["1 cup flour", "1 tsp baking powder"]);
  assert.ok(!bakingTips(crust, 0).some(tip => tip.kind === "cool"), "a crust cooling for its filling isn't sliced");
  const autolyse = recipe(["Mix the dough. Cover the bowl with plastic wrap. Let rest (autolyse) for 30 minutes to 1 hour."], ["1/2 cup sourdough starter", "4 cups flour"]);
  assert.ok(bakingTips(autolyse, 0).some(tip => tip.kind === "rest"));
});

const hints = (read, index) => stepHints(read, index).filter(hint => hint.kind === "meanwhile").map(hint => hint.text);
const sections = parts => parts.map(([name, ...texts]) => ({ "@type": "HowToSection", name, itemListElement: texts.map(text => ({ "@type": "HowToStep", text })) }));

test("'while this waits' is for a real wait with more to do", () => {
  const read = recipe(["Mix the dough.", "Bake for 14 minutes.", "Refrigerate overnight.", "Leave overnight (recommended) to let the flavours develop.", "Slice and serve.", "Refrigerate in an airtight container up to 3 days."]);
  assert.deepEqual(hints(read, 1), [], "a 14-minute bake");
  assert.deepEqual(hints(read, 2), [], "a night in the fridge: Lima won't ring at 3 a.m.");
  assert.deepEqual(hints(read, 3), [], "an optional wait");
  assert.deepEqual(hints(read, 5), [], "a storage note");
  const pie = recipe(["Mix the dough.", "Let it rest for 2 hours.", "Roll it out and bake for 40 minutes."]);
  assert.match(hints(pie, 1)[0] ?? "", /^Hands-off/, "two hours with more to do after");
});

test("'start the other part' only for a part that doesn't need this one", () => {
  const sourdough = recipe(sections([["Make the dough", "Mix the dough.", "Let rest for 1 hour."], ["Bulk rise", "Let rise 4 hours."], ["Score the dough", "Score the dough."]]));
  assert.ok(!hints(sourdough, 1).some(text => /bulk rise/i.test(text)), "the bulk rise is the same dough going on");
  const leches = recipe(sections([["Cake base", "Mix the batter and bake for 30 minutes."], ["Syrup", "Whisk the milks and pour over the cake."]]));
  assert.ok(!hints(leches, 0).some(text => /syrup/i.test(text)), "the syrup goes on the cake");
  const pavlova = recipe(sections([["Meringue", "Whip the whites.", "Bake for 1 hour 30 minutes.", "Turn the oven off and leave to cool for 3 hours."], ["Fillings", "Make the curd while the pavlovas are in the oven."]]));
  assert.ok(hints(pavlova, 1).some(text => /fillings/i.test(text)), "the page makes the fillings while they bake");
  const glaze = recipe(["Mix the batter.", "Bake for 1 hour.", "Brush Toffee Glaze over the cake and let stand for 15 minutes.", ...sections([["Toffee Glaze", "Boil the sugar, cream and butter for 2 minutes."]])]);
  assert.ok(hints(glaze, 1).some(text => /toffee glaze/i.test(text)), "a card of its own after the cake");
  assert.ok(!hints(glaze, 2).some(text => /toffee glaze/i.test(text)), "not once the glaze is on");
  assert.equal(recipeParts(glaze).length, 2);
});

test("the page's own 'while the cake bakes, make the sauce' is offered at the bake", () => {
  const read = recipe(["Mix the batter.", "Bake for 40-50 minutes.", "While the cake is baking, make the toffee sauce: melt the butter and sugar."]);
  assert.ok(hints(read, 1).some(text => /make the toffee sauce \(step 3\)/i.test(text)), JSON.stringify(stepHints(read, 1)));
});

test("stepSentences splits at 'then' and 'before …ing'", () => {
  assert.deepEqual(stepSentences("Cool 10 minutes in the pan, then turn out to cool completely before slicing."), ["Cool 10 minutes in the pan", "turn out to cool completely", "slicing."]);
});

/* ---------- From the first round of real pages ---------- */

test("a cue word used as an adjective isn't a wait", () => {
  for (const text of ["Cut the chilled butter into cubes.", "Spread the rest of the frosting over the top.", "Beat with a stand mixer on medium speed.", "Roll the dough ¾-inch thick.", "Set aside the cooled crust."]) assert.equal(sentenceCue(text), null, text);
  assert.equal(sentenceCue("Let the dough rest."), "rest");
  assert.equal(sentenceCue("Chill until firm."), "overnight-chill");
});

test("an untimed wait takes the low end of the typical times", () => {
  const timeline = recipeTimeline(recipe(["Bake for 30 minutes.", "Let the cake rest.", "Frost and serve."]));
  const rest = timeline.entries[0];
  assert.ok(rest.duration < 30 + 20, `${rest.duration}: rest counted at its low end (10), not the middle`);
});

test("cooling the finished dish is the cook's to choose; cooling before more work counts", () => {
  const end = total(["Bake for 30 minutes. Let cool completely."]);
  const before = total(["Bake for 30 minutes. Let cool completely before frosting."]);
  assert.ok(before > end + 20, `${before} vs ${end}`);
});

test("waits done alongside: preheating, 'while you…'", () => {
  assert.ok(stepTimers("Preheat the oven for 30 minutes.")[0].alongside);
  assert.ok(stepTimers("Let the dough rest 20 minutes, while you make the filling.")[0].alongside);
  assert.equal(total(["Mix the dough. Let it rest 20 minutes, while you make the filling.", "Bake for 30 minutes."]) < 50, true);
});

test("waits the cook may skip: 'if you have time', 'if desired', 'should you'", () => {
  assert.ok(stepTimers("Chill the dough for 1 hour, if you have time.")[0].optional);
  assert.ok(stepTimers("Should you want deeper flavour, rest the dough for 24 hours.")[0].optional);
  assert.ok(stepTimers("If the dough is sticky, chill it for 15 minutes.")[0].optional);
  assert.ok(!stepTimers("If using a fan oven, bake for 25 minutes.")[0]?.optional, "'if using' says how, not whether");
});

test("an hour or two, a rate per kilo, my own aside in brackets", () => {
  assert.equal(stepTimers("Chill for an hour or two.")[0].max, 120);
  assert.deepEqual(labels("Allow an hour per kilo."), []);
  assert.deepEqual(labels("Chill until firm, about 45 minutes [I left mine outside for 20 minutes]."), ["45 minutes"]);
});

test("a time said again in brackets, or added up, is the same wait", () => {
  assert.equal(stepTimers("Bake 1½–2 hours (yes: 2 hours!).").length, 1);
  assert.equal(stepTimers("Rest 50 minutes (so this is the last of your three 50-minute rests).").length, 1);
  assert.equal(stepTimers("Add the remaining hour, 30 minutes at a time.").length, 1);
  assert.equal(stepTimers("Fold every 30 minutes for 2 hours (so 2 hours in total).").length, 2);
});

test("two ways to wait: at room temperature or quicker in the fridge, the quicker counts", () => {
  const [timer] = stepTimers("Let it cool completely; this takes a couple hours at room temperature or about an hour in the fridge.");
  assert.ok(timer.upTo && timer.minutes === 60, JSON.stringify(timer));
});

test("how long it keeps: a storage label mid-step, 'until ready to use', 'up to 3 days'", () => {
  assert.deepEqual(labels("Bake for 20 minutes. Storage: keeps for 3 days."), ["20 minutes"]);
  assert.equal(typicalTimer("Cover and refrigerate until ready to use."), null);
  assert.equal(typicalTimer("Cover and chill for up to 3 days."), null);
});

const html = body => detectRecipe(parseHTML(`<!doctype html><html><body><main><h1>Pie</h1>${body}</main></body></html>`), { url: "https://example.com/p" });

test("a table of ingredients: its rows are lines, its header a group, its yield no ingredient", () => {
  const read = html(`<h2>Ingredients</h2><table><thead><tr><th>For the dough</th></tr></thead><tbody><tr><td>250 g</td><td>flour</td></tr><tr><td>5 g</td><td>salt</td></tr><tr><td>Makes 12</td></tr></tbody></table>
    <h2>Method</h2><p>Mix the flour and salt with water and knead the dough until smooth.</p><p>Rest the dough for 30 minutes, then bake for 20 minutes.</p>`);
  assert.deepEqual(read.ingredients.filter(item => item.kind !== "group").map(item => item.text), ["250 g flour", "5 g salt"]);
});

test("the method in paragraphs: a long step-like paragraph ends the ingredients, and a time table ends the method", () => {
  const read = html(`<h2>Ingredients</h2><p>250 g flour</p><p>150 g water</p><p>5 g salt</p>
    <p>Mix the flour, water and salt in a bowl and knead the dough for 10 minutes until it is smooth and elastic.</p><p>Cover and let it rise for 1 hour, then shape and bake for 30 minutes.</p>
    <p>Time table</p><p>9:00 mix the dough and knead for ten minutes</p>`);
  assert.equal(read.ingredients.length, 3);
  assert.ok(!read.steps.some(step => /^9:00/.test(step.text)), JSON.stringify(read.steps.map(step => step.text.slice(0, 20))));
});

test("text beside the blocks of a step is part of the method", () => {
  const read = html(`<h2>Ingredients</h2><ul><li>2 cranberries cups</li><li>1 cup sugar</li></ul><h2>Method</h2><div>Make the sugared cranberries: simmer the sugar and water, add the cranberries and chill.<p>Make the cake: heat the oven and line the pan.</p></div><p>Bake for 10 minutes.</p>`);
  assert.ok(read.steps.some(step => /sugared cranberries/.test(step.text)), JSON.stringify(read.steps.map(step => step.text.slice(0, 30))));
});

/* ---------- Work and waits a step doesn't time ---------- */

test("an 'if' inside a clause belongs to that clause; the cooking around it isn't optional", () => {
  const [caramelize] = stepTimers("Add onions and cook, stirring and adding 1 to 2 Tbsp. water if the skillet gets too dark, until deeply brown, about 30 minutes.");
  assert.ok(!caramelize.optional, "the onions cook 30 minutes whether or not water goes in");
  assert.ok(stepTimers("If the dough is sticky, chill it for 15 minutes.")[0].optional);
  assert.ok(stepTimers("Bake, then if you want a crisper top, broil for 3 minutes.")[0].optional);
});

test("waiting for the oven the step just turned on: longer with a pot or stone inside it", () => {
  const steps = oven => ["Shape the dough and put it in the fridge.", `${oven} When the oven is preheated, score the dough and put it in the pot. Bake for 40 minutes.`];
  const none = total(["Shape the dough and put it in the fridge.", "Score the dough and put it in the pot. Bake for 40 minutes."]);
  const empty = total(steps("Preheat the oven to 450°F."));
  const loaded = total(steps("Preheat the oven with a Dutch oven inside to 450°F."));
  assert.ok(empty > none && loaded >= empty + 25, `${none}, ${empty}, ${loaded} min`);
  // An oven turned on a step before has been heating meanwhile.
  assert.equal(total(["Preheat the oven to 450°F.", "Shape the dough. When the oven is preheated, bake for 40 minutes."]), total(["Preheat the oven to 450°F.", "Shape the dough. Bake for 40 minutes."]));
});

test("a cake cooling completely before it's frosted takes as long as cakes take, not the quickest", () => {
  const frosted = total(["Mix the batter.", "Bake the cake for 30 minutes. Let cool completely on a wire rack.", "Frost the cooled cake."]);
  const dusted = total(["Mix the batter.", "Bake the cake for 30 minutes. Let cool completely on a wire rack.", "Dust with sugar and serve."]);
  assert.ok(frosted >= dusted + 20, `${frosted} vs ${dusted} min: the frosting waits for the whole cooling`);
  const piped = total(["Pour the cream over the chocolate.", "Add the butter and stir until smooth, then leave to set until thickened.", "Spoon the ganache into a piping bag and pipe onto the shells."]);
  assert.ok(piped >= 15, `${piped} min: a ganache thick enough to pipe`);
});

test("'leave to cool in the tin; when the cake's cold, take it out' is one wait, until it's cold", () => {
  const cold = total(["Mix the batter.", "Bake the cake for 60 minutes. Leave to cool in the tin. When the cake's cold, take it out of the tin.", "Dust with sugar."]);
  const cool = total(["Mix the batter.", "Bake the cake for 60 minutes. Leave to cool in the tin. Take it out of the tin.", "Dust with sugar."]);
  assert.ok(cold > cool && cold >= 60 + 50, `${cold} vs ${cool} min: a cake cold in its tin, not just cooled`);
  assert.equal(sentenceCue("When the cake's cold, take it out of the tin."), "cool-completely");
});

test("work done to each piece in turn counts by how many pieces there are", () => {
  assert.equal(pieceCount("Divide the dough into 15 even pieces (about 75g per piece)."), 15);
  assert.equal(pieceCount("Cut into pieces about 3cm wide – you should have 18."), 18);
  assert.equal(pieceCount("Divide the dough in half."), 0);
  assert.ok(pieceWork("Roll each piece into a ball.", 15) >= 5, "15 balls, carried from the step that divided the dough");
  assert.equal(pieceWork("Roll the dough into a ball."), 0, "one ball is the sentence's own work");
  const many = total(["Mix the dough.", "Let it rise for 1 hour.", "Divide the dough into 15 even pieces. Roll each piece into a smooth ball.", "Bake for 20 minutes."]);
  const two = total(["Mix the dough.", "Let it rise for 1 hour.", "Divide the dough in half. Roll each half into a smooth ball.", "Bake for 20 minutes."]);
  assert.ok(many >= two + 5, `${many} vs ${two} min`);
});

test("a step without a time whose cue is work also counts the rest of its work", () => {
  const shaped = total(["Mix the dough.", "Knead until smooth. Shape into a 20 x 30cm rectangle, spread the softened butter over it, scatter the currants and sultanas over the top, then mix the spice and sugar and sprinkle that over the dough in an even layer.", "Bake for 20 minutes."]);
  assert.ok(shaped > total(["Mix the dough.", "Knead until smooth.", "Bake for 20 minutes."]) + 2, "shaping and filling after the kneading");
});

test("cooling completely before it's stored counts, even at the end", () => {
  const stored = total(["Mix the dough.", "Bake the cookies for 15 minutes. Let cool on pans for 10 minutes. Remove from pans, and let cool completely on a wire rack. Store in an airtight container for up to 1 week."]);
  const eaten = total(["Mix the dough.", "Bake the cookies for 15 minutes. Let cool on pans for 10 minutes. Remove from pans, and let cool completely on a wire rack."]);
  assert.ok(stored >= eaten + 30, `${stored} vs ${eaten} min: the last cooling is the cook's to choose, unless it's put away after`);
});

test("bringing to a boil or simmer, however it's worded", () => {
  assert.equal(sentenceCue("Bring 300ml full-fat milk to the boil"), "boil");
  assert.equal(sentenceCue("Turn the stove up, bring the liquid to a simmer."), "boil");
});

test("a step's heading holds no time of its own: 'Oven 2 hours covered – bring to a simmer, then 2 hours'", () => {
  assert.ok(total(["Oven 2 hours covered - Turn stove up, bring liquid to a simmer. Cover, then transfer to the oven for 2 hours."]) > 122, "the simmer comes before the 2 hours");
});

test("prep and cook times with no total are the total", () => {
  const steps = ["Mix.", "Stir.", "Roast for 2 hours."];
  assert.ok(total(steps, { prepTime: "PT20M", cookTime: "PT3H" }) > total(steps) + 30, "the untimed steps share what the 3 hours 20 minutes leave");
});

test("a whole pie left to cool takes the long end of an ordinary cooling", () => {
  const pie = total(["Mix.", "Bake the pie for 60 minutes. Leave to cool.", "Cut into wedges."]);
  const slightly = total(["Mix.", "Bake the pie for 60 minutes. Leave to cool slightly.", "Cut into wedges."]);
  const cookies = total(["Mix.", "Bake the cookies for 10 minutes. Leave to cool.", "Cut into bars."]);
  assert.ok(pie >= slightly + 25 && cookies < 30, `${pie}, ${slightly}, ${cookies} min`);
});

test("a time given for one batch counts once a batch", () => {
  assert.equal(total(["Sear the lamb shanks in 2 batches until brown all over, about 5 minutes."]), 2 * total(["Sear the lamb shanks until brown all over, about 5 minutes."]));
  assert.ok(total(["Steam the buns for 8 mins until puffed up (you'll need to do this in batches)."]) >= 16);
  assert.ok(total(["Working in batches of 2 to 3, boil the bagels for 1 minute."]) < 5, "batches of 2 to 3 is how many at once");
});

test("a syrup cooked to a temperature takes time to get there; a bake's thermometer doesn't add any", () => {
  const syrup = total(["Put the water and sugar in a small saucepan. Bring to a boil and cook until the syrup registers 110C. Once the syrup is at 118C pour it into the whites.", "Whisk for 5 minutes."]);
  assert.ok(syrup >= total(["Put the water and sugar in a small saucepan.", "Whisk for 5 minutes."]) + 8, `${syrup} min`);
  assert.equal(total(["Bake until a thermometer inserted in the center registers 205°F, 40 minutes."]), 40);
});
