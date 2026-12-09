/* Records sidebar action sequences for action replay (format and rules in
 * ui/action-replay.sys.mjs; the packaged check is
 * browser/tests/action_replay.py).
 *
 * `snapshot(win)` reads the active Space as named tabs: temporary tabs,
 * groups, folders, pinned tabs and split views. Only tabs opened at
 * https://example.com/lima-replay/<name> count, so a recording made in a
 * test profile never holds a real page. `start(win)` watches the tab strip;
 * after each burst of changes it compares snapshots, names the action
 * (group, folder, move to folder, pin, split, Clear All, Undo) and keeps
 * the snapshot as that step's expectation. `stop()` returns the recording. */

import { inferAction, nameOf, normalizeSnapshot } from "resource://lima/ui/action-replay.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaZen: "resource://lima/LimaZenAdapter.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const SETTLE_MS = 500;
const EVENTS = ["TabOpen", "TabClose", "TabPinned", "TabUnpinned", "TabGrouped", "TabUngrouped", "TabGroupCreate", "TabGroupRemoved", "TabMove"];

let recording = null;

function urlOf(tab) {
  try { return lazy.tabURL(tab); } catch { return tab.linkedBrowser?.currentURI?.spec ?? ""; }
}

/** The active Space's replay tabs, as a snapshot. */
export function snapshot(win) {
  const state = { temporary: [], groups: {}, folders: {}, pinned: [], splits: [], selected: null };
  const splits = new Map();
  for (const tab of win.gBrowser.tabs) {
    if (tab.closing || !lazy.LimaZen.inActiveSpace(win, tab)) continue;
    const name = nameOf(urlOf(tab));
    if (!name) continue;
    if (tab === win.gBrowser.selectedTab) state.selected = name;
    const group = tab.group;
    if (group?.hasAttribute?.("split-view-group")) {
      if (!splits.has(group)) splits.set(group, []);
      splits.get(group).push(name);
    } else if (group && (group.isZenFolder || group.localName === "zen-folder")) {
      (state.folders[group.label] ??= []).push(name);
    } else if (group) {
      (state.groups[group.label] ??= []).push(name);
    } else if (tab.pinned) {
      state.pinned.push(name);
    } else {
      state.temporary.push(name);
    }
  }
  state.splits = [...splits.values()];
  return normalizeSnapshot(state);
}

export const LimaActionRecorder = {
  snapshot,

  /** Starts recording what you do in `win`'s sidebar. */
  start(win, { name = "Recorded sequence" } = {}) {
    this.stop();
    const first = snapshot(win);
    let last = first;
    let lastClear = null;
    let timer = 0;
    const settle = () => {
      win.clearTimeout(timer);
      timer = win.setTimeout(() => {
        const next = snapshot(win);
        const step = inferAction(last, next, { lastClear });
        if (!step) { last = next; return; }
        if (step.action === "clearAll") lastClear = last;
        if (step.action === "undo") lastClear = null;
        recording.steps.push(step);
        recording.expect.push(next);
        last = next;
      }, SETTLE_MS);
    };
    for (const type of EVENTS) win.gBrowser.tabContainer.addEventListener(type, settle);
    recording = {
      schema: 1, name, tabs: [...new Set([...first.temporary, ...first.pinned, ...Object.values(first.groups).flat(),
        ...Object.values(first.folders).flat(), ...first.splits.flat()])], selected: first.selected,
      steps: [], expect: [],
      stop: () => { win.clearTimeout(timer); for (const type of EVENTS) win.gBrowser.tabContainer.removeEventListener(type, settle); },
      flush: () => new Promise(resolve => win.setTimeout(resolve, SETTLE_MS + 100)),
    };
    return recording;
  },

  /** Waits for the last change to be named. */
  async flush() { await recording?.flush(); },

  /** Stops and returns the recording (without its private fields). */
  stop() {
    if (!recording) return null;
    recording.stop();
    const { stop: _stop, flush: _flush, ...result } = recording;
    recording = null;
    return result;
  },
};
