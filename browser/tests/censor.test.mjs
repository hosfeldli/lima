// Censor Mode's rules: which keys go through, Tab staying in the PIN card,
// and which check comes first.
import test from "node:test";
import assert from "node:assert/strict";
import { censorKeyAllowed, CHROME_BLUR_PX, cycleFocus, firstCheck, mergedLockPrefs, PAGE_BLUR_PX, SWIPE_EVENTS } from "../overlay/lima/ui/censor.sys.mjs";

const key = (name, mods = {}) => ({ key: name, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

test("pages blur enough that nothing reads", () => {
  assert.ok(PAGE_BLUR_PX >= 12);
  assert.ok(CHROME_BLUR_PX >= 5);
});

test("outside the PIN card, only Quit, Hide, Minimize and ⌃⌘H go through", () => {
  for (const name of ["q", "h", "m"]) assert.ok(censorKeyAllowed(key(name, { metaKey: true })), `⌘${name}`);
  assert.ok(censorKeyAllowed(key("H", { metaKey: true, ctrlKey: true })), "⌃⌘H");
  for (const blocked of [key("t", { metaKey: true }), key("l", { metaKey: true }), key("w", { metaKey: true }), key("a"), key("Tab"),
    key("ArrowLeft"), key("[", { metaKey: true }), key("ArrowLeft", { metaKey: true }), key("v", { metaKey: true }), key(" ")]) {
    assert.ok(!censorKeyAllowed(blocked), JSON.stringify(blocked));
  }
});

test("in the PIN card, typing and editing work, browser shortcuts don't", () => {
  for (const ok of [key("1"), key("Backspace"), key("Tab"), key("Tab", { shiftKey: true }), key("Enter"), key("Escape"),
    key("v", { metaKey: true }), key("a", { metaKey: true })]) assert.ok(censorKeyAllowed(ok, true), JSON.stringify(ok));
  for (const blocked of [key("t", { metaKey: true }), key("l", { metaKey: true }), key("ArrowLeft", { metaKey: true }), key("k", { metaKey: true })]) {
    assert.ok(!censorKeyAllowed(blocked, true), JSON.stringify(blocked));
  }
});

test("Tab goes round the card and never leaves it", () => {
  assert.equal(cycleFocus(2, 0), 1);
  assert.equal(cycleFocus(2, 1), 0);
  assert.equal(cycleFocus(2, 0, true), 1);
  assert.equal(cycleFocus(3, -1), 0);
  assert.equal(cycleFocus(3, -1, true), 2);
  assert.equal(cycleFocus(1, 0), 0);
  assert.equal(cycleFocus(0, 0), -1);
});

test("every sideways swipe is stopped", () => {
  assert.ok(SWIPE_EVENTS.includes("MozSwipeGestureMayStart"), "the one that lets a history swipe begin");
  assert.ok(SWIPE_EVENTS.includes("MozSwipeGesture"));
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

test("digits, Delete and Return typed off the PIN field still go to it", async () => {
  const { keyForPIN } = await import("../overlay/lima/ui/pin-entry.sys.mjs");
  assert.equal(keyForPIN({ key: "7" }), "digit");
  assert.equal(keyForPIN({ key: "Backspace" }), "delete");
  assert.equal(keyForPIN({ key: "Enter" }), "submit");
  // Shortcuts and letters stay what they are.
  assert.equal(keyForPIN({ key: "7", metaKey: true }), null);
  assert.equal(keyForPIN({ key: "a" }), null);
  assert.equal(keyForPIN(null), null);
});

test("App Lock's and Censor Mode's settings merge into the one Lock's", () => {
  // Nothing set: nothing to move.
  assert.deepEqual(mergedLockPrefs({}), { method: "", offered: false, awayMinutes: undefined, onSleep: undefined });
  // How you unlocked last: App Lock's, else Censor Mode's; never anything else.
  assert.equal(mergedLockPrefs({ lockMethod: "pin", censorMethod: "touchid" }).method, "pin");
  assert.equal(mergedLockPrefs({ censorMethod: "touchid" }).method, "touchid");
  assert.equal(mergedLockPrefs({ censorMethod: "1234" }).method, "");
  assert.equal(mergedLockPrefs({ censorOffered: true }).offered, true);
  // Away and sleep only worked with a PIN on open: kept then, cleared otherwise.
  assert.deepEqual(mergedLockPrefs({ lockOnOpen: true, awayMinutes: 5, onSleep: true }), { method: "", offered: false, awayMinutes: undefined, onSleep: undefined });
  const inert = mergedLockPrefs({ lockOnOpen: false, awayMinutes: 15, onSleep: true });
  assert.equal(inert.awayMinutes, 0);
  assert.equal(inert.onSleep, false);
  assert.equal(mergedLockPrefs({ awayMinutes: 1 }).awayMinutes, 0);
});
