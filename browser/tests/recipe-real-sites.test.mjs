/* Recipes from real sites: 100 recipe pages from more than 20 recipe sites,
 * mostly baking with rises, chills and several parts, each read by a person
 * and written down in fixtures/recipes/real-sites.json (its parts, how many
 * ingredients and steps, the time it states, how long it really takes, the
 * waits a cook would time and the storage notes that must never become a
 * timer). The pages themselves are third-party content and never committed:
 * `make recipe-sites` downloads them into browser/.cache/recipe-corpus and
 * runs this test. Without that cache the page checks skip. */
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { detectRecipe } from "../overlay/lima/ui/recipe-detect.sys.mjs";
import { partLabel, recipeParts, recipeTimeline, typicalTimer } from "../overlay/lima/ui/recipe.sys.mjs";
import { bakingTips, stepHints, weighIngredient } from "../overlay/lima/ui/recipe-tips.sys.mjs";
import { parseHTML } from "./mini-dom.mjs";

const MANIFEST = JSON.parse(readFileSync(new URL("./fixtures/recipes/real-sites.json", import.meta.url), "utf8"));
const CACHE = new URL("../.cache/recipe-corpus/", import.meta.url);
const pagePath = recipe => new URL(`${recipe.id}.html`, CACHE);

const loose = text => String(text ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\d]+/gu, " ").trim();
const words = text => loose(text).split(" ").filter(word => word.length >= 4 && !["with", "from", "your", "make", "made", "optional"].includes(word));

/** Whether a part the page names is among the parts Lima found. */
const partFound = (want, names) => {
  const key = loose(partLabel(want));
  return names.some(name => name === key || name.includes(key) || key.includes(name) || words(name).some(word => words(key).some(other => other.replace(/s$/, "") === word.replace(/s$/, ""))));
};

const overlaps = (timer, [low, high]) => timer.minutes <= high && (timer.max ?? timer.minutes) >= low;

/** What Lima got wrong about one page, as readable lines; [] when nothing. */
function problems(want, html) {
  const recipe = detectRecipe(parseHTML(html), { url: want.url });
  if (!recipe) return ["not recognized as a recipe"];
  const out = [];
  const ingredients = recipe.ingredients.filter(item => item.kind !== "group");
  const near = (got, expected, share) => Math.abs(got - expected) <= Math.max(2, Math.round(expected * share));
  if (!near(ingredients.length, want.ingredients, 0.15)) out.push(`ingredients: ${ingredients.length}, want about ${want.ingredients}`);
  if (!near(recipe.steps.length, want.steps, 0.35)) out.push(`steps: ${recipe.steps.length}, want about ${want.steps}`);
  const names = [...new Set([...ingredients.map(item => item.group), ...recipe.steps.map(step => step.section)].filter(Boolean).map(name => loose(partLabel(name))))];
  const missing = want.parts.filter(part => !partFound(part, names));
  if (missing.length) out.push(`parts: missing ${JSON.stringify(missing)} (found ${JSON.stringify(names)})`);
  if (want.statedTotal != null && Math.abs((recipe.totalMinutes ?? -99) - want.statedTotal) > 1) out.push(`stated total: ${recipe.totalMinutes}, page says ${want.statedTotal}`);
  const timeline = recipeTimeline(recipe);
  const [low, high] = want.elapsed;
  if (timeline.total < low || timeline.total > high) out.push(`timeline: ${timeline.total} min, a cook says ${low}–${high}`);
  const timers = recipe.steps.flatMap(step => step.timers.map(timer => ({ ...timer, step: step.text })));
  for (const wait of want.waits) {
    const pattern = new RegExp(wait.match, "i");
    // "Cook 2 minutes, flip, and cook 1 minute more" is the 3-minute boil: a step's timers added up count too.
    const added = recipe.steps.filter(step => pattern.test(step.text) && step.timers.length > 1)
      .map(step => step.timers.reduce((sum, timer) => ({ minutes: sum.minutes + timer.minutes, max: sum.max + (timer.max ?? timer.minutes) }), { minutes: 0, max: 0 }));
    if (!timers.some(timer => pattern.test(timer.step) && overlaps(timer, wait.minutes)) && !added.some(sum => overlaps(sum, wait.minutes))) {
      const near = timers.filter(timer => pattern.test(timer.step)).map(timer => timer.label);
      out.push(`wait "${wait.what}" ${wait.minutes.join("–")} min not found as a timer${near.length ? ` (found ${JSON.stringify(near)})` : ""}`);
    }
  }
  for (const keep of want.keeps) {
    const wrong = timers.find(timer => Math.abs(timer.minutes - keep.minutes) < 1 && !want.waits.some(wait => overlaps(timer, wait.minutes)));
    if (wrong) out.push(`"${keep.text}" became a timer: ${wrong.label}`);
  }
  if (want.cook) out.push(...suggestionProblems(want, recipe));
  return out;
}

