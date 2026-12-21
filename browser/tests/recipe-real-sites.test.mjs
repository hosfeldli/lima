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
import { partLabel, recipeTimeline } from "../overlay/lima/ui/recipe.sys.mjs";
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
  "ba-apple-pie": "step count, timeline long",
  "ba-ccc": "timeline long",
  "bbc-bao": "timeline short",
  "bbc-chelsea-buns": "timeline short",
  "bbc-hot-cross-buns": "timeline short",
  "bbc-macarons": "timeline short",
  "bfs-buche-sheet-cake": "timeline long",
  "bfs-chocolate-orange-cake": "timeline short",
  "bfs-peppermint-bark-tart": "timeline short",
  "bfs-red-velvet-pinwheels": "timeline short",
  "bfs-sticky-toffee-cake": "timeline short",
  "cc-sourdough": "timeline long",
  "del-croissant-strata": "timeline short",
  "epi-kugelhopf": "timeline short",
  "hth-bakery-ccc": "a wait",
  "hth-cutout-cookies": "timeline short",
  "hth-peppermint-cheesecake": "timeline short",
  "kab-blueberry-pie": "timeline long",
  "nig-clementine-cake": "timeline short",
  "nig-ham-coke": "timeline long",
  "nk-apple-pie": "timeline short",
  "nk-beef-stew": "timeline long",
  "nk-pumpkin-cheesecake": "timeline short",
  "nk-rugelach": "timeline long",
  "ouac-angel-food": "timeline long",
  "ouac-dumplings": "timeline long",
  "ouac-paprikash": "timeline long",
  "poy-ccc": "timeline short",
  "poy-pastina": "timeline long",
  "rte-beef-bourguignon": "timeline long",
  "rte-lamb-shanks": "timeline short",
  "rte-pavlova": "timeline long",
  "sk-pecan-bars": "timeline short",
  "sk-pot-roast": "a wait",
  "sk-upside-down": "timeline long",
  "sk-yule-log": "timeline long, a wait",
  "tpl-bagels": "a wait",
  "tpl-cookies": "timeline short",
  "tpl-focaccia": "timeline short",
  "tpl-galette": "timeline short",
  "tpl-no-knead": "timeline short",
  "wb-croissant": "parts, step count, timeline short, a wait",
  "wb-dutch-apple-pie": "not recognized as a recipe",
  "wb-pain-naturel": "not recognized as a recipe",
  "wb-stollen": "parts",
  "wol-sticky-toffee": "timeline long",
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
