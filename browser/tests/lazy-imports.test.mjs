// Every lazily imported name in the overlay must be one its module exports;
// a wrong name is undefined only when first used, so menus fail silently.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const base = new URL("../overlay/lima/", import.meta.url).pathname;
const files = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? (entry.name === "vendor" ? [] : files(join(dir, entry.name)))
    : /\.(m?js)$/.test(entry.name) && entry.name !== "bundle.js" ? [join(dir, entry.name)] : []);

test("lazy module getters name real exports", () => {
  const wrong = [];
  for (const file of files(base)) {
    const source = readFileSync(file, "utf8");
    for (const [, block] of source.matchAll(/defineESModuleGetters\(\w+,\s*\{([\s\S]*?)\}\);/g)) {
      for (const [, name, url] of block.matchAll(/(\w+):\s*"(resource:\/\/lima(?:-ui)?\/[^"]+)"/g)) {
        const path = url.replace("resource://lima-ui/", join(base, "ui/")).replace("resource://lima/", base);
        const target = existsSync(path) ? readFileSync(path, "utf8") : "";
        const exported = new RegExp(`export\\s+(?:async\\s+)?(?:function\\*?|const|let|var|class)\\s+${name}\\b`).test(target)
          || new RegExp(`export\\s*\\{[^}]*\\b${name}\\b`).test(target);
        if (!exported) wrong.push(`${file.slice(base.length)}: ${name} from ${url}`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});
