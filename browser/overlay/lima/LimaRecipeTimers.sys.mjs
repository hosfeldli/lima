/* Recipe timers: the step timers and whole-recipe runs in Cookbook recipes
 * (and recipe notes saved before the Cookbook).
 * They run here, in the browser, so they keep going when you switch tabs or
 * reload the note, and close with Lima (nothing is saved to disk). When one
 * finishes Lima plays a soft chime (unless you turned the sound off) and
 * shows a toast; while you're in another app the toast waits until you come
 * back, and Lima never takes focus. Recipe pages hear about every change
 * (broadcast "recipe.timers") and draw the countdowns themselves. */
import { showToast } from "resource://lima/LimaToast.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  broadcastToLimaPages: "resource://lima/actors/LimaParent.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const SOUND_PREF = "lima.recipes.timerSound";
const MAX_TIMERS = 40;
const MAX_MS = 3 * 24 * 3600 * 1000;

const timers = new Map();
const runs = new Map();
const handles = new Map();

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

function finish(id) {
  const timer = timers.get(id);
  handles.delete(id);
  if (!timer || timer.state !== "running") return;
  Object.assign(timer, { state: "done", endsAt: null, remainingMs: 0, finishedAt: Date.now() });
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
  const show = () => {
    // Reset or restarted while you were away: nothing to say.
    if (timers.get(timer.id)?.finishedAt !== timer.finishedAt) return;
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
  list: snapshot,

  /** Starts (or resumes) a timer. */
  start({ id, recipe, title, label, step, minutes, note, cookbook } = {}) {
    id = text(id, 120);
    if (!id) throw new Error("A timer needs an id.");
    let timer = timers.get(id);
    if (timer?.state === "running") return snapshot();
    if (!timer || timer.state === "done") {
      const ms = Math.round(Number(minutes) * 60000);
      if (!(ms >= 1000 && ms <= MAX_MS)) throw new Error("Timers run from a second to three days.");
      if (!timer && timers.size >= MAX_TIMERS) {
        const oldest = [...timers.values()].find(entry => entry.state !== "running");
        if (!oldest) throw new Error("Too many timers are running.");
        timers.delete(oldest.id);
      }
      timer = { id, recipe: text(recipe, 80), title: text(title, 120), label: text(label, 120), note: text(note, 80), cookbook: text(cookbook, 80),
        step: Number.isInteger(step) ? step : 0, durationMs: ms, remainingMs: ms };
      timers.set(id, timer);
    }
    Object.assign(timer, { state: "running", endsAt: Date.now() + timer.remainingMs, finishedAt: null });
    schedule(timer);
    changed();
    return snapshot();
  },

  pause({ id } = {}) {
    const timer = timers.get(id);
    if (timer?.state === "running") {
      Object.assign(timer, { state: "paused", remainingMs: Math.max(0, timer.endsAt - Date.now()), endsAt: null });
      schedule(timer);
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
    changed();
    return snapshot();
  },

  reset({ id } = {}) {
    lazy.clearTimeout(handles.get(id));
    handles.delete(id);
    if (timers.delete(id)) changed();
    return snapshot();
  },

  /** A whole-recipe run: which step you're on, advanced as timers finish. */
  run({ recipe, step, steps, note, title, cookbook, stop = false } = {}) {
    recipe = text(recipe, 80);
    if (!recipe) throw new Error("A run needs a recipe.");
    if (stop) runs.delete(recipe);
    else {
      const count = Math.max(1, Math.min(200, Number(steps) || 1));
      const existing = runs.get(recipe);
      runs.set(recipe, { recipe, steps: count, step: Math.max(0, Math.min(count - 1, Number.isInteger(step) ? step : existing?.step ?? 0)),
        startedAt: existing?.startedAt ?? Date.now(), note: text(note, 80), title: text(title, 120), cookbook: text(cookbook ?? existing?.cookbook, 80) });
    }
    changed();
    return snapshot();
  },

  /** For tests: finish a running timer now. */
  finishNow(id) { finish(id); },
};
