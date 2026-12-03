import assert from "node:assert/strict";
import test from "node:test";
import { popupGoesToGlance } from "../overlay/lima/LimaGlanceLinks.sys.mjs";

const owner = { id: "page" };
const tab = { id: "new" };

test("a page's pop-ups and new-tab links open in Glance", () => {
  for (const url of ["https://accounts.example/signin", "http://a.example/", "about:blank", ""]) {
    assert.equal(popupGoesToGlance({ enabled: true, owner, tab, url }), true, url);
  }
});

test("background opens, chained pop-ups and the setting keep an ordinary tab", () => {
  // ⌘-click and middle-click open in the background, which leaves no owner.
  assert.equal(popupGoesToGlance({ enabled: true, owner: null, tab, url: "https://a.example/" }), false);
  assert.equal(popupGoesToGlance({ enabled: false, owner, tab, url: "https://a.example/" }), false);
  assert.equal(popupGoesToGlance({ enabled: true, owner, tab, url: "https://a.example/", ownerInGlance: true }), false);
  assert.equal(popupGoesToGlance({ enabled: true, owner, tab, url: "https://a.example/", glanceOpen: true }), false);
  assert.equal(popupGoesToGlance({ enabled: true, owner, tab, url: "about:preferences" }), false);
  assert.equal(popupGoesToGlance({ enabled: true, owner: tab, tab, url: "https://a.example/" }), false);
});
