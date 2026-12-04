/* The calculator behind Search's inline answer and ⌘K → Calculator. Pure
 * functions (no Gecko or DOM APIs), so `browser/tests` runs them in Node.
 *
 * Everything here is deterministic and offline. Each entry point returns
 * null for text that isn't its kind of question, so Search shows nothing
 * rather than an error:
 *
 *   evaluate("15% of 80")          arithmetic, percentages, functions, bases
 *   convertUnits("5 km to mi")     length, mass, volume, temperature, speed,
 *                                  data, time, area and energy
 *   zoneTime("3pm PST in Tokyo")   a time in another zone
 *   dateMath("today + 45 days")    date arithmetic
 *   colorValue("#ff8800")          hex, rgb() and hsl() colours
 *
 * Every function stays fast enough to run on each keystroke (search-bench). */

// MARK: Formatting

const formatters = new Map();
function grouped(value, digits) {
  let format = formatters.get(digits);
  if (!format) formatters.set(digits, format = new Intl.NumberFormat("en-US", { maximumFractionDigits: digits }));
  return format.format(value);
}

/** Readable: thousands separators, scientific notation for the very large
 * or very small, and floating-point noise rounded away. */
export function formatNumber(value, digits = 10) {
  if (!Number.isFinite(value)) return null;
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1e21 || abs < 1e-9) return scientific(value);
  // Whole numbers JavaScript holds exactly are shown exactly (2^53); the rest lose float noise.
  return grouped(Number.isSafeInteger(value) ? value : Number(value.toPrecision(14)), digits);
}

/** What Copy puts on the clipboard: no separators. */
export function plainNumber(value) {
  if (!Number.isFinite(value)) return null;
  const abs = Math.abs(value);
  if (value !== 0 && (abs >= 1e21 || abs < 1e-9)) return scientific(value);
  return String(Number.isSafeInteger(value) ? value : Number(value.toPrecision(14)));
}

function scientific(value) {
  const [mantissa, exponent] = value.toExponential(9).split("e");
  return `${Number(mantissa)}e${Number(exponent)}`;
}

/** Converted amounts: about seven significant digits. */
function formatAmount(value) {
  const abs = Math.abs(value);
  if (value !== 0 && (abs >= 1e15 || abs < 1e-6)) return scientific(Number(value.toPrecision(7)));
  return grouped(Number(value.toPrecision(7)), 6);
}

// MARK: Arithmetic

const roundTo = (x, places = 0) => {
  const factor = 10 ** Math.max(0, Math.min(12, Math.trunc(places)));
  return Math.round(x * factor) / factor;
};
// Trig of π and friends lands a hair off zero; show 0.
const trig = fn => x => { const value = fn(x); return Math.abs(value) < 1e-12 ? 0 : value; };
function factorial(n) {
  if (!Number.isInteger(n) || n < 0 || n > 170) return NaN;
  let value = 1;
  for (let i = 2; i <= n; i++) value *= i;
  return value;
}

/** name → [fn, minArguments, maxArguments] */
const FUNCTIONS = {
  sqrt: [Math.sqrt, 1, 1], cbrt: [Math.cbrt, 1, 1], abs: [Math.abs, 1, 1],
  round: [roundTo, 1, 2], floor: [Math.floor, 1, 1], ceil: [Math.ceil, 1, 1], trunc: [Math.trunc, 1, 1],
  sin: [trig(Math.sin), 1, 1], cos: [trig(Math.cos), 1, 1], tan: [trig(Math.tan), 1, 1],
  asin: [Math.asin, 1, 1], acos: [Math.acos, 1, 1], atan: [Math.atan, 1, 1],
  sinh: [Math.sinh, 1, 1], cosh: [Math.cosh, 1, 1], tanh: [Math.tanh, 1, 1],
  ln: [Math.log, 1, 1], log: [(x, base) => base === undefined ? Math.log10(x) : Math.log(x) / Math.log(base), 1, 2],
  log2: [Math.log2, 1, 1], log10: [Math.log10, 1, 1], exp: [Math.exp, 1, 1],
  min: [Math.min, 1, 20], max: [Math.max, 1, 20], fact: [factorial, 1, 1],
};
FUNCTIONS.arcsin = FUNCTIONS.asin; FUNCTIONS.arccos = FUNCTIONS.acos; FUNCTIONS.arctan = FUNCTIONS.atan;
FUNCTIONS.factorial = FUNCTIONS.fact;
const CONSTANTS = { pi: Math.PI, "π": Math.PI, e: Math.E, tau: 2 * Math.PI, "τ": 2 * Math.PI, phi: (1 + Math.sqrt(5)) / 2, "φ": (1 + Math.sqrt(5)) / 2 };
const WORD_OPS = { of: "of", off: "off", mod: "mod", x: "*", times: "*", plus: "+", minus: "-", percent: "%" };

