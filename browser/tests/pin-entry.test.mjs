// A PIN as four dots: what the hidden field keeps, when it checks, what
// VoiceOver hears, and setting a PIN twice.
import test from "node:test";
import assert from "node:assert/strict";
import { CELEBRATION_CHANCE, CELEBRATION_MS, CELEBRATIONS, celebrationPieces, dotCount, isComplete, isNewPIN, lengthFromStatus,
  newPINSteps, nextValue, pastedPIN, pickCelebration, pinLabel, PIN_LENGTH } from "../overlay/lima/ui/pin-entry.sys.mjs";

test("a new PIN is exactly 4 ASCII digits", () => {
  assert.equal(PIN_LENGTH, 4);
  for (const pin of ["1234", "0000", "9876"]) assert.ok(isNewPIN(pin), pin);
  for (const pin of ["123", "12345", "123456", "12a4", "12 4", " 1234", "١٢٣٤", "", null, undefined]) assert.ok(!isNewPIN(pin), String(pin));
});

test("the field keeps digits only, and no more than the PIN's length", () => {
  assert.equal(nextValue("12a3"), "123");
  assert.equal(nextValue("123456"), "1234");
  assert.equal(nextValue("١٢٣٤5"), "5", "only 0–9");
  assert.equal(nextValue("1234567", 6), "123456", "an older 6-digit PIN");
  assert.equal(nextValue("12345678901234", null), "123456789012", "unknown length: at most 12");
  assert.equal(nextValue(""), "");
});

test("a paste of the PIN's digits goes in; anything else is refused", () => {
  assert.equal(pastedPIN("2468"), "2468");
  assert.equal(pastedPIN("  2468\n"), "2468", "spaces around it are fine");
  assert.equal(pastedPIN("24"), "24", "part of it, then type the rest");
  assert.equal(pastedPIN("24a8"), null);
  assert.equal(pastedPIN("24 68"), null);
  assert.equal(pastedPIN("PIN: 2468"), null);
  assert.equal(pastedPIN("24680"), null, "more digits than the PIN");
  assert.equal(pastedPIN("246802", 6), "246802");
  assert.equal(pastedPIN(""), null);
});

test("it checks on the last digit, and never for a PIN of unknown length", () => {
  assert.ok(!isComplete("123"));
  assert.ok(isComplete("1234"));
  assert.ok(!isComplete("1234", 6));
  assert.ok(isComplete("123456", 6));
  assert.ok(!isComplete("123456", null), "unknown length waits for Return");
});

test("four dots, or as many as an older PIN has", () => {
  assert.equal(dotCount(""), 4);
  assert.equal(dotCount("12"), 4);
  assert.equal(dotCount("", 6), 6);
  assert.equal(dotCount("12", null), 4);
  assert.equal(dotCount("1234567", null), 7);
});

test("VoiceOver hears how many digits are in, never which", () => {
  assert.equal(pinLabel(0), "PIN, 0 of 4 digits entered");
  assert.equal(pinLabel(2), "PIN, 2 of 4 digits entered");
  assert.equal(pinLabel(1, null), "PIN, 1 digit entered");
  assert.equal(pinLabel(3, 4, "New PIN"), "New PIN, 3 of 4 digits entered");
});

test("the PIN's length comes from the lock status", () => {
  assert.equal(lengthFromStatus({ pinSet: true, pinLength: 4 }), 4);
  assert.equal(lengthFromStatus({ pinSet: true, pinLength: 6 }), 6);
  assert.equal(lengthFromStatus({ pinSet: true, pinLength: null }), null, "older PIN, length not yet known");
  assert.equal(lengthFromStatus({ enabled: true }), null);
  assert.equal(lengthFromStatus({ pinSet: false }), 4, "no PIN: a new one is 4");
  assert.equal(lengthFromStatus(null), 4);
});

test("setting a PIN asks twice and starts over when they differ", () => {
  const steps = newPINSteps();
  assert.equal(steps.step, "first");
  assert.equal(steps.prompt, "Enter a 4-digit PIN");
  assert.deepEqual(steps.enter("12"), { step: "first", error: "A PIN is 4 digits." });
  assert.deepEqual(steps.enter("2468"), { step: "again" });
  assert.equal(steps.prompt, "Enter it again");
  const mismatch = steps.enter("1357");
  assert.equal(mismatch.step, "first");
  assert.match(mismatch.error, /didn't match/);
  assert.equal(steps.prompt, "Enter a 4-digit PIN");
  steps.enter("2468");
  assert.deepEqual(steps.enter("2468"), { step: "done", pin: "2468" });
  assert.equal(steps.step, "first", "nothing kept once it's done");
});

/** A random source that returns `values` in turn. */
const rolls = (...values) => { let i = 0; return () => values[i++ % values.length]; };
const DOTS = [{ x: 100, y: 50 }, { x: 132, y: 50 }, { x: 164, y: 50 }, { x: 196, y: 50 }];

test("an unlock celebrates once in a hundred, and the random source picks which", () => {
  assert.equal(CELEBRATION_CHANCE, 0.01);
  assert.deepEqual(CELEBRATIONS, ["confetti", "smile", "ripple"]);
  assert.equal(pickCelebration(rolls(0.5)), null);
  assert.equal(pickCelebration(rolls(0.01)), null, "exactly 1% is already too much");
  assert.equal(pickCelebration(rolls(0.0099, 0)), "confetti");
  assert.equal(pickCelebration(rolls(0, 0.5)), "smile");
  assert.equal(pickCelebration(rolls(0, 0.9999)), "ripple");
  // Over many unlocks: about one in a hundred, never more than a few.
  let seed = 7;
  const lcg = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  let count = 0;
  for (let i = 0; i < 20000; i++) if (pickCelebration(lcg)) count++;
  assert.ok(count > 120 && count < 300, `${count} celebrations in 20000 unlocks`);
});

test("every celebration is over within 600 ms and starts at the dots", () => {
  for (const kind of CELEBRATIONS) {
    const pieces = celebrationPieces(kind, DOTS, rolls(0.2, 0.7, 0.4, 0.9));
    assert.ok(pieces.length > 0, kind);
    for (const piece of pieces) {
      assert.ok(piece.delay + piece.duration <= CELEBRATION_MS, `${kind} runs ${piece.delay + piece.duration} ms`);
      assert.deepEqual(piece.frames[0], { x: 0, y: 0, opacity: piece.frames[0].opacity, scale: piece.frames[0].scale, rotate: 0 }, `${kind} starts in place`);
      assert.equal(piece.frames.at(-1).opacity, 0, `${kind} fades away`);
    }
  }
  assert.equal(celebrationPieces("confetti", DOTS).length, 16, "four bits from each dot");
  assert.deepEqual(celebrationPieces("unknown", DOTS), []);
  assert.deepEqual(celebrationPieces("ripple", []), []);
});

test("the smile: the outer dots end higher than the inner ones", () => {
  const ends = celebrationPieces("smile", DOTS).map(piece => piece.frames.at(-1).y);
  assert.ok(ends[0] < ends[1] && ends[3] < ends[2], ends.join(", "));
  assert.equal(ends[0], ends[3]);
});
