import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const overlay = new URL("../overlay/lima/", import.meta.url);
const parent = readFileSync(new URL("actors/LimaParent.sys.mjs", overlay), "utf8");
const list = name => {
  const match = new RegExp(`const ${name} = (?:new Set\\()?\\[([\\s\\S]*?)\\]`).exec(parent);
  assert.ok(match, `${name} is still in LimaParent`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map(found => found[1]);
};

// A blocked call only shows as an error on its page, so catch it here.
test("every runtime method a Lima page calls is allowed", () => {
  const prefixes = [...list("ALLOWED_PREFIXES"), "browsing."];
  // learning.* has its own gate: no private windows, changes only from Settings.
  const methods = new Set([...list("ALLOWED_METHODS"), ...list("PERSONAL_METHODS"), ...list("LEARNING_SETTINGS"), ...list("LEARNING_METHODS")]);
  const ui = new URL("ui/", overlay);
  const blocked = [];
  let calls = 0;
  for (const file of readdirSync(ui).filter(name => name.endsWith(".js") && name !== "bundle.js")) {
    for (const [, method] of readFileSync(new URL(file, ui), "utf8").matchAll(/\bcall\(\s*"([a-zA-Z]+(?:\.[a-zA-Z.]+)?)"/g)) {
      calls++;
      if (!methods.has(method) && !prefixes.some(prefix => method.startsWith(prefix))) blocked.push(`${file}: ${method}`);
    }
  }
  assert.ok(calls > 80, "the calls were found");
  assert.deepEqual(blocked, []);
});

test("pages can't text anyone but you", () => {
  assert.ok(!list("ALLOWED_PREFIXES").some(prefix => "messages.send".startsWith(prefix)));
  assert.ok(![...list("ALLOWED_METHODS"), ...list("PERSONAL_METHODS")].includes("messages.send"));
});
