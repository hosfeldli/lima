// Automatic cleanup (Settings → Data → Free Up Space) and self-repair of
// the session file: when they run and what they say.
import assert from "node:assert/strict";
import test from "node:test";
import { CLEANUP_EVERY_MS, storageBytesLabel, storageCleanupDue, storageCleanupLines, storageCleanupSummary } from "../overlay/lima/ui/auto-cleanup.sys.mjs";
import { isSession, onlyBlank, planRepair, SESSION_FILES, shouldSnapshot, SNAPSHOT_EVERY_MS, SNAPSHOT_FILE, tabCount } from "../overlay/lima/ui/session-repair.sys.mjs";

test("cleanup runs while idle at most once a day, and never when it's off", () => {
  const now = 10 * CLEANUP_EVERY_MS;
  assert.equal(storageCleanupDue({ automatic: true, lastRun: 0, now }), true);
  assert.equal(storageCleanupDue({ automatic: true, lastRun: now - CLEANUP_EVERY_MS + 1, now }), false);
  assert.equal(storageCleanupDue({ automatic: true, lastRun: now - CLEANUP_EVERY_MS, now }), true);
  assert.equal(storageCleanupDue({ automatic: false, lastRun: 0, now }), false);
});

test("space reclaimed reads plainly", () => {
  assert.equal(storageBytesLabel(0), "0 bytes");
  assert.equal(storageBytesLabel(1), "1 byte");
  assert.equal(storageBytesLabel(2048), "2 KB");
  assert.equal(storageBytesLabel(5.5 * 1_048_576), "5.5 MB");
  assert.equal(storageBytesLabel(3 * 1_073_741_824), "3.00 GB");
  assert.equal(storageCleanupSummary(null), "Lima hasn't freed up any space yet.");
  const report = { at: 1_000_000, bytes: 3 * 1_048_576, total: 10 * 1_048_576, parts: [
    { id: "rewind", title: "Expired Browsing Rewind pages", count: 4, bytes: 0 },
    { id: "thumbnails", title: "Unused thumbnails", count: 12, bytes: 400_000 },
    { id: "attachments", title: "Unused attachment files", count: 0, bytes: 0 },
    { id: "caches", title: "Browser caches", count: 1, bytes: 2_000_000 },
  ] };
  assert.equal(storageCleanupSummary(report, 1_000_000 + 3 * 3600_000), "Last freed up 3 hours ago: 3.0 MB reclaimed. 10.0 MB in all.");
  assert.deepEqual(storageCleanupLines(report), ["Expired Browsing Rewind pages: 4, 0 bytes", "Unused thumbnails: 12, 391 KB", "Browser caches: 1.9 MB"]);
});

const state = tabs => ({ windows: [{ tabs: Array.from({ length: tabs }, (_, i) => ({ entries: [{ url: `https://example.com/${i}` }] })) }] });

test("session files are read for tabs", () => {
  assert.equal(tabCount(state(3)), 3);
  assert.equal(tabCount({ windows: [state(2).windows[0], state(1).windows[0]] }), 3);
  assert.equal(tabCount(null), 0);
  assert.equal(isSession({ windows: [] }), true);
  assert.equal(isSession("garbage"), false);
  assert.deepEqual(SESSION_FILES.slice(0, 2), ["sessionstore.jsonlz4", "sessionstore-backups/recovery.jsonlz4"]);
  assert.match(SNAPSHOT_FILE, /lima-last-good/);
});

test("a damaged session is put back from the newest whole copy, only over blank windows", () => {
  const checks = [
    { file: "sessionstore.jsonlz4", exists: true, ok: false, tabs: 0 },
    { file: "sessionstore-backups/recovery.jsonlz4", exists: true, ok: false, tabs: 0 },
    { file: "sessionstore-backups/recovery.baklz4", exists: false, ok: false, tabs: 0 },
    { file: "sessionstore-backups/previous.jsonlz4", exists: true, ok: true, tabs: 0 },
    { file: SNAPSHOT_FILE, exists: true, ok: true, tabs: 4 },
  ];
  const plan = planRepair(checks, { startupRestored: 0, restoresSession: true, openURLs: ["about:newtab"] });
  assert.deepEqual(plan.damaged, ["sessionstore.jsonlz4", "sessionstore-backups/recovery.jsonlz4"]);
  assert.equal(plan.restoreFrom, SNAPSHOT_FILE);
  assert.match(plan.note, /restored 4 tabs from lima-last-good\.jsonlz4/);
  // You already opened something: nothing is replaced.
  assert.equal(planRepair(checks, { openURLs: ["https://example.com/"] }).restoreFrom, null);
  // Lima doesn't reopen the last session on this Mac: nothing is replaced.
  assert.equal(planRepair(checks, { restoresSession: false, openURLs: ["about:blank"] }).restoreFrom, null);
  // Firefox already fell back to a backup: it's only noted.
  const fell = planRepair(checks, { startupRestored: 5 });
  assert.equal(fell.restoreFrom, null);
  assert.match(fell.note, /used a backup/);
  // Nothing damaged: nothing to do.
  assert.deepEqual(planRepair(checks.map(check => ({ ...check, ok: check.exists })), {}), { damaged: [], restoreFrom: null, note: "" });
  assert.equal(onlyBlank(["about:blank", "about:newtab", "about:lima?view=home", ""]), true);
});

test("Lima's snapshot is refreshed at most every ten minutes, and only with tabs", () => {
  assert.equal(shouldSnapshot({ lastAt: 0, now: SNAPSHOT_EVERY_MS, tabs: 2 }), true);
  assert.equal(shouldSnapshot({ lastAt: 1, now: SNAPSHOT_EVERY_MS, tabs: 2 }), false);
  assert.equal(shouldSnapshot({ lastAt: 0, now: SNAPSHOT_EVERY_MS, tabs: 0 }), false);
});
