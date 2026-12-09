import test from "node:test";
import assert from "node:assert/strict";
import { offerFor } from "../overlay/lima/ui/music-offer.sys.mjs";

test("the player offers to follow the beat while notes fly and nothing is chosen", () => {
  const offer = offerFor({ running: true, choice: "ask" });
  assert.equal(offer.kind, "ask");
  assert.equal(offer.action, "Allow");
  assert.match(offer.detail, /Nothing is recorded or kept/);
});

test("no row while nothing plays, after No, or once Lima hears the music", () => {
  assert.equal(offerFor({ running: false, choice: "ask" }), null);
  assert.equal(offerFor({ running: true, choice: "off" }), null);
  assert.equal(offerFor({ running: true, choice: "on", access: "granted", hearing: true }), null);
  assert.equal(offerFor({ running: true, choice: "ask", hearing: true }), null);
});

test("while macOS's prompt is up the row says where to look, with no button", () => {
  const offer = offerFor({ running: true, choice: "on", access: "unknown", asked: true, asking: true });
  assert.equal(offer.kind, "waiting");
  assert.equal(offer.action, null);
});

test("refused or dismissed, the row opens System Settings", () => {
  for (const access of ["denied", "unknown"]) {
    const offer = offerFor({ running: true, choice: "on", access, asked: true });
    assert.equal(offer.kind, "settings");
    assert.equal(offer.action, "Settings");
    assert.match(offer.detail, /System Audio Recording Only/);
  }
});

test("allowed but nothing heard yet, or not asked yet this session: no row to nag with", () => {
  assert.equal(offerFor({ running: true, choice: "on", access: "granted" }), null);
  assert.equal(offerFor({ running: true, choice: "on", access: "unknown", asked: false }), null);
});
