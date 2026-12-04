/* What changed in 6.1, at the top of What's New: short, plain, and only for 6.1.
 *
 *   node --test browser/tests/upgrade-guide.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";

import { upgradeGuide } from "../overlay/lima/ui/upgrade-guide.sys.mjs";

test("6.1 has a short guide; other versions have none", () => {
  for (const version of ["6.1.0", "6.1.4", "6.1.0-dev+zen.1.25b"]) assert.ok(upgradeGuide(version), version);
  for (const version of ["6.0.2", "6.2.0", "", null, "lima"]) assert.equal(upgradeGuide(version), null, String(version));
  const guide = upgradeGuide("6.1.0");
  assert.ok(guide.added.length >= 3 && guide.added.length <= 6, "a few new things, not a tour");
  assert.ok(guide.moved.length >= 1, "what moved or was retired");
  for (const [name, text] of [...guide.added, ...guide.moved]) {
    assert.ok(name.length <= 40 && text.length <= 200, name);
    assert.doesNotMatch(text, /\b(AI|agent|chatbot)\b/i, "no generative AI is promised");
  }
});
