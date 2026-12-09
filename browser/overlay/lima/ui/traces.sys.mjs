/* Slow-launch and tab-switch traces (LimaTraces), pure so they're tested in Node.
 *
 * When a launch or a tab switch breaks its budget, LimaTraces keeps a short
 * Gecko profiler capture of the main thread in memory and summarizes it
 * here: the most common stacks, Lima's own frames by file and line, Gecko's
 * by function name, and nothing that names a page. A website's script
 * becomes "(page script)", any address is reduced to nothing, and the
 * summary is a few dozen lines at most. It goes into the next Report Issue
 * only if you leave "Slow-down trace" ticked in its preview. */

export const BUDGETS = {
  // From starting the process to the first window's restored session.
  launch: 4000,
  // From choosing a tab to its content painting (Firefox's TabSwitchDone).
  tabSwitch: 250,
};
/** How long a capture listens after it's armed. */
export const CAPTURE_MS = 4000;
/** At most one capture of each kind per this long. */
export const QUIET_MS = 30 * 60 * 1000;

export function brokeBudget(kind, ms, budgets = BUDGETS) {
  return Number.isFinite(ms) && budgets[kind] != null && ms > budgets[kind];
}

const LIMA = /(?:resource|chrome):\/\/lima(?:-ui)?\/(?:[\w.-]+\/)*([\w.-]+)(?::(\d+))?(?::\d+)?/;
const GECKO = /(?:resource|chrome|moz-src):\/\/\/?(?:[\w.-]+\/)*([\w.-]+\.(?:sys\.mjs|mjs|js))(?::(\d+))?(?::\d+)?/;
const WEB = /\b(?:https?|wss?|file|blob|data|moz-extension):/i;

/** One frame's location string from the profile, as it may leave the Mac. */
export function redactFrame(location) {
  const text = String(location ?? "");
  if (!text) return null;
  const name = text.replace(/\s*\(.*\)\s*$/, "").replace(/[^\w$.<>:@ -]/g, "").trim().slice(0, 80);
  const lima = LIMA.exec(text);
  if (lima) return `${name || "(anonymous)"} (${lima[1]}${lima[2] ? `:${lima[2]}` : ""})`;
  if (WEB.test(text)) return "(page script)";
  const gecko = GECKO.exec(text);
  if (gecko) return `${name || "(anonymous)"} (${gecko[1]}${gecko[2] ? `:${gecko[2]}` : ""})`;
  // A native frame from the profiler ("0x1a2b3c") or a label ("nsRefreshDriver::Tick").
  if (/^0x[0-9a-f]+$/i.test(text)) return null;
  if (/^[\w:~<>, *&$.-]{1,120}$/.test(text)) return text.slice(0, 120);
  return null;
}

/** The main thread's samples in [from, to] from a Gecko profile (the
 * processed JSON Services.profiler returns): the top `top` stacks, leaf
 * first, with how many samples each had. */
export function summarizeProfile(profile, { from = -Infinity, to = Infinity, top = 5, depth = 14 } = {}) {
  const thread = (profile?.threads ?? []).find(item => item.name === "GeckoMain");
  if (!thread?.samples?.data) return { samples: 0, stacks: [] };
  const strings = thread.stringTable ?? [];
  const col = (table, name) => table?.schema?.[name];
  const sTime = col(thread.samples, "time"), sStack = col(thread.samples, "stack");
  const kPrefix = col(thread.stackTable, "prefix"), kFrame = col(thread.stackTable, "frame");
  const fLocation = col(thread.frameTable, "location");
  const start = profile.meta?.startTime ?? 0;
  const counts = new Map();
  let samples = 0;
  for (const sample of thread.samples.data) {
    const at = start + sample[sTime];
    if (at < from || at > to) continue;
    samples++;
    const frames = [];
    for (let stack = sample[sStack]; stack != null && frames.length < depth; stack = thread.stackTable.data[stack]?.[kPrefix]) {
      const frame = thread.frameTable.data[thread.stackTable.data[stack]?.[kFrame]];
      const shown = redactFrame(strings[frame?.[fLocation]]);
      if (shown && shown !== frames.at(-1)) frames.push(shown);
    }
    const key = frames.length ? frames.join("\n") : "(idle or native code)";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const stacks = [...counts].sort((a, b) => b[1] - a[1]).slice(0, top).map(([stack, count]) => ({ samples: count, frames: stack.split("\n") }));
  return { samples, stacks };
}

/** A trace as Report Issue's preview shows it: one line each. */
export function traceLines(trace) {
  if (!trace) return [];
  const lines = [`${trace.kind === "launch" ? "Launch" : "Tab switch"} took ${Math.round(trace.ms)} ms (budget ${trace.budget} ms), ${trace.samples} samples`];
  for (const [index, stack] of (trace.stacks ?? []).entries()) {
    lines.push(`Stack ${index + 1} (${stack.samples} samples):`);
    for (const frame of stack.frames) lines.push(`  ${frame}`);
  }
  return lines.slice(0, 120);
}

/** Report Issue's sections with the trace after "This Mac" (or the page part). */
export function withTrace(sections, trace) {
  const lines = traceLines(trace);
  const list = [...(sections ?? [])];
  if (!lines.length) return list;
  const part = { id: "trace", title: "Slow-down trace", lines };
  const after = Math.max(list.findIndex(section => section.id === "page"), list.findIndex(section => section.id === "system"));
  list.splice(after >= 0 ? after + 1 : list.length, 0, part);
  return list;
}
