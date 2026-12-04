import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_FOCUS_SITES, focusDuration, focusRemaining, parseFocusSites } from "../overlay/lima/ui/focus.sys.mjs";

test("a session lasts whole minutes from 5 to 240, 45 when unsure", () => {
  assert.equal(focusDuration(45), 45);
  assert.equal(focusDuration("25"), 25);
  assert.equal(focusDuration(1), 5);
  assert.equal(focusDuration(1000), 240);
  for (const bad of [0, -3, "soon", null, undefined]) assert.equal(focusDuration(bad), 45, String(bad));
});

test("sites come from text or a list, as Blocked Sites reads them", () => {
  assert.deepEqual(parseFocusSites("https://www.YouTube.com/watch?v=1\nreddit.com, reddit.com"), ["youtube.com", "reddit.com"]);
  assert.deepEqual(parseFocusSites(["x.com", "not a site"]), ["x.com"]);
  assert.ok(DEFAULT_FOCUS_SITES.includes("youtube.com"));
});

test("the ring shows minutes rounded up and the share of the session left", () => {
  const start = 1_000_000;
  const session = { started: start, until: start + 45 * 60_000 };
  assert.deepEqual(focusRemaining(session, start), { minutes: 45, fraction: 1 });
  assert.deepEqual(focusRemaining(session, start + 45 * 60_000 - 1000), { minutes: 1, fraction: 1000 / (45 * 60_000) });
  assert.deepEqual(focusRemaining(session, start + 50 * 60_000), { minutes: 0, fraction: 0 });
});
