/* Recipe timers: the step timers and whole-recipe runs in Cookbook recipes
 * (and recipe notes saved before the Cookbook).
 * They run here, in the browser, so they keep going when you switch tabs or
 * reload the note, and close with Lima (nothing is saved to disk). When one
 * finishes Lima plays a soft chime (unless you turned the sound off) and
 * shows a toast; while you're in another app the toast waits until you come
 * back, and Lima never takes focus. Recipe pages hear about every change
 * (broadcast "recipe.timers") and draw the countdowns themselves.
 *
 * Cookbook recipes' timers and Cook along runs follow you between your
 * paired devices (your other Macs and the iPhone app) while Cookbook sync is
 * on: every start, pause, added minutes, reset and run change here is
 * stamped and the whole picture goes, sealed, on the relay's "timers"
 * channel (sync.timers.publish); what the others put there is merged by
 * ui/timer-sync.sys.mjs's rule (newest change wins, timer by timer) and run
 * here, so each device counts down, and rings, on its own. Recipe notes'
 * timers and private windows' stay on this Mac. */
import { showToast } from "resource://lima/LimaToast.sys.mjs";
import { RING_GRACE_MS, mergeTimers, statusAt, timerChanges, timerSyncId, timersState } from "resource://lima/ui/timer-sync.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  broadcastToLimaPages: "resource://lima/actors/LimaParent.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const SOUND_PREF = "lima.recipes.timerSound";
const MAX_TIMERS = 40;
const MAX_MS = 3 * 24 * 3600 * 1000;

const timers = new Map();
const runs = new Map();
const handles = new Map();

/* ---------- Between your devices ---------- */

/** Bursts of changes (a double click, Add 5 min twice) go as one. */
const PUBLISH_MS = 200;
const REMOTE_MS = 80;
const sync = {
  started: false,
  /** The merged picture: sid → timer and cookbook id → run, as they travel. */
  wire: new Map(), wireRuns: new Map(),
  /** This Mac's handle on the relay (stamps `by`). */
  me: "",
  /** What this Mac last put on the relay, so an unchanged picture isn't sent again. */
  sent: "",
  publishTimer: null, remoteTimer: null,
  busy: null, again: false, listed: false,
};

const COOKBOOK_ID = /^cookbook:([\w-]{1,80}):(\d{1,4}):(\d{1,3})$/;
/** A Cookbook timer's local id, the same on this Mac for one sync id. */
const localId = ({ cookbook, step, index }) => `cookbook:${cookbook}:${step}:${index}`;
const runKeyOf = cookbook => `cookbook:${cookbook}`;
/** The sync id of a timer that syncs, or "". */
function sidOf(timer) {
  if (!timer?.cookbook || timer.local) return "";
  const match = COOKBOOK_ID.exec(timer.id);
  return match && match[1] === timer.cookbook ? timerSyncId(match[1], Number(match[2]), Number(match[3])) : "";
}
const signature = picture => JSON.stringify([picture.timers.map(timer => [timer.sid, timer.rev, timer.by]), picture.runs.map(run => [run.cookbook, run.rev, run.by])]);
const picture = () => ({ timers: [...sync.wire.values()], runs: [...sync.wireRuns.values()] });
/** Nothing at all, which a Mac that never had a timer doesn't send either. */
const NOTHING = signature({ timers: [], runs: [] });
sync.sent = NOTHING;

/** A timer you changed here, stamped and on its way. */
function touch(timer, now = Date.now()) {
  if (!timer.sid) return;
  const match = COOKBOOK_ID.exec(timer.id);
  const base = { sid: timer.sid, cookbook: timer.cookbook, step: Number(match[2]), index: Number(match[3]), rev: now, by: sync.me,
    title: timer.title, label: timer.label, durationMs: timer.durationMs };
  // Every device sees a running timer end on its own clock: done isn't a change.
  if (timer.state === "running") sync.wire.set(timer.sid, { ...base, state: "running", endsAt: timer.endsAt });
  else if (timer.state === "paused") sync.wire.set(timer.sid, { ...base, state: "paused", remainingMs: timer.remainingMs });
  else if (timer.state === "reset") sync.wire.set(timer.sid, { ...base, state: "reset" });
  timer.rev = now;
  publishSoon();
}

function touchRun(cookbook, run, now = Date.now()) {
  if (!/^[\w-]{1,80}$/.test(cookbook ?? "")) return;
  sync.wireRuns.set(cookbook, run
    ? { cookbook, rev: now, by: sync.me, stopped: false, steps: run.steps, step: run.step, startedAt: run.startedAt, title: run.title }
    : { cookbook, rev: now, by: sync.me, stopped: true, steps: 1, step: 0, startedAt: 0, title: "" });
  publishSoon();
}

