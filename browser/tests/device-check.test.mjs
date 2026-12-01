import assert from "node:assert/strict";
import test from "node:test";
import { deviceFailure } from "../overlay/lima/ui/device-check.sys.mjs";

test("a blocked device names who blocked it", () => {
  assert.match(deviceFailure("NotAllowedError", "denied"), /macOS blocks/);
  assert.match(deviceFailure("NotAllowedError", "restricted"), /policy/);
  assert.match(deviceFailure("NotAllowedError", "allowed"), /Not allowed in Lima/);
  assert.doesNotMatch(deviceFailure("NotAllowedError", "unknown"), /blocks|policy/);
});

test("missing, busy and unknown failures stay distinct", () => {
  const messages = ["NotFoundError", "NotReadableError", "AbortError", "Strange"].map(name => deviceFailure(name, "allowed"));
  assert.equal(new Set(messages).size, 4);
  assert.match(messages[3], /Strange/);
});
