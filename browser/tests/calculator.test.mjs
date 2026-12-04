/* The calculator behind Search's inline answer: arithmetic, units, time
 * zones, dates and colours, and silence for anything that isn't a sum.
 *
 *   node --test browser/tests/calculator.test.mjs */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  answer, calculate, calculation, colorValue, convertUnits, dateMath, evaluate, formatNumber, parseDate, plainNumber,
  chainExpression, rememberCalculation, zoneTime,
} from "../overlay/lima/ui/calculator.sys.mjs";
import { CALCULATING_TOOLS, nativeTool } from "../overlay/lima/ui/search-tools.sys.mjs";

const near = (actual, expected, text) => {
  assert.ok(actual !== null && Math.abs(actual - expected) <= Math.max(1e-9, Math.abs(expected) * 1e-9), `${text}: ${actual} ≠ ${expected}`);
};

const ARITHMETIC = [
  // Precedence and parentheses
  ["1 + 2 * 3", 7], ["(1 + 2) * 3", 9], ["2 * (3 + 4) * 5", 70], ["10 - 4 - 3", 3], ["100 / 10 / 2", 5],
  ["2 + 3 * 4 - 6 / 2", 11], ["((2))", null], ["((2 + 3) * (4 - 1))", 15], ["-(3 + 4)", -7], ["3 - -2", 5],
  ["0.1 + 0.2", 0.3], ["7 / 2", 3.5], ["1 / 3 * 3", 1],
  // Powers and roots
  ["2^10", 1024], ["2 ** 8", 256], ["2^3^2", 512], ["-2^2", -4], ["(-2)^2", 4], ["4^0.5", 2], ["10^-2", 0.01],
  ["sqrt(16)", 4], ["sqrt 81", 9], ["√144", 12], ["cbrt(27)", 3], ["3²", 9], ["2³", 8], ["square root of 49", 7],
  // Percentages
  ["15% of 80", 12], ["20% of 150", 30], ["80 + 15%", 92], ["80 - 15%", 68], ["200 * 10%", 20], ["20% off 80", 64],
  ["50%", 0.5], ["10 % 3", 1], ["17 mod 5", 2], ["what is 15% of 80", 12], ["12.5% of 1,000", 125],
  // Constants and functions
  ["pi * 2", 2 * Math.PI], ["2pi", 2 * Math.PI], ["e^2", Math.E ** 2], ["tau / 2", Math.PI], ["sin(0)", 0], ["sin(pi)", 0],
  ["cos(pi)", -1], ["cos(0)", 1], ["tan(pi / 4)", 1], ["sin(90°)", 1], ["log(1000)", 3], ["log(8, 2)", 3], ["ln(e)", 1],
  ["ln(e^3)", 3], ["log2(1024)", 10], ["round(3.14159)", 3], ["round(3.14159, 2)", 3.14], ["floor(4.7)", 4], ["ceil(4.2)", 5],
  ["abs(-12)", 12], ["max(3, 9, 4)", 9], ["min(3, 9, 4)", 3], ["5!", 120], ["10! / 8!", 90], ["exp(0)", 1],
  // Implicit multiplication
  ["3(4 + 1)", 15], ["(1 + 2)(3 + 4)", 21], ["2 sqrt(9)", 6], ["(2)3", 6], ["4pi / pi", 4],
  // Thousands separators and words
  ["1,050 * 2", 2100], ["1,000,000 / 4", 250000], ["2,100 / 2", 1050], ["3 x 4", 12], ["6 times 7", 42], ["9 divided by 3", 3],
  ["5 plus 5", 10], ["10 minus 4", 6], ["= 2 + 2", 4], ["2 + 2 =", 4], ["calculate 6 * 7", 42], ["12 × 3", 36], ["12 ÷ 4", 3], ["8 − 3", 5],
  // Bases and scientific notation
  ["0xff", 255], ["0b1010", 10], ["0o17", 15], ["0xff + 1", 256], ["0b11 * 0b11", 9], ["1.5e3", 1500], ["6.02e23 * 2", 1.204e24],
  ["2e-3 * 1000", 2], ["1e3 + 1", 1001],
];

