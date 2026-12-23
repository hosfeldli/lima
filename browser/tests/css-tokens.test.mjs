import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const overlay = new URL("../overlay/lima/", import.meta.url);
const read = name => readFileSync(new URL(name, overlay), "utf8");

// Every stylesheet Lima ships: the chrome sheets beside the modules and the
// page sheets in ui/. theme.css defines the tokens; its own rules below the
// definitions are checked like any other sheet.
const ALL_SHEETS = [
  ...readdirSync(overlay).filter(name => name.endsWith(".css")),
  ...readdirSync(new URL("ui/", overlay)).filter(name => name.endsWith(".css")).map(name => `ui/${name}`),
].sort();
const SHEETS = ALL_SHEETS;

/**
 * The design system's rules (docs/architecture/design-system.md, "Rules"),
 * checked on every declaration of every sheet. Anything outside a rule needs
 * a line here with its reason; keep the list short.
 *
 * - colour: no hex colours outside theme.css's definitions.
 * - type: font sizes come from the ramp (--lima-text-*); em, rem and %
 *   (a size relative to the text around it) are fine.
 * - radius: --lima-radius (8), -inner (6), -sheet (12), --lima-panel-radius
 *   (14), -pill (999), 0, 50%, or 4 px and less for marks.
 * - motion: durations from --lima-duration-* / --lima-motion-*, curves from
 *   --lima-ease, -exit and -spring; `linear` and `steps()` stay for loops,
 *   timers and Pip's frames. Animations longer than 680 ms (loops, the
 *   signal light, timers, a sunrise) keep their own time.
 */