function publishSoon() {
  if (!sync.started) return;
  lazy.clearTimeout(sync.publishTimer);
  sync.publishTimer = lazy.setTimeout(() => { sync.publishTimer = null; exchange({ read: false }); }, PUBLISH_MS);
}

function remoteSoon() {
  lazy.clearTimeout(sync.remoteTimer);
  sync.remoteTimer = lazy.setTimeout(() => { sync.remoteTimer = null; exchange({ read: true }); }, REMOTE_MS);
}

/** One at a time: what changed here goes, what changed elsewhere comes in. */
function exchange(options) {
  if (sync.busy) { sync.again = { read: !!(sync.again?.read || options.read) }; return sync.busy; }
  sync.busy = exchangeNow(options).catch(error => log(`sync: ${error.message ?? error}`)).finally(() => {
    sync.busy = null;
    const again = sync.again;
    sync.again = false;
    if (again) exchange(again);
  });
  return sync.busy;
}

const log = message => { try { console.log(`[LimaRecipeTimers] ${message}`); } catch {} };

/** Paired, with Cookbook sync on. */
async function syncOn() {
  const status = await lazy.LimaBridge.request("sync.status", { quick: true }).catch(() => null);
  return !!status?.paired && status.kinds?.cookbook !== false;
}

async function exchangeNow({ read }) {
  if (!(await syncOn())) {
    // Turned off (or unpaired): this Mac's timers leave the relay once.
    if (sync.sent !== NOTHING) {
      await lazy.LimaBridge.request("sync.timers.publish", {}).catch(() => null);
      sync.sent = NOTHING;
    }
    return;
  }
  if (read || !sync.me) {
    const answer = await lazy.LimaBridge.request("sync.timers.others").catch(() => null);
    if (answer?.me && !sync.me) {
      sync.me = answer.me;
      for (const entry of [...sync.wire.values(), ...sync.wireRuns.values()]) if (!entry.by) entry.by = sync.me;
    }
    if (answer?.on) merge(answer.states ?? []);
  }
  const now = Date.now();
  const merged = mergeTimers([picture()], now);
  const sending = signature(merged);
  if (sending === sync.sent) return;
  const result = await lazy.LimaBridge.request("sync.timers.publish", timersState(merged, {}, now)).catch(() => null);
  if (result) sync.sent = sending;
}

/** What your other devices hold, merged with what's here, and run here. */
function merge(states, now = Date.now()) {
  const before = { timers: [...sync.wire.values()], runs: [...sync.wireRuns.values()] };
  const merged = mergeTimers([before, ...states], now);
  sync.wire = new Map(merged.timers.map(timer => [timer.sid, timer]));
  const oldRuns = sync.wireRuns;
  sync.wireRuns = new Map(merged.runs.map(run => [run.cookbook, run]));
  let moved = false;
  for (const { timer } of timerChanges(before, merged)) if (timer && arrive(timer, now)) moved = true;
  for (const run of merged.runs) {
    const was = oldRuns.get(run.cookbook);
    if (was && was.rev === run.rev && was.by === run.by) continue;
    const key = runKeyOf(run.cookbook);
    if (run.stopped) { if (runs.delete(key)) moved = true; continue; }
    const existing = runs.get(key);
    runs.set(key, { recipe: key, steps: run.steps, step: run.step, startedAt: run.startedAt || existing?.startedAt || now, note: "",
      title: run.title || existing?.title || "", cookbook: run.cookbook });
    moved = true;
  }
  if (moved) changed();
}

/** A timer another device changed, run here. True if anything moved. */
function arrive(remote, now) {
  const id = localId(remote);
  let timer = timers.get(id);
  const status = statusAt(remote, now);
  if (status === "reset") {
    // Reset elsewhere: gone here too, and nothing rings.
    lazy.clearTimeout(handles.get(id));
    handles.delete(id);
    return timers.delete(id);
  }
  if (!timer) {
    if (!room()) return false;
    timer = { id, recipe: runKeyOf(remote.cookbook), note: "", cookbook: remote.cookbook, sid: remote.sid, step: remote.step,
      title: remote.title, label: remote.label, durationMs: remote.durationMs, remainingMs: remote.durationMs };
    timers.set(id, timer);
  }
  Object.assign(timer, { sid: remote.sid, title: remote.title || timer.title, label: remote.label || timer.label,
    durationMs: remote.durationMs || timer.durationMs, rev: remote.rev });
  if (status === "running") {
    Object.assign(timer, { state: "running", endsAt: remote.endsAt, remainingMs: Math.max(0, remote.endsAt - now), finishedAt: null });
  } else if (status === "paused") {
    Object.assign(timer, { state: "paused", endsAt: null, remainingMs: remote.remainingMs });
  } else {
    // Done: it ran out (each device sees that by itself), or another device said so.
    const endedAt = remote.state === "running" ? remote.endsAt : remote.rev;
    if (timer.state === "done" && timer.finishedAt === endedAt) return false;
    const ringing = timer.state !== "done" && remote.state === "running" && now - remote.endsAt < RING_GRACE_MS;
    if (ringing) {
      Object.assign(timer, { state: "running", endsAt: endedAt });
      finish(id, endedAt);
      return true;
    }
    Object.assign(timer, { state: "done", endsAt: null, remainingMs: 0, finishedAt: endedAt });
    lazy.clearTimeout(handles.get(id));
    handles.delete(id);
    return true;
  }
  schedule(timer);
  return true;
}