test("arithmetic follows precedence, percentages, functions and implicit multiplication", () => {
  for (const [text, expected] of ARITHMETIC) {
    if (expected === null) assert.equal(calculate(text), null, text);
    else near(calculate(text), expected, text);
  }
});

const SILENT = [
  "42", "-5", "1,050", "pi", "e", "lima", "github.com", "what is a heat pump?", "furniture deals", "process.exit()",
  "2026-12-02", "555-1234", "(555) 123-4567", "12/25/2026", "12:30", "1.2.3", "2 3", "hello world 2", "sqrt", "1 / 0",
  "sqrt(-1)", "log(0)", "5 +", "(2 + 3", "2 + 3)", "foo(2)", "alert(1)", "constructor", "__proto__", "1,5", "x", "0.1.1",
  "iphone 15 pro", "covid-19", "windows 11", "top 10 movies", "2 kg to mi", "5 apples to oranges", "time in atlantis",
  "3 london to paris", "days until someday", "#zzzzzz", "facade", "rgb(300, 0, 0)",
];

test("anything that isn't a calculation shows no answer", () => {
  for (const text of SILENT) assert.equal(nativeTool(text), null, text);
});

test("answers format with separators and copy plainly", () => {
  assert.equal(calculation("2100 / 2").title, "1,050");
  assert.equal(calculation("2100 / 2").copy, "1050");
  assert.equal(calculation("1,000,000 * 3").title, "3,000,000");
  assert.equal(calculation("0.1 + 0.2").title, "0.3");
  assert.equal(calculation("1 / 3").title, "0.3333333333");
  assert.equal(calculation("6.02e23 * 2").title, "1.204e24");
  assert.equal(calculation("1e-12 * 3").copy, "3e-12");
  assert.equal(calculation("15% of 80").detail, "15% of 80 =");
  assert.equal(calculation("255 in hex").title, "0xFF");
  assert.equal(calculation("10 to binary").title, "0b1010");
  assert.equal(calculation("64 as octal").title, "0o100");
  assert.equal(calculation("0xff in decimal").title, "255");
  assert.equal(calculation("0xff").title, "255");
  assert.equal(calculation("2.5 in hex"), null, "only whole numbers change base");
  assert.equal(formatNumber(-1234.5), "-1,234.5");
  assert.equal(plainNumber(1234.5), "1234.5");
  assert.equal(evaluate("what's 2 + 2?").value, 4);
});

const UNITS = [
  // Length
  ["5 km to mi", 3.10686], ["1 mile in km", 1.609344], ["12 in to cm", 30.48], ["6 ft to m", 1.8288], ["100 yd in m", 91.44],
  ["1 m to ft", 3.28084], ["10 mm to in", 0.393701], ["1 nmi to km", 1.852], ["1500 nm to µm", 1.5], ["5km in miles", 3.10686],
  // Mass
  ["10 kg to lb", 22.0462], ["16 oz to g", 453.592], ["1 stone in kg", 6.35029], ["2 lbs to kg", 0.907185], ["1 t to kg", 1000],
  ["500 mg in g", 0.5], ["1 ton to kg", 907.185],
  // Volume
  ["2 cups to ml", 473.176], ["1 gallon to liters", 3.78541], ["1 l to fl oz", 33.814], ["3 tsp in tbsp", 1], ["1 pint to ml", 473.176],
  ["1/2 cup to ml", 118.294], ["1 m3 to l", 1000],
  // Temperature
  ["212 f to c", 100], ["100°C to °F", 212], ["0 c to k", 273.15], ["98.6 fahrenheit in celsius", 37], ["-40 c to f", -40], ["300 kelvin to c", 26.85],
  // Speed
  ["60 mph to km/h", 96.5606], ["100 km/h in mph", 62.1371], ["10 m/s to km/h", 36], ["20 knots to mph", 23.0156],
  // Data
  ["1 GB to MB", 1000], ["1 GiB in MiB", 1024], ["1 GiB to MB", 1073.74], ["8 Mb to MB", 1], ["1 mb to kb", 1000], ["1 TB in GB", 1000],
  ["1 byte to bits", 8],
  // Time
  ["2 hours to minutes", 120], ["1 day in seconds", 86400], ["90 min to h", 1.5], ["1 week to days", 7], ["1 year in days", 365.2425],
  ["1500 ms to s", 1.5],
  // Area
  ["1 acre to sq m", 4046.86], ["100 sq ft to m2", 9.2903], ["1 hectare in acres", 2.47105], ["1 km² to m²", 1e6], ["1 sq mi to km2", 2.58999],
  // Energy
  ["1 kcal to kJ", 4.184], ["1 kWh to J", 3.6e6], ["100 cal to J", 418.4], ["1 BTU to J", 1055.06], ["1 kwh in kcal", 860.421],
  // Amounts with arithmetic and separators
  ["2 * 5 km to mi", 6.21371], ["1,500 m to km", 1.5], ["1.5e3 m to km", 1.5],
];

