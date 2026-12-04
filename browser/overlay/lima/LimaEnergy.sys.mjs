/* Energy-aware tabs: how hard each tab's page is working, from Gecko's own
 * per-process CPU and memory counters (ChromeUtils.requestProcInfo).
 *
 * Read only when something asks (the tab hover preview, or the idle-tab
 * sweep), never on a timer: two readings 300 ms apart give each content
 * process's CPU use, shared between the tabs it shows. The answer is kept
 * for 5 seconds so a sweep and a preview don't read twice.
 *
 *   const energy = await LimaEnergy.measure(win);   // Map(tab → { level, cpu, memory })
 *
 * level is "low", "medium" or "high" (energyLevel). It only orders what
 * unloads first and labels the preview; it never closes anything, and tabs
 * in a call or playing media are never unloaded (LimaMemory). */

const SAMPLE_GAP_MS = 300;
const FRESH_MS = 5000;
let cached = null;

/** "low", "medium" or "high" from CPU share (0–1 of one core) and memory in bytes. */
export function energyLevel({ cpu = 0, memory = 0 } = {}) {
  if (cpu >= 0.25 || memory >= 1.5e9) return "high";
  if (cpu >= 0.04 || memory >= 600e6) return "medium";
  return "low";
}

/** How the preview names a level. */
export function energyLabel(level) {
  return { low: "Low energy use", medium: "Some energy use", high: "High energy use" }[level] ?? "";
}

/** Each content process's CPU share between two readings, split evenly
 * between the tabs (outer window ids) it shows. `first` and `second` are
 * requestProcInfo results; returns Map(outerWindowId → { cpu, memory }). */
export function shareByWindow(first, second, elapsedMs) {
  const before = new Map((first?.children ?? []).map(child => [child.pid, child.cpuTime ?? 0]));
  const out = new Map();
  for (const child of second?.children ?? []) {
    const top = [...new Set((child.windows ?? []).map(window => window.outerWindowId).filter(Boolean))];
    if (!top.length) continue;
    // cpuTime is in nanoseconds.
    const used = Math.max(0, (child.cpuTime ?? 0) - (before.get(child.pid) ?? child.cpuTime ?? 0)) / 1e6;
    const cpu = elapsedMs > 0 ? used / elapsedMs : 0;
    for (const id of top) out.set(id, { cpu: cpu / top.length, memory: (child.memory ?? 0) / top.length });
  }
  return out;
}

const outerId = tab => tab.linkedBrowser?.browsingContext?.currentWindowGlobal?.outerWindowId
  ?? tab.linkedBrowser?.outerWindowID ?? null;

export const LimaEnergy = {
  /** Map(tab → { level, cpu, memory }) for this window's loaded tabs. */
  async measure(win) {
    if (cached && cached.win === win && Date.now() - cached.at < FRESH_MS) return cached.map;
    const first = await ChromeUtils.requestProcInfo();
    const start = Date.now();
    await new Promise(resolve => win.setTimeout(resolve, SAMPLE_GAP_MS));
    const second = await ChromeUtils.requestProcInfo();
    const byWindow = shareByWindow(first, second, Date.now() - start);
    const map = new Map();
    for (const tab of win.gBrowser?.tabs ?? []) {
      if (!tab.linkedPanel || tab.hasAttribute("pending")) continue;
      const share = byWindow.get(outerId(tab));
      if (share) map.set(tab, { ...share, level: energyLevel(share) });
    }
    cached = { win, at: Date.now(), map };
    return map;
  },

  /** One tab's energy, or null for an unloaded tab. */
  async of(win, tab) {
    if (!tab?.linkedPanel || tab.hasAttribute("pending")) return null;
    return (await this.measure(win)).get(tab) ?? null;
  },
};
