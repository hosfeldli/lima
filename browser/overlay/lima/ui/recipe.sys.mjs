/* Recipes: a clean recipe from a page's schema.org data (found by
 * recipe-detect.sys.mjs), scaled and converted on this Mac, with timers and
 * a timeline worked out from its steps. No Gecko or DOM APIs, so
 * `browser/tests` runs it in Node; Notes renders the ```recipe block
 * (recipe-view.js).
 *
 * Quantities keep what they measure: weight, volume or count. Scaling is
 * linear except for seasoning and leavening (which scale more gently and say
 * so); temperatures and times in the steps are never changed. */
import { linkTarget } from "./markdown-link.sys.mjs";
import { TYPICAL_TIMES } from "./recipe-typical-times.sys.mjs";

const FRACTIONS = { "½": 0.5, "⅓": 1 / 3, "⅔": 2 / 3, "¼": 0.25, "¾": 0.75, "⅕": 0.2, "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875, "⅙": 1 / 6 };

// Units: what they measure and their size in grams or millilitres.
const UNITS = [
  [["g", "gram", "grams", "gr"], "weight", 1],
  [["kg", "kilogram", "kilograms", "kilo", "kilos"], "weight", 1000],
  [["mg", "milligram", "milligrams"], "weight", 0.001],
  [["oz", "ounce", "ounces"], "weight", 28.349523125],
  [["lb", "lbs", "pound", "pounds"], "weight", 453.59237],
  [["ml", "millilitre", "milliliter", "millilitres", "milliliters", "mL"], "volume", 1],
  [["l", "litre", "liter", "litres", "liters", "L"], "volume", 1000],
  [["dl", "decilitre", "deciliter"], "volume", 100],
  [["tsp", "teaspoon", "teaspoons", "t"], "volume", 4.92892159375],
  [["tbsp", "tablespoon", "tablespoons", "tbs", "tbl", "T"], "volume", 14.78676478125],
  [["cup", "cups", "c"], "volume", 236.5882365],
  [["fl oz", "fluid ounce", "fluid ounces", "floz"], "volume", 29.5735295625],
  [["pint", "pints", "pt"], "volume", 473.176473],
  [["quart", "quarts", "qt"], "volume", 946.352946],
  [["gallon", "gallons", "gal"], "volume", 3785.411784],
  [["pinch", "pinches"], "volume", 0.3],
  [["dash", "dashes"], "volume", 0.6],
];
const UNIT = new Map(UNITS.flatMap(([names, kind, size]) => names.map(name => [name, { unit: names[0], kind, size }])));
// Count words that are part of the ingredient ("2 cloves garlic").
const COUNT_WORDS = ["clove", "cloves", "can", "cans", "slice", "slices", "piece", "pieces", "stick", "sticks", "sprig", "sprigs", "bunch", "bunches",
  "head", "heads", "package", "packages", "pkg", "bag", "bags", "jar", "jars", "large", "medium", "small", "whole", "handful", "handfuls"];

/** Seasoning and leavening: scaled more gently, and marked to taste. */
const GENTLE = /\b(salt|pepper|baking (powder|soda)|bicarbonate|yeast|cayenne|chil(i|li|e) (flakes|powder)|paprika|cumin|cinnamon|nutmeg|clove(s)? ground|ground clove|spice|seasoning|extract|vanilla|hot sauce|red pepper flakes)\b/i;

function number(text) {
  const clean = String(text).trim();
  if (FRACTIONS[clean] !== undefined) return FRACTIONS[clean];
  let match = clean.match(/^(\d+)\s*([½⅓⅔¼¾⅕⅛⅜⅝⅞⅙])$/);
  if (match) return Number(match[1]) + FRACTIONS[match[2]];
  match = clean.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (match) return Number(match[1]) + Number(match[2]) / Number(match[3]);
  match = clean.match(/^(\d+)\/(\d+)$/);
  if (match) return Number(match[1]) / Number(match[2]);
  const value = Number(clean.replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

const AMOUNT = String.raw`(?:\d+\s+\d+\/\d+|\d+\/\d+|\d+\s*[½⅓⅔¼¾⅕⅛⅜⅝⅞⅙]|[½⅓⅔¼¾⅕⅛⅜⅝⅞⅙]|\d+(?:[.,]\d+)?)`;

/** "2 1/2 cups (300 g) flour, sifted" → { quantity, unit, kind, name, note }. */
export function parseIngredient(raw) {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const out = { text, quantity: null, max: null, unit: "", kind: "count", name: text, note: "" };
  const match = text.match(new RegExp(`^(${AMOUNT})(?:\\s*(?:-|–|to)\\s*(${AMOUNT}))?\\s*(.*)$`, "i"));
  if (!match) return { ...out, kind: "other" };
  out.quantity = number(match[1]);
  out.max = match[2] ? number(match[2]) : null;
  let rest = match[3];
  // A unit, with or without a space or period ("200g", "1 tbsp.").
  const unit = rest.match(/^(fl\.? oz|fluid ounces?|[a-zA-Z]+)\.?(?=[\s,(]|$)\s*/);
  if (unit) {
    const word = unit[1].replace(/^fl\.? oz$/i, "fl oz");
    const known = UNIT.get(word) ?? UNIT.get(word.toLowerCase());
    if (known && !(word.length === 1 && word !== "T" && word !== "t" && word !== "c" && word !== "g" && word !== "l" && word !== "L")) {
      out.unit = known.unit;
      out.kind = known.kind;
      rest = rest.slice(unit[0].length);
    }
  }
  rest = rest.replace(/^of\s+/i, "");
  // "(300 g)" alternatives and ", sifted" notes.
  const notes = [];
  rest = rest.replace(/\(([^)]*)\)/g, (_, inner) => { notes.push(inner.trim()); return ""; }).replace(/\s+/g, " ").trim();
  const comma = rest.indexOf(",");
  if (comma > 0) { notes.push(rest.slice(comma + 1).trim()); rest = rest.slice(0, comma).trim(); }
  out.name = rest || text;
  out.note = notes.filter(Boolean).join("; ");
  return out;
}

/* ---------- Times ---------- */

const WORD_NUMBER = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, "forty-five": 45, "forty five": 45, sixty: 60, "a couple": 2, "a couple of": 2, "a few": 3, "half a": 0.5, "half an": 0.5, another: 1 };
const DURATION_NUMBER = String.raw`(?:\d+\s+\d\/\d|\d\/\d|\d+(?:[.,]\d+)?\s*[½⅓⅔¼¾]?|[½⅓⅔¼¾]|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty(?:[- ]five)?|sixty|a couple(?: of)?|a few|half an?|another(?=\s+(?:hour|minute|day)s?\b))(?: and a (?:half|quarter))?`;
const DURATION_UNIT = String.raw`(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|hr|days?|h(?=\s|$|[.,;)]))`;
const DURATION = new RegExp(String.raw`(?<![\p{L}\d/])(${DURATION_NUMBER})(?:\s*(?:-|–|—|to|or)\s*(${DURATION_NUMBER}))?[\s-]*(${DURATION_UNIT})(?:\s*(?:and\s*)?(?:(a half|½)|(\d+)\s*(?:minutes?|mins?)\b))?|\bovernight\b`, "giu");
// Time you can walk away from: the oven, the fridge, the dough rising.
const PASSIVE = /\b(rest(s|ing|ed)?|rise|rises|rising|risen|prove|proof(ing)?|chill(s|ed|ing)?|refrigerat\w*|fridge|freez\w*|marinat\w*|soak\w*|steep\w*|cool(s|ed|ing)?|stand|sit|sits|set aside|bake[sd]?|baking|roast(s|ed|ing)?|braise[sd]?|braising|slow[- ]cook\w*|cook on (low|high)|ferment\w*|infuse|cure|in the oven|pressure cook\w*|thaw\w*|defrost\w*|dry|drying|leave|left)\b/i;
// Steps that happen during the step before ("Meanwhile, make the sauce").
const OVERLAP = /^(meanwhile|in the meantime|while (the|it|that|this|they)|whilst|at the same time|during (this|that) time|as the \w+ (bakes?|roasts?|rests?|cooks?|rises?|chills?|simmers?))\b/i;
const LEAD = /^(about|around|roughly|at least)?\s*(\d+)\s*(minutes?|mins?|hours?|hrs?)\s+(before|ahead of)\b/i;
// How long it keeps, not how long it takes: "store for up to 2 days", "keeps
// for 5 days", "the dough can be refrigerated for up to 3 days", "make it a
// day ahead". Never a timer, never part of the recipe's time.
const STORAGE = /\b(stored?(?!-)|storing|storage|keeps|will keep|(?<!to )keep (well|covered|refrigerated|chilled|frozen|in|at(?! \d)|for up|airtight)|kept (in|for|covered|refrigerated|frozen|airtight)|lasts (for|up)|leftovers?|make[- ]ahead|do ahead|ahead of time|(day|days|hours?) ahead|in advance|airtight|can be (frozen|refrigerated|chilled|made|kept|stored|held)|freezes well|will hold|holds? (well|up)|best (eaten|served|enjoyed) within|if frozen|from frozen|if (refrigerated|chilled|made ahead|stored)|longer than overnight)\b/i;
const CLOCK_RANGE = /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s?m\.?\s*(?:-|–|—|to|until)\s*(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s?m\b\.?/i;
// A step that is a storage or make-ahead note as a whole ("Store leftovers…",
// "Do ahead: …", "Storage information: …"): none of its times are waits.
const STORAGE_STEP = /^\W*(storage\b|storing\b|to store\b|store(?!-)\b|leftovers?\b|do ahead\b|make[- ]ahead\b|to make ahead\b|(freezing|to freeze|reheating|to reheat|to serve later)\s*:)/i;
// "…or up to 3 days", "…but no more than 72 hours", "(or longer, up to a couple
// of hours)": the most a wait may take, joined to the time before it.
const CEILING = /^[\s,;(]*(?:(?:and|or|but)\s+)?(?:(?:longer|more)\s*,?\s*)?(?:(?:for|preferably|ideally)\s+)?(?:up to|no (?:more|longer) than|not (?:more|longer) than|at most|maximum(?: of)?|max\.?)\s*(?:about|around|roughly|approximately)?\s*$/i;
const ALTERNATIVE = /^[\s,;]*or\s+(on|in|at|with|using|over|under)\b[^.;]{0,40}?\bfor\s*(about|around)?\s*$/i;
const OPTIONAL = /\b(you can|you could|you may|if you (like|prefer|want|wish)|if time permits|if you have (the )?time|optional(ly)?|if desired|(will|to) improve|improves|(even|is|are) better|best done|recommended)\b/i;
// "at least 2 hours, preferably overnight": the wait may run longer, but its least counts.
const PREFERRED = /^[\s,;(]*(?:(?:and|or|but)\s+)?(?:preferably|ideally|better still|or even)\s*$/i;

function durationNumber(text) {
  const clean = String(text ?? "").trim().toLowerCase();
  if (clean in WORD_NUMBER) return WORD_NUMBER[clean];
  // "one and a quarter (hours)", "two and a half".
  const and = clean.match(/^(.+?) and a (half|quarter)$/);
  if (and) return durationNumber(and[1]) + (and[2] === "half" ? 0.5 : 0.25);
  return number(clean.replace(/\s+(?=[½⅓⅔¼¾])/, ""));
}

const unitMinutes = unit => {
  const name = unit.toLowerCase();
  return name.startsWith("s") ? 1 / 60 : name.startsWith("d") ? 1440 : name.startsWith("h") ? 60 : 1;
};

/** Every duration a step mentions, as timers: "simmer for 20 minutes",
 * "1 to 2 hours", "5 to 6 minutes per side", "overnight". `minutes` is the
 * least time (check then), `max` the most, `passive` when you can walk
 * away. */
export function stepTimers(text) {
  const source = String(text ?? "").slice(0, 2000);
  if (STORAGE_STEP.test(source)) return [];
  // "About 30 minutes before baking…" says when to start, not how long.
  const lead = source.match(LEAD);
  const timers = [];
  let previousEnd = 0, joined = false;
  for (const match of source.matchAll(DURATION)) {
    if (lead && match.index === source.indexOf(lead[2])) continue;
    const between = source.slice(previousEnd, match.index);
    previousEnd = match.index + match[0].length;
    // Only the time just before can be joined to this one.
    const last = joined ? timers.at(-1) : null;
    joined = false;
    const before = source.slice(Math.max(0, match.index - 24), match.index);
    // "during the 12-hour rise": a wait already counted, named again.
    if (/\d\s*-\s*\p{L}/u.test(match[0]) && /\b(the|this|that|its|their|your)\s+$/i.test(before)) continue;
    // "it's rare to need the full 4 hours": the step's times, looked back on.
    if (timers.length && /\bthe (full|whole|entire)\s+$/i.test(before)) continue;
    let low, high;
    if (/^overnight$/i.test(match[0])) { low = 480; high = 720; }
    else {
      const unit = unitMinutes(match[3]);
      const extra = match[4] ? 0.5 * unit : match[5] ? Number(match[5]) : 0;
      low = durationNumber(match[1]) * unit + (match[2] ? 0 : extra);
      high = match[2] ? durationNumber(match[2]) * unit + extra : null;
      if (!Number.isFinite(low) || low <= 0) continue;
    }
    // "at least 8 hours and up to 24", "2 hours, or overnight", "at least 2
    // hours, or for up to about 7 days": one range.
    // "Cook on low for 8-10 hrs, or on high for 4 hrs": one wait, two ways.
    if (last && ALTERNATIVE.test(between)) {
      const most = Math.max(last.max ?? last.minutes, high ?? low);
      Object.assign(last, { minutes: Math.min(last.minutes, low), max: most, label: `${last.label}${between}${match[0]}`.replace(/\s+/g, " ") });
      joined = true;
      continue;
    }
    // "(so 2 1/2 hours in total)": the step's times added up, not another wait.
    // "Add the remaining hour, 30 minutes at a time": a step of a wait already counted.
    if (timers.length && /^\s*(at a time|each time|increments?)\b/i.test(source.slice(previousEnd, previousEnd + 16))) continue;
    if (timers.length && (/^\s*(in total|total|altogether|in all)\b/i.test(source.slice(previousEnd, previousEnd + 16)) || /\b(a total of|in total)\s*$/i.test(before))) continue;
    const ceiling = last && (CEILING.test(between) || PREFERRED.test(between));
    if (last && (ceiling || /^[\s,]*(and |or )?(or|to)\s*$/i.test(between))) {
      last.max = Math.max(last.max ?? last.minutes, high ?? low);
      // "or up to 2 days": the most it may take, not what it takes.
      if (ceiling) last.upTo = true;
      last.label = `${last.label}${between}${match[0]}`.replace(/\s+/g, " ");
      joined = true;
      continue;
    }
    // "overnight, 12 to 14 hours", "about 14 hours; overnight works well",
    // "overnight (minimum 12 hours…": the same wait, said twice.
    const restated = /^[\s,;(–-]*(about|around|roughly|or|or at least|at least|minimum(?: of)?|min\.?)?\s*$/i.test(between) || /^[^.;()]{0,30}\(\s*(about|around|roughly|minimum(?: of)?|at least|min\.?)?\s*$/i.test(between);
    if (last && restated && (/overnight$/i.test(last.label) || /^overnight$/i.test(match[0]))) {
      // "3 hours or overnight, around 10 hours": the overnight end of a range, said in hours.
      if (/overnight$/i.test(last.label) && !/^overnight$/i.test(last.label)) Object.assign(last, { max: Math.round((high ?? low) * 100) / 100, label: `${last.label}${between}${match[0]}`.replace(/\s+/g, " ") });
      else if (/overnight$/i.test(last.label)) Object.assign(last, { minutes: Math.round(low * 100) / 100, max: high && high > low ? Math.round(high * 100) / 100 : null, label: `${last.label}${between}${match[0]}`.replace(/\s+/g, " ") },
        /least|min/i.test(between) ? { upTo: true } : {});
      joined = true;
      continue;
    }
    // "for up to 3 days" with nothing before it: how long it may be kept, not a wait.
    if (low >= 1440 && /\bup to\s*(about|around)?\s*$/i.test(before)) continue;
    // "…or up to 7 days. If you chill it for 7 days…", "leave overnight… leave it
    // overnight": a wait the step already gave, named again.
    if (timers.some(timer => (timer.upTo && timer.max === low && !high) || (/^overnight$/i.test(match[0]) && /overnight/i.test(timer.label)))) continue;
    // The clause this time sits in, from the last stop, comma or "then" before it.
    const head = source.slice(0, match.index);
    const from = Math.max(head.lastIndexOf("."), head.lastIndexOf(";"), head.lastIndexOf(","), head.search(/\sthen\s(?!.*\sthen\s)/i)) + 1;
    const tail = source.slice(previousEnd).search(/[.;,!?](\s|$)|\sthen\s/);
    if (STORAGE.test(source.slice(from, tail < 0 ? source.length : previousEnd + tail))) continue;
    const after = source.slice(previousEnd, previousEnd + 24);
    const sentenceEnd = source.slice(previousEnd).search(/[.;,!?](\s|$)|\sthen\s/);
    const clause = source.slice(Math.max(0, source.lastIndexOf(".", match.index - 1) + 1), sentenceEnd < 0 ? source.length : previousEnd + sentenceEnd);
    timers.push({
      minutes: Math.round(low * 100) / 100,
      max: high && high > low ? Math.round(high * 100) / 100 : null,
      label: match[0].replace(/\s+/g, " ").trim(),
      perSide: /^\s*(per|on each|each|a) side/i.test(after),
      passive: /^overnight$/i.test(match[0]) || PASSIVE.test(clause),
      // "You can cover and refrigerate overnight", "will improve with an overnight rest":
      // a wait the cook may skip, so the recipe's time leaves it out.
      ...(OPTIONAL.test(source.slice(Math.max(0, ...[".", "!", "?"].map(stop => source.lastIndexOf(stop, match.index - 1) + 1)), match.index).replace(/\([^)]*\)/g, "")) ||
        /^\s*\((optional|recommended)\)/i.test(after) ? { optional: true } : {}),
      // "at least 4 hours": the least is what it takes.
      ...(/\b(at least|a minimum of|minimum( of)?)\s*$/i.test(before) ? { upTo: true } : {}),
      // "after about 40 minutes, cover it", "15 minutes into the baking": a moment within a longer wait.
      ...(/\b(after|for the (last|final|first))\s*(about|around|roughly)?\s*$/i.test(before) || /^\s*into\b/i.test(after) ? { within: true } : {}),
      at: match.index,
    });
    joined = true;
    if (timers.length >= 6) break;
  }
  // "Proof (9:00 a.m., 2 hours): …proof for 2 hours": a step's heading and its text name one wait.
  const heading = source.slice(0, 100).search(/: | [-–—] /);
  const headed = heading > 0 ? timers.filter(timer => timer.at < heading) : [];
  const said = timers.filter(timer => !(timer.at > heading && headed.some(head => head.minutes === timer.minutes && head.max === timer.max)));
  timers.length = 0;
  for (const { at, ...timer } of said) timers.push(timer);
  // A schedule's clock times ("1:10 p.m. to 5:10 p.m.", "5:40 p.m. to 9:30 a.m.
  // the next day"): the step takes from one to the other.
  const clock = source.match(CLOCK_RANGE);
  if (clock) {
    const at = (hour, minute, half) => (Number(hour) % 12 + (/p/i.test(half) ? 12 : 0)) * 60 + Number(minute ?? 0);
    let span = at(clock[4], clock[5], clock[6]) - at(clock[1], clock[2], clock[3]);
    if (span <= 0) span += 1440;
    timers.unshift({ minutes: span, max: null, label: clock[0], perSide: false, passive: true, clock: true });
  }
  return timers;
}

/* ---------- Typical times ---------- */

/** What a step waits for when it gives no time ("until golden", "until
 * doubled"), checked in this order: the first that matches is the step's
 * cue. The typical time for each comes from a test set of recipe steps that
 * do give a time (browser/tests/fixtures/recipes/step-times.json), worked
 * out by browser/scripts/recipe_typical_times.mjs into
 * recipe-typical-times.sys.mjs. */
export const TIME_CUES = Object.freeze([
  ["doubled", /\b(double[sd]?|doubled in (size|bulk)|until (puffy|risen)|rise|rises|proof|prove)\b/i, true],
  ["overnight-chill", /\b(chill|refrigerate|fridge)\b.*\b(firm|set|cold)\b/i, true],
  ["cool", /\b(cool|cools|cooled|cooling)\b/i, true],
  ["rest", /\b(rest|resting|stand|let (it |them )?sit)\b/i, true],
  ["marinate", /\b(marinate|marinade)\b/i, true],
  ["boil", /\b(bring|come) (it |them |the \w+ )?to (a |the )?boil\b|\buntil boiling\b/i, false],
  ["pasta", /\b(al dente|pasta|spaghetti|noodles)\b/i, false],
  ["caramelized", /\b(carameli[sz]ed?|jammy|deep(ly)? brown)\b/i, false],
  ["translucent", /\b(translucent|soft(ened)? (and|but) not browned|until soft\b|softened|soften)\b/i, false],
  ["fragrant", /\b(fragrant|aromatic|until you can smell)\b/i, false],
  ["wilted", /\b(wilt(ed|s)?)\b/i, false],
  ["melted", /\b(melt(ed|s)?)\b/i, false],
  ["thickened", /\b(thicken(ed|s)?|coats? the back of a spoon|thick)\b/i, false],
  ["reduced", /\b(reduce[sd]?|reduced by|syrupy)\b/i, false],
  ["simmer", /\b(simmer(ing)?)\b/i, false],
  ["cooked-through", /\b(cooked through|no longer pink|juices run clear|internal temperature)\b/i, false],
  ["seared", /\b(sear(ed)?|brown(ed)? on all sides|crust forms)\b/i, false],
  ["crisp", /\b(crisp(y)?|crunchy)\b/i, false],
  ["set", /\b(set|just set|wobble|jiggle)\b/i, false],
  ["skewer", /\b(skewer|toothpick|cake tester) comes out clean\b|\bsprings back\b/i, true],
  ["golden-bake", /\b(bake|baking|oven)\b.*\b(golden|brown(ed)?)\b|\b(golden|brown(ed)?)\b.*\b(bake|baking|oven)\b/i, true],
  ["golden", /\b(golden|browned|lightly brown(ed)?)\b/i, false],
  ["tender", /\b(tender|fork[- ]tender|soft when pierced)\b/i, false],
  ["knead", /\b(knead(ed|ing)?)\b/i, false],
  ["peaks", /\b(stiff|soft|firm) peaks\b|\bwhip(ped)?\b/i, false],
  ["creamed", /\b(light and fluffy|pale and fluffy|creamy|cream(ed)? (the )?butter)\b/i, false],
  ["smooth", /\b(smooth|combined|well mixed)\b/i, false],
]);

/** The cue a step waits for, or null. */
export function timeCue(text) {
  const source = String(text ?? "");
  return TIME_CUES.find(([, pattern]) => pattern.test(source))?.[0] ?? null;
}

let typicalTable = TYPICAL_TIMES;
/** Sets the table of typical times (recipe-typical-times.sys.mjs). */
export function useTypicalTimes(table) { typicalTable = table && typeof table === "object" ? table : {}; }

/** A typical time for a step that gives none ("Cook the onion until soft"),
 * from the test set: the middle half of the times recipes give for the same
 * cue. Null when the step gives a time itself or has no cue the set knows. */
export function typicalTimer(text, table = typicalTable) {
  if (stepTimers(text).length) return null;
  const cue = timeCue(text);
  const entry = cue && table[cue];
  if (!entry || !(entry.minutes > 0) || entry.count < 3) return null;
  const low = Math.max(1, Math.round(entry.low ?? entry.minutes)), high = Math.max(low, Math.round(entry.high ?? entry.minutes));
  return { minutes: low, max: high > low ? high : null, label: high > low ? `about ${durationText(low)}–${durationText(high)}`.replace(/ min–/, "–") : `about ${durationText(low)}`,
    typical: true, cue, passive: TIME_CUES.find(([id]) => id === cue)?.[2] ?? false, perSide: false };
}

/** ISO 8601 durations ("PT1H30M", "P0DT8H0M") or text ("1 hr 15 mins"), in minutes. */
export function minutes(value) {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  const text = String(Array.isArray(value) ? value[0] ?? "" : value ?? "").trim();
  const iso = text.match(/^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i);
  if (iso && text.length > 2 && text.toUpperCase() !== "PT") return Math.round((Number(iso[1] ?? 0) * 1440) + Number(iso[2] ?? 0) * 60 + Number(iso[3] ?? 0) + Number(iso[4] ?? 0) / 60) || null;
  const timers = stepTimers(text);
  if (!timers.length) return null;
  // "1 hr 15 mins" reads as two durations; together they're one.
  return Math.round(timers.reduce((sum, timer) => sum + (timer.max ?? timer.minutes), 0)) || null;
}

/** The time a step mentions ("simmer for 20 minutes", "1 hour"), in minutes. */
export function stepMinutes(text) {
  const [timer] = stepTimers(text);
  return timer ? Math.round(timer.upTo ? timer.minutes : timer.max ?? timer.minutes) || 1 : null;
}

/** "1 h 15 min", "45 min", "30 sec". */
export function durationText(value) {
  if (!value || value < 0) return "";
  if (value < 1) return `${Math.round(value * 60)} sec`;
  const rounded = Math.round(value);
  if (rounded >= 1440 && rounded % 1440 === 0) return `${rounded / 1440} day${rounded > 1440 ? "s" : ""}`;
  return rounded >= 60 ? `${Math.floor(rounded / 60)} h${rounded % 60 ? ` ${rounded % 60} min` : ""}` : `${rounded} min`;
}

/** The whole recipe in time: when each step starts and ends, which run
 * hands-off, and which overlap ("Meanwhile…", "30 minutes before baking…").
 * Steps without a time get a short estimate; when the recipe gives a total,
 * estimates share what's left of it. */
export function recipeTimeline(recipe) {
  const steps = Array.isArray(recipe?.steps) ? recipe.steps : [];
  const words = text => String(text ?? "").split(/\s+/).length;
  const clocked = scheduleTimes(steps);
  const base = steps.map((step, index) => {
    const text = String(step.text ?? "");
    const timers = Array.isArray(step.timers) ? step.timers : stepTimers(text);
    const lead = text.match(LEAD);
    // A baking schedule ("Proof (Day Three, 9:00 a.m.)"): a step lasts until the next one starts.
    const until = clocked[index + 1] != null && clocked[index] != null ? clocked[index + 1] - clocked[index] : 0;
    if (until > 0) return { index, timers, overlap: false, lead: 0, timed: true, duration: until, estimated: false, passive: until > 60, typical: 0, guess: until };
    // A range counts as its middle; "at least 4 hours or up to 2 days" as its least.
    const length = timer => timer.upTo ? timer.minutes : (timer.minutes + (timer.max ?? timer.minutes)) / 2;
    // "Bake for an hour; after about 40 minutes, cover it": the 40 minutes are part of the hour.
    const longest = Math.max(0, ...timers.filter(timer => !timer.within && !timer.optional).map(length));
    // A schedule's clock times hold everything the step times within them.
    const counted = timers.some(timer => timer.clock) ? timers.filter(timer => timer.clock) : timers.filter(timer => !timer.optional && (!timer.within || !longest));
    // "(Preheat at 8:30 a.m., bake at 9:30 a.m.)": the hour between comes first.
    const clocks = timers.some(timer => timer.clock) ? [] : [...text.slice(0, 90).matchAll(new RegExp(START_CLOCK.source, "gi"))].map(clockMinutes);
    const waitFirst = clocks.length >= 2 ? (clocks.at(-1) - clocks[0] + 1440) % 1440 : 0;
    const span = waitFirst + counted.reduce((sum, timer) => sum + length(timer) * (timer.perSide ? 2 : 1), 0);
    const passiveSpan = waitFirst + counted.filter(timer => timer.passive).reduce((sum, timer) => sum + length(timer), 0);
    // A step without a time: what recipes typically take for its cue, else a guess from its length.
    const typical = !span && !lead ? typicalTimer(text) : null;
    return {
      index, timers, overlap: index > 0 && OVERLAP.test(text.trim()),
      lead: lead ? Number(lead[2]) * unitMinutes(lead[3]) : 0,
      timed: span > 0, duration: span, estimated: !span && !lead,
      passive: span > 0 ? passiveSpan >= span / 2 : !!typical?.passive,
      typical: typical ? (typical.minutes + (typical.max ?? typical.minutes)) / 2 : 0,
      guess: typical ? Math.round((typical.minutes + (typical.max ?? typical.minutes)) / 2) : Math.max(2, Math.min(10, Math.round(words(text) / 10))),
    };
  });
  const schedule = estimate => {
    let cursor = 0, previous = null;
    const out = base.map(entry => {
      const duration = entry.lead || (entry.timed ? entry.duration : estimate(entry));
      let start = cursor;
      if (entry.lead) start = Math.max(0, cursor - entry.lead);
      else if (entry.overlap && previous) start = previous.start + (previous.passive ? Math.min(2, previous.duration) : 0);
      const item = { ...entry, start, duration, end: start + duration, passive: entry.passive || !!entry.lead };
      if (!entry.lead) cursor = Math.max(cursor, item.end);
      if (!entry.lead) previous = item;
      return item;
    });
    return { entries: out, total: cursor };
  };
  let plan = schedule(entry => entry.guess);
  const given = Number(recipe?.totalMinutes) || 0;
  const unknown = base.filter(entry => entry.estimated);
  if (given && unknown.length) {
    // Typical times stay; the rest share what's left of the total.
    const guessed = unknown.filter(entry => !entry.typical);
    const fixed = schedule(entry => entry.typical || 0).total;
    const share = guessed.length ? (given - fixed) / guessed.length : 0;
    if (share >= 1) plan = schedule(entry => entry.typical ? entry.guess : Math.min(30, Math.round(share)));
  }
  const active = plan.entries.reduce((sum, entry) => sum + (entry.passive ? Math.min(2, entry.duration) : entry.duration), 0);
  return { entries: plan.entries, total: Math.round(plan.total), active: Math.round(active), handsOff: Math.max(0, Math.round(plan.total - active)) };
}

// A step's start in a schedule: "(8:00 a.m.)", "(Day Two, 1:00 p.m.)".
const START_CLOCK = /\b(\d{1,2}):(\d{2})\s*([ap])\.?\s?m\b/i;
const clockMinutes = clock => (Number(clock[1]) % 12 + (/p/i.test(clock[3]) ? 12 : 0)) * 60 + Number(clock[2]);
const DAY_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, "1": 1, "2": 2, "3": 3, "4": 4, "5": 5 };

/** When each step starts, in minutes from the first, for recipes written as a
 * schedule (at least three steps opening with a clock time); else []. A time
 * earlier than the one before is the next day, unless a "Day 2" says. */
function scheduleTimes(steps) {
  const out = [];
  let previous = null, count = 0;
  steps.forEach((step, index) => {
    const head = String(step.text ?? "").slice(0, 90);
    const clock = head.match(START_CLOCK);
    if (!clock) return;
    const time = clockMinutes(clock);
    const day = DAY_WORDS[head.match(/\bday (one|two|three|four|five|[1-5])\b/i)?.[1]?.toLowerCase()];
    let at = day ? (day - 1) * 1440 + time : time;
    if (!day && previous != null) { at = Math.floor(previous / 1440) * 1440 + time; if (at < previous) at += 1440; }
    if (previous != null && at < previous) return;
    out[index] = at;
    previous = at;
    count += 1;
  });
  if (count < 3) return [];
  const first = out.find(value => value != null);
  return out.map(value => value == null ? value : value - first);
}

/** How a step reads in Cook along: "short" in large type, "long" smaller
 * and left-aligned, "very-long" smaller still (the card scrolls past that). */
export function stepSize(text) {
  const length = String(text ?? "").length;
  return length > 420 ? "very-long" : length > 200 ? "long" : "short";
}

const today = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

/** Whether `host` may announce a recipe (the address field's chip) today,
 * given the record of the days each site last did (`{ host: "YYYY-MM-DD" }`).
 * Returns the record to keep: this site marked, and earlier days dropped. */
export function announceOnce(record, host, day = today()) {
  const kept = Object.fromEntries(Object.entries(record ?? {}).filter(([, when]) => when === day));
  if (!host || kept[host]) return { allowed: false, record: kept };
  return { allowed: true, record: { ...kept, [host]: day } };
}

/** The timeline as one line of steps in order: each step a segment sized to
 * its time (`share` of the line, 0…1). Long hands-off stretches count for
 * less, so a two-hour rise doesn't squeeze every hands-on step to a sliver;
 * the label still says the real time. */
export function timelineSegments(timeline) {
  const entries = [...(timeline?.entries ?? [])].sort((a, b) => a.index - b.index);
  const weight = minutes => {
    const m = Math.max(1, Number(minutes) || 0);
    return m > 60 ? 60 + Math.min(60, (m - 60) * 0.25) : m;
  };
  const total = entries.reduce((sum, entry) => sum + weight(entry.duration), 0) || 1;
  return entries.map(entry => ({
    index: entry.index, duration: entry.duration, passive: !!entry.passive, estimated: !!entry.estimated,
    kind: entry.passive ? "passive" : entry.estimated ? "estimated" : "active",
    share: weight(entry.duration) / total,
  }));
}

/* ---------- Text ---------- */

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
  deg: "°", frac12: "½", frac14: "¼", frac34: "¾", frac13: "⅓", frac23: "⅔", times: "×", eacute: "é", egrave: "è", ntilde: "ñ", uuml: "ü", ouml: "ö", auml: "ä",
  ccedil: "ç", reg: "®", copy: "©", trade: "™", middot: "·", bull: "•", prime: "′", Prime: "″", agrave: "à", ecirc: "ê", iuml: "ï", ocirc: "ô" };

/** "Jess O&#8217;Neill" → "Jess O’Neill". */
export function decodeEntities(text) {
  return String(text ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]{1,8});/gi, (whole, code) => {
    if (code[0] === "#") {
      const value = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(value) && value > 0 && value < 0x110000 ? String.fromCodePoint(value) : whole;
    }
    return ENTITIES[code] ?? ENTITIES[code.toLowerCase()] ?? whole;
  });
}

const first = value => Array.isArray(value) ? value[0] : value;
/** Plain text from a schema.org value: tags out, entities decoded. Block
 * tags become line breaks when `lines` is set. */
const textOf = (value, lines = false) => {
  if (value == null) return "";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") {
    let text = value;
    text = lines ? text.replace(/<\s*(br|\/p|\/li|\/div|\/h\d|li|p)\b[^>]*>/gi, "\n") : text.replace(/<\s*br\b[^>]*>/gi, " ");
    text = decodeEntities(text.replace(/<[^>]+>/g, " "));
    return lines ? text.split("\n").map(line => line.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n")
      : text.replace(/\s+/g, " ").replace(/ ([,.;:!?)])/g, "$1").trim();
  }
  if (Array.isArray(value)) return value.map(item => textOf(item, lines)).filter(Boolean).join(lines ? "\n" : ", ");
  return textOf(value.name ?? value.text ?? value["@value"] ?? "", lines);
};
const list = value => [].concat(value ?? []).flatMap(item => typeof item === "string" ? item.split(/\s*,\s*/) : [textOf(item)]).map(item => textOf(item)).filter(Boolean);
const unique = values => [...new Map(values.filter(Boolean).map(value => [value.toLowerCase(), value])).values()];
const capital = text => text ? text[0].toUpperCase() + text.slice(1) : text;

/* ---------- Sections ---------- */

// Names that say nothing about a part ("Instructions", "Method").
const GENERIC_SECTION = /^(the )?(ingredients?( list)?|instructions?|directions?|method|methods|steps|preparation|recipe|recipe (instructions|directions|steps)|how to make( it| them| this)?|procedure|what you('|’)?ll need|you('|’)?ll need)$/i;
const COOKING_START = /^(preheat|heat|bake|roast|stir|mix|whisk|beat|fold|combine|add|pour|cook|simmer|boil|bring|fry|sauté|saute|sear|brown|chop|slice|dice|mince|knead|rest|chill|refrigerate|marinate|season|serve|drain|toss|blend|grill|melt|spread|sprinkle|transfer|remove|place|cover|let|cool|soak|scoop|line|grease|divide|shape|roll|garnish|top|layer|reduce|taste|enjoy|repeat|set|put|cut|peel|wash|rinse|pat|scatter|drizzle|dust|split|fill|pipe|freeze|store)\b/i;

/** A section's name as a cook would say it: "For the crust:" → "For the
 * crust", "1. Fruit" → "Fruit", "CRUMBLE TOPPING" → "Crumble topping",
 * "Cake ingredients" → "Cake". Generic names ("Instructions") and the
 * recipe's own title are no section at all (""). */
export function sectionName(raw, title = "") {
  let text = textOf(raw).replace(/\s+/g, " ").trim();
  text = text.replace(/^[\s*_=~#•·–—-]+|[\s*_=~#•·–—-]+$/g, "").replace(/\s*:\s*$/, "").trim();
  text = text.replace(/^(part|section|stage|phase)\s*\d{1,2}\s*[:.)–—-]?\s*/i, "").replace(/^\d{1,2}\s*[.):]\s*/, "").trim();
  text = text.replace(/^ingredients?\s+(for|of)\s+(the\s+)?/i, "").replace(/\s+ingredients?$/i, "").replace(/\s*:\s*$/, "").trim();
  const letters = text.replace(/[^\p{L}]/gu, "");
  if (letters.length >= 3 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) text = text.toLowerCase();
  if (!text || text.length > 80 || GENERIC_SECTION.test(text)) return "";
  if (title && text.toLowerCase() === String(title).trim().toLowerCase()) return "";
  return capital(text);
}

/** Whether a line in a list of steps or ingredients is a heading for the
 * lines after it ("For the crust:", "FILLING", "— Fruit —", "To bake").
 * Bare words ("Filling") count only among steps: among ingredients they're
 * ingredients ("Salt"). */
export function looksLikeSectionLine(raw, { ingredient = false } = {}) {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (text.length < 3 || text.length > 60) return false;
  if (/^(\*\*|__|[—–=~-]{1,3})\s*[^*_—–=~-].{0,50}\s*(\*\*|__|[—–=~-]{1,3})$/u.test(text)) return true;
  if (/^[^.!?]{2,50}:$/.test(text)) return !ingredient || !/^\d/.test(text);
  if (/^for (the )?[\p{L} ,&'’-]{2,40}$/iu.test(text)) return true;
  const letters = text.replace(/[^\p{L}]/gu, "");
  if (letters.length >= 4 && letters === letters.toUpperCase() && letters !== letters.toLowerCase() && !/\d/.test(text) && text.length <= 40) return true;
  if (/^to (make|bake|serve|finish|assemble|decorate|cook|top|garnish|prepare)\b/i.test(text) && !/[.!?]$/.test(text) && text.split(" ").length <= 5) return true;
  if (ingredient) return false;
  return !/[.!?,;\d]/.test(text) && text.split(" ").length <= 4 && !COOKING_START.test(text) && /^\p{Lu}/u.test(text);
}

/** "For the crust" → "Crust", "To bake" → "Bake", "Make the dough" → "Dough". */
export function partLabel(name) {
  const text = String(name ?? "").replace(/^(for|to make|make|prepare|making|preparing) (the |your )?/i, "").replace(/^to /i, "").trim();
  return capital(text || String(name ?? ""));
}

const partKey = name => partLabel(name).toLowerCase().replace(/[^\p{L}\d ]/gu, "").replace(/\s+/g, " ").trim();

/** A recipe's parts, when its steps are in sections: each with its steps
 * (indexes) and the ingredients it uses (indexes), in the recipe's order.
 * Ingredients come from the group of the same name ("For the crust" and
 * "Crust"), else from the ingredients its steps mention. Steps before the
 * first section are a part of their own ("" , "Getting started"). Fewer than
 * two named sections: no parts ([]). */
export function recipeParts(recipe) {
  const steps = Array.isArray(recipe?.steps) ? recipe.steps : [];
  const ingredients = Array.isArray(recipe?.ingredients) ? recipe.ingredients : [];
  const parts = [];
  steps.forEach((step, index) => {
    const name = step?.section ?? "";
    let part = parts.find(entry => entry.name === name);
    if (!part) parts.push(part = { name, label: name ? partLabel(name) : "Getting started", steps: [], ingredients: [] });
    part.steps.push(index);
  });
  if (parts.filter(part => part.name).length < 2) return [];
  const groupOf = item => item?.kind === "group" ? null : item?.group ?? "";
  const claimed = new Set();
  for (const part of parts) {
    if (!part.name) continue;
    const key = partKey(part.name);
    ingredients.forEach((item, index) => {
      const group = groupOf(item);
      if (!group) return;
      const other = partKey(group);
      if (other && (other === key || other.includes(key) || key.includes(other))) { part.ingredients.push(index); claimed.add(index); }
    });
  }
  // Parts without a group of their own: the ingredients their steps mention.
  for (const part of parts) {
    if (part.ingredients.length) continue;
    const words = part.steps.map(index => String(steps[index].text ?? "")).join(" ").toLowerCase();
    ingredients.forEach((item, index) => {
      if (groupOf(item) === null) return;
      const noun = String(item.name ?? item.text ?? "").toLowerCase().replace(/\(.*?\)/g, "").split(",")[0].trim().split(/\s+/).filter(word => word.length > 2).at(-1);
      if (noun && new RegExp(`\\b${noun.replace(/[^\p{L}\d]/gu, "").replace(/(es|s)$/, "")}`, "u").test(words)) part.ingredients.push(index);
    });
  }
  return parts;
}

/* ---------- From schema.org ---------- */

function stepsFrom(instructions, title = "") {
  const steps = [], tips = [];
  const addText = (value, section) => {
    for (let line of textOf(value, true).split(/\n+|(?<=[.!?])\s+(?=(?:step\s*)?\d{1,2}[.)]\s)/i)) {
      line = line.replace(/^(step\s*)?\d{1,2}\s*[.):]\s*|^step\s*\d{1,2}\s*[:.–-]?\s*/i, "").trim();
      if (line.length > 1) steps.push({ text: line, section });
    }
  };
  const visit = (value, section = "", depth = 0) => {
    if (!value || depth > 8 || steps.length > 80) return;
    if (typeof value === "string") { addText(value, section); return; }
    if (Array.isArray(value)) { for (const item of value) visit(item, section, depth + 1); return; }
    const types = [].concat(value["@type"] ?? []).map(String).join(" ");
    if (/HowToTip/i.test(types)) { const tip = textOf(value.text ?? value.name); if (tip) tips.push(tip); return; }
    // A list item wrapping the step ({ "@type": "ListItem", item: { … } }).
    if (/ListItem/i.test(types) && value.item && typeof value.item === "object") { visit(value.item, section, depth + 1); return; }
    if (/HowToSection/i.test(types) || /ItemList/i.test(types) || (value.itemListElement && !value.text)) {
      // A summary of the method ("Abbreviated recipe") repeats it: a note, not more steps.
      if (/^(abbreviated|summary|quick|short|condensed)( recipe| version| method)?$|^(at a glance|in a nutshell|overview|tl;? ?dr)$/i.test(textOf(value.name ?? "").trim())) {
        const summary = textOf(value.itemListElement ?? value.text ?? "", true).replace(/\n+/g, " ");
        if (summary) tips.push(summary);
        return;
      }
      // A section's steps, wherever the site put them; nested sections keep the innermost name.
      const inner = sectionName(value.name ?? "", title) || section;
      visit(value.itemListElement ?? value.steps ?? value.step ?? value.recipeInstructions ?? value.text ?? value.description, inner, depth + 1);
      return;
    }
    let text = value.text ?? value.description ?? value.name ?? value.itemListElement;
    // A step's own name that says more than its text's first words ("Proof (1:00 p.m.
    // to 2:00 p.m., 1 hour)") leads the step; a name that only repeats it doesn't.
    const named = typeof value.name === "string" && typeof text === "string" ? textOf(value.name) : "";
    const squash = value => value.toLowerCase().replace(/[^\p{L}\d]/gu, "");
    if (named && named.length <= 80 && !/^step\s*\d+\W*$/i.test(named) && !squash(textOf(text)).startsWith(squash(named).replace(/(\.\.\.|…)$/, "").slice(0, 40)))
      text = `${named.replace(/[.:]$/, "")}: ${text}`;
    if (typeof text === "string") addText(text, value.section ? sectionName(value.section, title) : section);
    else visit(text, section, depth + 1);
  };
  visit(instructions);
  // A step that is only a heading ("For the crust:", "FILLING", "To bake")
  // names the steps after it, up to the next heading or section.
  const out = [];
  let heading = null;
  steps.forEach((step, index) => {
    const next = steps[index + 1];
    if (looksLikeSectionLine(step.text) && next && !looksLikeSectionLine(next.text) && next.section === step.section) {
      const name = sectionName(step.text, title);
      heading = { base: step.section, name };
      return;
    }
    if (heading && heading.base !== step.section) heading = null;
    out.push(heading?.name ? { ...step, section: heading.name } : step);
  });
  return { steps: out, tips };
}

/** Ingredients with their groups: group headings among them ("For the
 * sauce:", "FILLING", "— Fruit —") name the ingredients after them and
 * aren't ingredients themselves; `groups` (from the page) win when given. */
function ingredientsFrom(texts, groups, title) {
  const out = [];
  let group = "";
  texts.forEach((text, index) => {
    const parsed = parseIngredient(text);
    if (parsed.quantity == null && looksLikeSectionLine(text, { ingredient: true })) {
      group = sectionName(text, title);
      return;
    }
    const named = typeof groups[index] === "string" ? sectionName(groups[index], title) : group;
    out.push(named ? { ...parsed, group: named } : parsed);
  });
  return out;
}

function yieldOf(value) {
  const entries = [].concat(value ?? []).map(entry => textOf(entry)).filter(Boolean);
  const worded = entries.find(entry => /\d/.test(entry) && /\p{L}/u.test(entry.replace(/^(serves|servings?|makes|yields?)\s*:?\s*/i, ""))) ?? "";
  const count = [worded, ...entries].map(entry => entry.match(/\d+(?:[.,]\d+)?/)?.[0]).find(Boolean);
  const text = worded.replace(/^(serves|yields?)\s*:?\s*/i, "").replace(/^makes\s*:?\s*/i, "").trim();
  const servings = Math.max(1, Math.min(100, Math.round(Number(String(count ?? "4").replace(",", ".")) || 4)));
  // "4 servings" says nothing a scaler doesn't; "24 cookies" does.
  const unit = text.replace(/^[\d.,\s–-]+(to\s+\d+\s*)?/, "").trim();
  return { servings, yieldText: unit && !/^(servings?|people|persons?|portions?)$/i.test(unit) ? text : "" };
}

const NUTRITION = [["calories", "Calories"], ["fatContent", "Fat"], ["saturatedFatContent", "Saturated fat"], ["unsaturatedFatContent", "Unsaturated fat"],
  ["transFatContent", "Trans fat"], ["carbohydrateContent", "Carbohydrates"], ["sugarContent", "Sugar"], ["fiberContent", "Fiber"], ["proteinContent", "Protein"],
  ["cholesterolContent", "Cholesterol"], ["sodiumContent", "Sodium"]];

function nutritionOf(value) {
  if (!value || typeof value !== "object") return null;
  const rows = [];
  for (const [key, label] of NUTRITION) {
    let text = textOf(first(value[key]));
    if (!text) continue;
    text = text.replace(/\b(milligrams?|mg)\b(\s+of)?/i, "mg").replace(/\bgrams?\b/i, "g").replace(/\s*(saturated fat|unsaturated fat|trans fat|fat|carbohydrates?|sugars?|fib(er|re)|protein|sodium|cholesterol)$/i, "").trim();
    if (key === "calories") text = text.replace(/\s*(kcal|calories|cal)\.?$/i, "").trim() + " kcal";
    rows.push([label, text]);
  }
  const serving = textOf(value.servingSize);
  return rows.length ? { rows, serving } : null;
}

function ratingOf(value) {
  const rating = first(value);
  if (!rating || typeof rating !== "object") return null;
  const score = Number(String(rating.ratingValue ?? "").replace(",", "."));
  const count = Number(String(rating.ratingCount ?? rating.reviewCount ?? "").replace(/[,\s]/g, ""));
  if (!Number.isFinite(score) || score <= 0) return null;
  const best = Number(rating.bestRating) || 5;
  return { value: Math.round(score / best * 50) / 10, count: Number.isFinite(count) && count > 0 ? count : null };
}

const authorOf = value => unique([].concat(value ?? []).map(entry => textOf(typeof entry === "object" ? entry.name ?? "" : entry))).join(" and ");

function imageOf(value) {
  for (const entry of [].concat(value ?? [])) {
    const url = typeof entry === "string" ? entry : entry?.url ?? entry?.contentUrl ?? (typeof entry?.["@id"] === "string" && /^https?:/.test(entry["@id"]) ? entry["@id"] : "");
    if (typeof url === "string" && /^(https?:|lima-attachment:)/.test(url)) return url;
  }
  return "";
}

/** How much a recipe asks of you, when the page doesn't say. */
export function difficultyOf(recipe, timeline = recipeTimeline(recipe)) {
  const work = recipe.steps.length + recipe.ingredients.length / 3 + timeline.active / 15;
  return work <= 9 ? "Easy" : work <= 16 ? "Medium" : "Involved";
}

/** A clean recipe from schema.org data found on `url`. `details` adds what
 * the page says around it (notes, equipment, storage, swaps, difficulty). */
export function recipeFrom(data, url, details = {}) {
  const name = textOf(data.name);
  const { steps, tips } = stepsFrom(data.recipeInstructions ?? data.instructions, name);
  const { servings, yieldText } = yieldOf(data.recipeYield ?? data.yield ?? data.servings);
  let site = details.site ?? "";
  try { site ||= new URL(url).host.replace(/^www\./, ""); } catch {}
  const groups = Array.isArray(data.ingredientGroups) ? data.ingredientGroups : [];
  const ingredientTexts = [].concat(data.recipeIngredient ?? data.ingredients ?? [])
    .flatMap(item => typeof item === "string" && item.includes("\n") ? item.split(/\n+/) : [item]).map(item => textOf(item)).filter(Boolean);
  const ingredients = ingredientsFrom(ingredientTexts.slice(0, 90), groups, name).slice(0, 80);
  const recipe = {
    title: name || "Recipe",
    author: authorOf(data.author) || textOf(details.author ?? ""),
    source: { url: /^https?:/.test(url ?? "") ? url : "", site },
    image: imageOf(data.image),
    description: textOf(data.description).slice(0, 600),
    servings, yieldText,
    prepMinutes: minutes(data.prepTime), cookMinutes: minutes(data.cookTime), totalMinutes: minutes(data.totalTime),
    ingredients,
    steps: steps.slice(0, 60).map(step => {
      const timers = stepTimers(step.text);
      return { text: step.text, ...(step.section ? { section: step.section } : {}), minutes: timers[0] ? Math.round(timers[0].minutes) || 1 : null, timers };
    }),
  };
  const timeline = recipeTimeline(recipe);
  recipe.difficulty = details.difficulty ? { label: details.difficulty } : { label: difficultyOf(recipe, timeline), estimate: true };
  const diet = list(data.suitableForDiet).map(entry => capital(entry.replace(/^.*[/:]/, "").replace(/Diet$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()));
  const cuisine = unique(list(data.recipeCuisine).map(capital));
  const course = unique(list(data.recipeCategory).map(capital));
  const keywords = unique(list(data.keywords).map(entry => entry.toLowerCase()))
    .filter(entry => entry.length <= 40 && !cuisine.concat(course).some(other => other.toLowerCase() === entry)).slice(0, 12);
  const published = textOf(data.datePublished).match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? "";
  recipe.appendix = {
    nutrition: nutritionOf(data.nutrition),
    equipment: unique([...list([].concat(data.tool ?? []).map(textOf)), ...(details.equipment ?? [])]).slice(0, 16),
    notes: unique([...tips, ...(details.notes ?? [])]).slice(0, 12),
    substitutions: unique(details.substitutions ?? []).slice(0, 12),
    storage: unique(details.storage ?? []).slice(0, 12),
    cuisine, course, diet, keywords,
    cookingMethod: textOf(first(data.cookingMethod)),
    rating: ratingOf(data.aggregateRating),
    published,
  };
  if (details.method) recipe.detectedFrom = details.method;
  return recipe;
}

/** One ingredient scaled by `factor` (servings wanted / servings written). */
export function scaleIngredient(ingredient, factor) {
  if (ingredient.quantity == null || factor === 1) return { ...ingredient, gentle: false };
  const gentle = GENTLE.test(ingredient.name);
  // Seasoning and leavening grow more slowly than the rest; taste and adjust.
  const effective = gentle ? factor ** 0.75 : factor;
  const scale = value => value == null ? null : value * effective;
  return { ...ingredient, quantity: scale(ingredient.quantity), max: scale(ingredient.max), gentle };
}

const US_VOLUME = [["gallon", 3785.411784], ["quart", 946.352946], ["cup", 236.5882365], ["tbsp", 14.78676478125], ["tsp", 4.92892159375]];

/** In metric (g, kg, ml, l) or US customary (oz, lb, cups, tbsp, tsp). */
export function convertIngredient(ingredient, system) {
  if (ingredient.quantity == null || !["weight", "volume"].includes(ingredient.kind) || ["pinch", "dash"].includes(ingredient.unit)) return ingredient;
  // Spoons measure the same in both systems; small amounts stay in spoons.
  if (["tsp", "tbsp"].includes(ingredient.unit) && (ingredient.max ?? ingredient.quantity) * (UNIT.get(ingredient.unit)?.size ?? 1) < 60) return ingredient;
  const size = UNIT.get(ingredient.unit)?.size ?? 1;
  const base = ingredient.quantity * size, baseMax = ingredient.max == null ? null : ingredient.max * size;
  const pick = (value, unit, divisor) => ({ ...ingredient, quantity: value / divisor, max: baseMax == null ? null : baseMax / divisor, unit });
  if (system === "metric") {
    if (ingredient.kind === "weight") return base >= 1000 ? pick(base, "kg", 1000) : pick(base, "g", 1);
    return base >= 1000 ? pick(base, "l", 1000) : pick(base, "ml", 1);
  }
  if (ingredient.kind === "weight") return base >= 453.59237 ? pick(base, "lb", 453.59237) : pick(base, "oz", 28.349523125);
  // The largest US measure that gives at least ¼.
  for (const [unit, unitSize] of US_VOLUME) if (base / unitSize >= (unit === "tsp" ? 0 : 0.25)) return pick(base, unit, unitSize);
  return pick(base, "tsp", 4.92892159375);
}

const NICE = [[0, ""], [0.125, "⅛"], [0.25, "¼"], [1 / 3, "⅓"], [0.5, "½"], [2 / 3, "⅔"], [0.75, "¾"], [1, ""]];

/** 0.5 → "½", 1.333 → "1⅓" for US cooks; 412.5 → "413" in metric. */
export function formatQuantity(value, unit = "") {
  if (value == null) return "";
  if (["g", "ml"].includes(unit)) return String(value >= 10 ? Math.round(value / 5) * 5 : Math.round(value * 10) / 10);
  if (["kg", "l"].includes(unit)) return String(Math.round(value * 100) / 100);
  const whole = Math.floor(value + 1e-9);
  const part = value - whole;
  const [near, glyph] = NICE.reduce((best, entry) => Math.abs(entry[0] - part) < Math.abs(best[0] - part) ? entry : best);
  if (Math.abs(near - part) > 0.07 && value < 20) return String(Math.round(value * 100) / 100);
  if (near === 1) return String(whole + 1);
  return whole ? `${whole}${glyph}` : glyph || "0";
}

/** "1½ cups flour, sifted" for one ingredient as shown. */
export function ingredientLine(ingredient) {
  if (ingredient.quantity == null) return ingredient.text;
  const amount = formatQuantity(ingredient.quantity, ingredient.unit) + (ingredient.max != null ? `–${formatQuantity(ingredient.max, ingredient.unit)}` : "");
  return [amount, ingredient.unit, ingredient.name].filter(Boolean).join(" ") + (ingredient.note ? `, ${ingredient.note}` : "");
}

/** Substitutions worth knowing, for common ingredients. */
export const SUBSTITUTIONS = [
  [/\bbuttermilk\b/i, "1 cup milk + 1 tbsp lemon juice or vinegar, rested 5 minutes"],
  [/\beggs?\b/i, "Per egg: 1 tbsp ground flax + 3 tbsp water (for binding, not for rising)"],
  [/\bbutter\b/i, "¾ the amount of a neutral oil (texture changes in baking)"],
  [/\bsour cream\b/i, "Plain Greek yogurt, 1:1"],
  [/\bheavy cream\b|\bdouble cream\b/i, "Coconut cream for a dairy-free version, 1:1"],
  [/\bbreadcrumbs\b/i, "Crushed crackers or rolled oats, 1:1"],
  [/\bfresh herbs?\b|\bfresh (basil|parsley|thyme|oregano|rosemary)\b/i, "Dried herbs at about a third of the amount"],
  [/\bwhite wine\b/i, "Stock with a splash of white wine vinegar"],
  [/\bbrown sugar\b/i, "White sugar + 1 tbsp molasses per cup"],
  [/\bcornstarch\b|\bcornflour\b/i, "Twice the amount of all-purpose flour"],
];
export const substitution = name => SUBSTITUTIONS.find(([pattern]) => pattern.test(name))?.[1] ?? null;

/** One shopping list from several recipes: the same ingredient in the same
 * kind of measure adds up; anything else stays its own line. */
export function shoppingList(recipes) {
  const merged = new Map();
  for (const { ingredients, factor = 1, system = "metric" } of recipes) {
    for (const raw of ingredients) {
      const item = convertIngredient(scaleIngredient(raw, factor), "metric");
      const name = item.name.toLowerCase().replace(/\s+/g, " ").replace(/s$/, "");
      const key = `${name}|${item.quantity == null ? "none" : item.kind}`;
      const existing = merged.get(key);
      if (existing && item.quantity != null && existing.quantity != null) {
        const size = unit => UNIT.get(unit)?.size ?? 1;
        existing.quantity = (existing.quantity * size(existing.unit) + item.quantity * size(item.unit)) / size(existing.unit);
      } else if (!existing) merged.set(key, { ...item, system });
    }
  }
  return [...merged.values()].map(item => ingredientLine(item.system === "us" ? convertIngredient(item, "us") : convertIngredient(item, "metric")));
}

/** The note a recipe becomes: attribution, then the live recipe block. */
export function recipeMarkdown(recipe) {
  const from = recipe.source.url ? `Saved from [${String(recipe.source.site || "the original").replace(/[[\]]/g, "")}](${linkTarget(recipe.source.url)})` : "Saved recipe";
  const lines = [`${from}${recipe.author ? `, by ${recipe.author}` : ""}.`, ""];
  // The title is the note's own; the rest of the recipe lives in the block.
  const { title, detectedFrom, ...block } = recipe;
  let source = JSON.stringify(block);
  // Blocks are kept under 60,000 characters: long appendices give way first.
  for (const key of ["keywords", "notes", "storage", "substitutions", "equipment"]) {
    if (source.length < 56000) break;
    block.appendix = { ...block.appendix, [key]: (block.appendix?.[key] ?? []).slice(0, 2) };
    source = JSON.stringify(block);
  }
  lines.push("```recipe", source, "```", "", "## My notes", "", "");
  return lines.join("\n");
}
