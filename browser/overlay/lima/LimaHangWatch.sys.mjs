/* The browser's half of the hang watchdog (native HangWatchdog.swift).
 *
 * The runtime pings every 2 seconds while a Lima window is connected, and
 * this answers from the main thread. A main thread that's stuck can't
 * answer, so after 10 seconds the runtime saves a hang report on this Mac.
 * When the main thread is free again, this adds what it can see from
 * inside: the Lima work that was running (with the JavaScript stack it
 * started from), how late the ping arrived, and, if "Sample the main thread
 * during freezes" is on (Settings → Help → Advanced), the JavaScript frames
 * the main thread spent the freeze in, from Gecko's profiler.
 *
 * Reports are listed in Settings → Help and never leave the Mac. They name
 * Lima's commands and methods, never pages, titles or what you typed. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaOps: "resource://lima/LimaOps.sys.mjs",
});

export const SAMPLE_PREF = "lima.diagnostics.sampleFreezes";
/** A ping that arrives this late means the main thread was blocked. */
const SLOW_MS = 1500;
const running = new Map();
/** Work that held the main thread for a while, kept a minute for the report. */
let recent = [];
let next = 0;
let started = false;
let paused = false;

/** One line of a JavaScript stack: "function (file:line)", Lima's files short. */
function frames(stack, limit = 12) {
  const out = [];
  for (let frame = stack; frame && out.length < limit; frame = frame.caller) {
    if (!frame.filename) continue;
    const file = frame.filename.replace(/^resource:\/\/(lima|lima-ui)\//, "").replace(/^.*\//, "");
    out.push(`${frame.name || "(anonymous)"} (${file}:${frame.lineNumber})`);
  }
  return out;
}

const send = (method, params) => lazy.LimaBridge.request(method, params).catch(() => null);

/** The main thread's JavaScript frames during [from, to], most common first,
 * from Gecko's profiler (only while sampling is on). */
async function sampledStacks(from, to) {
  const profiler = Services.profiler;
  if (!profiler?.IsActive?.()) return null;
  let profile;
  try { profile = await profiler.getProfileDataAsync(0); } catch { return null; }
  const threads = (profile?.threads ?? []).filter(thread => thread.name === "GeckoMain");
  const thread = threads[0];
  if (!thread?.samples?.data) return null;
  const strings = thread.stringTable ?? [];
  const col = (table, name) => table?.schema?.[name];
  const sTime = col(thread.samples, "time"), sStack = col(thread.samples, "stack");
  const kPrefix = col(thread.stackTable, "prefix"), kFrame = col(thread.stackTable, "frame");
  const fLocation = col(thread.frameTable, "location");
  const start = profile.meta?.startTime ?? 0;
  const counts = new Map();
  for (const sample of thread.samples.data) {
    const at = start + sample[sTime];
    if (at < from || at > to || sample[sStack] == null) continue;
    const names = [];
    for (let stack = sample[sStack]; stack != null && names.length < 40; stack = thread.stackTable.data[stack][kPrefix]) {
      const location = strings[thread.frameTable.data[thread.stackTable.data[stack][kFrame]]?.[fLocation]] ?? "";
      // JavaScript frames name a script: "fn (resource://…:12:3)".
      if (/:\d+:\d+\)/.test(location)) names.push(location.replace(/resource:\/\/(lima|lima-ui)\//, ""));
    }
    if (!names.length) continue;
    const key = names.slice(0, 12).join("\n");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([stack, samples]) => ({ samples, stack: stack.split("\n") }));
}

function startSampling() {
  const profiler = Services.profiler;
  if (!profiler || profiler.IsActive?.()) return;
  // Light: JavaScript only, the main thread only, every 20 ms, a small buffer.
  try { profiler.StartProfiler(1 << 18, 20, ["js"], ["GeckoMain"]); } catch (error) { Cu.reportError(error); }
}

function stopSampling() {
  try { if (Services.profiler?.IsActive?.()) Services.profiler.StopProfiler(); } catch {}
}

async function answer(data) {
  if (paused) return;
  const late = Date.now() - Number(data?.at ?? Date.now());
  const reply = await send("diagnostics.pong", { seq: data?.seq ?? 0 });
  if (late > SLOW_MS) send("diagnostics.breadcrumb", { kind: "blocked", name: `main thread blocked ${(late / 1000).toFixed(1)} s` });
  if (reply?.report) {
    // A freeze before startup finished counts as a failed start (LimaSafeStart).
    Services.obs.notifyObservers(null, "lima-freeze-reported", reply.report);
    const now = Date.now();
    const details = {
      pingArrivedLateBy: Math.round(late),
      // Still running, or just finished after holding the main thread.
      running: [...[...running.values()].map(work => ({ ...work, forSeconds: Math.round((now - work.at) / 100) / 10 })),
        ...recent.filter(work => now - work.ended < 60_000)].map(({ name, forSeconds, stack }) => ({ name, forSeconds, stack })),
      sampled: await sampledStacks(now - late - 2000, now),
      sampling: Services.prefs.getBoolPref(SAMPLE_PREF, false),
    };
    send("diagnostics.hangDetails", { id: reply.report, details });
  }
}

export const LimaHangWatch = {
  start() {
    if (started) return;
    started = true;
    lazy.LimaBridge.onEvent(message => {
      if (message.event === "host.ping") answer(message.data);
    });
    const sample = () => (Services.prefs.getBoolPref(SAMPLE_PREF, false) ? startSampling() : stopSampling());
    Services.prefs.addObserver(SAMPLE_PREF, sample);
    sample();
  },

  /** Something Lima did, by name, for the next hang report. */
  note(kind, name) {
    send("diagnostics.breadcrumb", { kind: String(kind), name: String(name).slice(0, 80) });
  },

  /** Runs `work` and, while it runs, lists it as running with its stack. */
  async track(name, work, { win = null } = {}) {
    const id = ++next;
    running.set(id, { name: String(name).slice(0, 80), at: Date.now(), stack: frames(Components.stack.caller) });
    this.note("command", name);
    let outcome = "failed";
    try {
      const result = await work();
      outcome = "ok";
      return result;
    } finally {
      const entry = running.get(id);
      running.delete(id);
      const took = Date.now() - entry.at;
      if (took > SLOW_MS) recent = [...recent.slice(-4), { ...entry, ended: Date.now(), forSeconds: Math.round(took / 100) / 10 }];
      // The operations journal (Report Issue): the command, how it went, how long.
      lazy.LimaOps.note("command", entry.name, { win, outcome, ms: took });
    }
  },

  /** Lima's own tests: stop answering, to stand in for a stuck main thread. */
  pauseForTests(value) { paused = !!value; },
};