test("units convert across length, mass, volume, temperature, speed, data, time, area and energy", () => {
  for (const [text, expected] of UNITS) {
    const result = convertUnits(text);
    assert.ok(result, text);
    assert.ok(Math.abs(result.value - expected) <= Math.abs(expected) * 1e-4 + 1e-9, `${text}: ${result.value} ≠ ${expected}`);
  }
  assert.equal(convertUnits("5 kg to mi"), null, "different kinds don't convert");
  assert.equal(convertUnits("5 km"), null);
  assert.equal(nativeTool("5 km to mi").title, "3.106856 mi");
  assert.equal(nativeTool("212 f to c").title, "100°C");
  assert.equal(nativeTool("212 f to c").detail, "212°F =");
  assert.equal(nativeTool("1 GB to MB").copy, "1000");
});

test("time zones convert a time between places and abbreviations", () => {
  const now = new Date(Date.UTC(2026, 11, 2, 12, 0)); // Dec 2, 2026, winter in the north
  assert.equal(zoneTime("3pm PST in Tokyo", now).title, "8:00 AM");
  assert.match(zoneTime("3pm PST in Tokyo", now).detail, /^3:00 PM PST in Tokyo · next day$/);
  assert.equal(zoneTime("9am london to new york", now).title, "4:00 AM");
  assert.equal(zoneTime("noon EST in London", now).title, "5:00 PM");
  assert.equal(zoneTime("15:30 UTC to Paris", now).title, "4:30 PM");
  assert.equal(zoneTime("midnight tokyo in sf", now).title, "7:00 AM");
  assert.match(zoneTime("midnight tokyo in sf", now).detail, /previous day/);
  assert.equal(zoneTime("9am in tokyo", now, "America/New_York").title, "11:00 PM");
  assert.equal(zoneTime("3pm pst to europe/berlin", now).title, "12:00 AM");
  const summer = new Date(Date.UTC(2026, 6, 1, 12, 0));
  assert.equal(zoneTime("3pm PT in New York", summer).title, "6:00 PM");
  assert.equal(zoneTime("time in tokyo", now).title, "9:00 PM");
  assert.equal(zoneTime("tokyo time", now).title, "9:00 PM");
  assert.equal(nativeTool("time in tokyo", { now: new Date(Date.UTC(2026, 10, 28, 15, 0)) }).title, "12:00 AM");
  assert.equal(zoneTime("3pm in atlantis", now), null);
  assert.equal(zoneTime("13pm pst in tokyo", now), null);
});

test("dates add, subtract and count days", () => {
  const now = new Date(2026, 10, 28, 9, 30); // Saturday, Nov 28, 2026
  assert.equal(dateMath("today + 45 days", now).copy, "2027-01-12");
  assert.equal(dateMath("today - 2 weeks", now).copy, "2026-11-14");
  assert.equal(dateMath("45 days from now", now).copy, "2027-01-12");
  assert.equal(dateMath("3 weeks ago", now).copy, "2026-11-07");
  assert.equal(dateMath("in 10 days", now).copy, "2026-12-08");
  assert.equal(dateMath("2 months from today", now).copy, "2027-01-28");
  assert.equal(dateMath("dec 25 + 1 week", now).copy, "2027-01-01");
  assert.equal(dateMath("days until dec 25", now).copy, "27");
  assert.equal(dateMath("days until Dec 25th", now).title, "27 days");
  assert.equal(dateMath("days until christmas", now).copy, "27");
  assert.equal(dateMath("days until jan 1", now).copy, "34");
  assert.equal(dateMath("how many days until 2027-03-01", now).copy, "93");
  assert.equal(dateMath("days since jan 1", now).copy, "331");
  assert.equal(dateMath("weeks until dec 26", now).copy, "4");
  assert.equal(dateMath("days between jan 1 2026 and mar 1 2026", now).copy, "59");
  assert.equal(dateMath("days until tomorrow", now).title, "1 day");
  assert.equal(dateMath("10 days", now), null);
  assert.equal(parseDate("feb 30", now), null);
  assert.equal(parseDate("25 december 2030", now).date.getFullYear(), 2030);
  assert.equal(parseDate("12/25", now).date.getMonth(), 11);
});

