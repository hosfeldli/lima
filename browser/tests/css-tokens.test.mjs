import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const overlay = new URL("../overlay/lima/", import.meta.url);
const read = name => readFileSync(new URL(name, overlay), "utf8");
const SHEETS = ["lima.css", "sidebar-cleanup.css", "sidebar-organize.css", "sidebar-layouts.css", "sidebar-appearance.css", "mini.css", "polish.css", "app-menu.css", "site-panel.css", "search-teach.css"];

// Colours that aren't Lima's chrome: the vinyl in the music player, the
// Spotify mark, mask stops, folder colours (each a light and dark pair), and
// system dialogs, which open without Lima's theme attribute.
const ALLOWED = [
  /^#navigator-toolbox zen-folder\[lima-color=/,
  /lima-music|dj-|vinyl|conic-gradient\(#a89ab7/,
  /#1ed760/,
  /mask(-image)?:/,
  /^#commonDialogWindow|light-dark\(#(ffffff|222428|4f545c|eceef1|e1e4e8|2c2f34)/,
];

test("Lima's chrome takes its colours from theme.css tokens", () => {
  const stray = [];
  for (const sheet of SHEETS) {
    const lines = read(sheet).split("\n");
    lines.forEach((line, index) => {
      if (!/#[0-9a-fA-F]{3,8}\b/.test(line.replace(/url\([^)]*\)/g, ""))) return;
      // A rule's selector may be a few lines up.
      const context = lines.slice(Math.max(0, index - 12), index + 1).join("\n");
      if (ALLOWED.some(pattern => pattern.test(line) || (pattern.source.includes("lima-music") && /#lima-music|\.lima-vinyl|dj-/.test(context)))) return;
      stray.push(`${sheet}:${index + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(stray, [], "use a token from ui/theme.css instead");
});

/** WCAG contrast between two #rrggbb colours. */
function contrast(a, b) {
  const lum = hex => {
    const [r, g, bl] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

const tokens = block => Object.fromEntries([...block.matchAll(/(--lima-[a-z0-9-]+):\s*(#[0-9a-fA-F]{6});/g)]
  .map(([, name, value]) => [name, value.toLowerCase()]));

test("text in the sidebar and on Lima's pages meets WCAG AA in light and dark", () => {
  const theme = read("ui/theme.css");
  const [lightPart, darkPart] = theme.split('[lima-theme="dark"], [lima-theme="dark"] {');
  const light = tokens(lightPart);
  const dark = { ...light, ...tokens(darkPart.split("}")[0]) };
  const low = [];
  for (const [name, palette] of [["light", light], ["dark", dark]]) {
    for (const ink of ["--lima-fg", "--lima-secondary", "--lima-muted"]) {
      for (const ground of ["--lima-bg", "--lima-sidebar", "--lima-surface", "--lima-elevated"]) {
        const ratio = contrast(palette[ink], palette[ground]);
        if (ratio < 4.5) low.push(`${name} ${ink} on ${ground}: ${ratio.toFixed(2)}`);
      }
    }
    const signal = contrast(palette["--lima-signal-ink"], palette["--lima-sidebar"]);
    if (signal < 4.5) low.push(`${name} signal ink on sidebar: ${signal.toFixed(2)}`);
  }
  assert.deepEqual(low, []);
});

test("no colour token repeats a hard-coded fallback", () => {
  for (const sheet of SHEETS) assert.doesNotMatch(read(sheet), /var\(--lima-[a-z0-9-]+,\s*#[0-9a-fA-F]{3,8}\)/, sheet);
});

// One missing "}" makes every rule after it part of the one before, so the
// rest of the sheet silently stops applying (a merge once did this to Today's
// greeting). Every stylesheet Lima ships closes what it opens.
test("every overlay and Lima-page stylesheet closes every brace it opens", async () => {
  const { readdirSync } = await import("node:fs");
  const sheets = [
    ...readdirSync(overlay).filter(name => name.endsWith(".css")),
    ...readdirSync(new URL("ui/", overlay)).filter(name => name.endsWith(".css")).map(name => `ui/${name}`),
  ];
  assert.ok(sheets.length > 10, sheets);
  for (const name of sheets) {
    const text = read(name).replace(/\/\*[\s\S]*?\*\//g, "").replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, "\"\"");
    let depth = 0;
    let line = 1;
    for (const char of text) {
      if (char === "\n") line++;
      else if (char === "{") depth++;
      else if (char === "}") depth--;
      assert.ok(depth >= 0, `${name}: a "}" closes nothing near line ${line}`);
    }
    assert.equal(depth, 0, `${name}: ${depth} "{" never closed`);
  }
});