const NUMBER = /0x[0-9a-f]+|0b[01]+|0o[0-7]+|(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)?(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?/iy;
const WORD = /log2|log10|[a-zπτφ]+/iy;
const SPACE = /\s+/y;

function normalize(source) {
  return String(source ?? "").trim()
    .replace(/^(?:what(?:'s| is)|calculate|calc|compute|solve)\s+/i, "").replace(/^=\s*/, "")
    .replace(/[?=]\s*$/, "").trim()
    .replace(/×|✕/g, "*").replace(/÷/g, "/").replace(/[−–]/g, "-").replace(/\*\*/g, "^")
    .replace(/²/g, "^2").replace(/³/g, "^3").replace(/√/g, "sqrt ")
    .replace(/\bdivided by\b/gi, "/").replace(/\bmultiplied by\b/gi, "*")
    .replace(/\bsquare root of\b/gi, "sqrt ").replace(/\bcube root of\b/gi, "cbrt ");
}

function tokenize(text, ans = null) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    SPACE.lastIndex = i;
    if (SPACE.test(text)) { i = SPACE.lastIndex; continue; }
    const c = text[i];
    NUMBER.lastIndex = i;
    let match = /[\d.]/.test(c) ? NUMBER.exec(text) : null;
    if (match) {
      const raw = match[0];
      const lower = raw.toLowerCase();
      let value, literal = null;
      if (lower.startsWith("0x")) { value = parseInt(lower.slice(2), 16); literal = "hex"; }
      else if (lower.startsWith("0b")) { value = parseInt(lower.slice(2), 2); literal = "binary"; }
      else if (lower.startsWith("0o")) { value = parseInt(lower.slice(2), 8); literal = "octal"; }
      else { value = Number(raw.replace(/,/g, "")); if (/e/i.test(raw)) literal = "scientific"; }
      tokens.push({ t: "num", v: value, literal });
      i += raw.length;
      continue;
    }
    WORD.lastIndex = i;
    match = WORD.exec(text);
    if (match) {
      const word = match[0].toLowerCase();
      if (word === "ans" && Number.isFinite(ans)) tokens.push({ t: "num", v: ans, constant: true, ans: true });
      else if (word in FUNCTIONS) tokens.push({ t: "fn", v: word });
      else if (word in CONSTANTS) tokens.push({ t: "num", v: CONSTANTS[word], constant: true });
      else if (word in WORD_OPS) tokens.push(WORD_OPS[word] === "%" ? { t: "op", v: "%" } : { t: "op", v: WORD_OPS[word] });
      else return null;
      i += match[0].length;
      continue;
    }
    if ("+-*/^%!".includes(c)) tokens.push({ t: "op", v: c });
    else if (c === "(" || c === ")" || c === ",") tokens.push({ t: c });
    else if (c === "°") tokens.push({ t: "op", v: "°" });
    else return null;
    i++;
  }
  return tokens;
}

/** A recursive-descent parser (no eval). Values carry `pct` while they are
 * a bare percentage, so "80 + 15%" means 80 plus 15% of 80. */
function parse(tokens) {
  let pos = 0;
  const peek = (offset = 0) => tokens[pos + offset];
  const isOp = (token, ...ops) => token?.t === "op" && ops.includes(token.v);
  const fail = () => { throw new Error("syntax"); };
  const startsOperand = token => token && (token.t === "num" || token.t === "(" || token.t === "fn");

  function call(name) {
    const [fn, min, max] = FUNCTIONS[name];
    const args = [];
    if (peek()?.t === "(") {
      pos++;
      args.push(expression().v);
      while (peek()?.t === ",") { pos++; args.push(expression().v); }
      if (peek()?.t !== ")") fail();
      pos++;
    } else args.push(power().v);
    if (args.length < min || args.length > max) fail();
    return fn(...args);
  }
  function primary() {
    const token = tokens[pos++];
    if (!token) fail();
    if (token.t === "num") return { v: token.v };
    if (token.t === "(") {
      const value = expression();
      if (peek()?.t !== ")") fail();
      pos++;
      return { v: value.v };
    }
    if (token.t === "fn") return { v: call(token.v) };
    return fail();
  }
  function postfix() {
    let value = primary();
    for (;;) {
      const token = peek();
      if (isOp(token, "!")) { pos++; value = { v: factorial(value.v) }; }
      else if (isOp(token, "°")) { pos++; value = { v: value.v * Math.PI / 180 }; }
      // 15% → 0.15, unless % is a modulo between two operands (10 % 3).
      else if (isOp(token, "%") && !startsOperand(peek(1))) { pos++; value = { v: value.v / 100, pct: true }; }
      else return value;
    }
  }
  function power() {
    const base = postfix();
    if (isOp(peek(), "^")) { pos++; return { v: base.v ** unary().v }; }
    return base;
  }
  function unary() {
    if (isOp(peek(), "-")) { pos++; const value = unary(); return { v: -value.v, pct: value.pct }; }
    if (isOp(peek(), "+")) { pos++; return unary(); }
    return power();
  }
  function term() {
    let value = unary();
    for (;;) {
      const token = peek();
      if (isOp(token, "*", "/", "%", "mod", "of", "off")) {
        pos++;
        const right = unary();
        switch (token.v) {
          case "*": case "of": value = { v: value.v * right.v }; break;
          case "/": value = { v: value.v / right.v }; break;
          // 20% off 80 → 64
          case "off": value = { v: right.v * (1 - value.v) }; break;
          default: value = { v: value.v % right.v };
        }
      } else if (token && (token.t === "(" || token.t === "fn" || (token.t === "num" && (token.constant || tokens[pos - 1]?.t === ")")))) {
        value = { v: value.v * unary().v }; // 2pi, 3(4+1), (1+2)(3+4), 2 sqrt 9
      } else return value;
    }
  }
  function expression() {
    let value = term();
    while (isOp(peek(), "+", "-")) {
      const op = tokens[pos++].v;
      const right = term();
      const amount = right.pct ? value.v * right.v : right.v;
      value = { v: op === "+" ? value.v + amount : value.v - amount };
    }
    return value;
  }
  const value = expression();
  if (pos !== tokens.length) fail();
  return value.v;
}

// Shapes that read as numbers but aren't sums: dates, phone numbers.
const NOT_MATH = /^(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}\/\d{2,4}|\(?\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}|\d{3}-\d{4}|\d{1,2}:\d{2}(?::\d{2})?)$/;
const BASES = { hex: 16, hexadecimal: 16, binary: 2, bin: 2, octal: 8, oct: 8, decimal: 10, dec: 10 };
const BASE_PREFIX = { 16: "0x", 2: "0b", 8: "0o" };

/** Arithmetic: { value, expression, base? } or null. A lone number isn't a
 * calculation, except a hex, binary, octal or scientific literal, which
 * shows its decimal value. "255 in hex" answers in that base. */
export function evaluate(source, { ans = null } = {}) {
  let text = normalize(source);
  if (!text || text.length > 200 || NOT_MATH.test(text)) return null;
  let base = null;
  const into = text.match(/\s+(?:in|to|into|as)\s+(hex(?:adecimal)?|bin(?:ary)?|oct(?:al)?|dec(?:imal)?)$/i);
  if (into) { base = BASES[into[1].toLowerCase()]; text = text.slice(0, into.index); }
  const tokens = tokenize(text, ans);
  if (!tokens?.length) return null;
  // A lone number or constant isn't a sum, and neither is "-5" or "(2)".
  const literal = tokens.length === 1 && tokens[0].literal;
  const operand = token => token && (token.t === "num" || token.t === ")");
  const work = tokens.some((token, i) => token.t === "fn" || (token.t === "op" && !(i === 0 && "+-".includes(token.v)))
    || (operand(token) && (tokens[i + 1]?.t === "num" || tokens[i + 1]?.t === "(" || tokens[i + 1]?.t === "fn")));
  if (!base && !literal && !work) return null;
  let value;
  try { value = parse(tokens); } catch { return null; }
  if (!Number.isFinite(value)) return null;
  if (base && base !== 10 && !Number.isInteger(value)) return null;
  return { value, expression: text.trim(), base: base ?? (tokens.length === 1 && tokens[0].literal !== "scientific" ? 10 : null) };
}

/** Just the number, for callers that don't need the rest. */
export function calculate(source, options) {
  return evaluate(source, options)?.value ?? null;
}

/** The answer as Search shows it: { title, detail, copy } or null. */
export function calculation(source, options) {
  const result = evaluate(source, options);
  if (!result) return null;
  const { value, expression, base } = result;
  if (base && base !== 10) {
    const digits = Math.abs(value).toString(base).toUpperCase();
    const text = `${value < 0 ? "-" : ""}${BASE_PREFIX[base]}${base === 16 ? digits : digits.toLowerCase()}`;
    return { title: text, detail: `${expression} in ${base === 16 ? "hex" : base === 2 ? "binary" : "octal"}`, copy: text };
  }
  return { title: formatNumber(value), detail: `${expression} =`, copy: plainNumber(value) };
}

// MARK: Units

/* Each unit: category, size in the category's base unit (or a pair of
 * functions for temperature), the label shown, and every name it goes by.
 * Case matters only where it changes the meaning (MB and Mb). */
const UNITS = new Map();
const LOWER = new Map();
function unit(category, size, label, ...names) {
  const entry = { category, size, label };
  for (const name of [label, ...names]) {
    UNITS.set(name, entry);
    if (!LOWER.has(name.toLowerCase())) LOWER.set(name.toLowerCase(), entry);
  }
}
const plural = word => [word, `${word}s`];

// Length (metres)
unit("length", 1, "m", ...plural("meter"), ...plural("metre"));
unit("length", 1000, "km", ...plural("kilometer"), ...plural("kilometre"));
unit("length", 0.01, "cm", ...plural("centimeter"), ...plural("centimetre"));
unit("length", 0.001, "mm", ...plural("millimeter"), ...plural("millimetre"));
unit("length", 1e-6, "µm", "um", ...plural("micrometer"), ...plural("micron"));
unit("length", 1e-9, "nm", ...plural("nanometer"), ...plural("nanometre"));
unit("length", 1609.344, "mi", ...plural("mile"));
unit("length", 0.9144, "yd", ...plural("yard"));
unit("length", 0.3048, "ft", "foot", "feet", "'");
unit("length", 0.0254, "in", "inch", "inches", "\"");
unit("length", 1852, "nmi", "nautical mile", "nautical miles");
unit("length", 9.4607304725808e15, "ly", "light year", "light years", "lightyear", "lightyears");
unit("length", 149597870700, "au", "astronomical unit", "astronomical units");
// Mass (kilograms)
unit("mass", 1, "kg", ...plural("kilogram"), "kilo", "kilos");
unit("mass", 0.001, "g", ...plural("gram"), "gr");
unit("mass", 1e-6, "mg", ...plural("milligram"));
unit("mass", 1e-9, "µg", "ug", "mcg", ...plural("microgram"));
unit("mass", 1000, "t", ...plural("tonne"), "metric ton", "metric tons");
unit("mass", 907.18474, "ton", "tons", "short ton", "short tons");
unit("mass", 0.45359237, "lb", "lbs", ...plural("pound"));
unit("mass", 0.028349523125, "oz", ...plural("ounce"));
unit("mass", 6.35029318, "st", "stone", "stones");
// Volume (litres)
unit("volume", 1, "L", "l", ...plural("liter"), ...plural("litre"));
unit("volume", 0.001, "mL", "ml", ...plural("milliliter"), ...plural("millilitre"));
unit("volume", 0.1, "dL", "dl", ...plural("deciliter"), ...plural("decilitre"));
unit("volume", 0.01, "cL", "cl", ...plural("centiliter"), ...plural("centilitre"));
unit("volume", 1000, "m³", "m3", "cubic meter", "cubic meters", "cubic metre", "cubic metres");
unit("volume", 0.001, "cm³", "cm3", "cc", "cubic centimeter", "cubic centimeters");
unit("volume", 3.785411784, "gal", ...plural("gallon"));
unit("volume", 0.946352946, "qt", ...plural("quart"));
unit("volume", 0.473176473, "pt", ...plural("pint"));
unit("volume", 0.2365882365, "cup", "cups");
unit("volume", 0.0295735295625, "fl oz", "floz", "fl. oz", "fluid ounce", "fluid ounces");
unit("volume", 0.01478676478125, "tbsp", ...plural("tablespoon"), "tbs");
unit("volume", 0.00492892159375, "tsp", ...plural("teaspoon"));
unit("volume", 28.316846592, "ft³", "ft3", "cubic foot", "cubic feet");
// Area (square metres)
unit("area", 1, "m²", "m2", "sq m", "square meter", "square meters", "square metre", "square metres");
unit("area", 1e6, "km²", "km2", "sq km", "square kilometer", "square kilometers", "square kilometre", "square kilometres");
unit("area", 1e-4, "cm²", "cm2", "sq cm", "square centimeter", "square centimeters");
unit("area", 1e-6, "mm²", "mm2", "sq mm", "square millimeter", "square millimeters");
unit("area", 0.09290304, "ft²", "ft2", "sq ft", "sqft", "square foot", "square feet");
unit("area", 0.00064516, "in²", "in2", "sq in", "square inch", "square inches");
unit("area", 0.83612736, "yd²", "yd2", "sq yd", "square yard", "square yards");
unit("area", 2589988.110336, "mi²", "mi2", "sq mi", "square mile", "square miles");
unit("area", 4046.8564224, "acres", "acre", "ac");
unit("area", 10000, "ha", ...plural("hectare"));
// Speed (metres per second)
unit("speed", 1, "m/s", "mps", "meters per second", "metres per second");
unit("speed", 1000 / 3600, "km/h", "kph", "kmh", "kmph", "kilometers per hour", "kilometres per hour");
unit("speed", 1609.344 / 3600, "mph", "mi/h", "miles per hour");
unit("speed", 1852 / 3600, "kn", "kt", ...plural("knot"));
unit("speed", 0.3048, "ft/s", "fps", "feet per second");
// Data (bytes). MB is a megabyte, Mb a megabit; lowercase means bytes.
unit("data", 1, "B", "byte", "bytes");
unit("data", 1 / 8, "bit", "bits");
for (const [prefix, power, name] of [["k", 1, "kilo"], ["M", 2, "mega"], ["G", 3, "giga"], ["T", 4, "tera"], ["P", 5, "peta"]]) {
  const upper = prefix.toUpperCase();
  unit("data", 1000 ** power, `${upper}B`, `${prefix}B`, ...plural(`${name}byte`));
  unit("data", 1000 ** power / 8, `${upper}b`, `${prefix}bit`, `${upper}bit`, ...plural(`${name}bit`));
  unit("data", 1024 ** power, `${upper}iB`, `${prefix}iB`, ...plural(`${name.slice(0, 2)}bibyte`));
}
// Time (seconds)
unit("time", 1e-3, "ms", "millisecond", "milliseconds");
unit("time", 1, "s", "sec", "secs", ...plural("second"));
unit("time", 60, "min", "mins", ...plural("minute"));
unit("time", 3600, "h", "hr", "hrs", ...plural("hour"));
unit("time", 86400, "days", "day", "d");
unit("time", 604800, "weeks", "week", "wk", "wks");
unit("time", 2629746, "months", "month", "mo");
unit("time", 31556952, "years", "year", "yr", "yrs");
unit("time", 315569520, "decades", "decade");
// Energy (joules)
unit("energy", 1, "J", ...plural("joule"));
unit("energy", 1000, "kJ", ...plural("kilojoule"));
unit("energy", 1e6, "MJ", ...plural("megajoule"));
unit("energy", 4.184, "cal", ...plural("calorie"));
unit("energy", 4184, "kcal", ...plural("kilocalorie"), "Cal");
unit("energy", 3600, "Wh", ...plural("watt hour"), "watt-hour", "watt-hours");
unit("energy", 3.6e6, "kWh", ...plural("kilowatt hour"), "kilowatt-hour", "kilowatt-hours");
unit("energy", 1055.05585262, "BTU", "btu", "btus");
unit("energy", 1.602176634e-19, "eV", ...plural("electronvolt"));
// Temperature (converted through Celsius)
const TEMPERATURE = { C: [c => c, c => c], F: [f => (f - 32) * 5 / 9, c => c * 9 / 5 + 32], K: [k => k - 273.15, c => c + 273.15] };
unit("temperature", "C", "°C", "c", "celsius", "centigrade", "degrees c", "degrees celsius", "deg c", "℃");
unit("temperature", "F", "°F", "f", "fahrenheit", "degrees f", "degrees fahrenheit", "deg f", "℉");
unit("temperature", "K", "K", "k", "kelvin", "kelvins");

function findUnit(name) {
  const clean = String(name ?? "").trim().replace(/\.$/, "").replace(/\s+/g, " ");
  if (!clean) return null;
  return UNITS.get(clean) ?? LOWER.get(clean.toLowerCase()) ?? null;
}

const SEPARATOR = /\s+(?:to|in|into|as|->|→|=)(?=\s)/gi;
const PLAIN_AMOUNT = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?(?:e[+-]?\d+)?$/i;

/** "5 km", "5km", "1/2 cup", "1.5e3 m", "100°F": the longest known unit
 * at the end, and the amount before it. */
function amountAndUnit(text) {
  for (let i = 1; i < text.length; i++) {
    if (/[\d\s(]/.test(text[i]) || !/[\d\s)πe]/i.test(text[i - 1])) continue;
    const found = findUnit(text.slice(i));
    if (!found) continue;
    const amountText = text.slice(0, i).trim();
    const amount = PLAIN_AMOUNT.test(amountText) && /\d/.test(amountText) ? Number(amountText.replace(/,/g, "")) : calculate(amountText);
    if (amount !== null && Number.isFinite(amount)) return { amount, unit: found };
  }
  return null;
}
const withUnit = (amount, unit) => unit.category === "temperature" ? `${formatAmount(amount)}${unit.label === "K" ? " K" : unit.label}` : `${formatAmount(amount)} ${unit.label}`;

/** "5 km to mi", "72 f in c", "2 cups to ml", "1 GiB in MB": the amount
 * converted, or null. */
export function convertUnits(text) {
  const query = String(text ?? "").trim().replace(/\?$/, "");
  if (query.length > 120 || !/\d/.test(query)) return null;
  for (const separator of query.matchAll(SEPARATOR)) {
    const left = query.slice(0, separator.index).trim();
    const right = query.slice(separator.index + separator[0].length).trim();
    const to = findUnit(right);
    if (!to) continue;
    const found = amountAndUnit(left);
    if (!found || found.unit.category !== to.category) continue;
    const { amount, unit: from } = found;
    const value = from.category === "temperature"
      ? TEMPERATURE[to.size][1](TEMPERATURE[from.size][0](amount))
      : amount * from.size / to.size;
    if (!Number.isFinite(value)) continue;
    return { value, category: from.category, from: withUnit(amount, from), to: withUnit(value, to), unit: to.label };
  }
  return null;
}

// MARK: Time zones

export const CITIES = {
  "new york": "America/New_York", nyc: "America/New_York", boston: "America/New_York", miami: "America/New_York", atlanta: "America/New_York",
  washington: "America/New_York", toronto: "America/Toronto", montreal: "America/Toronto",
  chicago: "America/Chicago", dallas: "America/Chicago", houston: "America/Chicago", austin: "America/Chicago", denver: "America/Denver", phoenix: "America/Phoenix",
  "los angeles": "America/Los_Angeles", la: "America/Los_Angeles", "san francisco": "America/Los_Angeles", sf: "America/Los_Angeles",
  seattle: "America/Los_Angeles", portland: "America/Los_Angeles", vancouver: "America/Vancouver", anchorage: "America/Anchorage",
  honolulu: "Pacific/Honolulu", hawaii: "Pacific/Honolulu",
  "mexico city": "America/Mexico_City", "sao paulo": "America/Sao_Paulo", "são paulo": "America/Sao_Paulo", "buenos aires": "America/Argentina/Buenos_Aires",
  london: "Europe/London", uk: "Europe/London", dublin: "Europe/Dublin", lisbon: "Europe/Lisbon", paris: "Europe/Paris", berlin: "Europe/Berlin",
  madrid: "Europe/Madrid", barcelona: "Europe/Madrid", rome: "Europe/Rome", milan: "Europe/Rome", amsterdam: "Europe/Amsterdam", brussels: "Europe/Brussels",
  zurich: "Europe/Zurich", vienna: "Europe/Vienna", prague: "Europe/Prague", warsaw: "Europe/Warsaw", copenhagen: "Europe/Copenhagen",
  oslo: "Europe/Oslo", stockholm: "Europe/Stockholm", helsinki: "Europe/Helsinki", kyiv: "Europe/Kyiv", kiev: "Europe/Kyiv",
  athens: "Europe/Athens", istanbul: "Europe/Istanbul", moscow: "Europe/Moscow", cairo: "Africa/Cairo", lagos: "Africa/Lagos",
  johannesburg: "Africa/Johannesburg", nairobi: "Africa/Nairobi", dubai: "Asia/Dubai", "tel aviv": "Asia/Jerusalem", jerusalem: "Asia/Jerusalem",
  mumbai: "Asia/Kolkata", delhi: "Asia/Kolkata", "new delhi": "Asia/Kolkata", bangalore: "Asia/Kolkata", bengaluru: "Asia/Kolkata", india: "Asia/Kolkata",
  karachi: "Asia/Karachi", dhaka: "Asia/Dhaka", bangkok: "Asia/Bangkok", jakarta: "Asia/Jakarta", "ho chi minh city": "Asia/Ho_Chi_Minh",
  singapore: "Asia/Singapore", "kuala lumpur": "Asia/Kuala_Lumpur", manila: "Asia/Manila",
  "hong kong": "Asia/Hong_Kong", shanghai: "Asia/Shanghai", beijing: "Asia/Shanghai", shenzhen: "Asia/Shanghai", taipei: "Asia/Taipei",
  seoul: "Asia/Seoul", tokyo: "Asia/Tokyo", osaka: "Asia/Tokyo", japan: "Asia/Tokyo", sydney: "Australia/Sydney",
  melbourne: "Australia/Melbourne", brisbane: "Australia/Brisbane", perth: "Australia/Perth", auckland: "Pacific/Auckland", utc: "UTC", gmt: "UTC",
};
// Abbreviations name the zone people mean (PST in July still means Pacific time).
const ZONES = {
  pst: "America/Los_Angeles", pdt: "America/Los_Angeles", pt: "America/Los_Angeles", pacific: "America/Los_Angeles",
  mst: "America/Denver", mdt: "America/Denver", mt: "America/Denver", mountain: "America/Denver",
  cst: "America/Chicago", cdt: "America/Chicago", ct: "America/Chicago", central: "America/Chicago",
  est: "America/New_York", edt: "America/New_York", et: "America/New_York", eastern: "America/New_York",
  akst: "America/Anchorage", hst: "Pacific/Honolulu", bst: "Europe/London", wet: "Europe/Lisbon", cet: "Europe/Paris", cest: "Europe/Paris",
  eet: "Europe/Athens", eest: "Europe/Athens", msk: "Europe/Moscow", ist: "Asia/Kolkata", sgt: "Asia/Singapore", hkt: "Asia/Hong_Kong",
  jst: "Asia/Tokyo", kst: "Asia/Seoul", aest: "Australia/Sydney", aedt: "Australia/Sydney", awst: "Australia/Perth", nzst: "Pacific/Auckland",
  nzdt: "Pacific/Auckland", utc: "UTC", gmt: "UTC", z: "UTC",
};

const zoneCache = new Map();
/** A place, abbreviation or IANA name → { zone, name }, or null. "here"
 * and "local" are this Mac's zone. */
export function findZone(text, localZone = null) {
  const key = String(text ?? "").trim().toLowerCase().replace(/\s+time$/, "").replace(/\s+/g, " ");
  if (!key) return null;
  if (key === "here" || key === "local" || key === "my time") return localZone ? { zone: localZone, name: "your time" } : null;
  const zone = CITIES[key] ?? ZONES[key];
  if (zone) return { zone, name: CITIES[key] ? (key.length <= 3 ? key.toUpperCase() : key.replace(/\b\p{L}/gu, c => c.toUpperCase())) : key.toUpperCase() };
  if (/^[a-z]+\/[a-z_/]+$/i.test(key)) {
    let valid = zoneCache.get(key);
    if (valid === undefined) {
      try { valid = new Intl.DateTimeFormat("en-US", { timeZone: text.trim() }).resolvedOptions().timeZone; } catch { valid = null; }
      zoneCache.set(key, valid);
    }
    if (valid) return { zone: valid, name: valid.split("/").pop().replace(/_/g, " ") };
  }
  return null;
}

const partsCache = new Map();
function zoneParts(zone, date) {
  let format = partsCache.get(zone);
  if (!format) partsCache.set(zone, format = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23",
    year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }));
  const parts = {};
  for (const part of format.formatToParts(date)) parts[part.type] = Number(part.value);
  return parts;
}
function offsetAt(zone, instant) {
  const p = zoneParts(zone, new Date(instant));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - Math.floor(instant / 1000) * 1000;
}
/** The instant when the clock in `zone` reads `hour:minute` on its current day. */
function instantAt(zone, hour, minute, now) {
  const today = zoneParts(zone, now);
  const wall = Date.UTC(today.year, today.month - 1, today.day, hour, minute);
  let instant = wall - offsetAt(zone, wall);
  instant = wall - offsetAt(zone, instant);
  return instant;
}

