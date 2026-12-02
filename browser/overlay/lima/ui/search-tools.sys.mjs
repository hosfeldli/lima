/* Native inline tools for Universal Search: answers computed on this Mac,
 * instantly and offline, never by an AI call. Pure functions (no Gecko
 * APIs), so `browser/tests` runs them in Node.
 *
 * nativeTool(text) returns one result or null:
 *   { tool, title, value, detail, copy, swatch? }
 * `title` is the big answer, `detail` says what was computed, `copy` is what
 * Enter copies. */

const fmt = (value, digits = 10) => {
  if (!Number.isFinite(value)) return String(value);
  const rounded = Math.abs(value) >= 1e15 || (Math.abs(value) < 1e-6 && value !== 0)
    ? value.toPrecision(8) : Number(value.toPrecision(14));
  return typeof rounded === "string" ? rounded
    : new Intl.NumberFormat("en-US", { maximumFractionDigits: digits }).format(rounded);
};
const plain = value => String(Number.isFinite(value) ? Number(value.toPrecision(14)) : value);

// MARK: Calculator

const FUNCTIONS = {
  sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil,
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  ln: Math.log, log: Math.log10, log2: Math.log2, exp: Math.exp,
};
const CONSTANTS = { pi: Math.PI, π: Math.PI, e: Math.E, tau: 2 * Math.PI };

function tokenize(source) {
  const text = source.replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-").replace(/\*\*/g, "^");
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    let match;
    if ((match = rest.match(/^\s+/))) { i += match[0].length; continue; }
    // 1,050 and 2,100.50: commas only as thousands separators.
    if ((match = rest.match(/^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?|^\.\d+/))) {
      tokens.push({ type: "num", value: Number(match[0].replace(/,/g, "")) });
      i += match[0].length;
      continue;
    }
    if ((match = rest.match(/^(of)\b/i))) { tokens.push({ type: "op", value: "of" }); i += 2; continue; }
    if ((match = rest.match(/^[a-zπ][a-z0-9]*/i))) {
      const word = match[0].toLowerCase();
      if (word in FUNCTIONS) tokens.push({ type: "fn", value: word });
      else if (word in CONSTANTS) tokens.push({ type: "num", value: CONSTANTS[word], constant: true });
      else return null;
      i += match[0].length;
      continue;
    }
    if ("+-*/^%()".includes(rest[0])) { tokens.push({ type: rest[0] === "(" || rest[0] === ")" ? rest[0] : "op", value: rest[0] }); i++; continue; }
    return null;
  }
  return tokens;
}

/** Evaluates arithmetic safely (a recursive-descent parser, no eval). */
export function calculate(source) {
  const tokens = tokenize(String(source ?? ""));
  if (!tokens?.length) return null;
  let pos = 0;
  const peek = () => tokens[pos];
  const take = () => tokens[pos++];
  const isOp = (token, ...ops) => token?.type === "op" && ops.includes(token.value);
  function primary() {
    const token = take();
    if (!token) throw new Error("end");
    if (token.type === "num") return token.value;
    if (token.type === "(") {
      const value = expression();
      if (take()?.type !== ")") throw new Error("paren");
      return value;
    }
    if (token.type === "fn") {
      const argument = peek()?.type === "(" ? primary() : unary();
      return FUNCTIONS[token.value](argument);
    }
    throw new Error("token");
  }
  function postfix() {
    let value = primary();
    // 20% → 0.2, unless % is a modulo between two numbers.
    while (isOp(peek(), "%") && !(tokens[pos + 1] && ["num", "(", "fn"].includes(tokens[pos + 1].type))) { take(); value /= 100; }
    return value;
  }
  function power() {
    const base = postfix();
    if (isOp(peek(), "^")) { take(); return base ** unary(); }
    return base;
  }
  function unary() {
    if (isOp(peek(), "-")) { take(); return -unary(); }
    if (isOp(peek(), "+")) { take(); return unary(); }
    return power();
  }
  function term() {
    let value = unary();
    for (;;) {
      const token = peek();
      if (isOp(token, "*", "/", "%", "of")) {
        take();
        const right = unary();
        value = token.value === "*" || token.value === "of" ? value * right : token.value === "/" ? value / right : value % right;
      } else if (token && (token.type === "(" || token.type === "fn" || (token.type === "num" && token.constant))) {
        value *= unary(); // 2pi, 3(4+1)
      } else return value;
    }
  }
  function expression() {
    let value = term();
    while (isOp(peek(), "+", "-")) {
      const op = take().value;
      const right = term();
      value = op === "+" ? value + right : value - right;
    }
    return value;
  }
  try {
    const value = expression();
    if (pos !== tokens.length || !Number.isFinite(value)) return null;
    // A lone number or constant ("e", "pi") isn't a calculation.
    if (!tokens.some(token => token.type === "op" || token.type === "fn")) return null;
    return value;
  } catch { return null; }
}