/** What Cook along suggests at each step: its tips and hints, as { kind, text } with the step. */
function suggestions(recipe) {
  return recipe.steps.flatMap((step, index) => [...bakingTips(recipe, index), ...stepHints(recipe, index)].map(item => ({ index, kind: item.kind, text: `${item.title ?? ""} ${item.text}` })));
}

/** The step a cook's fragment ("let rise until doubled") is in; -1 when Lima has none. */
const stepAt = (recipe, fragment) => recipe.steps.findIndex(step => loose(step.text).includes(loose(fragment)));

/** What Lima suggests wrongly or misses, against what a cook wrote down (`cook` in the manifest). */
function suggestionProblems(want, recipe) {
  const { cook } = want;
  const out = [];
  const all = suggestions(recipe);
  const show = list => JSON.stringify(list.map(item => `${item.kind}: ${item.text.trim().slice(0, 70)}`));
  const kinds = new Set(all.map(item => item.kind));
  if (!cook.yeasted) for (const kind of ["proof", "yeast"]) if (kinds.has(kind)) out.push(`suggests "${kind}" for a recipe without yeast: ${show(all.filter(item => item.kind === kind))}`);
  if (!cook.oven) for (const kind of ["oven", "ahead"]) if (kinds.has(kind)) out.push(`suggests "${kind}" for a recipe without an oven: ${show(all.filter(item => item.kind === kind))}`);
  const ingredients = recipe.ingredients.filter(item => item.kind !== "group");
  // A weighing tip for a line that gives its grams already ("1 cup (200 g) sugar") says what the page says.
  const gramsLine = /\(\s*[^()]*\b\d+(?:[.,]\d+)?\s*(g|grams?)\b/i;
  for (const tip of all.filter(item => item.kind === "weigh")) {
    const line = ingredients.find(item => loose(tip.text).includes(` of ${loose(item.name)} is`));
    if (line && gramsLine.test(line.text)) out.push(`offers a weight for "${line.text}", which gives its grams`);
  }
  // The cook's ingredient ("granulated sugar") is the page's line by its last word and its cups.
  const named = (entry, weight) => loose(entry.name).includes(loose(weight.ingredient)) || loose(weight.ingredient).includes(loose(entry.name)) || loose(entry.name).split(" ").at(-1) === loose(weight.ingredient).split(" ").at(-1);
  for (const weight of cook.weights ?? []) {
    const item = ingredients.find(entry => entry.unit === "cup" && Math.abs(entry.quantity - weight.cups) < 0.01 && named(entry, weight))
      ?? ingredients.find(entry => entry.unit === "cup" && named(entry, weight));
    if (!item) { out.push(`no cup-measured "${weight.ingredient}" read`); continue; }
    const weighed = weighIngredient(item);
    const grams = weighed.unit === "g" ? weighed.quantity * weight.cups / item.quantity : null;
    if (grams == null || grams < weight.grams[0] || grams > weight.grams[1]) out.push(`weight of ${weight.cups} cups ${weight.ingredient}: ${grams == null ? "not offered" : Math.round(grams) + " g"}, a cook's scale says ${weight.grams.join("–")} g`);
  }
  for (const rule of cook.must ?? []) {
    const index = stepAt(recipe, rule.step);
    if (index < 0) { out.push(`no step reads "${rule.step}"`); continue; }
    const here = all.filter(item => item.index === index && item.kind === rule.kind && (!rule.text || loose(item.text).includes(loose(rule.text))));
    if (!here.length) out.push(`step ${index + 1} ("${rule.step}") should suggest ${rule.kind}${rule.text ? ` (${rule.text})` : ""}: has ${show(all.filter(item => item.index === index))}`);
  }
  for (const rule of cook.mustNot ?? []) {
    const index = rule.step ? stepAt(recipe, rule.step) : null;
    // A storage note Lima keeps out of the steps suggests nothing there.
    if (rule.step && index < 0) continue;
    const wrong = all.filter(item => (index == null || item.index === index) && item.kind === rule.kind && (!rule.text || loose(item.text).includes(loose(rule.text))));
    if (wrong.length) out.push(`${rule.step ? `step ${index + 1} ("${rule.step}")` : "the recipe"} shouldn't suggest ${rule.kind} (${rule.why}): ${show(wrong)}`);
  }
  // The typical time Cook along shows for an untimed step ("Usually about 5–10 min") reaches what a cook expects.
  for (const rule of cook.typical ?? []) {
    const index = stepAt(recipe, rule.step);
    if (index < 0) { out.push(`no step reads "${rule.step}"`); continue; }
    if (recipe.steps[index].timers.length) continue;
    const typical = typicalTimer(recipe.steps[index].text, undefined, { next: recipe.steps[index + 1]?.text });
    const [low, high] = typical ? [typical.minutes, typical.max ?? typical.minutes] : [];
    if (!typical || high < rule.minutes[0] || low > rule.minutes[1]) out.push(`step ${index + 1} ("${rule.step}"): typical ${typical ? typical.label : "none"}, a cook says ${rule.minutes.join("–")} min`);
  }
  // A typical time only where the step gives none.
  for (const item of all) if (item.kind === "typical" && recipe.steps[item.index].timers.length) out.push(`step ${item.index + 1} has its own time but suggests ${item.text.trim()}`);
  // "Start the frosting while this waits": never a part that needs this one, nor across a storage note.
  const parts = recipeParts(recipe);
  for (const item of all.filter(entry => entry.kind === "meanwhile")) {
    const mine = parts.find(part => part.steps.includes(item.index));
    for (const rule of cook.dependsOn ?? []) {
      if (mine && partFound(rule.needs, [loose(partLabel(mine.name))]) && loose(item.text).includes(loose(partLabel(rule.part)))) out.push(`step ${item.index + 1} suggests starting the ${rule.part} while the ${rule.needs} waits, but it needs the ${rule.needs}`);
    }
    const text = loose(recipe.steps[item.index].text);
    const keeps = want.keeps.filter(keep => text.includes(loose(keep.text)));
    const real = want.waits.some(wait => new RegExp(wait.match, "i").test(recipe.steps[item.index].text) && wait.minutes[1] >= 10);
    if (keeps.length && !real) out.push(`step ${item.index + 1} suggests ${item.text.trim().slice(0, 60)} across a storage note ("${keeps[0].text}")`);
  }
  return out;
}

test("the real-site manifest: 100 recipes from 20 or more sites, mostly baking", () => {
  const { recipes } = MANIFEST;
  assert.ok(recipes.length >= 100, `${recipes.length} recipes`);
  assert.ok(new Set(recipes.map(recipe => recipe.site)).size >= 20, "from 20 or more sites");
  assert.equal(new Set(recipes.map(recipe => recipe.id)).size, recipes.length, "ids are unique");
  assert.ok(recipes.filter(recipe => recipe.category === "baking").length >= 60, "mostly baking");
  for (const id of Object.keys(KNOWN_GAPS)) assert.ok(recipes.some(recipe => recipe.id === id), `known gap ${id} is in the manifest`);
  for (const recipe of recipes) {
    assert.match(recipe.id, /^[a-z0-9-]+$/, recipe.id);
    assert.match(recipe.url, /^https:\/\//, recipe.id);
    assert.ok(["baking", "savoury"].includes(recipe.category), recipe.id);
    assert.ok(Array.isArray(recipe.parts) && Number.isInteger(recipe.ingredients) && Number.isInteger(recipe.steps), recipe.id);
    assert.ok(recipe.elapsed[0] > 0 && recipe.elapsed[0] <= recipe.elapsed[1], recipe.id);
    assert.ok(recipe.waits.every(wait => wait.what && wait.match && wait.minutes[0] <= wait.minutes[1]), recipe.id);
    assert.ok(recipe.keeps.every(keep => keep.text.split(" ").length <= 12 && keep.minutes > 0), `${recipe.id}: keep fragments are short`);
  }
});

/** Pages Lima doesn't read right yet, and what it gets wrong: they run as todo, so a
 * page that starts passing or a new page that fails shows. Remove an id once it passes. */
const KNOWN_GAPS = {
  "bbc-bao": "timeline 259 min, a cook says 280–330: hands-on work (shaping, filling, steaming in batches) is under-estimated",
  "bbc-chelsea-buns": "timeline 148 min, a cook says 150–210: untimed kneading and shaping under-estimated",
  "bbc-hot-cross-buns": "timeline 237 min, a cook says 260–320: untimed kneading, crosses and glazing under-estimated",
  "bbc-macarons": "timeline 93 min, a cook says 140–245: three trays baked in turn, and the syrup's time to 110–118°C, aren't read",
  "bfs-chocolate-orange-cake": "timeline 113 min, a cook says 135–185: layers cooling completely and frosting a layer cake under-estimated",
  "bfs-red-velvet-pinwheels": "timeline 226 min, a cook says 255–310: the final cooling isn't counted and the rolling is under-estimated",
  "bfs-sticky-toffee-cake": "timeline 192 min, a cook says 195–245: cake cooling completely under-estimated",
  "del-croissant-strata": "timeline 90 min, a cook says 95–125: assembling under-estimated",
  "nig-clementine-cake": "timeline 213 min, a cook says 225–330: the clementines and the cake cooling 'until cold' in the tin are under-estimated",
  "nig-ham-coke": "timeline 179 min, a cook says 185–245: cooling and glazing the ham under-estimated",
  "rte-lamb-shanks": "timeline 190 min, a cook says 205–255: browning and the untimed prep steps under-estimated",
  "tpl-no-knead": "timeline 1613 min, a cook says 1650–1720: waiting 'when the oven is preheated' has too few timed examples to learn a time for",
  "wb-dutch-apple-pie": "timeline 147 min, a cook says 160–340: the pastry chill and the assembly under-estimated",
};

const cached = MANIFEST.recipes.filter(recipe => existsSync(pagePath(recipe)));
if (!cached.length) {
  test("real recipe pages", { skip: "no cached pages in browser/.cache/recipe-corpus: run `make recipe-sites`" }, () => {});
} else {
  for (const want of cached) {
    test(`real site: ${want.id} (${want.site})`, KNOWN_GAPS[want.id] ? { todo: KNOWN_GAPS[want.id] } : {}, () => {
      const html = readFileSync(pagePath(want), "utf8");
      // The storage notes the manifest names are on the page.
      const named = { nbsp: " ", rsquo: "’", lsquo: "‘", ndash: "–", mdash: "—", amp: "&", frac12: "½", frac14: "¼", frac34: "¾", deg: "°" };
      const text = loose(html.replace(/<[^>]+>/g, " ").replace(/&#(x[\da-f]+|\d+);/gi, (_, code) => String.fromCodePoint(code[0].toLowerCase() === "x" ? parseInt(code.slice(1), 16) : Number(code)))
        .replace(/&([a-z\d]+);/gi, (entity, name) => named[name.toLowerCase()] ?? entity));
      const absent = want.keeps.filter(keep => !text.includes(loose(keep.text)));
      assert.deepEqual(absent, [], "every keep fragment is on the page");
      const found = problems(want, html);
      assert.deepEqual(found, [], `${want.url}\n  ${found.join("\n  ")}`);
    });
  }
}
