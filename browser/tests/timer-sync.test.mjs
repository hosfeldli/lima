import test from "node:test";
import assert from "node:assert/strict";
import { cleanTimer, leftAt, mergeTimers, parseSyncId, stamp, statusAt, timerChanges, timerSyncId, timersState, KEEP_MS } from "../overlay/lima/ui/timer-sync.sys.mjs";

const NOW = 1_800_000_000_000;
const running = (sid, rev, by, endsAt = NOW + 60_000) => ({ sid, state: "running", rev, by, durationMs: 60_000, endsAt, label: "Simmer", title: "Soup" });

test("a Cookbook timer has the same sync id everywhere", () => {
  assert.equal(timerSyncId("r-12", 3, 0), "r-12/3/0");
  assert.deepEqual(parseSyncId("r-12/3/0"), { cookbook: "r-12", step: 3, index: 0 });
  assert.equal(timerSyncId("", 1, 0), "");
  assert.equal(timerSyncId("has space", 1, 0), "");
  assert.equal(timerSyncId("r", -1, 0), "");
  assert.equal(parseSyncId("../x/1/1"), null);
});

test("the newest change to a timer wins, and ties go to the larger device handle", () => {
  const merged = mergeTimers([
    { timers: [running("r/0/0", NOW - 5000, "aa")] },
    { timers: [{ ...running("r/0/0", NOW - 1000, "bb"), state: "paused", remainingMs: 30_000 }] },
  ], NOW);
  assert.equal(merged.timers.length, 1);
  assert.equal(merged.timers[0].state, "paused");
  const tie = mergeTimers([{ timers: [running("r/0/0", NOW, "aa")] }, { timers: [{ ...running("r/0/0", NOW, "bb"), endsAt: NOW + 5 }] }], NOW);
  assert.equal(tie.timers[0].by, "bb");
});

test("a reset outlives an older running copy, then is forgotten after a day", () => {
  const reset = { sid: "r/1/0", state: "reset", rev: NOW, by: "aa" };
  assert.equal(mergeTimers([{ timers: [running("r/1/0", NOW - 10, "bb")] }, { timers: [reset] }], NOW).timers[0].state, "reset");
  assert.equal(mergeTimers([{ timers: [reset] }], NOW + KEEP_MS + 1).timers.length, 0);
});

test("running out isn't a change: every device sees it done on its own clock", () => {
  const timer = cleanTimer(running("r/2/1", NOW - 1000, "aa", NOW + 1000));
  assert.equal(statusAt(timer, NOW), "running");
  assert.equal(leftAt(timer, NOW), 1000);
  assert.equal(statusAt(timer, NOW + 1000), "done");
  assert.equal(leftAt(timer, NOW + 2000), 0);
  assert.equal(mergeTimers([{ timers: [timer] }], NOW + 1000 + KEEP_MS + 1).timers.length, 0);
});

test("whatever isn't a timer is left out", () => {
  const merged = mergeTimers([{ timers: [null, 3, { sid: "r/0/0", state: "melting", rev: 1, durationMs: 1000 },
    { sid: "r/0/0", state: "running", rev: NOW, durationMs: 1000 }, // no end
    { sid: "nope", state: "paused", rev: NOW, durationMs: 1000 }] }, "junk", { timers: "x" }], NOW);
  assert.deepEqual(merged.timers, []);
});

test("runs merge by recipe, newest first", () => {
  const merged = mergeTimers([
    { runs: [{ cookbook: "r", rev: NOW - 10, by: "a", steps: 5, step: 1 }] },
    { runs: [{ cookbook: "r", rev: NOW, by: "b", steps: 5, step: 9 }] },
  ], NOW);
  assert.equal(merged.runs[0].step, 4);
  assert.equal(merged.runs[0].by, "b");
});

test("changes name what to ring, schedule or cancel", () => {
  const before = mergeTimers([{ timers: [running("r/0/0", NOW - 10, "a"), running("r/0/1", NOW - 10, "a")] }], NOW);
  const after = mergeTimers([before, { timers: [stamp({ sid: "r/0/0", state: "reset" }, "b", NOW)] }], NOW);
  const changes = timerChanges(before, after);
  assert.deepEqual(changes.map(change => [change.sid, change.timer?.state, change.was?.state]), [["r/0/0", "reset", "running"]]);
  const gone = timerChanges(before, { timers: [] });
  assert.equal(gone.length, 2);
  assert.ok(gone.every(change => change.timer === null));
  const state = timersState(after, { name: "Kitchen Mac" }, NOW);
  assert.equal(state.v, 1);
  assert.equal(state.timers.length, 2);
});
