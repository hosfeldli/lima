// A PIN as four dots: what the hidden field keeps, when it checks, what
// VoiceOver hears, and setting a PIN twice.
import test from "node:test";
import assert from "node:assert/strict";
import { dotCount, isComplete, isNewPIN, lengthFromStatus, newPINSteps, nextValue, pastedPIN, pinLabel, PIN_LENGTH }
  from "../overlay/lima/ui/pin-entry.sys.mjs";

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
