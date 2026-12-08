import test from "node:test";
import assert from "node:assert/strict";
import { arrivalCue, arrivalHint } from "../overlay/lima/ui/mini-attention.sys.mjs";

test("Mini Lima takes the front when Lima has it, and only bounces when another app does", () => {
  assert.equal(arrivalCue({ appActive: true, miniActive: true }), "front");
  assert.equal(arrivalCue({ appActive: true, miniActive: false }), "raise", "a main window came up over it");
  assert.equal(arrivalCue({ appActive: false, miniActive: false }), "bounce", "never pulled over another app");
});

test("the note says where a page came from, with the shortcuts only the first time", () => {
  assert.equal(arrivalHint({ app: "Slack", first: true }), "From Slack · Esc closes · ⌘O opens in Lima");
  assert.equal(arrivalHint({ first: true }), "Esc closes · ⌘O opens in Lima");
  assert.equal(arrivalHint({ app: "Mail" }), "From Mail");
  assert.equal(arrivalHint({}), "");
  assert.equal(arrivalHint({ app: "Slack", joined: true }), "New page from Slack");
  assert.equal(arrivalHint({ joined: true }), "New page");
});
