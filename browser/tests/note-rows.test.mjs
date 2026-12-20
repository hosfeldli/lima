import test from "node:test";
import assert from "node:assert/strict";
import { sidebarFolderFor } from "../overlay/lima/ui/note-rows.sys.mjs";

const folders = [
  { id: "work", path: ["Work"], active: true },
  { id: "clients", path: ["Work", "Clients"], active: true },
  { id: "reading", path: ["Reading"], active: true },
  { id: "reading-home", path: ["Reading"], active: false },
  { id: "recipes-deep", path: ["Home", "Recipes"], active: true },
  { id: "dup-a", path: ["Ideas"], active: true },
  { id: "dup-b", path: ["Ideas"], active: true },
];

test("a Notebook folder finds the sidebar folder with its name", () => {
  assert.equal(sidebarFolderFor(["Work"], folders), "work");
  assert.equal(sidebarFolderFor(["work", "  clients "], folders), "clients");
  // A nested folder by its own name, when nothing at the top has it.
  assert.equal(sidebarFolderFor(["Clients"], folders), "clients");
  assert.equal(sidebarFolderFor(["Recipes"], folders), "recipes-deep");
  // The Space you're in wins.
  assert.equal(sidebarFolderFor(["Reading"], folders), "reading");
});

test("no folder, or two that tie, places nothing", () => {
  assert.equal(sidebarFolderFor([], folders), null);
  assert.equal(sidebarFolderFor(["Travel"], folders), null);
  assert.equal(sidebarFolderFor(["Ideas"], folders), null);
  assert.equal(sidebarFolderFor(["Home", "Work"], folders), null);
});
