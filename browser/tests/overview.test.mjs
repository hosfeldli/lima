import assert from "node:assert/strict";
import test from "node:test";
import { overviewPages, recentActivity } from "../overlay/lima/ui/overview.sys.mjs";

const T = 1_790_000_000_000;

test("activity is newest first and only what was saved", () => {
  const rows = recentActivity({
    chats: [{ id: "a", title: "Main", updatedAt: T, lastStatus: "complete" }, { id: "empty", title: "Chat 2", updatedAt: T + 99 },
      { id: "b", title: "Failed", updatedAt: T + 5, lastStatus: "failed", lastErrorKind: "other" },
      { id: "c", title: "Stopped", updatedAt: T + 1, lastStatus: "failed", lastErrorKind: "cancelled" }],
    // Notes' times can be in seconds.
    notes: [{ id: "n", title: "", modifiedAt: T / 1000 + 10 }, { id: "gone", modifiedAt: T + 9e6, trashed: true }, { id: "old", modifiedAt: T + 9e6, archived: true }],
    tasks: [{ id: "t", title: "Daily", runs: [{ at: T - 5 }, { at: T + 2, error: "No" }] }, { id: "never", title: "Never", runs: [] }],
  });
  assert.deepEqual(rows.map(row => [row.id, row.detail]), [["n", "Edited"], ["b", "Couldn't finish"], ["t", "Didn't start"], ["c", "Stopped"], ["a", "Last message"]]);
  assert.equal(rows[0].title, "Untitled");
  assert.equal(recentActivity({ notes: Array.from({ length: 20 }, (_, i) => ({ id: String(i), modifiedAt: T + i })), limit: 3 }).length, 3);
  assert.deepEqual(recentActivity(), []);
});

test("a page that's both open and linked is one row", () => {
  const pages = overviewPages([{ url: "https://a.example/", title: "A", label: "Docs" }, { url: "about:lima?note=1", title: "N" }],
    [{ kind: "page", reference: "https://a.example/", title: "Old" }, { kind: "page", reference: "https://b.example/" },
      { kind: "page", reference: "javascript:alert(1)" }, { kind: "note", reference: "1" }]);
  assert.deepEqual(pages, [{ url: "https://a.example/", title: "Docs", open: true, linked: true },
    { url: "https://b.example/", title: "https://b.example/", open: false, linked: true }]);
});
