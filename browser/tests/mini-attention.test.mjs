import test from "node:test";
import assert from "node:assert/strict";
import { arrivalCue, arrivalHint, arrivalNotice } from "../overlay/lima/ui/mini-attention.sys.mjs";

test("Mini Lima takes the front when Lima has it, stays put when it's on screen over another app, and only then bounces", () => {
  assert.equal(arrivalCue({ appActive: true, miniActive: true }), "front");
  assert.equal(arrivalCue({ appActive: true, miniActive: false }), "raise", "a main window came up over it");
  assert.equal(arrivalCue({ appActive: false, onScreen: true }), "shown", "over a full-screen app: visible, nothing more");
  assert.equal(arrivalCue({ appActive: false, onScreen: false }), "bounce", "not on screen where you are: bounce and notify");
  assert.equal(arrivalCue({ appActive: false }), "bounce", "unknown: never silently vanish");
});

test("the notification says it opened in Mini Lima, what and from where", () => {
  assert.deepEqual(arrivalNotice({ title: "Plan", app: "Slack" }), { title: "Opened in Mini Lima", text: "Plan from Slack. Click to see it." });
  assert.equal(arrivalNotice({}).text, "A page. Click to see it.");
});

test("the note says where a page came from", () => {
  assert.equal(arrivalHint({ app: "Mail" }), "From Mail");
  assert.equal(arrivalHint({}), "");
  assert.equal(arrivalHint({ app: "Slack", joined: true }), "New page from Slack");
  assert.equal(arrivalHint({ joined: true }), "New page");
});