const clock = (zone, date) => new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(date);
const weekday = (zone, date) => new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "long", month: "short", day: "numeric" }).format(date);

const TIME = /^(noon|midnight|(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?)\s+/i;

/** "time in tokyo", "3pm PST in Tokyo", "15:30 london to new york",
 * "9am in paris" (from here): { title, detail, copy } or null. */
export function zoneTime(text, now = new Date(), localZone = null) {
  const query = String(text ?? "").trim().replace(/\?$/, "");
  if (query.length > 80) return null;
  const lower = query.toLowerCase();
  let match = lower.match(/^(?:what(?:'s| is) the )?(?:current )?time (?:is it )?in (.+)$/) ?? lower.match(/^(?:what time is it in|time in|time) (.+)$/) ?? lower.match(/^(.+) time$/);
  const place = match && findZone(match[1], localZone);
  if (place && place.name !== "your time") {
    const time = clock(place.zone, now);
    return { title: time, detail: `${place.name} · ${weekday(place.zone, now)}`, copy: time, zone: place.zone, place: place.name, day: weekday(place.zone, now) };
  }
  const time = lower.match(TIME);
  if (!time) return null;
  let hour, minute = Number(time[3] ?? 0);
  if (time[1] === "noon") hour = 12;
  else if (time[1] === "midnight") hour = 0;
  else {
    hour = Number(time[2]);
    const meridiem = time[4]?.[0];
    if (!meridiem && !time[3]) return null; // "3 london to paris" isn't a time
    if (meridiem && (hour < 1 || hour > 12)) return null;
    if (meridiem === "p" && hour !== 12) hour += 12;
    if (meridiem === "a" && hour === 12) hour = 0;
  }
  if (hour > 23 || minute > 59) return null;
  const rest = lower.slice(time[0].length);
  for (const separator of rest.matchAll(/(?:^|\s+)(?:in|to|into|as)(?=\s)/g)) {
    const fromText = rest.slice(0, separator.index).trim();
    const toText = rest.slice(separator.index + separator[0].length).trim();
    const from = fromText ? findZone(fromText, localZone) : localZone ? { zone: localZone, name: "your time" } : null;
    const to = findZone(toText, localZone);
    if (!from || !to) continue;
    const instant = new Date(instantAt(from.zone, hour, minute, now));
    const result = clock(to.zone, instant);
    const source = clock(from.zone, instant);
    const fromDay = zoneParts(from.zone, instant), toDay = zoneParts(to.zone, instant);
    const shift = Math.round((Date.UTC(toDay.year, toDay.month - 1, toDay.day) - Date.UTC(fromDay.year, fromDay.month - 1, fromDay.day)) / 86_400_000);
    const day = shift > 0 ? " · next day" : shift < 0 ? " · previous day" : "";
    return { title: result, detail: `${source} ${from.name} in ${to.name}${day}`, copy: result };
  }
  return null;
}

// MARK: Dates

const DAY = 86_400_000;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const startOfDay = date => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const longDate = date => date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
const isoDate = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const monthIndex = word => word.length >= 3 ? MONTHS.findIndex(name => name.startsWith(word)) : -1;
const DAY_WORDS = { christmas: [11, 25], "christmas day": [11, 25], "new year": [0, 1], "new year's": [0, 1], "new years": [0, 1], "new year's day": [0, 1], halloween: [9, 31], "valentine's day": [1, 14], "valentines day": [1, 14] };

/** "dec 25", "25 december", "2027-01-31", "12/25", "today", "tomorrow":
 * { date, year } (year true when given), or null. */
export function parseDate(text, now = new Date()) {
  const query = String(text ?? "").trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/, "$1").replace(/,/g, " ").replace(/\s+/g, " ");
  if (query === "today" || query === "now") return { date: startOfDay(now), year: true };
  if (query === "tomorrow") return { date: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1), year: true };
  if (query === "yesterday") return { date: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1), year: true };
  if (DAY_WORDS[query]) return { date: new Date(now.getFullYear(), ...DAY_WORDS[query]), year: false };
  let match = query.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) return valid(Number(match[1]), Number(match[2]) - 1, Number(match[3]), true);
  match = query.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/);
  if (match) return valid(match[3] ? Number(match[3].length === 2 ? `20${match[3]}` : match[3]) : now.getFullYear(), Number(match[1]) - 1, Number(match[2]), !!match[3]);
  match = query.match(/^([a-z]+)\.? (\d{1,2})(?: (\d{4}))?$/);
  if (match && monthIndex(match[1]) >= 0) return valid(match[3] ? Number(match[3]) : now.getFullYear(), monthIndex(match[1]), Number(match[2]), !!match[3]);
  match = query.match(/^(\d{1,2}) ([a-z]+)\.?(?: (\d{4}))?$/);
  if (match && monthIndex(match[2]) >= 0) return valid(match[3] ? Number(match[3]) : now.getFullYear(), monthIndex(match[2]), Number(match[1]), !!match[3]);
  return null;
  function valid(year, month, day, hasYear) {
    const date = new Date(year, month, day);
    return date.getMonth() === month && date.getDate() === day ? { date, year: hasYear } : null;
  }
}

