// Censor Mode's scrambler: same length and shape, different characters.
import test from "node:test";
import assert from "node:assert/strict";
import { firstCheck, hasLetters, scrambleChar, scrambleText, SKIPPED_ELEMENTS } from "../overlay/lima/ui/censor.sys.mjs";

const seeded = seed => () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed / 2 ** 31;
};

test("scrambled text keeps its length, spaces and punctuation", () => {
  const text = "Meet Ana at 4:30, room 12B — ok?\n\tThanks!";
  const out = scrambleText(text, seeded(7));
  assert.equal(out.length, text.length);
  for (let i = 0; i < text.length; i++) {
    if (!/[\p{L}\p{N}]/u.test(text[i])) assert.equal(out[i], text[i], `kept ${JSON.stringify(text[i])}`);
  }
  assert.notEqual(out, text);
});

test("letters keep their case, width class and kind", () => {
  const random = seeded(3);
  for (let i = 0; i < 200; i++) {
    assert.match(scrambleChar("e", random), /^[abcdeghknopqsuvxyz]$/);
    assert.match(scrambleChar("i", random), /^[fijlrt]$/);
    assert.match(scrambleChar("m", random), /^[mw]$/);
    assert.match(scrambleChar("Q", random), /^[A-Z]$/);
    assert.match(scrambleChar("W", random), /^[MW]$/);
    assert.match(scrambleChar("7", random), /^[0-9]$/);
    assert.match(scrambleChar("é", random), /^[a-z]$/);
    assert.match(scrambleChar("É", random), /^[A-Z]$/);
  }
});

test("other scripts stay in their own script", () => {
  const random = seeded(11);
  const han = scrambleText("你好世界", random);
  assert.equal(han.length, 4);
  assert.ok([...han].every(char => char >= "一" && char <= "龥"));
  const cyrillic = scrambleText("Привет", random);
  assert.match(cyrillic, /^[А-Я][а-я]{5}$/);
  const greek = scrambleText("ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ", random);
  assert.ok(![...greek].includes("΢"), "never the unassigned final-sigma capital");
});

test("emoji and other astral characters stay whole", () => {
  const text = "ok 👍🏽 done";
  const out = scrambleText(text, seeded(5));
  assert.equal(out.length, text.length);
  assert.equal(out.slice(3, 7), "👍🏽");
});

test("whitespace-only text has nothing to scramble", () => {
  assert.equal(hasLetters(" \n\t "), false);
  assert.equal(hasLetters("—…"), false);
  assert.equal(hasLetters("a"), true);
  assert.equal(scrambleText(" \n "), " \n ");
});

test("form values and unseen text are never scrambled in place", () => {
  for (const name of ["textarea", "option", "script", "style", "title", "template"]) assert.ok(SKIPPED_ELEMENTS.has(name), name);
});

test("turning Censor Mode off offers the method used last first", () => {
  // No PIN: macOS's prompt (Touch ID or the Mac's password) is the only way.
  assert.equal(firstCheck({ pinSet: false, biometrics: true, method: "pin" }), "mac");
  assert.equal(firstCheck({ pinSet: false }), "mac");
  // A PIN, used last or never: the PIN field first, with "Use Touch ID" under it.
  assert.equal(firstCheck({ pinSet: true, biometrics: true, method: "pin" }), "pin");
  assert.equal(firstCheck({ pinSet: true, biometrics: true }), "pin");
  // Touch ID last time: its prompt first, unless this Mac can't use it now.
  assert.equal(firstCheck({ pinSet: true, biometrics: true, method: "touchid" }), "mac");
  assert.equal(firstCheck({ pinSet: true, biometrics: false, method: "touchid" }), "pin");
  assert.equal(firstCheck({ pinSet: true, method: "password" }), "mac");
});
