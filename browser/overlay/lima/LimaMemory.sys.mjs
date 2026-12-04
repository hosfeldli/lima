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

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaLearning: "resource://lima/LimaLearning.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const PREF = "lima.tabs.unloadAfterMinutes";
const CHECK_MS = 2 * 60_000;
const log = message => Services.console.logStringMessage(`[lima] memory: ${message}`);

/** Override: an idle timer on top of Firefox's low-memory unloading, only
 * when you set one (0, the default, leaves Firefox's behaviour alone). */
export function unloadAfterMs() {
  const minutes = Services.prefs.getIntPref(PREF, 0);
  return minutes > 0 ? minutes * 60_000 : 0;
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
      const ready = [...LimaZen.allTabs(win)].filter(tab => canUnload(tab, { after }));
      if (!ready.length) return null;
      // With on-device learning on, loose tabs from sites you often come
      // back to wait up to twice as long, so the others unload first.
      // Nothing unloads sooner than your setting, and nothing closes.
      if (!lazy.LimaLearning.enabled()) return unload(ready, after, {});
      return lazy.LimaLearning.revisitScores(win, ready.map(tab => lazy.tabURL(tab) ?? ""))
        .catch(() => ({})).then(revisit => win.closed ? null : unload(ready, after, revisit));
    };
    const unload = (ready, after, revisit) => {
      const now = Date.now();
      let unloaded = 0;
      for (const tab of ready) {
        const loose = !tab.pinned && !tab.hasAttribute("zen-essential") && !tab.group?.isZenFolder;
        const wait = unloadDelay(after, { score: revisit[lazy.tabURL(tab) ?? ""] ?? 0, loose });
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
    win.addEventListener("unload", () => { win.clearInterval(timer); Services.prefs.removeObserver(PREF, sync); }, { once: true });
    win.limaMemorySweep = sweep;
  },
};
