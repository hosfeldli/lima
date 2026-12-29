/* Error boundaries (LimaBoundary), pure so they're tested in Node.
 *
 * Each LimaStartup step and each sidebar feature's event handlers run
 * inside a boundary named for the feature. An error there is reported and
 * counted, never thrown into Zen's code. A feature that fails repeatedly
 * (FAILURES errors within WINDOW_MS, or a startup step that fails on
 * STEP_LAUNCHES launches in a row) is switched off: its handlers do nothing,
 * it isn't installed in new windows or started next launch, Diagnostics
 * lists it with the error and a quiet toast says so once. The sidebar
 * itself, Lima Search, call protection and the boundaries' own code are never switched
 * off. It comes back with Diagnostics' Turn Back On, or with a new build. */

export const FAILURES = 5;
export const WINDOW_MS = 2 * 60 * 1000;
export const STEP_LAUNCHES = 2;
/** Features a boundary never switches off: browsing depends on them. */
export const NEVER_OFF = new Set(["sidebar", "lima search", "shortcuts", "call protection", "error boundaries", "safe start", "app lock", "key store", "vault",
  "ui substitution", "about:lima", "window actor", "censor"]);

/** Counts an error for `feature` at `now`. Returns { state, trip }: the new
 * state and whether this error switches the feature off. */
export function noteFailure(state, feature, { now = Date.now(), failures = FAILURES, windowMs = WINDOW_MS } = {}) {
  const recent = [...(state?.[feature] ?? []).filter(at => now - at <= windowMs), now].slice(-failures);
  const next = { ...(state ?? {}), [feature]: recent };
  return { state: next, trip: !NEVER_OFF.has(feature) && recent.length >= failures };
}

/** Startup steps across launches: { step: launches in a row it failed }.
 * `failed` is this launch's failed steps. Returns { streaks, trip: [step] }. */
export function noteLaunch(streaks, failed, { launches = STEP_LAUNCHES } = {}) {
  const next = {};
  for (const step of failed) next[step] = Math.min(99, (streaks?.[step] ?? 0) + 1);
  return { streaks: next, trip: Object.entries(next).filter(([step, count]) => count >= launches && !NEVER_OFF.has(step)).map(([step]) => step) };
}

/** The tripped list (pref lima.boundary.off): { feature: { build, at, error } }.
 * Entries from another build are dropped: a new version gets a fresh try. */
export function readTripped(text, build = 0) {
  try {
    const value = JSON.parse(text || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([feature, entry]) =>
      typeof feature === "string" && feature.length <= 60 && entry && typeof entry === "object" && (!build || entry.build === build)));
  } catch { return {}; }
}

/** The error as Diagnostics shows it: its message and Lima's place in it. */
export function describeError(error) {
  const message = String(error?.message ?? error ?? "error").replace(/\s+/g, " ").slice(0, 200);
  const where = String(error?.stack ?? "").split("\n").map(line => /(?:resource|chrome):\/\/lima(?:-ui)?\/(?:[\w.-]+\/)*([\w.-]+:\d+)/.exec(line)?.[1])
    .find(Boolean);
  return where ? `${message} (${where})` : message;
}