// MARK: Unit conversion

const UNITS = {};
const unit = (category, factor, ...names) => { for (const name of names) UNITS[name] = { category, factor, name: names[0] }; };
unit("length", 1, "m", "meter", "meters", "metre", "metres");
unit("length", 1000, "km", "kilometer", "kilometers", "kilometre", "kilometres");
unit("length", 0.01, "cm", "centimeter", "centimeters");
unit("length", 0.001, "mm", "millimeter", "millimeters");
unit("length", 1609.344, "mi", "mile", "miles");
unit("length", 0.9144, "yd", "yard", "yards");
unit("length", 0.3048, "ft", "foot", "feet", "'");
unit("length", 0.0254, "in", "inch", "inches", "\"");
unit("mass", 1, "kg", "kilogram", "kilograms", "kilo", "kilos");
unit("mass", 0.001, "g", "gram", "grams");
unit("mass", 0.45359237, "lb", "lbs", "pound", "pounds");
unit("mass", 0.028349523125, "oz", "ounce", "ounces");
unit("mass", 6.35029318, "st", "stone", "stones");
unit("volume", 1, "l", "liter", "liters", "litre", "litres");
unit("volume", 0.001, "ml", "milliliter", "milliliters");
unit("volume", 3.785411784, "gal", "gallon", "gallons");
unit("volume", 0.946352946, "qt", "quart", "quarts");
unit("volume", 0.2365882365, "cup", "cups");
unit("volume", 0.0295735295625, "fl oz", "floz", "fluid ounce", "fluid ounces");
unit("volume", 0.01478676478125, "tbsp", "tablespoon", "tablespoons");
unit("volume", 0.00492892159375, "tsp", "teaspoon", "teaspoons");
unit("speed", 1, "m/s", "mps");
unit("speed", 1000 / 3600, "km/h", "kph", "kmh");
unit("speed", 1609.344 / 3600, "mph");
unit("speed", 1852 / 3600, "kn", "knot", "knots");
unit("data", 1, "b", "byte", "bytes");
unit("data", 1e3, "kb", "kilobyte", "kilobytes");
unit("data", 1e6, "mb", "megabyte", "megabytes");
unit("data", 1e9, "gb", "gigabyte", "gigabytes");
unit("data", 1e12, "tb", "terabyte", "terabytes");
unit("time", 1, "s", "sec", "secs", "second", "seconds");
unit("time", 60, "min", "mins", "minute", "minutes");
unit("time", 3600, "h", "hr", "hrs", "hour", "hours");
unit("time", 86400, "day", "days");
unit("time", 604800, "week", "weeks", "wk");
const TEMPERATURE = { c: "°C", "°c": "°C", celsius: "°C", f: "°F", "°f": "°F", fahrenheit: "°F", k: "K", kelvin: "K" };

function toCelsius(value, from) { return from === "°F" ? (value - 32) * 5 / 9 : from === "K" ? value - 273.15 : value; }
function fromCelsius(value, to) { return to === "°F" ? value * 9 / 5 + 32 : to === "K" ? value + 273.15 : value; }

