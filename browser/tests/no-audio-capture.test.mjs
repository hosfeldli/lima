import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

// Capturing a page's media element (mozCaptureStream / captureStream) takes
// over its audio in Gecko: YouTube went silent a moment after it started
// (Dec 4, Lima 6.1). Lima must never do it to a page.
test("no Lima code captures a page's audio or video element", () => {
  const root = new URL("../overlay/lima/", import.meta.url).pathname;
  const offenders = [];
  const walk = folder => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) { walk(path); continue; }
      if (!/\.(m?js)$/.test(name) || name === "bundle.js") continue;
      const text = readFileSync(path, "utf8").split("\n").filter(line => !/^\s*(\/\/|\*)/.test(line)).join("\n");
      if (/\bmozCaptureStream(UntilEnded)?\s*\(|\b(?:media|element|audio|video|song)\.captureStream\s*\(/.test(text)) offenders.push(path.slice(root.length));
    }
  };
  walk(root);
  assert.deepEqual(offenders, []);
});