const UNIT_WORDS = { d: "day", day: "day", days: "day", w: "week", wk: "week", week: "week", weeks: "week", month: "month", months: "month", mo: "month", y: "year", yr: "year", year: "year", years: "year" };
function shift(date, amount, kind) {
  const next = new Date(date);
  if (kind === "day") next.setDate(next.getDate() + amount);
  else if (kind === "week") next.setDate(next.getDate() + amount * 7);
  else if (kind === "month") next.setMonth(next.getMonth() + amount);
  else next.setFullYear(next.getFullYear() + amount);
  return next;
}
const count = (n, word) => `${formatNumber(n)} ${word}${Math.abs(n) === 1 ? "" : "s"}`;

/** "days until dec 25", "days since jan 1", "weeks until christmas",
 * "days between jan 1 and mar 1", "today + 45 days", "45 days from now",
 * "3 weeks ago", "in 10 days", "dec 25 + 2 weeks". */
export function dateMath(text, now = new Date()) {
  const query = String(text ?? "").trim().toLowerCase().replace(/\?$/, "");
  if (query.length > 80 || !/\d|today|now|tomorrow|christmas|year|halloween|valentine/.test(query)) return null;
  const today = startOfDay(now);
  let match = query.match(/^(?:how many )?(days|weeks|months) (until|till|til|to|before|since|from) (.+?)(?: (?:is it|are there|left))?$/);
  if (match) {
    const target = parseDate(match[3], now);
    if (!target) return null;
    const since = match[2] === "since" || match[2] === "from";
    let date = target.date;
    if (!target.year && !since && date < today) date = new Date(date.getFullYear() + 1, date.getMonth(), date.getDate());
    if (!target.year && since && date > today) date = new Date(date.getFullYear() - 1, date.getMonth(), date.getDate());
    const days = Math.round((startOfDay(date) - today) / DAY) * (since ? -1 : 1);
    const unitName = match[1].slice(0, -1);
    const value = unitName === "day" ? days : unitName === "week" ? days / 7 : days / 30.436875;
    const shown = Math.round(value * 10) / 10;
    return { title: count(shown, unitName), detail: `${since ? "Since" : "Until"} ${longDate(date)}`, copy: String(shown) };
  }
  match = query.match(/^(?:how many )?days between (.+?) and (.+)$/);
  if (match) {
    const a = parseDate(match[1], now), b = parseDate(match[2], now);
    if (!a || !b) return null;
    const days = Math.round(Math.abs(startOfDay(b.date) - startOfDay(a.date)) / DAY);
    return { title: count(days, "day"), detail: `${longDate(a.date)} to ${longDate(b.date)}`, copy: String(days) };
  }
  match = query.match(/^(.+?)\s*([+-])\s*(\d+)\s*([a-z]+)$/);
  if (match && UNIT_WORDS[match[4]]) {
    const base = parseDate(match[1], now);
    if (!base) return null;
    const date = shift(base.date, Number(match[3]) * (match[2] === "-" ? -1 : 1), UNIT_WORDS[match[4]]);
    return { title: longDate(date), detail: `${match[1]} ${match[2]} ${count(Number(match[3]), UNIT_WORDS[match[4]])}`, copy: isoDate(date) };
  }
  match = query.match(/^(?:in )?(\d+)\s*([a-z]+)(?: (from (?:now|today)|after today|ago|before today|from (.+)))?$/);
  if (match && UNIT_WORDS[match[2]] && (match[3] || query.startsWith("in "))) {
    const back = /ago|before/.test(match[3] ?? "");
    const base = match[4] ? parseDate(match[4], now) : { date: today };
    if (!base) return null;
    const amount = Number(match[1]);
    const date = shift(base.date, back ? -amount : amount, UNIT_WORDS[match[2]]);
    return { title: longDate(date), detail: `${count(amount, UNIT_WORDS[match[2]])} ${back ? "before" : "after"} ${match[4] ?? "today"}`, copy: isoDate(date) };
  }
  return null;
}

