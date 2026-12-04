/* Memory: by default Lima leaves unloading to Firefox, which unloads tabs
 * when macOS is short of memory (browser.tabs.unloadOnLowMemory). If you pick
 * a time in Settings → Browsing → Tabs, tabs you haven't looked at for that
 * long are unloaded too. They stay in your sidebar exactly where they were
 * and load again when you click them.
 *
 * Never unloaded: the tab you're on, tabs playing sound or sharing your
 * camera, microphone or screen, a page that asks before leaving (unsaved
 * input), a tab an agent is working in or a workspace chat while its agent
 * works, Mini Lima's tabs, and tabs marked to stay loaded (the Gmail and
 * Calendar essentials that show your unread counts).
 *
 * With on-device learning on (Settings → Privacy), loose tabs from sites
 * you often come back to wait up to twice as long, so others go first. */

import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";
import { callProtection } from "resource://lima/LimaCallProtection.sys.mjs";
import { unloadDelay } from "resource://lima/ui/learning.sys.mjs";
import { LimaPower, unloadAfterWhileSaving, POWER_TOPIC } from "resource://lima/LimaPower.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaEnergy: "resource://lima/LimaEnergy.sys.mjs",
  LimaLearning: "resource://lima/LimaLearning.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const PREF = "lima.tabs.unloadAfterMinutes";
const CHECK_MS = 2 * 60_000;
const log = message => Services.console.logStringMessage(`[lima] memory: ${message}`);

/** Override: an idle timer on top of Firefox's low-memory unloading, only
 * when you set one (0, the default, leaves Firefox's behaviour alone), or
 * while the Mac runs on battery or in Low Power Mode (LimaPower: half your
 * time, or 30 minutes when you set none). */
export function unloadAfterMs({ saving = LimaPower.saving() } = {}) {
  const minutes = Services.prefs.getIntPref(PREF, 0);
  return unloadAfterWhileSaving(minutes > 0 ? minutes * 60_000 : 0, saving);
}

/** Heaviest first: tabs using the most energy unload before quieter ones;
 * among equals, the one you looked at longest ago. */
export function heaviestFirst(tabs, energy = new Map()) {
  const rank = { high: 2, medium: 1, low: 0 };
  return [...tabs].sort((a, b) => (rank[energy.get(b)?.level] ?? 0) - (rank[energy.get(a)?.level] ?? 0)
    || (a.lastAccessed || 0) - (b.lastAccessed || 0));
}

/** Whether `tab` may be unloaded now (it's loaded, idle and nothing needs it). */
export function canUnload(tab, { now = Date.now(), after = unloadAfterMs() } = {}) {
  if (!after || tab.selected || tab.multiselected || tab.closing || tab.hasAttribute("pending") || !tab.linkedPanel) return false;
  if (tab.undiscardable || tab.hasAttribute("undiscardable")) return false;
  if (tab.hasAttribute("soundplaying") || tab.hasAttribute("pictureinpicture") || callProtection(tab, now)) return false;
  if (tab.hasAttribute("zen-glance-tab") || tab.hasAttribute("busy")) return false;
  const lastSeen = tab.lastAccessed || 0;
  return now - lastSeen >= after;
}

export const LimaMemory = {
  install(win) {
    if (win.limaMemory || win.limaMini) return;
    win.limaMemory = true;
    const sweep = () => {
      if (win.closed) return null;
      const after = unloadAfterMs();
      if (!after) return null;
      // Saving power (battery, Low Power Mode): the heaviest background tabs
      // (per-tab CPU and memory from Gecko, read now) go first, after half
      // the wait. Calls and playing media never unload (canUnload).
      if (LimaPower.saving()) {
        return lazy.LimaEnergy.measure(win).catch(() => new Map()).then(energy => win.closed ? null : pick(after, energy));
      }
      return pick(after, null);
    };
    const pick = (after, energy) => {
      const heavy = tab => energy?.get(tab)?.level === "high";
      const waitFor = tab => heavy(tab) ? Math.round(after / 2) : after;
      const found = heaviestFirst([...LimaZen.allTabs(win)].filter(tab => canUnload(tab, { after: waitFor(tab) })), energy ?? new Map());
      if (!found.length) return null;
      // With on-device learning on, loose tabs from sites you often come
      // back to wait up to twice as long, so the others unload first.
      // Nothing unloads sooner than your setting, and nothing closes.
      if (!lazy.LimaLearning.enabled()) return unload(found, waitFor, {});
      return lazy.LimaLearning.revisitScores(win, found.map(tab => lazy.tabURL(tab) ?? ""))
        .catch(() => ({})).then(revisit => win.closed ? null : unload(found, waitFor, revisit));
    };
    const unload = (ready, waitFor, revisit) => {
      const now = Date.now();
      let unloaded = 0;
      for (const tab of ready) {
        const loose = !tab.pinned && !tab.hasAttribute("zen-essential") && !tab.group?.isZenFolder;
        const wait = unloadDelay(waitFor(tab), { score: revisit[lazy.tabURL(tab) ?? ""] ?? 0, loose });
        if (!canUnload(tab, { now, after: wait })) continue;
        try {
          // Respects pages that ask before leaving (it won't force them).
          if (win.gBrowser.discardBrowser(tab)) unloaded++;
        } catch (error) { log(error); }
      }
      if (unloaded) log(`unloaded ${unloaded} idle tab${unloaded === 1 ? "" : "s"}`);
      return unloaded;
    };
    // Off by default (Zen and Firefox unload under memory pressure), so an
    // idle window has no timer here until you set one.
    let timer = null;
    const sync = () => {
      win.clearInterval(timer);
      timer = unloadAfterMs() ? win.setInterval(sweep, CHECK_MS) : null;
    };
    sync();
    Services.prefs.addObserver(PREF, sync);
    // On battery or in Low Power Mode the timer runs (sooner), and stops again on power.
    const powerChanged = () => sync();
    Services.obs.addObserver(powerChanged, POWER_TOPIC);
    win.addEventListener("unload", () => {
      win.clearInterval(timer);
      Services.prefs.removeObserver(PREF, sync);
      Services.obs.removeObserver(powerChanged, POWER_TOPIC);
    }, { once: true });
    win.limaMemorySweep = sweep;
  },
};
