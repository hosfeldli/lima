// Folder colours: the palette, inheritance down a branch, and the icons
// offered in the picker.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { defaultLabel, effectiveColor, FOLDER_COLORS, FOLDER_ICONS, isFolderColor } from "../overlay/lima/ui/folder-colors.sys.mjs";
import { CONTAINER_COLORS } from "../overlay/lima/ui/containers.sys.mjs";

const overlay = new URL("../overlay/lima/", import.meta.url);
const read = name => readFileSync(new URL(name, overlay), "utf8");

test("a folder shows its own colour, else the nearest coloured parent's", () => {
  assert.deepEqual(effectiveColor(["blue"]), { color: "blue", inherited: false });
  assert.deepEqual(effectiveColor(["", "red", "blue"]), { color: "red", inherited: true });
  assert.deepEqual(effectiveColor(["green", "red"]), { color: "green", inherited: false });
  assert.deepEqual(effectiveColor(["default", "", "pink"]), { color: "pink", inherited: true });
  assert.deepEqual(effectiveColor(["", ""]), { color: null, inherited: false });
  assert.deepEqual(effectiveColor([]), { color: null, inherited: false });
  // An unknown saved value doesn't count as a colour.
  assert.deepEqual(effectiveColor(["chartreuse", "blue"]), { color: "blue", inherited: true });
});

test("the palette has nine colours, every container colour among them", () => {
  assert.equal(FOLDER_COLORS.length, 9);
  assert.equal(new Set(FOLDER_COLORS.map(([name]) => name)).size, 9);
  for (const color of CONTAINER_COLORS) assert.ok(isFolderColor(color), color);
  assert.equal(isFolderColor("default"), false);
});

test("each colour is a light and dark token in theme.css, used by the sidebar", () => {
  const theme = read("ui/theme.css");
  const [light, dark] = theme.split('[lima-theme="dark"], [lima-theme="dark"] {');
  const layouts = read("sidebar-layouts.css");
  for (const [name] of FOLDER_COLORS) {
    assert.match(light, new RegExp(`--lima-folder-${name}: #[0-9a-f]{6};`), `light ${name}`);
    assert.match(dark.split("}")[0], new RegExp(`--lima-folder-${name}: #[0-9a-f]{6};`), `dark ${name}`);
    assert.match(layouts, new RegExp(`zen-folder\\[lima-color="${name}"\\].*var\\(--lima-folder-${name}\\)`), `sidebar ${name}`);
  }
});

test("a coloured folder's row is tinted and its icon coloured", () => {
  const layouts = read("sidebar-layouts.css");
  assert.match(layouts, /zen-folder\[lima-color\] > \.tab-group-label-container \{\s*background-color: color-mix/);
  assert.match(layouts, /zen-folder\[lima-color-inherited\] > \.tab-group-label-container \{\s*background-color: color-mix/);
  assert.match(layouts, /zen-folder\[lima-color\]:not\(\[lima-folder-icon="image"\]\) > \.tab-group-label-container > \.tab-group-folder-icon::after/);
  // No outline any more.
  assert.doesNotMatch(layouts, /zen-folder\[lima-color\] > \.tab-group-label-container \{\s*box-shadow: inset/);
});

test("a subfolder's first item names the folder it would follow", () => {
  assert.equal(defaultLabel(null), "Default");
  assert.equal(defaultLabel("", "Work"), "Default");
  assert.equal(defaultLabel("red", "Work"), "Same as Work");
  assert.equal(defaultLabel("red", ""), "Same as Parent Folder");
  assert.equal(defaultLabel("red", "A very long folder name indeed"), "Same as A very long folder name…");
});

test("every folder icon offered is one of Lima's line icons", () => {
  const icons = JSON.parse(read("ui/icons.json"));
  assert.ok(FOLDER_ICONS.length >= 30);
  assert.equal(new Set(FOLDER_ICONS).size, FOLDER_ICONS.length);
  for (const name of FOLDER_ICONS) assert.equal(typeof icons[name], "string", name);
});