// MARK: Colours

const clamp = (value, max) => Math.max(0, Math.min(max, value));
function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360; s /= 100; l /= 100;
  const k = n => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)].map(value => Math.round(value * 255));
}

/** "#ff8800", "#f80", "#ff880080", "rgb(255 136 0)", "hsl(32, 100%, 50%)":
 * { hex, rgb, hsl, alpha } or null. A bare word ("facade") isn't a colour. */
export function colorValue(text) {
  const query = String(text ?? "").trim().toLowerCase();
  if (query.length > 60) return null;
  let r, g, b, alpha = 1;
  let match = query.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/);
  if (match) {
    let hex = match[1];
    if (hex.length <= 4) hex = [...hex].map(c => c + c).join("");
    [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
    if (hex.length === 8) alpha = parseInt(hex.slice(6), 16) / 255;
  } else if ((match = query.match(/^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*(?:[,/]\s*([\d.]+)(%?)\s*)?\)$/))) {
    [r, g, b] = match.slice(1, 4).map(Number);
    if ([r, g, b].some(value => value > 255)) return null;
    if (match[4] !== undefined) alpha = clamp(Number(match[4]) / (match[5] ? 100 : 1), 1);
  } else if ((match = query.match(/^hsla?\(\s*(-?[\d.]+)(?:deg)?\s*[, ]\s*([\d.]+)%\s*[, ]\s*([\d.]+)%\s*(?:[,/]\s*([\d.]+)(%?)\s*)?\)$/))) {
    const [h, s, l] = match.slice(1, 4).map(Number);
    if (s > 100 || l > 100) return null;
    [r, g, b] = hslToRgb(h, s, l);
    if (match[4] !== undefined) alpha = clamp(Number(match[4]) / (match[5] ? 100 : 1), 1);
  } else return null;
  const hex = `#${[r, g, b].map(value => value.toString(16).padStart(2, "0")).join("")}`;
  const [rn, gn, bn] = [r, g, b].map(value => value / 255);
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
    h *= 60;
  }
  const a = Math.round(alpha * 100) / 100;
  return {
    hex: a < 1 ? `${hex}${Math.round(alpha * 255).toString(16).padStart(2, "0")}` : hex,
    rgb: a < 1 ? `rgba(${r}, ${g}, ${b}, ${a})` : `rgb(${r}, ${g}, ${b})`,
    hsl: a < 1 ? `hsla(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%, ${a})` : `hsl(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`,
    alpha: a,
  };
}