/** Room for one more timer: the oldest one not running makes way. */
function room() {
  if (timers.size < MAX_TIMERS) return true;
  const oldest = [...timers.values()].find(entry => entry.state !== "running");
  if (!oldest) return false;
  timers.delete(oldest.id);
  return true;
}

const text = (value, limit) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
const noteURL = note => /^[\w-]{1,80}$/.test(note ?? "") ? `about:lima?note=${encodeURIComponent(note)}` : "";
/** Where a timer's recipe lives: a Cookbook recipe (in Cook along), or a recipe note. */
const recipeURL = timer => /^[\w-]{1,80}$/.test(timer.cookbook ?? "")
  ? `about:lima?view=cookbook&recipe=${encodeURIComponent(timer.cookbook)}&cook=1` : noteURL(timer.note);

function snapshot() {
  return { now: Date.now(), sound: Services.prefs.getBoolPref(SOUND_PREF, true), timers: [...timers.values()], runs: [...runs.values()] };
}

function changed() {
  try { lazy.broadcastToLimaPages("recipe.timers", snapshot()); } catch {}
}

function schedule(timer) {
  lazy.clearTimeout(handles.get(timer.id));
  handles.delete(timer.id);
  if (timer.state !== "running") return;
  handles.set(timer.id, lazy.setTimeout(() => finish(timer.id), Math.max(0, timer.endsAt - Date.now())));
}

function finish(id, at = Date.now()) {
  const timer = timers.get(id);
  lazy.clearTimeout(handles.get(id));
  handles.delete(id);
  if (!timer || timer.state !== "running") return;
  Object.assign(timer, { state: "done", endsAt: null, remainingMs: 0, finishedAt: at });
  // A whole-recipe run moves on to the next step.
  const run = runs.get(timer.recipe);
  if (run && run.step === timer.step && run.step < run.steps - 1) run.step += 1;
  changed();
  notify(timer);
}

/** A soft three-note chime, played twice, from the browser window. */
function chime(win) {
  try {
    const audio = new win.AudioContext();
    const start = audio.currentTime + 0.05;
    for (const round of [0, 1.3]) {
      [784, 987.77, 1174.66].forEach((frequency, index) => {
        const at = start + round + index * 0.16;
        const tone = audio.createOscillator();
        const gain = audio.createGain();
        tone.type = "sine";
        tone.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.2, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.9);
        tone.connect(gain).connect(audio.destination);
        tone.start(at);
        tone.stop(at + 1);
      });
    }
    win.setTimeout(() => audio.close().catch(() => {}), 3500);
  } catch (error) { Cu.reportError(error); }
}

function notify(timer) {
  const win = lazy.BrowserWindowTracker.getTopWindow({ private: false });
  if (!win) return;
  if (Services.prefs.getBoolPref(SOUND_PREF, true)) chime(win);
  const finishedAt = timer.finishedAt;
  const show = () => {
    // Reset or restarted while you were away (here or on another device): nothing to say.
    if (timers.get(timer.id)?.finishedAt !== finishedAt) return;
    const url = recipeURL(timer);
    showToast(win, { title: "Timer done", detail: text(`${timer.title ? `${timer.title}: ` : ""}${timer.label}`, 90), duration: 12000,
      actions: url ? [["Show Recipe", () => timer.cookbook
        ? ChromeUtils.importESModule("resource://lima/LimaCookbook.sys.mjs").LimaCookbook.open(win, { recipeId: timer.cookbook, cookAlong: true })
        : lazy.LimaTabs.openOrFocus(win, url)]] : [] });
  };
  // While you're in another app the toast waits; Lima doesn't come forward.
  if (Services.focus.activeWindow === win) show();
  else win.addEventListener("activate", show, { once: true });
}

