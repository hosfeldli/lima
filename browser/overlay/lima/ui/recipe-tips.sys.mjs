/* Tips and hints beside a recipe's steps, in Cook along. Rule-based only:
 * every line here is written out below and picked by what a step and the
 * recipe say; nothing is generated.
 *
 *   bakingTips(recipe, index)   weights over cups, oven notes, rest and
 *                                proof, cooling, butter, eggs, leavening
 *   stepHints(recipe, index, …) what the step uses, what to look for, what
 *                                to start while it waits (another part of the
 *                                recipe), heat the oven ahead, overlaps
 *   weighIngredient(item)        a cup of flour as grams (Grams · cups)
 *
 * Pure, so `browser/tests` runs it in Node. */
import { convertIngredient, formatQuantity, partLabel, recipeParts, stepTimers, typicalTimer } from "./recipe.sys.mjs";

/* ---------- Weights over cups ---------- */

// Grams in one US cup, for what bakers weigh. Checked against common
// published tables (King Arthur's ingredient weight chart and USDA); a
// spooned-and-levelled cup, which is what recipes mean.
const DENSITY = [
  [/\b(bread flour|strong flour)\b/i, 127],
  [/\b(whole[- ]?wheat|wholemeal) flour\b/i, 120],
  [/\b(cake|pastry) flour\b/i, 114],
  [/\b(almond flour|ground almonds|almond meal)\b/i, 96],
  [/\b(rye flour)\b/i, 102],
  [/\bflour\b/i, 125],
  [/\b(powdered|icing|confectioners['’]?) sugar\b/i, 120],
  [/\b(brown|muscovado|demerara) sugar\b/i, 213],
  [/\b(sugar|caster sugar|granulated sugar)\b/i, 200],
  [/\b(cocoa|cacao)( powder)?\b/i, 85],
  [/\b(cornstarch|cornflour)\b/i, 128],
  [/\b(rolled oats|oats|porridge oats)\b/i, 90],
  [/\bbutter\b/i, 227],
  [/\b(chocolate chips|chocolate chunks|chopped chocolate)\b/i, 170],
  [/\b(honey|golden syrup|molasses|treacle)\b/i, 340],
  [/\b(maple syrup)\b/i, 315],
  [/\b(buttermilk|yog(h)?urt|sour cream|crème fraîche|creme fraiche)\b/i, 245],
  [/\b(heavy cream|double cream|whipping cream|cream)\b/i, 238],
  [/\b(milk)\b/i, 240],
  [/\b(water)\b/i, 236],
  [/\b(vegetable oil|olive oil|neutral oil|oil)\b/i, 218],
  [/\b(raisins|sultanas|currants|dried cranberries)\b/i, 150],
  [/\b(shredded coconut|desiccated coconut)\b/i, 85],
  [/\b(walnuts|pecans|almonds|hazelnuts|nuts)\b/i, 120],
  [/\b(peanut butter)\b/i, 270],
  [/\b(ricotta|mascarpone|cream cheese)\b/i, 245],
  [/\b(blueberries|raspberries|berries)\b/i, 150],
];
const CUP_ML = 236.5882365;
const VOLUME_ML = { cup: CUP_ML, tbsp: CUP_ML / 16, tsp: CUP_ML / 48, "fl oz": CUP_ML / 8, ml: 1, l: 1000 };

/** Grams in `ingredient` (a cup of flour → 125), or null when it isn't a
 * volume of something the table knows. */
export function gramsOf(ingredient) {
  if (ingredient?.quantity == null || ingredient.kind !== "volume") return null;
  const ml = VOLUME_ML[ingredient.unit];
  const density = DENSITY.find(([pattern]) => pattern.test(ingredient.name ?? ""))?.[1];
  if (!ml || !density) return null;
  return { grams: ingredient.quantity * ml / CUP_ML * density, max: ingredient.max == null ? null : ingredient.max * ml / CUP_ML * density };
}

/** In grams when it can be weighed (cups of flour, sticks of butter as
 * volume), else in metric; spoons of a little something stay spoons. */
export function weighIngredient(ingredient) {
  // The page's own weight ("1 cup (200 g) sugar") over Lima's table.
  if (ingredient?.grams > 0) return { ...ingredient, quantity: ingredient.grams, max: null, unit: "g", kind: "weight", weighed: true };
  const weight = gramsOf(ingredient);
  // A teaspoon of baking powder is better measured than weighed at home.
  if (weight && (weight.max ?? weight.grams) >= 15) {
    return { ...ingredient, quantity: weight.grams, max: weight.max, unit: "g", kind: "weight", weighed: true };
  }
  return convertIngredient(ingredient, "metric");
}

/* ---------- Baking ---------- */

const BAKES = /\b(bake[sd]?|baking|oven|preheat|loaf|dough|batter|pastry|crust|cake|cookies?|muffins?|bread|tart|pie|scones?|brownies?|rolls?|buns?)\b/i;
const BAKING_INGREDIENT = /\b(flour|yeast|baking (powder|soda)|bicarbonate|caster sugar|icing sugar|powdered sugar)\b/i;

/** Whether a recipe is baking: flour or a leavener, and an oven or a dough. */
export function isBaking(recipe) {
  const ingredients = (recipe?.ingredients ?? []).map(item => item.name ?? item.text ?? "").join(" ");
  const steps = (recipe?.steps ?? []).map(step => step.text ?? "").join(" ");
  return BAKING_INGREDIENT.test(ingredients) && BAKES.test(steps);
}

/** "350°F" ↔ "175°C", and a fan oven's setting. */
function ovenTemperature(text) {
  // "…a thermometer registers 205°F": the bake's inside, not the oven.
  const match = [...String(text).matchAll(/(\d{3})\s*(?:°|º|˚|degrees?)\s*([FC])\b|(\d{3})\s*([FC])\b(?=[\s,.;)])/gi)]
    .find(found => !/\b(registers?|reads?|reaches|internal(ly)?|temperature of|thermometer)\b[^.;]{0,25}$/i.test(String(text).slice(Math.max(0, found.index - 60), found.index))
      && !/\b(griddle|skillet|frying pan|fryer|deep[- ]fry|oil|waffle iron)\b[^.;]{0,30}$/i.test(String(text).slice(Math.max(0, found.index - 50), found.index)));
  if (!match) return null;
  const value = Number(match[1] ?? match[3]);
  const scale = (match[2] ?? match[4]).toUpperCase();
  const celsius = scale === "C" ? value : Math.round(((value - 32) * 5 / 9) / 5) * 5;
  const fahrenheit = scale === "F" ? value : Math.round((value * 9 / 5 + 32) / 5) * 5;
  if (celsius < 90 || celsius > 300) return null;
  return { celsius, fahrenheit, fan: celsius - 20, written: scale };
}

/** Baking tips that apply to step `index`: [{ kind, title, text }], at most
 * two, most useful first. Only for baking recipes (or a step that bakes). */
export function bakingTips(recipe, index) {
  const step = recipe?.steps?.[index];
  const text = String(step?.text ?? "");
  if (!step) return [];
  const ingredients = (recipe.ingredients ?? []).filter(item => item.kind !== "group");
  const tips = [];
  const add = (kind, title, line) => { if (!tips.some(tip => tip.kind === kind)) tips.push({ kind, title, text: line }); };
  // Weighing helps a syrup's cup of sugar as much as a cake's; the rest is for baking.
  const baking = isBaking(recipe) || /\b(oven|bake|dough|pastry)\b/i.test(text);

  // Weights over cups: the cup measures this step uses.
  for (const item of ingredients) {
    const noun = String(item.name ?? "").toLowerCase().split(/[,(]/)[0].trim().split(/\s+/).at(-1);
    // A page that gives the weight already says it.
    if (item.unit !== "cup" || item.grams || !noun || noun.length < 3 || !new RegExp(`\\b${noun.replace(/s$/, "")}`, "i").test(text)) continue;
    // Outside baking, only what a syrup or a sauce is exact about: sugar and flour, not a salad's walnuts.
    if (!baking && !/\b(sugar|flour)\b/i.test(item.name ?? "")) continue;
    const weight = gramsOf(item);
    if (!weight) continue;
    const grams = Math.round(weight.grams / 5) * 5;
    add("weigh", "Weigh it", `${formatQuantity(item.quantity)} cup${item.quantity > 1 ? "s" : ""} of ${item.name} is about ${grams} g. A scooped cup can weigh a fifth more, so weighing keeps ${baking ? "the bake" : "it"} even.`);
    break;
  }
  if (!baking) return tips;
  // An oven heated for a step that is optional ("Optional: crisp under the broiler…") or a griddle's
  // temperature ("preheat an electric griddle to 350°F") isn't the recipe's oven.
  const oven = /^\W*optional\b/i.test(text) ? null : ovenTemperature(text);
  if (oven && /\b(preheat|heat|oven|bake)\b/i.test(text)) {
    const other = oven.written === "F" ? `${oven.celsius}°C` : `${oven.fahrenheit}°F`;
    add("oven", "Oven", `${oven.written === "F" ? `${oven.fahrenheit}°F` : `${oven.celsius}°C`} is ${other}; with a fan, set ${oven.fan}°C. Give the oven a full 20 minutes to heat, and bake on the middle shelf.`);
  } else if (/\b(pre-?heat|heat) (the |your )?oven\b|\bpre-?heat\b(?![^.;]{0,50}\b(griddle|skillet|pan|grill|oil|waffle iron|broiler))/i.test(text) && !/^\W*optional\b/i.test(text)) {
    add("oven", "Oven", "Give the oven a full 20 minutes to heat; most ovens say they're ready before the walls are hot.");
  }
  // Rising is a yeasted dough's ("until doubled", "puffy", "bulk"); a cake rising in the oven or
  // eggs doubling in volume isn't proofing.
  // Sourdough discard beside baking soda flavours cookies; it doesn't raise them.
  const chemical = ingredients.some(item => /\bbaking (powder|soda)|bicarbonate/i.test(item.text ?? ""));
  const yeasted = ingredients.some(item => /\b(yeast|sourdough|starter|levain|leaven)\b/i.test(item.text ?? "") && !(chemical && /\bdiscard\b/i.test(item.text ?? "")));
  if (yeasted && /\b(rise[sn]?|rising|proof(s|ed|ing)?|prove[sd]?|proving|doubled?|puffy|bulk|ferment\w*)\b/i.test(text)) {
    add("proof", "Rising", "Somewhere warm (24–27°C, 75–80°F) speeds it up and a cool kitchen slows it: go by the dough, not the clock. It's ready when a floured finger leaves a dent that fills back slowly.");
  }
  // Cooling a bake: before slicing, or on a rack or in its pan ("Let the cake cool completely").
  if (/\b(cool|cooling)\b/i.test(text) && (/\b(slic|cut|serv|before)\w*/i.test(text) || /\bcool(ing|s)?\b[^.;]{0,40}\b(completely|fully|(wire )?racks?|in the pan|in (the |its )?tin)\b|\b(racks?|pan) to cool\b|\b(cake|loaf|loaves|bread|cheesecake|pie|tart)\b[^.;]{0,30}\bcool\b/i.test(text)) &&
    // …not a crust cooled for its filling ("Cool on a rack while preparing the filling").
    !/\bwhile (you )?(prepar|mak)\w*|\bbefore (filling|adding the filling)\b/i.test(text)) {
    add("cool", "Cooling", "Let it cool fully before slicing: the crumb is still setting, and a warm cut turns gummy.");
  }
  if (/\b(rest|chill|refrigerate|wrap|fridge|autolyse)\b/i.test(text) && /\b(dough|pastry|crust|discs?|disks?|galette|tart shell|autolyse)\b/i.test(text)) {
    add("rest", "Resting", "Resting relaxes the gluten and firms the butter, so the dough rolls out without shrinking back.");
  } else if (/\b(rest|stand)\b/i.test(text) && /\bbatter\b/i.test(text)) {
    add("rest", "Resting", "A rested batter lets the flour soak up the liquid: thicker, more even pancakes and crêpes.");
  }
  if (/\b(skewer|toothpick|cake tester)\b|\bspring(s)? back\b|\buntil golden\b/i.test(text) && /\bbake\b/i.test(text)) {
    add("doneness", "Checking", "Start checking 5 minutes before the shortest time; ovens run hot or cool.");
  }
  if (/\bblind[- ]bak/i.test(text)) {
    add("blind", "Blind baking", "Fill the lined case right to the top edge with baking beans or rice, so the sides don't slump.");
  }
  if (/\b(cream|beat)\b.*\bbutter\b|\bbutter\b.*\b(cream|beat)\b/i.test(text) && ingredients.some(item => /\bsoft(ened)?\b|room temperature/i.test(item.text ?? ""))) {
    add("butter", "Butter", "Softened butter dents when you press it but still holds its shape, about 18–20°C. Too soft and the cake turns dense.");
  } else if (/\b(rub|cut|work)\b.*\bbutter\b/i.test(text) && ingredients.some(item => /\bcold\b/i.test(item.text ?? ""))) {
    add("butter", "Butter", "Keep the butter cold: the little pieces that stay whole become the flaky layers.");
  }
  if (/\b(eggs?)\b/i.test(text) && /\b(beat|whisk|add)\b/i.test(text) && /\b(cake|batter|creamed|butter)\b/i.test(text)) {
    add("eggs", "Eggs", "Room-temperature eggs mix in smoothly; 5 minutes in warm water takes the chill off.");
  }
  // Yeast into a warm liquid ("Sprinkle the yeast over the warm water"): not yeast mixed into the flour.
  const yeastSentence = text.split(/(?<=[.!?;])\s+|,?\s+then\s+/).find(sentence => /\byeast\b/i.test(sentence)) ?? "";
  const warmLiquid = /\b(warm|lukewarm|tepid)\b/i.test(text) || ingredients.some(item => /\b(warm|lukewarm|tepid)\b/i.test(item.text ?? "") && /\b(water|milk)\b/i.test(item.name ?? "") && /\b(water|milk)\b/i.test(text));
  if (yeastSentence && !/\bflour\b/i.test(yeastSentence) && warmLiquid) {
    add("yeast", "Yeast", "Warm means about 38°C (100°F), comfortable on your wrist. Much hotter and the yeast dies.");
  }
  if (/\b(combine|fold|stir|mix)\b/i.test(text) && /\b(wet|dry)\b/i.test(text) && ingredients.some(item => /\bbaking (powder|soda)|bicarbonate/i.test(item.name ?? ""))) {
    add("leavening", "Leavening", "Mix just until no dry flour shows, and bake soon after: the baking powder starts working once it's wet.");
  }
  return tips.slice(0, 2);
}

/* ---------- Hints at each step ---------- */

const UNTIL = /\buntil\s+([^.;]{3,70})/i;
// A step that only stores or serves: nothing more to cook.
const STORE_OR_SERVE = /^\W*(store|storage|serve|to serve|enjoy|leftovers?|refrigerate (leftovers|in an airtight)|keep)\b/i;
// The next step goes on from the wait: "Remove the dough from the fridge", "Once risen…".
const CARRIES_ON = /^\W*(\p{L}+:\s*)?(after|once|when|remove|take|turn (it |the \p{L}+ )?out|unwrap|unmold|uncover|roll (it |the \p{L}+ )?out|punch|deflate|drain|transfer the (chilled|risen|rested|baked|cooled))\b|^[^.;]{0,40}\b(cooled|chilled|risen|rested|baked|proofed)\b/iu;
// "While the cake is baking, make the toffee sauce", "Meanwhile, for the frosting:", "While cioppino simmers, mix…".
const SIDE_TASK = /^\W*((?:meanwhile|in the meantime|while (?:the |your )?[\p{L} ]{2,30}?(?:is |are )?(?:bak|cool|chill|simmer|rest|ris|rais|prov|proof|roast|set)\w*)[,:]?\s+)((?:make|prepare|start|whisk up|mix up|for) (?:the |your )?[\p{L} -]{3,30}?)(?=[:.,;]|\s+by\b|$)/iu;
// What a bake or a dough is called, to see one part use another's.
const PRODUCT = /\b(cakes?|cheesecakes?|cookies?|dough|crusts?|pastry|pies?|tarts?|breads?|loaf|loaves|rolls?|buns?|sponge|base|shells?|layers?|roast|stew|beef|pork|lamb|chicken|meat|custard|meringue|macarons?|croissants?|bagels?|baklava|pavlova|brioche|babka|stollen|ham|poolish|levain|starter|broth)\b/giu;
// A part that carries on with the same thing ("Shape the dough", "Bake", "Assemble the trifle", "Second rise").
const PHASE = /^(to |and )?(assembl|bak|shap|proof|prov|ris|rais|scor|finish|serv|divid|lamin|slow|brown|fry|second|final|bulk|roll|cut|decorat|braise|stretch|fold|portion|cook)\w*/i;
const nounsOf = text => new Set([...String(text ?? "").matchAll(PRODUCT)].map(match => match[1].toLowerCase().replace(/^(loaves)$/, "loaf").replace(/(es|s)$/, "")));
/** Whether `part` needs `mine` done first: it carries on with it, or its first step uses what `mine` makes
 * ("Pour the syrup over the cake"), not counting "while the stew simmers" or serving. */
function needsPart(steps, part, mine) {
  if (!mine) return false;
  const name = partLabel(part.name);
  if (PHASE.test(name) || /\band assembl/i.test(name)) return true;
  const own = nounsOf(name);
  const shared = [...nounsOf(partLabel(mine.name))].some(noun => own.has(noun));
  if (shared) return true;
  const made = new Set([...nounsOf(`${mine.name} ${mine.steps.map(at => steps[at]?.text ?? "").join(" ")}`)].filter(noun => !own.has(noun)));
  const first = String(steps[part.steps[0]]?.text ?? "").split(/(?<=[.!?;])\s+/).filter(sentence => !/^\W*(meanwhile|while|as)\b/i.test(sentence) && !/\b(serve|ladle)\b/i.test(sentence));
  return first.some(sentence => [...nounsOf(sentence)].some(noun => made.has(noun)));
}
/** "Chill the dough." then "Roll out the dough": the next step works on what waited. */
const waitsOn = (next, text) => {
  const waited = nounsOf(String(text ?? "").split(/(?<=[.!?;])\s+/).filter(sentence => stepTimers(sentence).length || /\b(chill|rest|rise|cool|refrigerate|freeze|bake)\b/i.test(sentence)).join(" "));
  return [...nounsOf(String(next ?? "").split(/(?<=[.!?;])\s+/)[0])].some(noun => waited.has(noun));
};

/** Hints for step `index` in Cook along: [{ kind, text }], at most three.
 * `sequence` is the order steps are cooked in (parts can be reordered);
 * `done` the steps already finished. */
export function stepHints(recipe, index, { sequence = null, done = [] } = {}) {
  const steps = recipe?.steps ?? [];
  const step = steps[index];
  if (!step) return [];
  const text = String(step.text ?? "");
  const order = sequence ?? steps.map((_, at) => at);
  const position = order.indexOf(index);
  const hints = [];
  // Hands-off time: what to start while it waits (another part's first step). The wait is the
  // least the step asks for, never an optional one ("rest it overnight if you like"), one done
  // alongside, or a storage note's ("keeps up to 3 days").
  const timers = (Array.isArray(step.timers) ? step.timers : stepTimers(text)).filter(timer => !timer.optional && !timer.alongside);
  const typical = (Array.isArray(step.timers) ? step.timers : stepTimers(text)).length ? null : typicalTimer(text, undefined, { next: steps[index + 1]?.text });
  const simmers = /\bcover\w*\b[^.;]{0,40}\b(simmer|braise|cook)|\b(simmer|braise)\w*[^.;]{0,20}\bcovered\b/i.test(text);
  const wait = timers.filter(timer => timer.passive || (simmers && timer.minutes >= 20)).reduce((sum, timer) => sum + timer.minutes, 0) || (typical?.passive ? typical.minutes : 0);
  const lastWork = order.findLast(at => !STORE_OR_SERVE.test(String(steps[at]?.text ?? "")));
  if (wait >= 10) {
    const parts = recipeParts(recipe);
    const mine = parts.find(part => part.steps.includes(index));
    // Another part only once this one is done with until the wait ends: the waiting step is its last,
    // or the next of its steps carries on from the wait ("Remove the dough from the fridge…").
    // (A step of its own that is done "Meanwhile" doesn't count.)
    const after = mine?.steps.find(at => order.indexOf(at) > position && !/^\W*(meanwhile|in the meantime|while)\b/i.test(String(steps[at]?.text ?? "")));
    // A wait of half an hour or more leaves time for another part whatever this one has left.
    const free = after == null || wait >= 30 || CARRIES_ON.test(String(steps[after]?.text ?? "")) || waitsOn(steps[after]?.text, text);
    // …and never a part this step or one before it already uses ("brush Toffee Glaze all over the cake").
    const used = part => order.slice(0, position + 1).some(at => new RegExp(`\\b${partLabel(part.name).replace(/[^\p{L}\d ]/gu, "").trim().replace(/\s+/g, "\\s+")}\\b`, "iu").test(String(steps[at]?.text ?? "")));
    const later = part => part !== mine && part.name && part.steps.some(at => !done.includes(at) && order.indexOf(at) > position) && !needsPart(steps, part, mine) && !used(part);
    // A part the page itself makes "while the pavlovas are in the oven" goes now, whatever is left of this one.
    const meant = part => /\bwhile (the |it |they |your )?[\p{L} ]{0,30}?\b(is |are )?(in the oven|bak\w*|chill\w*|cool\w*|ris\w*|rest\w*|simmer\w*|roast\w*|proof\w*)/iu.test(String(steps[part.steps[0]]?.text ?? ""));
    const next = parts.find(part => later(part) && (free || meant(part)));
    // A part the page makes later "while the cake bakes" ("While the cake is baking, make the toffee sauce").
    const side = !next && free && order.slice(position + 1).find(at => SIDE_TASK.test(String(steps[at]?.text ?? "")) && !done.includes(at));
    if (next) hints.push({ kind: "meanwhile", text: `While this waits, you could start the ${partLabel(next.name).toLowerCase()} (step ${order.indexOf(next.steps.find(at => !done.includes(at))) + 1}).` });
    else if (side != null && side !== false) hints.push({ kind: "meanwhile", text: `While this waits, you could ${String(steps[side].text).match(SIDE_TASK)[2].toLowerCase()} (step ${order.indexOf(side) + 1}).` });
    // "Lima rings when it's time": for a wait you'd stay near, not a night in the fridge, and only with more to do after it.
    else if (wait >= 20 && wait < 360 && !/\bovernight\b/i.test(text) && lastWork != null && order.indexOf(lastWork) > position) hints.push({ kind: "meanwhile", text: "Hands-off: Lima rings when it's time, so you can tidy up or get the next step ready." });
  }
  // What to look for.
  const until = text.match(UNTIL)?.[1]?.replace(/\s*,.*$/, "").trim();
  if (until && !/^(the|it|they)\s+(is|are)\s+(done|ready)$/i.test(until)) hints.push({ kind: "look", text: `Look for: ${until}.` });
  // Heat the oven ahead of a bake a few steps on, unless a step says when
  // (that step heats it) or a long wait comes first (a rise, a night's chill).
  const HEATS = /\b(preheat|heat the oven|oven to)\b/i;
  if (!HEATS.test(text)) {
    const before = order.slice(0, position + 1).some(at => HEATS.test(steps[at]?.text ?? ""));
    const later = order.slice(position + 1, position + 4).find(at => /\b(bake|oven|roast)\b/i.test(steps[at]?.text ?? ""));
    const temperature = later != null && !HEATS.test(steps[later].text) ? ovenTemperature(steps[later].text) : null;
    const waits = later != null && order.slice(position, order.indexOf(later)).some(at => {
      const own = stepTimers(steps[at]?.text ?? "").filter(timer => timer.passive).reduce((sum, timer) => sum + (timer.upTo ? timer.minutes : timer.max ?? timer.minutes), 0);
      const guess = own ? 0 : typicalTimer(steps[at]?.text ?? "")?.passive ? typicalTimer(steps[at].text).minutes : 0;
      return own + guess >= 30 || /\bovernight\b/i.test(steps[at]?.text ?? "");
    });
    if (!before && temperature && !waits) hints.push({ kind: "ahead", text: `Heat the oven to ${temperature.written === "F" ? `${temperature.fahrenheit}°F` : `${temperature.celsius}°C`} now: step ${order.indexOf(later) + 1} bakes.` });
  }
  // What it uses.
  const uses = (recipe.ingredients ?? []).filter(item => item.kind !== "group" && item.name).filter(item => {
    const noun = String(item.name).toLowerCase().split(/[,(]/)[0].trim().split(/\s+/).filter(word => word.length > 2).at(-1);
    return noun && new RegExp(`\\b${noun.replace(/[^\p{L}]/gu, "").replace(/(es|s)$/, "")}`, "iu").test(text);
  });
  if (uses.length) hints.push({ kind: "uses", text: `Uses ${[...new Set(uses.map(item => String(item.name).split(",")[0].toLowerCase()))].slice(0, 5).join(", ")}.` });
  // A step without a time: what recipes usually take.
  if (typical && !wait) hints.push({ kind: "typical", text: `Usually ${typical.label.replace(/^about /, "about ")}.` });
  return hints.slice(0, 3);
}
