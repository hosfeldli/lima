/* Recipe timers between your devices: the Macs and iPhone in one pairing.
 *
 * Only Cookbook recipes' timers travel, and only while Cookbook sync is on.
 * Each device puts its whole picture of them on the relay's "timers" channel
 * (one sealed state per device, the latest only) and reads the others'. A
 * timer is known everywhere by its sync id: the Cookbook recipe's id, the
 * step and the timer's place in that step, so the Mac and the phone mean the
 * same timer however each names it locally.
 *
 * The newest change wins, timer by timer: every start, pause, added minutes
 * and reset stamps `rev` (milliseconds) and `by` (the device's handle, which
 * breaks ties). Running out isn't a change: every device sees `endsAt` pass
 * on its own clock and rings by itself. A reset stays as a tombstone for a
 * day, so a device that was asleep can't bring the timer back. Each device
 * passes on what it heard, so a timer survives the device that started it
 * going quiet.
 *
 * Which timer is which, on every device (recipe.sys.mjs and the Cookbook
 * record, never anything a device works out for its own screen):
 *   - `step` is the step's place in the record's `recipe.steps`, counted
 *     after strings become `{ text }` and entries without text are left out
 *     (cookbook.js `steps()`, phone-cookbook.js `stepsOf`): the step's own
 *     index, never its place in Cook along's order (`cookSequence`).
 *   - `index` is the timer's place in that step's own times: `step.timers`
 *     if the record has them, else `stepTimers(step.text)`, unfiltered (an
 *     optional or "within" time keeps its place, so leaving it off a screen
 *     doesn't move the others).
 *   - A step with no times of its own may have a typical one
 *     (`typicalTimer`): it is index 0, as there's no other.
 *   - "Add 5 min" on a step with no timer makes one at EXTRA_INDEX.
 *
 * Pure: no Firefox, no browser. The Mac (LimaRecipeTimers) and the phone
 * (copied by phone/scripts/shared_js.py) run this same file. */

export const TIMERS_VERSION = 1;
/** Resets and finished timers are forgotten this long after their last change. */
export const KEEP_MS = 24 * 3600 * 1000;
export const MAX_MS = 3 * 24 * 3600 * 1000;
export const MAX_TIMERS = 60;
export const MAX_RUNS = 20;
/** The index of a timer "Add 5 min" made on a step with none of its own. */
export const EXTRA_INDEX = 99;
/** A timer that ran out before this device heard of it rings only this soon after. */
export const RING_GRACE_MS = 60_000;
const STATES = new Set(["running", "paused", "done", "reset"]);

const text = (value, limit) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
const whole = (value, low, high) => Number.isFinite(Number(value)) ? Math.max(low, Math.min(high, Math.round(Number(value)))) : null;
const RECIPE_ID = /^[\w-]{1,80}$/;

/** A Cookbook timer's id on every device, or "" for a timer that doesn't sync. */
export function timerSyncId(cookbook, step, index) {
  if (!RECIPE_ID.test(cookbook ?? "") || !Number.isInteger(step) || !Number.isInteger(index) || step < 0 || index < 0) return "";
  return `${cookbook}/${step}/${index}`;
}

/** The parts of a sync id, or null. */
export function parseSyncId(sid) {
  const match = /^([\w-]{1,80})\/(\d{1,4})\/(\d{1,3})$/.exec(String(sid ?? ""));
  return match ? { cookbook: match[1], step: Number(match[2]), index: Number(match[3]) } : null;
}

/** `a` is the newer change. */
export function newer(a, b) {
  if (!b) return Boolean(a);
  if (!a) return false;
  return a.rev > b.rev || (a.rev === b.rev && String(a.by) > String(b.by));
}