test("colours read hex, rgb and hsl", () => {
  assert.deepEqual(colorValue("#ff8800"), { hex: "#ff8800", rgb: "rgb(255, 136, 0)", hsl: "hsl(32, 100%, 50%)", alpha: 1 });
  assert.equal(colorValue("#f80").hex, "#ff8800");
  assert.equal(colorValue("rgb(255, 136, 0)").hex, "#ff8800");
  assert.equal(colorValue("rgb(255 136 0)").hex, "#ff8800");
  assert.equal(colorValue("hsl(32, 100%, 50%)").hex, "#ff8800");
  assert.equal(colorValue("hsl(0 0% 100%)").hex, "#ffffff");
  assert.equal(colorValue("rgba(0, 0, 0, 0.5)").rgb, "rgba(0, 0, 0, 0.5)");
  assert.equal(colorValue("#00000080").alpha, 0.5);
  assert.equal(colorValue("ff8800"), null);
  assert.equal(nativeTool("#ff8800").detail, "rgb(255, 136, 0) · hsl(32, 100%, 50%)");
  assert.equal(nativeTool("hsl(210, 50%, 40%)").title, "#336699");
});

test("tools report what they are, for the calculator's history", () => {
  const rates = { date: "2026-12-01", rates: { USD: 1.25 } };
  const cases = [["2 + 2", "calc"], ["5 km to mi", "convert"], ["100 usd to eur", "currency"], ["time in tokyo", "time"],
    ["today + 3 days", "date"], ["#ff8800", "color"]];
  for (const [text, tool] of cases) {
    assert.equal(nativeTool(text, { rates }).tool, tool, text);
    assert.ok(CALCULATING_TOOLS.has(tool));
  }
});

test("the history keeps the newest calculations, once each", () => {
  let history = [];
  for (let i = 0; i < 25; i++) history = rememberCalculation(history, { expression: `${i} + 1`, answer: String(i + 1), at: i });
  assert.equal(history.length, 20);
  assert.equal(history[0].expression, "24 + 1");
  history = rememberCalculation(history, { expression: "10 + 1", answer: "11", at: 99 });
  assert.equal(history[0].expression, "10 + 1");
  assert.equal(history.filter(entry => entry.expression === "10 + 1").length, 1);
  assert.deepEqual(rememberCalculation(null, { expression: "", answer: "1" }), []);
});

test("chained results continue from the previous answer", () => {
  const history = [{ expression: "6 * 7", answer: "42", copy: "42" }];
  assert.deepEqual(chainExpression("+ 8", history), { expression: "ans + 8", ans: 42, chained: true });
  assert.deepEqual(chainExpression("× 2", history), { expression: "ans × 2", ans: 42, chained: true });
  assert.deepEqual(chainExpression("- 2", history), { expression: "ans - 2", ans: 42, chained: true });
  // A negative number is a new calculation, not a chain.
  assert.equal(chainExpression("-2 + 5", history).chained, false);
  assert.equal(chainExpression("ans^2", history).chained, true);
  assert.equal(chainExpression("+ 8", []).chained, false);
  // A time or a colour isn't a number to continue from.
  assert.equal(chainExpression("+ 1", [{ expression: "time in tokyo", answer: "3:00 PM", copy: "15:00" }, ...history]).ans, 42);
  assert.equal(calculate("ans + 8", { ans: 42 }), 50);
  assert.equal(calculate("ans * ans", { ans: 3 }), 9);
  assert.equal(calculate("2ans", { ans: 4 }), 8);
  assert.equal(calculate("ans + 1"), null, "without a previous answer");
  assert.equal(nativeTool("ans × 2", { ans: 21 }).title, "42");
});

