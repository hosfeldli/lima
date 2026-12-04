import assert from "node:assert/strict";
import test from "node:test";
import { dueSnoozes, nextCheck, snoozeChoices, snoozeRecord, wakeLabel } from "../overlay/lima/ui/snooze.sys.mjs";

const local = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();

test("a Tuesday morning offers later today, this evening, tomorrow, the weekend and next week", () => {
  const now = local(2026, 12, 1, 10, 7); // Tuesday
  const choices = Object.fromEntries(snoozeChoices(now).map(choice => [choice.id, choice.until]));
  assert.deepEqual(Object.keys(choices), ["later", "evening", "tomorrow", "weekend", "week"]);
  assert.equal(choices.later, local(2026, 12, 1, 13, 15));
  assert.equal(choices.evening, local(2026, 12, 1, 18));
  assert.equal(choices.tomorrow, local(2026, 12, 2, 9));
  assert.equal(choices.weekend, local(2026, 12, 5, 9));
  assert.equal(choices.week, local(2026, 12, 7, 9));
});

test("late on a Friday there's no evening, later today or weekend", () => {
  const now = local(2026, 12, 4, 22, 30); // Friday
  assert.deepEqual(snoozeChoices(now).map(choice => choice.id), ["tomorrow", "week"]);
  assert.equal(snoozeChoices(now).at(-1).until, local(2026, 12, 7, 9));
});

test("wake times read as a time, tomorrow, a weekday or a date", () => {
  const now = local(2026, 12, 1, 10);
  assert.match(wakeLabel(local(2026, 12, 1, 18), now), /^6:00/);
  assert.match(wakeLabel(local(2026, 12, 2, 9), now), /^Tomorrow, 9:00/);
  assert.match(wakeLabel(local(2026, 12, 5, 9), now), /^Saturday, 9:00/);
  assert.match(wakeLabel(local(2026, 12, 20, 9), now), /^Dec 20, 9:00/);
});

test("due tabs come back oldest first, and a long wait is checked again within the hour", () => {
  const now = local(2026, 12, 1, 10);
  const list = [{ id: "b", until: now - 10 }, { id: "c", until: now + 5000 }, { id: "a", until: now - 1000 }, { id: "d", until: now + 86_400_000 }];
  const { due, waiting } = dueSnoozes(list, now);
  assert.deepEqual(due.map(item => item.id), ["a", "b"]);
  assert.deepEqual(waiting.map(item => item.id), ["c", "d"]);
  assert.equal(nextCheck(waiting, now), 5000);
  assert.equal(nextCheck([{ until: now + 86_400_000 }], now), 3_600_000);
  assert.equal(nextCheck([{ until: now - 5 }], now), 1000);
  assert.equal(nextCheck([], now), null);
});

test("only web pages are snoozed", () => {
  assert.equal(snoozeRecord({ id: "1", url: "about:lima?note=1", until: 5 }), null);
  assert.equal(snoozeRecord({ id: "1", url: "https://a.example/", until: NaN }), null);
  const record = snoozeRecord({ id: 7, url: "https://a.example/", title: "", until: 5, at: 1, userContextId: "2" });
  assert.deepEqual(record, { id: "7", url: "https://a.example/", title: "https://a.example/", until: 5, at: 1, userContextId: 2 });
});
