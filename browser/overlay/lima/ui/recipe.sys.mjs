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
  // "1 cup plus 2 tablespoons flour": one amount.
  const plus = out.kind === "volume" && rest.match(new RegExp(`^plus\\s+(${AMOUNT})\\s*(tablespoons?|tbsps?|tbs|T|teaspoons?|tsps?|t|cups?)\\.?\\s+`, "i"));
  if (plus) {
    const more = UNIT.get(plus[2]) ?? UNIT.get(plus[2].toLowerCase());
    const ratio = { cup: 1, tbsp: 1 / 16, tsp: 1 / 48 };
    if (more && ratio[more.unit] && ratio[out.unit]) {
      const add = number(plus[1]) * ratio[more.unit] / ratio[out.unit];
      out.quantity += add;
      if (out.max != null) out.max += add;
      rest = rest.slice(plus[0].length);
    }
  }
  rest = rest.replace(/^of\s+/i, "");
  // "1 cup (200 g) sugar": the page's own weight.
  const grams = rest.match(/\([^()]*?(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(?:g|grams?)\b[^()]*\)/i);
  if (grams && out.kind === "volume") out.grams = Number(grams[1].replace(",", "."));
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
export const STORAGE = /\b(stored?(?!-)|storing|storage|keeps|will keep|(?<!to )keep (well|covered|refrigerated|chilled|frozen|in|at(?! \d)|for up|airtight)|kept (in|for|covered|refrigerated|frozen|airtight)|lasts (for|up)|leftovers?|make[- ]ahead|do ahead|ahead of time|(day|days|hours?) ahead|in advance|airtight|can be (frozen|refrigerated|chilled|made|kept|stored|held)|freezes well|will hold|holds? (well|up)|best (eaten|served|enjoyed) within|if frozen|from frozen|if (refrigerated|chilled|made ahead|stored)|longer than overnight|until ready to (use|serve|bake|assemble|fill)|(we|you can|then|simply) freeze|freeze (them|it|any|leftovers|the rest))\b/i;
const CLOCK_RANGE = /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s?m\.?\s*(?:-|–|—|to|until)\s*(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s?m\b\.?/i;
// A step that is a storage or make-ahead note as a whole ("Store leftovers…",
// "Do ahead: …", "Storage information: …"): none of its times are waits.
const STORAGE_LABEL = /(?<=[.!?)]\s+)(storage|do ahead|make[- ]ahead|to make ahead|to store|freezing|to freeze)\s*:.*$/is;
const STORAGE_STEP = /^\W*(storage\b|storing\b|to store\b|store(?!-)\b|leftovers?\b|do ahead\b|make[- ]ahead\b|to make ahead\b|(freezing|to freeze|reheating|to reheat|to serve later)\s*:)/i;
// "…or up to 3 days", "…but no more than 72 hours", "(or longer, up to a couple
// of hours)": the most a wait may take, joined to the time before it.
const CEILING = /^[\s,;(]*(?:(?:and|or|but)\s+)?(?:(?:longer|more)\s*,?\s*)?(?:(?:for|preferably|ideally)\s+)?(?:up to|no (?:more|longer) than|not (?:more|longer) than|at most|maximum(?: of)?|max\.?)\s*(?:about|around|roughly|approximately)?\s*$/i;
// "on low for 8 hours, or on high for 4", "a couple hours at room temperature or about an hour in the fridge".
const ALTERNATIVE = /^[\s,;]*or\s+(on|in|at|with|using|over|under)\b[^.;]{0,40}?\bfor\s*(about|around)?\s*$|^[\s,]*(at|in|on|over|under|with)\b[^.;,]{0,30}?,?\s+or\s+(about|around|roughly)?\s*$/i;
/** Whether what leads up to a time makes it optional ("If the dough slumps, rest
 * it…"); "overnight, if you have time, or an hour" offers the hour instead. */
function optionalBefore(lead) {
  const found = [...lead.matchAll(new RegExp(OPTIONAL.source, "gi"))].at(-1);
  if (!found || /,\s*or\b/i.test(lead.slice(found.index))) return false;
  // "…adding water if the pan gets too dark, until caramelized, about 30 minutes": an "if"
  // inside a clause, closed by its comma, belongs to that clause; the cooking isn't optional.
  const clause = lead.slice(0, found.index).split(/[,;(]/).at(-1);
  if (/^if\b/i.test(found[0]) && /\p{L}/u.test(clause.replace(/\b(then|and|but|or|so|just)\b/gi, "")) && /,/.test(lead.slice(found.index))) return false;
  return true;
}

/** Whether a time is the oven's: "Preheat to 450°F for 45 minutes", "Preheat
 * the oven (some take 30 minutes…". */
function preheating(lead) {
  if (/\bpre-?heat[^.;,]{0,60}$/i.test(lead)) return true;
  const open = lead.lastIndexOf("(");
  return open > lead.lastIndexOf(")") && /\bpre-?heat/i.test(lead.slice(0, open));
}
// "If the dough slumps, rest it 10 minutes", "Should you want to braise it ahead": only sometimes.
const OPTIONAL = /\b(you can|you could|you may|should you|if (?!using\b)|if you (like|prefer|want|wish)|if time permits|if you have (the )?time|optional(ly)?|if desired|(will|to) improve|improves|(even|is|are) better|best done|recommended)\b/i;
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
  // "…Let cool on baking sheets. Do Ahead: dough balls can be…": what follows the label is a note.
  // "[But I chilled mine outside and it took 45 minutes.]": the writer's own story, not the method.
  const source = String(text ?? "").slice(0, 2000).replace(STORAGE_LABEL, "").replace(/\[[^\[\]]*\b(I|my|mine|me|we|our|us)\b[^\[\]]*\]/g, "");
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
      // The quicker way is the one that counts.
      Object.assign(last, { minutes: Math.min(last.minutes, low), max: most, upTo: true, label: `${last.label}${between}${match[0]}`.replace(/\s+/g, " ") });
      joined = true;
      continue;
    }
    // "1½–2 hours (yes: 2 hours!)": the time just given, said again in brackets.
    const prior = timers.at(-1);
    if (prior && /^[^.;()]{0,4}\([^()]{0,12}$/.test(between) && [prior.minutes, prior.max].includes(low) && !high) continue;
    // "(so this is the last of your three 50-minute rests)": the waits counted up, said again.
    const open = source.lastIndexOf("(", match.index);
    if (timers.length && open > source.lastIndexOf(")", match.index) && /^\(\s*(so|that'?s|i\.e\.?|making|this is the)\b/i.test(source.slice(open))) continue;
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
    // "It is such a shame to ruin two days of work": how long it all took, not a wait.
    if (/^\s*(of (hard )?(work|effort|labou?r)|worth of)\b/i.test(after)) continue;
    // "a few hours earlier or later is fine": when, not how long.
    if (/^\s*(earlier|later|sooner)\b/i.test(after)) continue;
    // "an hour per kilo": a rate to work the time out by, not a wait.
    if (/^\s*(per|a|for each|for every)\s+(kilo|kg|pound|lb|inch|cm|\d)/i.test(after)) continue;
    // "an hour or two": the same unit, twice the count.
    const orMore = match[3] && after.match(/^\s+or\s+(two|three|four|2|3|4)\b(?!\s*(\d|[\p{L}-]*\s*(seconds?|minutes?|mins?|hours?|hrs?|days?)))/iu);
    if (orMore && !high) { high = durationNumber(orMore[1]) * unitMinutes(match[3]); previousEnd += orMore[0].length; }
    // What the rest of the sentence says about it: "overnight, if you have time, or…", "…, while you make the filling".
    const rest = source.slice(previousEnd, previousEnd + Math.max(0, source.slice(previousEnd).search(/[.!?;](\s|$)/)) || 120).slice(0, 120);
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
      ...(optionalBefore(source.slice(Math.max(0, ...[".", "!", "?"].map(stop => source.lastIndexOf(stop, match.index - 1) + 1)), match.index).replace(/\([^)]*\)/g, "")) ||
        /^\s*\((optional|recommended)\)/i.test(after) || /^[\s,]*(if (you have|time)|if desired|optional)/i.test(rest) ? { optional: true } : {}),
      // "at least 4 hours": the least is what it takes.
      ...(/\b(at least|a minimum of|minimum( of)?)\s*$/i.test(before) ? { upTo: true } : {}),
      // "after about 40 minutes, cover it", "15 minutes into the baking": a moment within a longer wait.
      ...(/\b(after|for the (last|final|first))\s*(about|around|roughly)?\s*$/i.test(before) || /^\s*into\b/i.test(after) ? { within: true } : {}),
      // "Preheat the oven (some take 30 minutes, some two hours)": the oven heats while the cook works.
      // "…for an hour or two, while you prepare the rest of the cake": the cook works on meanwhile.
      ...(preheating(source.slice(source.lastIndexOf(".", match.index - 1) + 1, match.index)) || /^[\s,]*(while|as) you\b/i.test(rest) ? { alongside: true } : {}),
      // "…chill an hour or two, while you prepare the rest of the cake": this part goes on beside the others.
      ...(/^[\s,]*(while|as) you (prepare|make|get on with|work on|do) (the rest|everything else|the remaining|the other)\b/i.test(rest) ? { aside: true } : {}),
      // "In the summer, expect 2-4 hours", "in a cool kitchen": how long, depending on the kitchen.
      ...(/^\W*((notes?|tip):\s*)?((for example|for instance|e\.g\.),?\s*)?(in|if it'?s|during) (the )?(summer|winter|spring|autumn|fall|a (warm|warmer|hot|cool|cooler|cold|colder) (kitchen|room|house))\b/i.test(source.slice(source.lastIndexOf(".", match.index - 1) + 1, match.index)) ? { condition: true } : {}),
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
  ["doubled", /\b(double[sd]?|doubled in (size|bulk)|until (puffy|risen|puffed)|rise|rises|proof|proofs|prove|proves)\b(?! (properly|evenly|well|in the oven))/i, true],
  ["overnight-chill", /\b(chill|refrigerate|fridge|freeze)\b[^.;]*\b(firm|set|cold)\b/i, true],
  ["cool-completely", /\bcool(s|ed|ing)?\b[^.;]{0,30}\b(completely|fully|entirely|thoroughly|to room temperature)\b|\b(completely|fully) cool(ed)?\b|\buntil (completely )?(cold|cool)\b(?!\s+(enough|a bit|slightly|a little|down))|\b(when|once) (it'?s |they'?re |the \p{L}+['’]s |(it|they|the \p{L}+) (is|are|has|have|have been|has been) )?(completely )?(cold|cool(ed)?)\b(?!\s+(enough|a bit|slightly|a little|down))/iu, true],
  ["cool", /\b(cool|cools|cooled|cooling)\b/i, true],
  ["chill", /\b(chill|chilled|refrigerate)\b/i, true],
  ["rest", /\b(rest|resting|stand|let (it |them )?sit)\b(?! (of|mixer|seam|cut|upside|right side|on (its|their) side))/i, true],
  ["marinate", /\b(marinate|marinade)\b/i, true],
  // "Allow the icing to dry slightly", "let dry on a rack": icing, glaze or sugared fruit drying.
  ["dry", /\b(dry|dried) (completely|to the touch|on (a |the )?(wire )?rack)\b|\buntil (dry|set) to the touch\b|\b(to|let|leave|allow)\b[^,;.]{0,25}\bdry\b(?! (slightly|ingredients|mixture|measuring|bowl|towel|pan|skillet))/i, true],
  // "Heat the skillet until a drop of water sizzles", "heat the oil until shimmering".
  ["hot-pan", /\buntil\b[^.;]{0,60}\b(shimmer(s|ing)?|sizzles?)\b|\b(shimmer(s|ing)?|until (very |smoking )?hot|until smoking)\b/i, false],
  ["preheat", /\b(when|once|after) the oven (is|has) (fully |been )*(pre)?heated\b|\bpre-?heat\b/i, true],
  // "Bring the gravy to a simmer" is getting there, like a boil; simmering is the time after.
  ["boil", /\b(bring|come|return)\b[^,;.]{0,30}?\bto (a |the )?(rolling |full |gentle )?boil\b|\buntil boiling\b|\b(bring|return)\b[^,;.]{0,30}\bto (a |the )?(gentle |low |bare |slow )?simmer\b/i, false],
  ["pasta", /\baccording to (the )?(package|packet|box)( directions| instructions)?\b|\b(al dente|pasta|spaghetti|noodles)\b/i, false],
  ["caramelized", /\b(carameli[sz]ed?|jammy|deep(ly)? brown)\b/i, false],
  ["translucent", /\b(translucent|soft(ened)? (and|but) not browned|until soft\b|softened|soften)\b|\b(onions?|shallots?|leeks?)\b[^.;]{0,25}\b(tender|soft)\b/i, false],
  ["fragrant", /\b(fragrant|aromatic|until you can smell)\b/i, false],
  ["wilted", /\b(wilt(ed|s)?)\b/i, false],
  ["melted", /\b(melt(ed|s)?)\b/i, false],
  ["thickened", /\b(thicken(ed|s)?|coats? the back of a spoon|thick|desired (thickness|consistency))\b(?![-”"″'])/i, false],
  // ("Reduce the heat" turns it down; it isn't a sauce reducing.)
  ["reduced", /\b(reduce[sd]?(?! (the )?(heat|oven|temperature|flame))|reduced by|syrupy)\b/i, false],
  ["simmer", /\b(simmer(ing)?)\b/i, false],
  ["cooked-through", /\b(cooked through|no longer pink|juices run clear|internal temperature)\b/i, false],
  ["seared", /\b(sear(ed)?|brown(ed)? on all sides|crust forms)\b|\bbrown (\p{L}+ )?(all over|in batches|aggressively|well on all sides)\b|\bbrown the (meat|beef|lamb|pork|chicken|shanks?|short ribs|sausages?)\b/iu, false],
  ["crisp", /\b(crisp(y)?|crunchy)\b/i, false],
  // ("Allow the icing to dry slightly": a crust forming, like a set.)
  ["set", /\b(dry|firm up) slightly\b|\b(set|just set|wobble|jiggle)\b(?! (aside|a |an |the |up |out |over|on |in |it |them |your))/i, false],
  ["skewer", /\b(skewer|toothpick|cake tester) comes out clean\b|\bsprings back\b/i, true],
  ["golden-bake", /\b(bake|baking|oven)\b(?!-?(proof|safe))[^.;]*\b(golden|brown(ed)?)\b|\b(golden|brown(ed)?)\b[^.;]*\b(bake|baking|oven)\b(?!-?(proof|safe))/i, true],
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

// A sentence waits for its cue when the cue is what it does ("Chill.", "cover
// and chill", "let rise", "until golden"), not when it only names a state
// ("add the chilled butter", "brush the cooled cake", "the cake won't rise").
// ("Keep kneading until smooth": the kneading is what takes the time.)
const WAITS_FOR = /(^\W*(\p{L}+ly,?\s+)?|^\W*(keep|continue|carry on)\s+|\b(until|till|let|leave|allow)\b[^,;()]{0,30}?|\b(and|to|then|or)\s+|,\s+|^\W*(when|once)\b[^,;()]{0,30}?\b(is|are)\s+)$/iu;
// "Until it has doubled", not "the cooled crust".
const STATE_FOR = /\b(until|till|is|are|be|been|has|have|gets?)\b[^,;()]{0,25}$/i;
const NOT_DOING = /\b(not|n't|won't|don't|should|will|may|might|can|could|helps?|prevents?|going to|'ll)\b[^,;]{0,25}$/i;
// "Meanwhile, melt the butter", "If the dough is warm, chill it": done during another wait, or only sometimes.
// ("While the jam is still warm, brush the buns" is the method itself.)
const ASIDE = /^\W*(meanwhile|while(?=[^,.;]{0,40}\b(bak|cook|ris|rais|chill|rest|simmer|roast|cool|proof|prov|sit|stand|marinat|in the (oven|fridge))\w*)|in the meantime|during|if|alternatively|optional(ly)?|note|I)\b|\b(while|as) you\b/i;

/** The cue one sentence waits for, or null: a cue it only names doesn't count. */
export function sentenceCue(text) {
  // "Brown beef: Heat the oil…", "Scoop off scum: Bring to a boil": a step's own label isn't the method.
  const source = String(text ?? "").replace(/^\W*[\p{L}][\p{L} ,&'’-]{1,40}:\s+(?=\p{L})/u, "");
  // "Keep simmering until the sauce is creamy": a simmer lasts until its sign, so the sign is the
  // wait; "leave to set until thickened" waits on the setting.
  const until = source.search(/\buntil\b/i);
  if (until > 0) {
    const before = cueIn(source.slice(0, until)), after = cueIn(source.slice(until));
    if (["simmer", "boil"].includes(before) && after) return after;
    if (before === "set") return before;
  }
  return cueIn(source);
}

function cueIn(source) {
  for (const [id, pattern] of TIME_CUES) {
    // Every place the cue appears: "to a cooling rack and let the bars cool completely".
    for (let at = 0; at < source.length;) {
      const found = source.slice(at).match(pattern);
      if (!found) break;
      const before = source.slice(0, at + found.index);
      // "…and, when cool, cut each one": waiting for it, named as the moment to go on.
      if (/^(when|once|according to|until)\b/i.test(found[0]) && !NOT_DOING.test(before)) return id;
      if (WAITS_FOR.test(before) && !NOT_DOING.test(before) && !(/(ed|en)$/i.test(found[0].split(/\s+/)[0]) && !STATE_FOR.test(before))) return id;
      at += found.index + Math.max(1, found[0].search(/\s|$/));
    }
  }
  return null;
}

/** A step's sentences, and their clauses ("Cool 10 minutes in the pan, then
 * turn out to cool completely" is two waits). */
export function stepSentences(text) {
  return String(text ?? "").split(/(?<=[.!?])\s+(?=[\p{Lu}(\[“"])|;\s+|,?\s+(?:and )?then\s+|,?\s+before\s+(?=\p{L}+ing\b)/u).map(part => part.trim()).filter(Boolean);
}

let typicalTable = TYPICAL_TIMES;

const AFTERWORD = new RegExp(`${STORAGE_STEP.source}|^\\W*(editor'?s note|notes?|tips?|variations?)\\b`, "i");
// "Cover and refrigerate for up to 3 days": how long it keeps.
const KEEPS_FOR = /\bup to\s+(about\s+)?(\d+|an?|one|two|three|four|five|six|seven|several|a few)\s+(days?|weeks?|months?)\b/i;

// "Oven 2 hours covered – Turn the stove up, bring to a simmer…": a step's heading, whose time
// the step gives again; the heading holds no work and no wait of its own.
const STEP_LABEL = /^\s*(?:[\p{L}\d&'’]+\s+){0,5}[\p{L}\d&'’]+\s+[-–—]\s+(?=\p{Lu})/u;

// A syrup, custard or meringue cooked to a temperature: "until it registers 110C", "to the soft-ball stage".
const TO_TEMPERATURE = /\b(registers|reaches|reads|is at)\b[^.;]{0,25}\d+\s*°?\s*[CF]\b|\b(soft|hard|firm)[- ]ball\b/i;
const HEAT_TO_TEMPERATURE = 10;
// A bake that comes out of the oven whole and is cut once cool.
const WHOLE_BAKE = /\b(pies?|tarts?|cakes?|cheesecakes?|loaf|loaves|tortes?|flans?|galettes?|strudels?)\b/i;
// What a bake cools in: the cake, its pan, a rack.
const BAKED = /\b(cakes?|cheesecakes?|loaf|loaves|breads?|pies?|tarts?|cookies|bars|brownies|buns|rolls|muffins|scones|pans?|tins?|racks?|oven|baked|sheets?|trays?|crusts?|meringues?|pavlovas?)\b/i;

// The next step works on what cooled or set: "Level the cooled layers", "Brush the glaze all over the
// cooled cake", "Spoon the ganache into a piping bag".
const FROSTS_COOLED = /\b(cooled|thickened)\b|^\W*(frost|ice|glaze|fill|assemble|decorate|split|level|pipe)\b|\bpiping bag\b/i;
// What heats with the oven and makes it slow to preheat.
const PREHEAT_LOADED = /\b(dutch oven|combo cooker|baking (stone|steel|surface)|pizza (stone|steel)|cast[- ]iron|cloche|cooker|pot)\b[^.]{0,40}\binside\b|\binside\b[^.]{0,20}\b(dutch oven|combo cooker|baking (stone|steel|surface)|stone|steel)\b|\bwith (a|the|your) (dutch oven|combo cooker|baking (stone|steel|surface)|pizza (stone|steel))\b/i;

/** The waits a step's untimed sentences hold: { cue, minutes, passive } each. */
function untimedWaits(text, { last = false, next = "" } = {}, table = typicalTable) {
  const out = [];
  let previous = null;
  if (STORAGE_STEP.test(String(text ?? ""))) return out;
  // "(I mean, eat a few, then let the rest cool)": an aside in brackets isn't the method.
  const sentences = stepSentences(String(text ?? "").replace(STEP_LABEL, "").replace(STORAGE_LABEL, "").replace(/\([^()]*\)/g, aside => stepTimers(aside).length ? aside : "")).filter(sentence => !STORAGE.test(sentence) && !KEEPS_FOR.test(sentence));
  // "Invert the pan to cool completely. Let it cool completely, 2 to 3 hours.": the step times that wait itself.
  // "Next, let the dough rise." then "Let it rise for 2 hours.": the next step times it.
  const timed = new Set([...sentences, ...stepSentences(next).slice(0, 2)].filter(sentence => stepTimers(sentence).length).map(sentenceCue).filter(Boolean));
  // "Let it rise until almost doubled." then "Note: the rise takes 2-4 hours…": the note times it.
  const noted = /^\W*notes?\b/i.test(next ?? "") && stepTimers(next).length > 0;
  for (const [at, sentence] of sentences.entries()) {
    // "Let the loaf rise; this should take about 60 minutes": the time that follows is its.
    const following = sentences[at + 1];
    if (following && stepTimers(following).length && !sentenceCue(following) && /^\W*(this|it|that|which|about|around|approximately)\b/i.test(following)) continue;
    // "Bring to a boil, stirring. Boil 4 minutes.": the boil is timed where it starts.
    if (following && stepTimers(following).length && /\b(boil|simmer)\b/i.test(following) && /\b(boil|simmer)\b/i.test(sentence) && !stepTimers(sentence).length) continue;
    // "Let cool completely before using": something still waits for it.
    const tail = last && at >= sentences.length - 2 && !/\b(cool|cold)\b[^.]*\.\s+(store|keep|refrigerate)\b/i.test(String(text ?? "")) && !/\bbefore (using|frosting|filling|assembling|glazing|slicing|cutting|spreading|icing|decorating|rolling|brushing|dusting|adding)\b/i.test(String(text ?? ""));
    const timers = stepTimers(sentence);
    // "Add the sugars, then set aside to cool completely": a mixture in a bowl cools faster than a
    // cake, but fully: the long end of an ordinary cooling, up to where a cake's begins.
    const found = sentenceCue(sentence);
    const mixture = found === "cool-completely" && !BAKED.test(String(text ?? "")) && table.cool && table[found];
    const cue = found;
    // "Let the cake cool completely." then "Frost the cooled cake": a wait the next work can't start
    // early; a cake takes as long as cakes typically take to cool, not the quickest of them.
    const needed = (cue === "cool-completely" && !mixture || cue === "set" && /\buntil (thick|thickened|firm|spreadable|pipeable)\b/i.test(sentence)) && table[cue] && (FROSTS_COOLED.test(stepSentences(next)[0] ?? "") || /\bbefore (frosting|filling|assembling|glazing|icing|decorating)\b/i.test(sentence));
    // "Bake the pie for 60 minutes. Leave to cool.": a whole pie or cake out of the oven takes the
    // long end of an ordinary cooling before it can be cut.
    const whole = cue === "cool" && WHOLE_BAKE.test(String(text ?? "")) && /(^\W*|\b(let|leave|allow|set aside)\b[^.;]{0,30}?)\bcool\b/i.test(sentence) && !/\b(slightly|a little|a bit|briefly|enough|for a (few )?(minutes?|moment))\b/i.test(sentence) && table.cool;
    const entry = whole ? { ...table.cool, low: table.cool.high ?? table.cool.minutes } : mixture ? { ...table.cool, low: table.cool.high ?? table.cool.minutes, minutes: table[found].low, high: table[found].low } : needed ? { ...table[cue], low: table[cue].minutes } : cue && table[cue];
    // "Cook until the syrup registers 118°C", "whisk over simmering water until it registers 160°F":
    // heated to a temperature on the stove, which takes about 10 minutes; "Once it's at 118°C" after
    // "until it registers 110°C" is the same heating, still going.
    if (!timers.length && TO_TEMPERATURE.test(sentence) && !/\b(inserted|internal|oven|bake[sd]?|roast(ed|s)?)\b/i.test(sentence)) {
      if (previous !== "to-temperature") out.push({ cue: "to-temperature", minutes: HEAT_TO_TEMPERATURE, middle: HEAT_TO_TEMPERATURE, high: HEAT_TO_TEMPERATURE, passive: false });
      previous = "to-temperature";
      continue;
    }
    // "Preheat the oven with a Dutch oven inside. When the oven is preheated, score the dough": the
    // step waits for the oven it just turned on, less the work done while it heats. An empty oven
    // takes about 15 minutes; a stone, steel or pot heating inside it, 45 minutes to an hour.
    if (cue === "preheat" && !timers.length && /\b(when|once|after) (the|your) oven\b/i.test(sentence)) {
      const turnedOn = sentences.findIndex((earlier, index) => index < at && /\bpre-?heat(?!ed)/i.test(earlier) && !stepTimers(earlier).length);
      if (turnedOn >= 0) {
        const heats = PREHEAT_LOADED.test(sentences[turnedOn]) ? 45 : 15;
        const meanwhile = untimedWork(sentences.slice(turnedOn + 1, at).join(" "));
        if (heats > meanwhile) out.push({ cue, minutes: heats - meanwhile, middle: heats - meanwhile, high: heats - meanwhile, passive: true });
      }
      previous = cue;
      continue;
    }
    // "Preheat the oven to 350°F." is done alongside; "When the oven is preheated, …" waits for it.
    const waitsForOven = cue !== "preheat" || /\b(when|once|after) the oven\b/i.test(sentence);
    // "Let cool 10 minutes. Once cool, frost it": the same wait, said again; "Leave to cool in the
    // tin. When the cake's cold, take it out": one wait, until it's cold.
    const again = /^cool/.test(previous ?? "") && /\b(when|once)\b/i.test(sentence);
    const colder = again && cue === "cool-completely" && out.at(-1)?.cue === "cool" && !tail;
    if (!timers.length && entry && entry.count >= 3 && waitsForOven && !noted && !ASIDE.test(sentence) && cue !== previous && (!again || colder) && !timed.has(cue) && !(tail && /^cool/.test(cue))) {
      // A recipe gives the long waits a time; one it leaves untimed is likely short, so the low end of the typical times.
      // "Brown the meat in batches", "add 1/3 of the beef … repeat with the rest": done two or three times.
      if (colder) out.pop();
      const batches = /\bin (two |three |2 |3 )?batches\b|\b(1\/3|a third)\b[^.;]{0,30}|\brepeat with (the )?remaining\b/i.test(String(text ?? "")) && TIME_CUES.find(([id]) => id === cue)?.[2] === false ? 2 : 1;
      out.push({ cue, minutes: entry.low * batches, middle: entry.minutes * batches, high: (entry.high ?? entry.minutes) * batches, passive: TIME_CUES.find(([id]) => id === cue)?.[2] ?? false });
    }
    previous = cue ?? (timers.length ? previous : null);
  }
  return out;
}

/** Minutes of work in a timed step's sentences that give no time and wait for nothing. */
// "…flute the edges. Editor's Tip: to seal the crust, …": advice, not more to do.
const TIP_TAIL = /(?<=[.!?)]\s+)(editor'?s |test kitchen |cook'?s |pro )?(tip|hint)s?\s*:.*$/is;
function untimedWork(text) {
  const words = stepSentences(String(text ?? "").replace(STEP_LABEL, "").replace(STORAGE_LABEL, "").replace(TIP_TAIL, ""))
    .filter(sentence => !STORAGE.test(sentence) && !ASIDE.test(sentence) && !stepTimers(sentence).length && !sentenceCue(sentence))
    .reduce((sum, sentence) => sum + sentence.split(/\s+/).length, 0);
  return Math.min(WORK_CAP, Math.round(words / WORK_WORDS));
}
// About a minute of work for every ten words a step spends on it, up to ten
// minutes a step (chosen on the real pages of the sites that teach the typical
// times; see browser/scripts/recipe_typical_times.mjs).
const WORK_CAP = 10, WORK_WORDS = 10, GUESS_CAP = 10, GUESS_WORDS = 10;

// "Divide the dough into 15 pieces", "you should have 18", "cut log into 12 slices": how many pieces.
const PIECE_COUNT = /\b(\d{1,2}|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|sixteen|eighteen|twenty|twenty-four)\s+(?:[\p{L}-]+\s+){0,2}?(pieces|portions|balls|buns|rolls|rounds|squares|slices|discs|disks|ovals|logs|strips|triangles|shells|cookies|biscuits|scones|dumplings|bagels|pitas|muffins)\b|\byou should (?:have|get) (?:about )?(\d{1,2})\b/iu;
const PIECE_NUMBERS = { ...WORD_NUMBER, sixteen: 16, eighteen: 18, "twenty-four": 24 };
// Work done to each piece in turn: "roll each piece into a ball", "fill each bun", "pipe a cross on each".
const EACH_PIECE = /\b(shape|roll|form|fill|stuff|pipe|wrap|fold|pleat|pinch|twist|braid|sandwich|flatten|stretch)\w*\b[^.;]*\b(each|every|one by one|one at a time)\b|\b(each|every)\s+(piece|ball|bun|roll|round|oval|portion|disc|disk|square|shell)\b[^.;]*\b(shape|roll|form|fill|stuff|pipe|wrap|fold|pleat|pinch|twist|braid|sandwich|flatten|stretch)\w*/i;
/** How many pieces a step makes, if it says. */
export function pieceCount(text) {
  const found = String(text ?? "").match(PIECE_COUNT);
  if (!found) return 0;
  const value = found[1] ?? found[3];
  return Number(value) || PIECE_NUMBERS[value.toLowerCase()] || 0;
}
/** Minutes of work done piece by piece ("roll each of the 18 pieces into a ball"), half a
 * minute a piece, beyond what the sentence's length already counts; `pieces` is how many
 * the recipe made so far. */
export function pieceWork(text, pieces = 0) {
  let count = pieces, minutes = 0;
  for (const sentence of stepSentences(String(text ?? "").replace(TIP_TAIL, ""))) {
    if (STORAGE.test(sentence) || OPTIONAL_SENTENCE.test(sentence)) continue;
    count = pieceCount(sentence) || count;
    if (count >= 4 && EACH_PIECE.test(sentence)) minutes += Math.max(0, count * PIECE_MINUTES - sentence.split(/\s+/).length / WORK_WORDS);
  }
  return Math.round(minutes);
}
const PIECE_MINUTES = 0.5;
const OPTIONAL_SENTENCE = /^\W*(alternatively|or\b|if you (like|prefer|want)|you can( also)?|optional(ly)?)\b/i;

// "Sear the shanks in 2 batches until brown, about 5 minutes", "Steam the buns for 8 mins (you'll
// need to do this in batches)": the time is a batch's. Batches unnumbered are two; "batches of 3" say
// how many go in at once, not how many batches.
const IN_BATCHES = /\bin (two|three|2|3 )?\s*batches\b(?!\s+of\b)|\bdo this in batches\b/i;
function batchesOf(text, timer) {
  const source = String(text ?? "");
  const at = source.indexOf(timer.label);
  if (at < 0) return 1;
  const start = Math.max(0, ...[".", "!", "?", ";"].map(stop => source.lastIndexOf(stop, at - 1) + 1));
  const ends = [".", "!", "?", ";"].map(stop => source.indexOf(stop, at + timer.label.length)).filter(index => index >= 0);
  const end = ends.length ? Math.min(...ends) : source.length;
  // "…8 mins until puffed up (you'll need to do this in batches)."
  const bracket = source.slice(end + 1).match(/^\s*\([^()]*\)/);
  const sentence = source.slice(start, end) + (bracket ? bracket[0] : "");
  const found = sentence.match(IN_BATCHES);
  if (!found) return 1;
  return /three|3/i.test(found[1] ?? "") ? 3 : 2;
}

/** A typical time for a whole step that gives none: its sentences' waits together. */
function untimedStep(text, options) {
  const waits = untimedWaits(text, options);
  if (!waits.length) return null;
  const minutes = waits.reduce((sum, wait) => sum + wait.minutes, 0);
  return { minutes, max: null, passive: waits.filter(wait => wait.passive).reduce((sum, wait) => sum + wait.minutes, 0) >= minutes / 2 };
}
/** Sets the table of typical times (recipe-typical-times.sys.mjs). */
export function useTypicalTimes(table) { typicalTable = table && typeof table === "object" ? table : {}; }

/** A typical time for a step that gives none ("Cook the onion until soft"),
 * from the test set: the middle half of the times recipes give for the same
 * cue. Null when the step gives a time itself or has no cue the set knows. */
export function typicalTimer(text, table = typicalTable, { next = "" } = {}) {
  if (stepTimers(text).length) return null;
  // "Let it rise in a warm place." then "Note: in the summer, expect 2-4 hours…": the note says how long.
  if (/^\W*notes?\b/i.test(next ?? "")) {
    const noted = stepTimers(next).filter(timer => !timer.optional);
    const quick = noted.sort((a, b) => a.minutes - b.minutes)[0];
    if (quick) return { minutes: quick.minutes, max: quick.max, label: `about ${quick.label.replace(/^(about|around|~)\s*/i, "")}`, typical: true, cue: "noted", passive: true, perSide: false };
  }
  // What the step's sentences wait for, as the timeline counts them: "Brown the beef. Braise until
  // tender" waits for tender, not for a cue named anywhere; a storage note waits for nothing.
  const waits = untimedWaits(text, { next }, table);
  if (!waits.length) return null;
  const cue = waits[0].cue;
  // From the low end (what an untimed wait likely takes, and what the timeline counts) up.
  const low = Math.max(1, Math.round(waits.reduce((sum, wait) => sum + wait.minutes, 0)));
  // The middle half of what recipes give for it, as the table holds it.
  const high = Math.max(low, Math.round(waits.reduce((sum, wait) => sum + Math.max(wait.minutes, wait.high ?? wait.middle ?? wait.minutes), 0)));
  return { minutes: low, max: high > low ? high : null, label: high > low ? `about ${durationText(low)}–${durationText(high)}`.replace(/ min–/, "–") : `about ${durationText(low)}`,
    typical: true, cue, passive: waits.filter(wait => wait.passive).reduce((sum, wait) => sum + wait.minutes, 0) >= low / 2, perSide: false };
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
  // The last step that does something (not "Store…" or "Serve…").
  const lastWork = steps.findLastIndex(step => stepSentences(step.text).some(sentence => !STORAGE.test(sentence) && !/^\W*(serve|enjoy|garnish|to serve|storage|note)\b/i.test(sentence)));
  // How many pieces the recipe has made by each step ("Divide the dough into 15 pieces").
  const made = [];
  steps.reduce((count, step, index) => { made[index] = count; return stepSentences(step.text).reduce((last, sentence) => OPTIONAL_SENTENCE.test(sentence) ? last : pieceCount(sentence) || last, count); }, 0);
  const base = steps.map((step, index) => {
    const text = String(step.text ?? "");
    const handwork = pieceWork(text, made[index]);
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
    let counted = timers.some(timer => timer.clock) ? timers.filter(timer => timer.clock) : timers.filter(timer => !timer.optional && !timer.alongside && (!timer.within || !longest));
    // "In the summer, ~2-4 hours. In the winter, ~10-12 hours.": one wait, by the kitchen it's in; the quicker counts.
    const seasonal = counted.filter(timer => timer.condition);
    if (seasonal.length > 1) counted = [...counted.filter(timer => !timer.condition), seasonal.reduce((low, timer) => length(timer) < length(low) ? timer : low)];
    // A part the recipe calls optional ("Optional step: stretch and fold") adds no time.
    if (/^optional\b/i.test(String(step.section ?? ""))) counted = [];
    // "(Preheat at 8:30 a.m., bake at 9:30 a.m.)": the hour between comes first.
    const clocks = timers.some(timer => timer.clock) ? [] : [...text.slice(0, 90).matchAll(new RegExp(START_CLOCK.source, "gi"))].map(clockMinutes);
    const waitFirst = clocks.length >= 2 ? (clocks.at(-1) - clocks[0] + 1440) % 1440 : 0;
    const timed = waitFirst + counted.reduce((sum, timer) => sum + length(timer) * (timer.perSide ? 2 : 1) * batchesOf(text, timer), 0);
    // "Bake 1 hour. Let the cake cool completely.": each sentence that waits for a cue
    // without giving a time takes what recipes typically take for it.
    // Cooling the finished dish for as long as it takes is the cook's to choose:
    // the last step's isn't counted, unless more work follows it there.
    const last = index === lastWork;
    const waits = timed && !timers.some(timer => timer.clock) ? untimedWaits(text, { last, next: steps[index + 1]?.text }) : [];
    // The work around the times ("Roll out the dough, spread the filling, cut 12 rolls. Let rise 1 hour."): a guess from its length.
    const work = timed && !timers.some(timer => timer.clock) ? untimedWork(text) + handwork : 0;
    const span = timed + work + waits.reduce((sum, wait) => sum + wait.minutes, 0);
    const passiveSpan = waitFirst + counted.filter(timer => timer.passive).reduce((sum, timer) => sum + length(timer), 0) + waits.filter(wait => wait.passive).reduce((sum, wait) => sum + wait.minutes, 0);
    // A step without a time: what recipes typically take for its cues, else a guess from its length.
    const typical = !span && !lead ? untimedStep(text, { last, next: steps[index + 1]?.text }) : null;
    // A part made beside the rest ("chill an hour, while you make the rest of the cake. Drain them, roll
    // in sugar and chill 45 minutes"): only its work before the wait holds up what follows.
    const aside = timers.findIndex(timer => timer.aside);
    const asideAt = aside >= 0 ? Math.max(0, text.indexOf(timers[aside].label)) : 0;
    const asideWork = aside >= 0 ? Math.max(1, untimedWork(text.slice(0, asideAt)) + counted.filter(timer => text.indexOf(timer.label) < asideAt).reduce((sum, timer) => sum + length(timer), 0)) : 0;
    return {
      aside: asideWork,
      // "Meanwhile, preheat the oven. Bake 40 minutes.": the oven heats alongside, but the
      // bake waits for what came before.
      index, timers, overlap: index > 0 && OVERLAP.test(text.trim()) && !(/\bpre-?heat/i.test(text.split(/(?<=[.!?])\s+/)[0]) && text.split(/(?<=[.!?])\s+/).slice(1).some(sentence => stepTimers(sentence).length)),
      lead: lead ? Number(lead[2]) * unitMinutes(lead[3]) : 0,
      timed: span > 0, duration: span, estimated: !span && !lead,
      passive: span > 0 ? passiveSpan >= span / 2 : !!typical?.passive,
      typical: typical ? (typical.minutes + (typical.max ?? typical.minutes)) / 2 : 0,
      // "Do ahead: …", "Editor's note: …": nothing to do, so no time.
      guess: /^optional\b/i.test(String(step.section ?? "")) ? 0 : typical ? Math.round((typical.minutes + (typical.max ?? typical.minutes)) / 2) + untimedWork(text) + handwork : AFTERWORD.test(text) ? 0 : Math.max(2, Math.min(GUESS_CAP, Math.round(words(text.replace(TIP_TAIL, "")) / GUESS_WORDS))) + handwork,
    };
  });
  // A recipe of its own after the method that the method uses ("spread with the Vanilla and Chocolate
  // Buttercreams", their recipe after it): made from the method's first wait, ready by the step that uses it.
  const squash = value => String(value ?? "").toLowerCase().replace(/[^\p{L}\d]+/gu, " ").trim();
  const used = new Map();
  for (const name of new Set(steps.map(step => step.section).filter(Boolean))) {
    const first = steps.findIndex(step => step.section === name);
    const user = steps.findIndex((step, index) => index < first && step.section !== name && squash(step.text).includes(squash(name)));
    // Only a part that is a recipe of its own: all of it after the method, and named in more than one word.
    if (user >= 0 && squash(name).includes(" ") && steps.slice(first).every(step => step.section && step.section !== steps[user].section)) used.set(name, user);
  }
  const schedule = estimate => {
    let cursor = 0, previous = null, beside = 0;
    const out = base.map((entry, index) => {
      const duration = entry.lead || (entry.timed ? entry.duration : estimate(entry));
      if (used.has(steps[index].section)) return { ...entry, start: 0, duration, end: duration, side: true };
      let start = cursor;
      if (entry.lead) start = Math.max(0, cursor - entry.lead);
      else if (entry.overlap && previous) start = previous.start + (previous.passive ? Math.min(2, previous.duration) : 0);
      const item = { ...entry, start, duration, end: start + duration, passive: entry.passive || !!entry.lead };
      if (entry.aside) { beside = Math.max(beside, item.end); cursor = Math.max(cursor, start + Math.min(entry.aside, duration)); }
      else if (!entry.lead) cursor = Math.max(cursor, item.end);
      if (!entry.lead) previous = item;
      return item;
    });
    if (used.size) {
      const user = Math.min(...used.values());
      const firstWait = out.find((item, index) => index < user && !item.side && item.passive && item.duration >= 10)?.start ?? out[user].start;
      let at = firstWait;
      for (const item of out.filter(item => item.side)) { item.start = at; item.end = at + item.duration; at = item.end; }
      const delay = Math.max(0, at - out[user].start);
      for (const item of out.slice(user)) if (!item.side) { item.start += delay; item.end += delay; }
      cursor += delay;
      beside = Math.max(beside, at);
    }
    return { entries: out, total: Math.max(cursor, beside) };
  };
  let plan = schedule(entry => entry.guess);
  // "Prep 20 mins, Cook 3 hrs 30 mins" and no total: the two together are the total.
  const given = Number(recipe?.totalMinutes) || (Number(recipe?.prepMinutes) > 0 && Number(recipe?.cookMinutes) > 0 ? Number(recipe.prepMinutes) + Number(recipe.cookMinutes) : 0);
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

/** "Overnight retard (Day Two, 1:00 p.m.)" before "Proof (Day Three, 9:00 a.m.)":
 * a schedule says how long its overnight is, so its timer says so too. */
export function scheduledOvernights(steps) {
  const clocked = scheduleTimes(steps);
  return steps.map((step, index) => {
    const span = clocked[index] != null && clocked[index + 1] != null ? clocked[index + 1] - clocked[index] : 0;
    const timers = step.timers ?? [];
    const night = timers.findIndex(timer => /^overnight$/i.test(timer.label));
    if (!(span >= 360) || night < 0 || timers.some((timer, at) => at !== night && !timer.optional && (timer.max ?? timer.minutes) >= 120)) return step;
    const next = timers.map((timer, at) => at === night ? { ...timer, minutes: span, max: null } : timer);
    return { ...step, timers: next, minutes: step.minutes != null && night === 0 ? span : step.minutes };
  });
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

/** A generic method heading used as one phase among others ("Preparation",
 * "Prep"), as a part's name; never "Instructions" or "Method". */
function phaseName(raw) {
  const text = textOf(raw).replace(/\s+/g, " ").replace(/\s*:\s*$/, "").trim();
  return /^(preparation|prep|prep work|to prepare|the prep)$/i.test(text) ? capital(text.toLowerCase()) : "";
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
  // Two named parts, or a recipe and a card of its own after it ("Toffee Glaze", its recipe below the cake's).
  const card = parts.length === 2 && !parts[0].name && parts[0].steps.length >= 2 && parts[1].steps[0] > parts[0].steps.at(-1);
  if (parts.filter(part => part.name).length < 2 && !card) return [];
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
  const visit = (value, section = "", depth = 0, siblings = 0) => {
    if (!value || depth > 8 || steps.length > 80) return;
    if (typeof value === "string") { addText(value, section); return; }
    if (Array.isArray(value)) {
      const sections = value.filter(item => item && typeof item === "object" && /HowToSection/i.test([].concat(item["@type"] ?? []).join(" "))).length;
      for (const item of value) visit(item, section, depth + 1, sections);
      return;
    }
    const types = [].concat(value["@type"] ?? []).map(String).join(" ");
    if (/HowToTip/i.test(types)) { const tip = textOf(value.text ?? value.name); if (tip) tips.push(tip); return; }
    // A list item wrapping the step ({ "@type": "ListItem", item: { … } }).
    if (/ListItem/i.test(types) && value.item && typeof value.item === "object") { visit(value.item, section, depth + 1); return; }
    if (/HowToSection/i.test(types) || /ItemList/i.test(types) || (value.itemListElement && !value.text)) {
      // A summary of the method ("Abbreviated recipe") repeats it: a note, not more steps.
      if (/^(abbreviated|summary|quick|short|condensed)( recipe| version| method)?$|^(at a glance|in a nutshell|overview|tl;? ?dr)$/i.test(textOf(value.name ?? "").trim().replace(/\s*[:.]$/, ""))) {
        const summary = textOf(value.itemListElement ?? value.text ?? "", true).replace(/\n+/g, " ");
        if (summary) tips.push(summary);
        return;
      }
      // A section's steps, wherever the site put them; nested sections keep the innermost name.
      // "Preparation" beside "Assemble the baklava" names a part; alone, it only means "Method".
      const inner = sectionName(value.name ?? "", title) || (siblings > 1 ? phaseName(value.name) : "") || section;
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
    // "Do Ahead: the dough keeps 5 days", "Editor's note: first published in…": a note, not a step.
    if (/^\W*(do ahead|make ahead|editor'?s note)\s*:/i.test(step.text)) { tips.push(step.text); return; }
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
    steps: scheduledOvernights(steps.slice(0, 60).map(step => {
      const timers = stepTimers(step.text);
      return { text: step.text, ...(step.section ? { section: step.section } : {}), minutes: timers[0] ? Math.round(timers[0].minutes) || 1 : null, timers };
    })),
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
  return { ...ingredient, quantity: scale(ingredient.quantity), max: scale(ingredient.max), ...(ingredient.grams ? { grams: scale(ingredient.grams) } : {}), gentle };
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