/** "5 km to mi", "72 f in c", "2 cups to ml". */
export function convert(text) {
  const match = String(text ?? "").trim().toLowerCase()
    .match(/^(-?\d[\d,]*(?:\.\d+)?|-?\.\d+)\s*([a-z°'"/ ]+?)\s+(?:to|in|into|as|=)\s+([a-z°'"/ ]+)$/);
  if (!match) return null;
  const amount = Number(match[1].replace(/,/g, ""));
  const fromName = match[2].trim(), toName = match[3].trim();
  if (TEMPERATURE[fromName] && TEMPERATURE[toName]) {
    const from = TEMPERATURE[fromName], to = TEMPERATURE[toName];
    const value = fromCelsius(toCelsius(amount, from), to);
    return { value, from: `${fmt(amount)} ${from}`, to: `${fmt(value, 2)} ${to}`, unit: to };
  }
  const from = UNITS[fromName], to = UNITS[toName];
  if (!from || !to || from.category !== to.category) return null;
  const value = amount * from.factor / to.factor;
  return { value, from: `${fmt(amount)} ${from.name}`, to: `${fmt(value, 4)} ${to.name}`, unit: to.name };
}

// MARK: Currency

const CURRENCY_NAMES = {
  usd: "USD", dollar: "USD", dollars: "USD", "$": "USD", "us$": "USD", eur: "EUR", euro: "EUR", euros: "EUR", "€": "EUR",
  gbp: "GBP", pound: "GBP", pounds: "GBP", "£": "GBP", jpy: "JPY", yen: "JPY", "¥": "JPY", chf: "CHF", franc: "CHF", francs: "CHF",
  cad: "CAD", aud: "AUD", nzd: "NZD", cny: "CNY", yuan: "CNY", rmb: "CNY", inr: "INR", rupee: "INR", rupees: "INR", "₹": "INR",
  krw: "KRW", won: "KRW", "₩": "KRW", sek: "SEK", nok: "NOK", dkk: "DKK", pln: "PLN", czk: "CZK", huf: "HUF", ron: "RON",
  try: "TRY", lira: "TRY", mxn: "MXN", peso: "MXN", pesos: "MXN", brl: "BRL", real: "BRL", reais: "BRL", zar: "ZAR", rand: "ZAR",
  sgd: "SGD", hkd: "HKD", thb: "THB", baht: "THB", idr: "IDR", myr: "MYR", php: "PHP", ils: "ILS", shekel: "ILS", isk: "ISK",
};
const CURRENCY = new RegExp(String.raw`^(?:([$€£¥₹₩])\s*)?(-?\d[\d,]*(?:\.\d+)?)\s*([a-z]{3}|[a-z]+|[$€£¥₹₩])?\s+(?:to|in|into|as|=)\s+([a-z]{3}|[a-z]+|[$€£¥₹₩])$`, "i");

/** True when `text` reads as a currency conversion ("100 usd to eur",
 * "$20 in yen"), so rates are worth loading. */
export function looksLikeCurrency(text) {
  const match = String(text ?? "").trim().toLowerCase().match(CURRENCY);
  if (!match) return false;
  const from = CURRENCY_NAMES[match[1] ?? match[3] ?? ""], to = CURRENCY_NAMES[match[4]];
  return !!from && !!to && from !== to;
}

/** "100 usd to eur" with `rates` ({ date, rates: { USD: 1.08, … } }, per
 * one euro, as the European Central Bank publishes them). */
export function currency(text, rates) {
  const match = String(text ?? "").trim().toLowerCase().match(CURRENCY);
  if (!match || !rates?.rates) return null;
  const from = CURRENCY_NAMES[match[1] ?? match[3] ?? ""], to = CURRENCY_NAMES[match[4]];
  if (!from || !to || from === to) return null;
  const per = code => code === "EUR" ? 1 : rates.rates[code];
  if (!per(from) || !per(to)) return null;
  const amount = Number(match[2].replace(/,/g, ""));
  const value = amount / per(from) * per(to);
  const money = (number, code) => new Intl.NumberFormat("en-US", { style: "currency", currency: code, maximumFractionDigits: code === "JPY" || code === "KRW" ? 0 : 2 }).format(number);
  return { value, from: money(amount, from), to: money(value, to), date: rates.date, code: to };
}

// MARK: Time zones and dates

export const CITIES = {
  "new york": "America/New_York", nyc: "America/New_York", boston: "America/New_York", miami: "America/New_York", toronto: "America/Toronto",
  chicago: "America/Chicago", dallas: "America/Chicago", houston: "America/Chicago", denver: "America/Denver", phoenix: "America/Phoenix",
  "los angeles": "America/Los_Angeles", la: "America/Los_Angeles", "san francisco": "America/Los_Angeles", sf: "America/Los_Angeles",
  seattle: "America/Los_Angeles", vancouver: "America/Vancouver", anchorage: "America/Anchorage", honolulu: "Pacific/Honolulu", hawaii: "Pacific/Honolulu",
  "mexico city": "America/Mexico_City", "sao paulo": "America/Sao_Paulo", "são paulo": "America/Sao_Paulo", "buenos aires": "America/Argentina/Buenos_Aires",
  london: "Europe/London", uk: "Europe/London", dublin: "Europe/Dublin", lisbon: "Europe/Lisbon", paris: "Europe/Paris", berlin: "Europe/Berlin",
  madrid: "Europe/Madrid", rome: "Europe/Rome", amsterdam: "Europe/Amsterdam", zurich: "Europe/Zurich", stockholm: "Europe/Stockholm",
  athens: "Europe/Athens", istanbul: "Europe/Istanbul", moscow: "Europe/Moscow", cairo: "Africa/Cairo", lagos: "Africa/Lagos",
  johannesburg: "Africa/Johannesburg", nairobi: "Africa/Nairobi", dubai: "Asia/Dubai", mumbai: "Asia/Kolkata", delhi: "Asia/Kolkata",
  india: "Asia/Kolkata", bangkok: "Asia/Bangkok", singapore: "Asia/Singapore", "hong kong": "Asia/Hong_Kong", shanghai: "Asia/Shanghai",
  beijing: "Asia/Shanghai", taipei: "Asia/Taipei", seoul: "Asia/Seoul", tokyo: "Asia/Tokyo", japan: "Asia/Tokyo", sydney: "Australia/Sydney",
  melbourne: "Australia/Melbourne", perth: "Australia/Perth", auckland: "Pacific/Auckland", utc: "UTC", gmt: "UTC",
};

/** "time in tokyo", "tokyo time", "what time is it in london". */
export function worldTime(text, now = new Date()) {
  const query = String(text ?? "").trim().toLowerCase().replace(/\?$/, "");
  const match = query.match(/^(?:what(?:'s| is) the )?(?:current )?time (?:is it )?in (.+)$/) ?? query.match(/^(?:what time is it in|time in|time) (.+)$/) ?? query.match(/^(.+) time$/);
  const city = match?.[1]?.trim();
  const zone = city && CITIES[city];
  if (!zone) return null;
  const time = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(now);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "long", month: "short", day: "numeric" }).format(now);
  const name = city.length <= 3 ? city.toUpperCase() : city.replace(/\b\p{L}/gu, c => c.toUpperCase());
  return { time, day, place: name, zone };
}

const DAY = 86_400_000;
const startOfDay = date => new Date(date.getFullYear(), date.getMonth(), date.getDate());

/** "days until dec 25", "30 days from today", "today + 2 weeks". */
export function dateMath(text, now = new Date()) {
  const query = String(text ?? "").trim().toLowerCase();
  let match = query.match(/^(?:how many )?days (?:until|till|to|before) (.+)$/);
  if (match) {
    let target = new Date(`${match[1]} ${now.getFullYear()}`);
    if (Number.isNaN(target.getTime())) target = new Date(match[1]);
    if (Number.isNaN(target.getTime())) return null;
    if (!/\d{4}/.test(match[1]) && startOfDay(target) < startOfDay(now)) target.setFullYear(target.getFullYear() + 1);
    const days = Math.round((startOfDay(target) - startOfDay(now)) / DAY);
    return { title: `${fmt(days)} day${Math.abs(days) === 1 ? "" : "s"}`, detail: `Until ${target.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}`, copy: String(days) };
  }
  match = query.match(/^(?:(today|now)\s*([+-])\s*)?(\d+)\s*(day|days|week|weeks|month|months|year|years)(?:\s+(from|after|before|ago)(?:\s+(?:today|now))?)?$/);
  if (!match || (!match[1] && !match[5])) return null;
  const sign = match[2] === "-" || match[5] === "before" || match[5] === "ago" ? -1 : 1;
  const amount = Number(match[3]) * sign;
  const date = startOfDay(now);
  const kind = match[4].replace(/s$/, "");
  if (kind === "day") date.setDate(date.getDate() + amount);
  else if (kind === "week") date.setDate(date.getDate() + amount * 7);
  else if (kind === "month") date.setMonth(date.getMonth() + amount);
  else date.setFullYear(date.getFullYear() + amount);
  const title = date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  return { title, detail: `${match[3]} ${match[4]} ${sign < 0 ? "before" : "after"} today`, copy: date.toISOString().slice(0, 10) };
}

// MARK: Colors

/** "#ff8800", "#f80", "rgb(255, 136, 0)": the color in hex, RGB and HSL. */
export function color(text) {
  const query = String(text ?? "").trim().toLowerCase();
  let r, g, b;
  let match = query.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (match && query.startsWith("#")) {
    const hex = match[1].length === 3 ? [...match[1]].map(c => c + c).join("") : match[1];
    [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
  } else if ((match = query.match(/^rgba?\(\s*(\d{1,3})\s*,?\s*(\d{1,3})\s*,?\s*(\d{1,3})\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/))) {
    [r, g, b] = match.slice(1, 4).map(Number);
    if ([r, g, b].some(value => value > 255)) return null;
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
  return { hex, rgb: `rgb(${r}, ${g}, ${b})`, hsl: `hsl(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)` };
}

// MARK: Generators

const PASSWORD_ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789-_.!@#$%*";

/** A password from `random(n)` (n cryptographically random bytes). */
export function password(length, random) {
  const size = Math.min(128, Math.max(8, length || 20));
  const out = [];
  // Rejection sampling: no bias toward the alphabet's first characters.
  const limit = 256 - (256 % PASSWORD_ALPHABET.length);
  while (out.length < size) {
    for (const byte of random(size * 2)) {
      if (byte < limit) out.push(PASSWORD_ALPHABET[byte % PASSWORD_ALPHABET.length]);
      if (out.length === size) break;
    }
  }
  return out.join("");
}

export function uuid(random) {
  const bytes = random(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// MARK: Text

/** "upper hello world", "lowercase …", "title case …", "slug …", "count …". */
export function textTool(text) {
  const match = String(text ?? "").match(/^(upper(?:case)?|lower(?:case)?|title(?: case)?|slug(?:ify)?|count|reverse)\s+(.+)$/i);
  if (!match) return null;
  const kind = match[1].toLowerCase(), body = match[2];
  if (kind.startsWith("upper")) return { title: body.toUpperCase(), detail: "Uppercase" };
  if (kind.startsWith("lower")) return { title: body.toLowerCase(), detail: "Lowercase" };
  if (kind.startsWith("title")) return { title: body.toLowerCase().replace(/(^|\s)\p{L}/gu, c => c.toUpperCase()), detail: "Title case" };
  if (kind.startsWith("slug")) return { title: body.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), detail: "Slug" };
  if (kind === "reverse") return { title: [...body].reverse().join(""), detail: "Reversed" };
  const words = body.trim().split(/\s+/).filter(Boolean).length;
  return { title: `${fmt(words)} word${words === 1 ? "" : "s"}, ${fmt([...body].length)} characters`, detail: "Count", copy: String(words) };
}

const shortDate = iso => {
  const date = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
};

// MARK: Entry point

/** The one native answer for `text`, or null. `random(n)` returns n random
 * bytes; `now` is the current time (tests pass fixed values). */
export function nativeTool(text, { random = null, now = new Date(), rates = null } = {}) {
  const query = String(text ?? "").trim();
  if (!query || query.length > 200) return null;
  const money = currency(query, rates);
  if (money) return { tool: "currency", title: money.to, detail: `${money.from} =${money.date ? ` · ${shortDate(money.date)} rate` : ""}`, copy: plain(Math.round(money.value * 100) / 100) };
  const conversion = convert(query);
  if (conversion) return { tool: "convert", title: conversion.to, detail: `${conversion.from} =`, copy: plain(conversion.value) };
  const clock = worldTime(query, now);
  if (clock) return { tool: "time", title: clock.time, detail: `${clock.place} · ${clock.day}`, copy: clock.time };
  const date = dateMath(query, now);
  if (date) return { tool: "date", ...date };
  const swatch = color(query);
  if (swatch) return { tool: "color", title: swatch.hex.toUpperCase(), detail: `${swatch.rgb} · ${swatch.hsl}`, copy: swatch.hex, swatch: swatch.hex };
  if (random) {
    const generate = query.toLowerCase().match(/^(?:generate |new |random )?(password|passphrase|uuid|guid)(?:\s+(\d{1,3}))?$/);
    if (generate?.[1] === "uuid" || generate?.[1] === "guid") {
      const value = uuid(random);
      return { tool: "generate", title: value, detail: "Random UUID", copy: value, mono: true };
    }
    if (generate) {
      const value = password(Number(generate[2]) || 20, random);
      return { tool: "generate", title: value, detail: `Random password · ${value.length} characters`, copy: value, mono: true, secret: true };
    }
  }
  const transformed = textTool(query);
  if (transformed) return { tool: "text", copy: transformed.title, ...transformed };
  const expression = query.replace(/^=\s*/, "");
  const value = calculate(expression);
  if (value !== null) return { tool: "calc", title: fmt(value), detail: `${expression.trim()} =`, copy: plain(value) };
  return null;
}
