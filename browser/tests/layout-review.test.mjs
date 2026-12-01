import assert from "node:assert/strict";
import test from "node:test";
import { clearIds, whyAsk } from "../overlay/lima/ui/layout-review.sys.mjs";

test("only clear workspaces are chosen for you", () => {
  assert.equal(whyAsk({}), null);
  assert.match(whyAsk({ parentLabel: "Personal" }), /“Personal”/);
  assert.match(whyAsk({ parentLabel: "" }), /your own tabs/);
  assert.match(whyAsk({ ownFolders: 2 }), /2 folders/);
  assert.match(whyAsk({ mainSpace: false, spaceName: "Work", parentLabel: "X" }), /“Work”/);
  assert.deepEqual(clearIds([{ id: "a", reason: null }, { id: "b", reason: "Ask" }]), ["a"]);
});