/** A timer as it travels, checked and held to sensible sizes; null if it isn't one. */
export function cleanTimer(raw) {
  const where = parseSyncId(raw?.sid);
  const rev = whole(raw?.rev, 1, 8.64e15);
  if (!where || !rev || !STATES.has(raw?.state)) return null;
  const durationMs = whole(raw.durationMs, 1000, MAX_MS);
  if (!durationMs && raw.state !== "reset") return null;
  const timer = { sid: raw.sid, ...where, state: raw.state, rev, by: text(raw.by, 40),
    title: text(raw.title, 120), label: text(raw.label, 120), durationMs: durationMs ?? 0 };
  if (raw.state === "running") {
    const endsAt = whole(raw.endsAt, 1, 8.64e15);
    if (!endsAt) return null;
    timer.endsAt = endsAt;
  } else if (raw.state === "paused") {
    timer.remainingMs = whole(raw.remainingMs, 0, MAX_MS) ?? 0;
  }
  return timer;
}

/** A whole-recipe run (Cook along's step) as it travels; null if it isn't one. */
export function cleanRun(raw) {
  const rev = whole(raw?.rev, 1, 8.64e15);
  if (!RECIPE_ID.test(raw?.cookbook ?? "") || !rev) return null;
  const steps = whole(raw.steps, 1, 200) ?? 1;
  return { cookbook: raw.cookbook, rev, by: text(raw.by, 40), stopped: raw.stopped === true,
    steps, step: whole(raw.step, 0, steps - 1) ?? 0, startedAt: whole(raw.startedAt, 0, 8.64e15) ?? 0, title: text(raw.title, 120) };
}

/** What the user sees: a running timer whose time has passed is done. */
export function statusAt(timer, now) {
  if (timer?.state === "running" && timer.endsAt <= now) return "done";
  return timer?.state ?? "reset";
}

/** Milliseconds left at `now`. */
export function leftAt(timer, now) {
  const status = statusAt(timer, now);
  if (status === "running") return Math.max(0, timer.endsAt - now);
  if (status === "paused") return timer.remainingMs;
  return 0;
}

/** Still worth keeping at `now`: not an old reset or long-finished timer. */
function kept(timer, now) {
  const status = statusAt(timer, now);
  if (status === "reset" || status === "done") return now - Math.max(timer.rev, timer.endsAt ?? 0) < KEEP_MS;
  return true;
}

/** The newest of each timer and run across every device's list. */
export function mergeTimers(lists, now = Date.now()) {
  const timers = new Map(), runs = new Map();
  for (const list of lists) {
    for (const raw of Array.isArray(list?.timers) ? list.timers : []) {
      const timer = cleanTimer(raw);
      if (timer && kept(timer, now) && newer(timer, timers.get(timer.sid))) timers.set(timer.sid, timer);
    }
    for (const raw of Array.isArray(list?.runs) ? list.runs : []) {
      const run = cleanRun(raw);
      if (run && now - run.rev < KEEP_MS * 3 && newer(run, runs.get(run.cookbook))) runs.set(run.cookbook, run);
    }
  }
  const byNewest = (a, b) => b.rev - a.rev;
  return { timers: [...timers.values()].sort(byNewest).slice(0, MAX_TIMERS), runs: [...runs.values()].sort(byNewest).slice(0, MAX_RUNS) };
}

/** This device's state for the relay. */
export function timersState(merged, { name = "" } = {}, now = Date.now()) {
  return { v: TIMERS_VERSION, name: text(name, 80), at: now, timers: merged.timers ?? [], runs: merged.runs ?? [] };
}

/** A local change, stamped: start, pause, add or reset. */
export function stamp(timer, device, now = Date.now()) {
  return { ...timer, rev: now, by: text(device, 40) };
}

/** What a merge changed, so a device can ring, schedule or cancel:
 *  [{ sid, timer, was }] where `timer` is the new one and `was` the old. */
export function timerChanges(before, after) {
  const old = new Map((before?.timers ?? []).map(timer => [timer.sid, timer]));
  const out = [];
  for (const timer of after?.timers ?? []) {
    const was = old.get(timer.sid);
    old.delete(timer.sid);
    if (!was || was.rev !== timer.rev || was.by !== timer.by) out.push({ sid: timer.sid, timer, was: was ?? null });
  }
  for (const was of old.values()) out.push({ sid: was.sid, timer: null, was });
  return out;
}
