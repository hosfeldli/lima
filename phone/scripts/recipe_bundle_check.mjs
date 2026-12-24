// Checks that the phone's classic recipe bundle finds exactly what Lima's own
// recipe-detect module finds, on every recipe page fixture.
// Usage: node phone/scripts/recipe_bundle_check.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

const here = new URL(".", import.meta.url).pathname;
const ui = new URL("../../browser/overlay/lima/ui/", import.meta.url).pathname;
const tests = new URL("../../browser/tests/", import.meta.url).pathname;
const { detectRecipe } = await import(join(ui, "recipe-detect.sys.mjs"));
const { parseHTML } = await import(join(tests, "mini-dom.mjs"));

// The bundle with a runner that hands detectRecipe out instead of messaging the app.
const work = mkdtempSync(join(tmpdir(), "lima-recipe-bundle-"));
writeFileSync(join(work, "runner.js"), 'window.detect = modules["recipe-detect.sys.mjs"].detectRecipe;');
execFileSync("python3", ["-I", join(here, "recipe_bundle.py"), ui, join(work, "runner.js"), join(work, "bundle.js")]);
const window = {};
vm.runInContext(readFileSync(join(work, "bundle.js"), "utf8"), vm.createContext({ window, console, URL }));

const fixtures = join(tests, "fixtures/recipes");
let failed = 0;
for (const name of readdirSync(fixtures).filter(file => file.endsWith(".html"))) {
  const html = readFileSync(join(fixtures, name), "utf8");
  const url = `https://example.com/${name}`;
  const module = JSON.stringify(detectRecipe(parseHTML(html), { url }));
  const bundle = JSON.stringify(window.detect(parseHTML(html), { url }));
  if (module !== bundle) { failed++; console.error(`differs: ${name}`); }
}
if (failed) process.exit(1);
console.log("recipe bundle: same recipes as recipe-detect on every fixture");