// MARK: History

/** Chained results: in the calculator, an expression that starts with an
 * operator ("+ 5", "× 2", "/ 3") continues from the previous answer, and
 * "ans" names it anywhere ("ans^2 + 1"). Returns { expression, ans }. */
export function chainExpression(expression, history) {
  const previous = Array.isArray(history) ? history.find(entry => entry && Number.isFinite(Number(entry.copy))) : null;
  const ans = previous ? Number(previous.copy) : null;
  const text = String(expression ?? "").trim();
  if (ans === null) return { expression: text, ans: null, chained: false };
  if (/^(?:[+*/^×÷✕−–]|-\s)/.test(text)) return { expression: `ans ${text}`, ans, chained: true };
  return { expression: text, ans, chained: /\bans\b/i.test(text) };
}

export const HISTORY_LIMIT = 20;

/** Adds an entry ({ expression, answer, copy, at }) to the front of
 * `history`, replacing an earlier entry for the same expression. */
export function rememberCalculation(history, entry, limit = HISTORY_LIMIT) {
  const list = Array.isArray(history) ? history.filter(item => item && typeof item.expression === "string") : [];
  const expression = String(entry?.expression ?? "").trim().slice(0, 200);
  if (!expression || !entry?.answer) return list.slice(0, limit);
  return [{ expression, answer: String(entry.answer).slice(0, 200), copy: String(entry.copy ?? entry.answer).slice(0, 200), at: entry.at ?? Date.now() },
    ...list.filter(item => item.expression.toLowerCase() !== expression.toLowerCase())].slice(0, limit);
}

// MARK: One answer

/** The calculator's answer as one line of text: { text, value } or null.
 * Lima's runtime runs this same file in JavaScriptCore for ⌘K's Calculator
 * capability, apps connected to Lima (utils_calculate) and Search's instant
 * answer, so every surface gets one engine, with or without a window open. */
export function answer(text, now = new Date(), localZone = null) {
  const query = String(text ?? "").trim();
  if (!query || query.length > 2000) return null;
  const conversion = convertUnits(query);
  if (conversion) return { text: `${conversion.to} (${conversion.from})`, value: conversion.value };
  const time = zoneTime(query, now, localZone);
  if (time) return { text: time.detail ? `${time.title} (${time.detail})` : time.title, value: null };
  const date = dateMath(query, now);
  if (date) return { text: date.detail ? `${date.title} (${String(date.detail).replace(/\s*=$/, "")})` : date.title, value: null };
  const swatch = colorValue(query);
  if (swatch) return { text: `${swatch.hex.toUpperCase()} (${swatch.rgb} · ${swatch.hsl})`, value: null };
  const result = evaluate(query);
  if (!result) return null;
  return { text: calculation(query).copy, value: result.value };
}