export const LimaRecipeTimers = {
  list() {
    // The first recipe page after startup hears what's running elsewhere.
    if (sync.started && !sync.listed) { sync.listed = true; remoteSoon(); }
    return snapshot();
  },

  /** Starts (or resumes) a timer. */
  start({ id, recipe, title, label, step, minutes, note, cookbook, local = false } = {}) {
    id = text(id, 120);
    if (!id) throw new Error("A timer needs an id.");
    let timer = timers.get(id);
    if (timer?.state === "running") return snapshot();
    if (!timer || timer.state === "done") {
      const ms = Math.round(Number(minutes) * 60000);
      if (!(ms >= 1000 && ms <= MAX_MS)) throw new Error("Timers run from a second to three days.");
      if (!timer && !room()) throw new Error("Too many timers are running.");
      timer = { id, recipe: text(recipe, 80), title: text(title, 120), label: text(label, 120), note: text(note, 80), cookbook: text(cookbook, 80),
        step: Number.isInteger(step) ? step : 0, durationMs: ms, remainingMs: ms, local: !!local };
      timer.sid = sidOf(timer);
      timers.set(id, timer);
    }
    Object.assign(timer, { state: "running", endsAt: Date.now() + timer.remainingMs, finishedAt: null });
    schedule(timer);
    touch(timer);
    changed();
    return snapshot();
  },

  pause({ id } = {}) {
    const timer = timers.get(id);
    if (timer?.state === "running") {
      Object.assign(timer, { state: "paused", remainingMs: Math.max(0, timer.endsAt - Date.now()), endsAt: null });
      schedule(timer);
      touch(timer);
      changed();
    }
    return snapshot();
  },

  /** Adds time to a timer ("Add 5 min"): running, paused or just done. */
  add({ id, minutes = 5 } = {}) {
    const timer = timers.get(id);
    const ms = Math.round(Number(minutes) * 60000);
    if (!timer || !(ms >= 1000 && ms <= 3600_000)) return snapshot();
    if (timer.state === "running") timer.endsAt = Math.min(timer.endsAt + ms, Date.now() + MAX_MS);
    else if (timer.state === "paused") timer.remainingMs = Math.min(timer.remainingMs + ms, MAX_MS);
    else if (timer.state === "done") Object.assign(timer, { state: "running", endsAt: Date.now() + ms, remainingMs: ms, finishedAt: null });
    timer.durationMs = Math.min(timer.durationMs + ms, MAX_MS);
    schedule(timer);
    touch(timer);
    changed();
    return snapshot();
  },

  reset({ id } = {}) {
    lazy.clearTimeout(handles.get(id));
    handles.delete(id);
    const timer = timers.get(id);
    if (timers.delete(id)) {
      // Reset here is reset everywhere: a tombstone, so no device rings.
      if (timer.sid) touch({ ...timer, state: "reset" });
      changed();
    }
    return snapshot();
  },

  /** A whole-recipe run: which step you're on, advanced as timers finish. */
  run({ recipe, step, steps, note, title, cookbook, stop = false, local = false } = {}) {
    recipe = text(recipe, 80);
    if (!recipe) throw new Error("A run needs a recipe.");
    const existing = runs.get(recipe);
    // Only a Cookbook recipe's Cook along follows you (its run is keyed "cookbook:<id>").
    const shared = !local && recipe.startsWith("cookbook:") ? recipe.slice(9) : "";
    if (stop) {
      if (runs.delete(recipe) && shared) touchRun(shared, null);
    } else {
      const count = Math.max(1, Math.min(200, Number(steps) || 1));
      const run = { recipe, steps: count, step: Math.max(0, Math.min(count - 1, Number.isInteger(step) ? step : existing?.step ?? 0)),
        startedAt: existing?.startedAt ?? Date.now(), note: text(note, 80), title: text(title || existing?.title, 120), cookbook: text(cookbook ?? existing?.cookbook, 80) };
      runs.set(recipe, run);
      if (shared && (!existing || existing.step !== run.step || existing.steps !== run.steps)) touchRun(shared, run);
    }
    changed();
    return snapshot();
  },

  /** Once, at startup: hear what your other devices change. */
  startSync() {
    if (sync.started) return;
    sync.started = true;
    lazy.LimaBridge.onEvent(({ event, data }) => {
      if (event === "sync.remote" && data?.what === "timers") remoteSoon();
    });
  },

  /** For tests: the merged picture between devices, and this Mac's handle. */
  syncPicture() { return { ...picture(), me: sync.me, sent: sync.sent }; },
  /** For tests: wait for what's under way to go. */
  async syncSettled() {
    for (let i = 0; i < 50 && (sync.busy || sync.publishTimer || sync.remoteTimer); i++) await (sync.busy ?? new Promise(resolve => lazy.setTimeout(resolve, 50)));
  },

  /** For tests: finish a running timer now. */
  finishNow(id) { finish(id); },
};
