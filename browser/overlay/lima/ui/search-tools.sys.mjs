/* Native inline tools for Universal Search: answers computed on this Mac,
 * instantly and offline, never by an AI call. Pure functions (no Gecko
 * APIs), so `browser/tests` runs them in Node.
 *
 * nativeTool(text) returns one result or null:
 *   { tool, title, value, detail, copy, swatch? }
 * `title` is the big answer, `detail` says what was computed, `copy` is what
 * Enter copies. */

import {
  CITIES, calculate, calculation, colorValue, convertUnits, dateMath, evaluate, formatNumber, plainNumber, zoneTime,
} from "./calculator.sys.mjs";
import { quickTransform } from "./formatter.sys.mjs";

export { CITIES, calculate, dateMath, evaluate };
export const convert = convertUnits;
const fmt = (value, digits = 10) => formatNumber(value, digits) ?? String(value);
const plain = value => plainNumber(value) ?? String(value);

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

// MARK: Time zones, dates and colours

/** "time in tokyo": { time, day, place, zone } (kept for older callers). */
export function worldTime(text, now = new Date()) {
  const found = zoneTime(text, now);
  return found?.zone ? { time: found.title, day: found.day, place: found.place, zone: found.zone } : null;
}

export function color(text) {
  return colorValue(text);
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

let localZone;
const hereZone = () => localZone ??= (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return "UTC"; } })();

/** Tools that compute an answer, as opposed to generators and text tools:
 * these go in the calculator's history. */
export const CALCULATING_TOOLS = new Set(["calc", "convert", "currency", "time", "date", "color"]);

/** The one native answer for `text`, or null. `random(n)` returns n random
 * bytes; `now` is the current time (tests pass fixed values). Fast enough
 * for every keystroke, and silent: anything that isn't a question it can
 * answer gives null. */
export function nativeTool(text, { random = null, now = new Date(), rates = null, zone = null, ans = null } = {}) {
  const query = String(text ?? "").trim();
  if (!query || query.length > 2000) return null;
  if (query.length > 200 && !/^(?:sha|md5|base64|b64|url)/i.test(query)) return null;
  // Every answer needs a digit, an operator, a colour or a known phrase.
  const transform = /^(?:sha-?256|sha-?1|sha\d+sum|md5|md5sum|base64|b64|url\s*(?:en|de)code|camel|pascal|snake|kebab|constant|dot|unix|epoch|timestamp)\b/i.test(query) ? quickTransform(query) : null;
  if (transform) return transform;
  if (!/[\d#(%πτφ√^*/]|\b(?:time|noon|midnight)\b|days?\b|weeks?\b|password|passphrase|uuid|guid|\bans\b|^(?:upper|lower|title|slug|count|reverse)/i.test(query)) return null;
  const money = currency(query, rates);
  // Offline before the first rates arrived: say so instead of a wrong or missing answer.
  if (!money && !rates?.rates && looksLikeCurrency(query)) {
    return { tool: "currency", title: "Exchange rates aren't loaded yet", detail: "Lima gets the European Central Bank's daily rates when you're online", copy: null, pending: true };
  }
  if (money) return { tool: "currency", title: money.to, detail: `${money.from} =${money.date ? ` · ${shortDate(money.date)} rate` : ""}`, copy: plain(Math.round(money.value * 100) / 100) };
  const conversion = convertUnits(query);
  if (conversion) return { tool: "convert", title: conversion.to, detail: `${conversion.from} =`, copy: plain(conversion.value) };
  const clock = zoneTime(query, now, zone ?? hereZone());
  if (clock) return { tool: "time", title: clock.title, detail: clock.detail, copy: clock.copy };
  const date = dateMath(query, now);
  if (date) return { tool: "date", ...date };
  const swatch = colorValue(query);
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
  const sum = calculation(query, { ans });
  if (sum) return { tool: "calc", ...sum };
  return null;
}
