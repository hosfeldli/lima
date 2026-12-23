import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

// Copy mechanics (docs/architecture/design-system.md, rule 10): UI strings
// use straight apostrophes. Curly ones stay only where Lima reads other
// people's text (recipes, find, word splitting) or names the character.
const overlay = new URL("../overlay/lima/", import.meta.url);
const READS_TEXT = /^(ui\/(recipe|recipe-detect|recipe-tips|find-match|plain-text|note-format|formatter|note-diff|tab-semantic)\.sys\.mjs|LimaEmoji\.sys\.mjs)$/;
const GENERATED = /^ui\/(bundle|icons|theme-tokens)\.js$|^ui\/vendor\//;

function sources(dir = "") {
  return readdirSync(new URL(dir || ".", overlay), { withFileTypes: true }).flatMap(entry => {
    const name = `${dir}${entry.name}`;
    if (entry.isDirectory()) return sources(`${name}/`);
    return /\.(m?js|html|xhtml|ftl)$/.test(entry.name) ? [name] : [];
  });
}

test("UI strings use straight apostrophes", () => {
  const curly = [];
  for (const name of sources()) {
    if (READS_TEXT.test(name) || GENERATED.test(name)) continue;
    readFileSync(new URL(name, overlay), "utf8").split("\n").forEach((line, index) => {
      if (/[A-Za-z]’[A-Za-z]|s’(?=\s)/.test(line)) curly.push(`${name}:${index + 1}: ${line.trim().slice(0, 100)}`);
    });
  }
  assert.deepEqual(curly, []);
});
