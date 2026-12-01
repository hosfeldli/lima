import assert from "node:assert/strict";
import test from "node:test";
import { breadcrumbs, changeFor, createHistory, deletedIn, diffLines, fileSize, joinPath, parentOf, withMention } from "../overlay/lima/ui/project-files.sys.mjs";

test("breadcrumbs lead from the project down", () => {
  assert.deepEqual(breadcrumbs("", "Lima"), [["Lima", ""]]);
  assert.deepEqual(breadcrumbs("a/b", "Lima"), [["Lima", ""], ["a", "a"], ["b", "a/b"]]);
  assert.equal(parentOf("a"), "");
  assert.equal(joinPath("", "a"), "a");
  assert.equal(joinPath("a", "b"), "a/b");
});

test("going somewhere new clears forward, and staying put adds nothing", () => {
  const history = createHistory({ path: "" });
  history.go({ path: "a" });
  history.go({ path: "a" });
  history.go({ path: "a/b" });
  assert.equal(history.back().path, "a");
  assert.ok(history.canForward);
  history.go({ path: "c" });
  assert.ok(!history.canForward);
  assert.equal(history.back().path, "a");
  assert.equal(history.back().path, "");
  assert.ok(!history.canBack);
  assert.equal(history.back().path, "");
});

test("changes show on files, their folders and deleted files", () => {
  const changes = [{ path: "src/a", state: "modified" }, { path: "src/deep/b", state: "untracked" }, { path: "src/gone", state: "deleted" }];
  assert.equal(changeFor({ kind: "file", path: "src/a" }, changes).label, "Modified");
  assert.equal(changeFor({ kind: "folder", path: "src" }, changes).label, "3 changed");
  assert.equal(changeFor({ kind: "folder", path: "sr" }, changes), null);
  assert.equal(changeFor({ kind: "file", path: "src" }, changes), null);
  assert.deepEqual(deletedIn("src", changes).map(entry => entry.name), ["gone"]);
  assert.deepEqual(deletedIn("", changes), []);
});

test("a changed line that looks like a header is still a change", () => {
  const kinds = diffLines("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n--- old\n+++ new\n same\n\\ No newline").map(line => line.kind);
  assert.deepEqual(kinds, ["meta", "meta", "meta", "hunk", "removed", "added", "same", "meta"]);
});

test("asking in chat keeps your draft", () => {
  assert.equal(withMention("", "a b.txt"), "`a b.txt` ");
  assert.equal(withMention("Please check this \n", "a"), "Please check this\n\n`a` ");
  assert.equal(withMention("", "odd`name"), "`odd'name` ");
});

test("file sizes", () => {
  assert.deepEqual([0, 999, 1000, 15_300, 2_500_000].map(fileSize), ["0 B", "999 B", "1.0 KB", "15 KB", "2.5 MB"]);
});