const ALLOW = [
  // The Cookbook is a paper sketchbook on a desk: its own serif ramp, paper
  // colours (the --lima-book-* tokens) and soft motion. Recipe cards and
  // Cooking mode on pages share its serif and are read from across a kitchen.
  { sheet: /^ui\/cookbook\.css$/, rule: /type|colour|radius|motion/, why: "the Cookbook's paper world" },
  { sheet: /^ui\/prism\.css$/, selector: /recipe|cooking/, rule: /type|colour/, why: "recipe serif, gold stars and Cooking mode's kitchen-distance type" },
  // The page toast is being replaced by LimaToast over the bridge; its rules
  // go with it.
  { sheet: /^ui\/prism\.css$/, selector: /^\.toasts?\b|^\.toast /, rule: /vocabulary|radius|type|motion/, why: "the page toast, which LimaToast replaces" },
  // Paper that has to be white whatever the theme: a printed note, a QR
  // code (scanners need the contrast) and a document's own page.
  { selector: /@media print|\.qr-image|\.doc-frame/, rule: /colour|type/, why: "printed pages, QR codes and documents are white paper" },
  // Settings → Appearance previews the light and the dark theme side by
  // side, so it carries both palettes.
  { selector: /\.appearance-preview/, prop: /^--lima-/, rule: /colour/, why: "the theme preview shows both palettes" },
  // A canvas block's fill: the folder inks' pale washes, a light and a dark
  // value each (the inks themselves are the folder tokens).
  { prop: /^--canvas-[a-z]+$/, value: /^light-dark\(/, rule: /colour/, why: "canvas fills pair with the folder inks" },
  // Find's current match is a bright mark like Firefox's, in both themes, so
  // the text on it stays dark.
  { sheet: /^find\.css$/, selector: /aria-selected="true"\] \.lima-find-snippet > mark/, rule: /colour/, why: "Find's current match" },
  // Miniatures: Settings → Appearance draws a scaled-down sidebar, and the
  // tab density setting scales tab text from the user's choice.
  { selector: /\.pv-/, rule: /type/, why: "a scaled-down preview of the sidebar" },
  { value: /var\(--(lima-tab-font|preview-font)\b/, rule: /type/, why: "tab text follows the density the user picked" },
  // A glyph drawn on a 16 px icon (a count, a "!", a note, a letter for a
  // site without an icon) is sized to the icon, not to the text ramp.
  { selector: /::(before|after)|badge|count|percent|favicon-letter|learned-label|lima-music-time/, value: /^(\d|10)(\.5)?px$|\b(\d|10)(\.5)?px\//, rule: /type/, why: "a glyph sized to a 16 px icon" },
  // Firefox's own dialogs open without Lima's theme attribute, so they
  // can't read the tokens.
  { selector: /#commonDialogWindow/, rule: /colour|type|radius/, why: "Firefox dialogs have no Lima theme" },
  // Folder colours (a light and a dark ink each), the vinyl in the music
  // player, the Spotify mark and mask stops aren't Lima's chrome colours.
  { selector: /zen-folder\[lima-color=|lima-music|lima-vinyl|dj-/, rule: /colour/, why: "folder inks and the music player's record" },
  // The polish spec fixes two timings below the fast step: a favicon
  // crossfades in 100 ms and the toolbar tint eases over 150 ms
  // (polish_details.py checks both).
  { sheet: /polish\.css$/, selector: /\.tab-icon-image|#zen-appcontent-navbar-wrapper/, rule: /motion/, value: /\b1[05]0ms\b/, why: "the polish spec's favicon crossfade and toolbar tint" },
  { selector: /#lima-music\[data-personality="full"\]\[data-part/, rule: /motion/, why: "the music player leans in over a song's build" },
  { value: /#1ed760/, rule: /colour/, why: "the Spotify mark" },
  { prop: /^mask(-image)?$/, rule: /colour/, why: "mask stops are opacity, not colour" },
  { value: /light-dark\(#(ffffff|222428|4f545c|eceef1|e1e4e8|2c2f34)/, rule: /colour/, why: "system dialogs, which open without Lima's theme attribute" },
];

/** Every declaration in a sheet: { prop, value, selector, line }. */
function declarations(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, " "));
  const out = [];
  const stack = [];
  let buf = "";
  let startLine = 1;
  let line = 1;
  let depth = 0;
  let quote = "";
  const flush = () => {
    const match = /^\s*(--[\w-]+|[a-z-]+)\s*:([\s\S]*)$/.exec(buf);
    if (match && stack.length) {
      out.push({ prop: match[1], value: match[2].replace(/\s*!important\s*$/, "").replace(/\s+/g, " ").trim(), selector: stack.join(" "), line: startLine + (buf.slice(0, buf.search(/\S/)).match(/\n/g) || []).length });
    }
    buf = "";
    startLine = line;
  };
  for (const char of text) {
    if (quote) { if (char === quote) quote = ""; buf += char; }
    else if (char === "\"" || char === "'") { quote = char; buf += char; }
    else if (char === "(") { depth++; buf += char; }
    else if (char === ")") { depth--; buf += char; }
    else if (depth === 0 && char === "{") { stack.push(buf.trim()); buf = ""; startLine = line; }
    else if (depth === 0 && char === "}") { flush(); stack.pop(); }
    else if (depth === 0 && char === ";") flush();
    else buf += char;
    if (char === "\n") line++;
  }
  return out;
}

/** Split a value at top-level commas. */
const items = value => {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const char of value) {
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (char === "," && depth === 0) { parts.push(current); current = ""; } else current += char;
  }
  return [...parts, current].map(part => part.trim());
};
const unvar = value => value.replace(/var\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, "V");

const RADIUS_TOKEN = /^var\(--lima-(radius|radius-row|radius-sheet|radius-inner|radius-pill|panel-radius)\)$/;
const checks = {
  colour({ prop, value, sheet }) {
    if (sheet === "ui/theme.css" && prop.startsWith("--")) return;
    if (/#[0-9a-fA-F]{3,8}\b/.test(value.replace(/url\([^)]*\)/g, ""))) return "a hex colour: use a token from ui/theme.css";
  },
  type({ prop, value }) {
    if (prop === "font-size") {
      if (/^(var\(--lima-text-[a-z0-9-]+\)|inherit|initial|unset|smaller|larger|[\d.]+(em|rem|%))$/.test(value)) return;
      return "a font size off the ramp: use --lima-text-*";
    }
    if (prop === "font") {
      const size = /(?:^|\s)(\d*\.?\d+)(px|pt)(?=\s|\/|$)/.exec(unvar(value));
      if (size) return "a font size off the ramp: use --lima-text-*";
    }
  },
  radius({ prop, value }) {
    if (!/^border(-[a-z]+)*-radius$/.test(prop)) return;
    for (const part of value.split(/\s+\/\s+|\s+(?![^(]*\))/)) {
      if (RADIUS_TOKEN.test(part) || /^(0|0px|50%|inherit|initial|unset)$/.test(part)) continue;
      if (/^(\d*\.?\d+)px$/.test(part) && parseFloat(part) <= 4) continue; // marks: site icons, bars, carets
      if (/^calc\(.*var\(--lima-(radius|panel-radius)/.test(part)) continue; // concentric with a token
      if (/^(max\()?.*var\(--(zen-|toolbarbutton-|tab-border-radius|border-radius-)/.test(part)) continue; // Zen's own shapes
      return `radius ${part}: use 8 / 6 / 12 / 14 / 999 tokens`;
    }
  },
  motion({ prop, value }) {
    if (!/^(transition|animation)(-duration|-timing-function)?$/.test(prop)) return;
    for (const item of items(value)) {
      const bare = unvar(item);
      if (/cubic-bezier\(|linear\(/.test(bare) || /(?<![-\w])ease(-in|-out|-in-out)?(?![-\w])/.test(bare)) return `curve in "${item}": use --lima-ease, -exit or -spring`;
      if (prop.endsWith("timing-function") || /steps\(/.test(bare)) continue;
      const time = /(?<![-\w.])(\d*\.?\d+)(ms|s)(?![-\w])/.exec(bare);
      if (!time || /^V/.test(bare.replace(/^[a-z-]+\s+/, "")) && !/^[\d.]/.test(bare)) {
        // the duration is a token (or the item names a property only)
        continue;
      }
      // The first time in the item is its duration unless a token came first.
      const firstToken = bare.indexOf("V");
      if (firstToken !== -1 && firstToken < time.index) continue;
      const ms = parseFloat(time[1]) * (time[2] === "s" ? 1000 : 1);
      if (ms <= 1) continue;
      if (prop.startsWith("animation") && ms > 680) continue;
      return `duration ${time[0]}: use --lima-duration-* or --lima-motion-*`;
    }
  },
  vocabulary({ value }) {
    const alias = /var\(--(paper|panel|panel-2|ink|ink-2|ink-3|line|line-2|action|action-hover|action-wash|action-contrast|ok|warn|danger|select|info|focus|font|font-display|mono|t-(?:xs|sm|md|lg|xl|2xl)|s[1-6]|r|r-2|fast|base|out|text|text-2|muted|border|border-strong|accent|accent-contrast|bg|solid|surface-[0-3]|r-(?:sm|md|lg|xl)|shadow-[123]|lima-panel|lima-hover|lima-select|lima-ink(?:-2|-3)?|lima-line(?:-strong)?)[,)]/.exec(value);
    if (alias) return `${alias[0].slice(0, -1)}): an old alias, use the --lima-* name`;
  },
};

function violations(rule) {
  const found = [];
  for (const sheet of SHEETS) {
    for (const declaration of declarations(read(sheet))) {
      const entry = { ...declaration, sheet };
      const problem = checks[rule](entry);
      if (!problem) continue;
      const allowed = ALLOW.some(allow => allow.rule.test(rule)
        && (!allow.sheet || allow.sheet.test(sheet))
        && (!allow.selector || allow.selector.test(entry.selector))
        && (!allow.prop || allow.prop.test(entry.prop))
        && (!allow.value || allow.value.test(entry.value)));
      if (!allowed) found.push(`${sheet}:${entry.line}: ${entry.prop}: ${entry.value.slice(0, 90)} (${problem})`);
    }
  }
  return found;
}

test("every Lima sheet takes its colours from theme.css tokens", () => {
  assert.deepEqual(violations("colour"), [], "use a token from ui/theme.css instead");
});

test("font sizes sit on the type ramp: six sizes, a title and a display size", () => {
  assert.deepEqual(violations("type"), []);
});

test("corners use the four radii, the nested 6 px and pills", () => {
  assert.deepEqual(violations("radius"), []);
});

test("motion uses the four durations and three curves", () => {
  assert.deepEqual(violations("motion"), []);
});

test("sheets use only --lima-* names, never the old prism and chrome aliases", () => {
  assert.deepEqual(violations("vocabulary"), []);
});

test("Reduce Motion crossfades instead of switching every transition off", () => {
  const kill = [];
  for (const sheet of SHEETS) {
    const text = read(sheet).replace(/\/\*[\s\S]*?\*\//g, "");
    if (/\*\s*(,[^{]*)?\{[^}]*(animation|transition)\s*:\s*none\s*!important/.test(text)) kill.push(sheet);
  }
  assert.deepEqual(kill, []);
});

test("a token's fallback, when one is given, is the token's own value", () => {
  const theme = read("ui/theme.css").split('[lima-theme="dark"]')[0];
  const values = Object.fromEntries([...theme.matchAll(/(--lima-[a-z0-9-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
  const wrong = [];
  for (const sheet of SHEETS) {
    for (const [, name, fallback] of read(sheet).matchAll(/var\((--lima-[a-z0-9-]+),\s*([^()]+?)\)/g)) {
      if (!(name in values) || /var\(|currentColor|inherit|transparent|AccentColor|GrayText|system-ui|sans-serif|none|white/.test(fallback)) continue;
      const own = values[name];
      if (own.startsWith("var(") || own.includes("(")) continue;
      if (fallback.trim() !== own) wrong.push(`${sheet}: ${name} falls back to ${fallback.trim()}, but is ${own}`);
    }
  }
  assert.deepEqual(wrong, []);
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
