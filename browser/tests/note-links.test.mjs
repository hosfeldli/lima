import assert from "node:assert/strict";
import test from "node:test";
import { noteLinkChoices, noteLinkTargets, notePath, resolveNoteLink } from "../overlay/lima/ui/notebook.sys.mjs";

const notes = [
  { id: "w", title: "Plan", modifiedAt: 3 },
  { id: "h", title: "plan", modifiedAt: 2 },
  { id: "i", title: "Plan", modifiedAt: 1 },
  { id: "b", title: "Budget", modifiedAt: 5 },
  { id: "t", title: "Plan", trashed: true },
  { id: "c", title: "Board", kind: "canvas" },
];
const folders = [
  { path: "Notes", notes: [{ id: "i" }, { id: "b" }] },
  { path: "Notes / Work / Clients", notes: [{ id: "w" }] },
  { path: "Notes / Home", notes: [{ id: "h" }] },
];

test("folder paths read without the Notes root", () => {
  assert.equal(notePath("Notes / Work / Clients"), "Work/Clients");
  assert.equal(notePath("Notes"), "");
  assert.equal(notePath(undefined), "");
});

test("[[ suggestions show the folder only for titles several notes share", () => {
  const targets = noteLinkTargets(notes, folders);
  assert.equal(targets.length, 5, "the trashed note isn't offered");
  const choices = noteLinkChoices(targets, "pla");
  assert.deepEqual(choices.map(choice => [choice.label, choice.detail, choice.link]), [
    ["Plan", "Work › Clients", "Work/Clients/Plan"],
    ["plan", "Home", "Home/plan"],
    ["Plan", "Inbox", "Inbox/Plan"],
  ]);
  const budget = noteLinkChoices(targets, "bud")[0];
  assert.deepEqual([budget.detail, budget.link], ["", "Budget"], "a unique title links plainly");
  assert.ok(!noteLinkChoices(targets, "").some(choice => choice.label === "Board"), "canvases aren't linked");
  assert.ok(!noteLinkChoices(targets, "plan", { exclude: "w" }).some(choice => choice.id === "w"), "not the note you're in");
  assert.equal(noteLinkChoices(targets, "home/").length, 1, "typing the folder narrows to it");
});

test("a folder-qualified link opens the note in that folder", () => {
  const targets = noteLinkTargets(notes, folders);
  assert.equal(resolveNoteLink("Work/Clients/Plan", targets).id, "w");
  assert.equal(resolveNoteLink("Clients/Plan", targets).id, "w", "the folder matches from its end");
  assert.equal(resolveNoteLink("Home/Plan", targets).id, "h");
  assert.equal(resolveNoteLink("Inbox/Plan", targets).id, "i");
  assert.equal(resolveNoteLink("Plan", targets).id, "w", "a bare shared title opens the latest");
  assert.equal(resolveNoteLink("Elsewhere/Plan", targets), null);
  assert.equal(resolveNoteLink("Budget", targets).id, "b");
  assert.equal(resolveNoteLink("", targets), null);
  // A title that itself has a slash is matched whole first.
  const slashed = noteLinkTargets([{ id: "s", title: "A/B testing" }], []);
  assert.equal(resolveNoteLink("A/B testing", slashed).id, "s");
});