test("precision: floating-point noise is rounded away, large and tiny numbers stay exact enough", () => {
  for (const [text, shown] of [["0.1 + 0.2", "0.3"], ["1.1 * 3", "3.3"], ["0.3 - 0.1", "0.2"], ["1e21 * 10", "1e22"], ["1 / 3", "0.3333333333"],
    ["2^53 - 1", "9,007,199,254,740,991"], ["10 / 4", "2.5"], ["100 * 1.15", "115"], ["19.99 * 3", "59.97"]]) {
    assert.equal(calculation(text).title, shown, text);
  }
  assert.equal(calculation("0.1 + 0.2").copy, "0.3");
});

test("percentages read the way people say them", () => {
  for (const [text, value] of [["15% of 80", 12], ["80 + 15%", 92], ["80 - 25%", 60], ["20% off 80", 64], ["50% * 10", 5], ["10 % 3", 1], ["200 * 7.5%", 15]]) {
    near(calculate(text), value, text);
  }
});

test("time zones follow daylight saving on both sides", () => {
  // New York is UTC−4 in July and UTC−5 in January; London is UTC+1 in July.
  const july = new Date("2026-07-15T12:00:00Z"), january = new Date("2026-01-15T12:00:00Z");
  assert.match(zoneTime("time in new york", july).title, /8:00/);
  assert.match(zoneTime("time in new york", january).title, /7:00/);
  assert.match(zoneTime("time in london", july).title, /1:00/);
  assert.match(zoneTime("time in london", january).title, /12:00/);
  // The morning after the US change (Nov 1) and before Europe's? Both changed by Nov 2.
  assert.match(zoneTime("3pm new york in london", new Date("2026-11-02T12:00:00Z"), "UTC").title, /8:00/);
});

test("currency: rate date shown, and offline before any rates says so", () => {
  const rates = { date: "2026-12-01", rates: { USD: 1.25, JPY: 160 } };
  const money = nativeTool("100 usd to eur", { rates });
  assert.equal(money.title, "€80.00");
  assert.match(money.detail, /Dec 1 rate/);
  assert.equal(nativeTool("100 eur to jpy", { rates }).title, "¥16,000");
  const offline = nativeTool("100 usd to eur", { rates: null });
  assert.equal(offline.pending, true);
  assert.equal(offline.copy, null);
  assert.equal(nativeTool("100 usd to xyz", { rates }), null);
});

test("every answer stays well inside the per-keystroke budget", () => {
  const queries = [...ARITHMETIC.map(([text]) => text), ...UNITS.map(([text]) => text), ...SILENT, "3pm PST in Tokyo", "days until dec 25"];
  const started = performance.now();
  for (let round = 0; round < 20; round++) for (const text of queries) nativeTool(text);
  const each = (performance.now() - started) / (20 * queries.length);
  assert.ok(each < 1, `${each.toFixed(3)} ms per query`);
});

test("answer() is the one line the runtime gives apps and ⌘K (it runs this file in JavaScriptCore)", () => {
  const now = new Date("2026-12-03T12:00:00Z");
  assert.deepEqual(answer("15% of 80"), { text: "12", value: 12 });
  assert.deepEqual(answer("255 in hex"), { text: "0xFF", value: 255 });
  assert.equal(answer("5 km to mi").text, "3.106856 mi (5 km)");
  assert.equal(answer("today + 45 days", now).text.startsWith("Sunday, January 17, 2027"), true);
  assert.equal(answer("#ff8800").text, "#FF8800 (rgb(255, 136, 0) · hsl(32, 100%, 50%))");
  assert.equal(answer("hello"), null);
  assert.equal(answer(""), null);
  // The module stays loadable as a plain script: no imports, exports only as declarations.
  const source = readFileSync(new URL("../overlay/lima/ui/calculator.sys.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /^import /m);
  assert.doesNotMatch(source, /^export (?!function |const |let |class )/m);
});
