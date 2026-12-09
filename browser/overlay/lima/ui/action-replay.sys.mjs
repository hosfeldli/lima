/* Action replay: recorded sequences of sidebar actions (group, Clear All,
 * Undo, move to folder, pin, split) that a packaged check plays back
 * (browser/tests/action_replay.py). Pure, so it's tested in Node.
 *
 * A recording:
 *   { schema: 1, name, tabs: ["a", "b", …], selected: "a",
 *     steps: [{ action: "group", tabs: ["a", "b"], name: "Work" }, …,
 *             { action: "clearAll" }, { action: "undo" }],
 *     expect: [snapshot after step 1, …] }
 * Tabs are named, and open as https://example.com/lima-replay/<name>.
 *
 * A snapshot of the active Space: { temporary, groups: { label: [names] },
 * folders: { label: [names] }, pinned, splits: [[names]], selected }, each
 * list sorted, so a recording says what's where, not the pixel order.
 *
 * LimaActionRecorder records a sequence from what you do: after each change
 * it compares snapshots and names the action (inferAction). `model` says
 * what each action should do, so a recording's expectations can be checked
 * against the model as well as against what the browser did. */

export const ACTIONS = {
  group: ["tabs", "name"],
  folder: ["tabs", "name"],
  moveToFolder: ["tab", "folder"],
  pin: ["tab"],
  unpin: ["tab"],
  split: ["tabs"],
  unsplit: ["tabs"],
  clearAll: [],
  undo: [],
};
export const REPLAY_BASE = "https://example.com/lima-replay/";
const NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;

export function urlFor(name) { return REPLAY_BASE + name; }
export function nameOf(url) {
  const text = String(url ?? "");
  return text.startsWith(REPLAY_BASE) ? text.slice(REPLAY_BASE.length) : null;
}

const sorted = list => [...new Set(list ?? [])].sort();
const sortedMap = map => Object.fromEntries(Object.entries(map ?? {}).filter(([, list]) => list?.length).sort(([a], [b]) => a.localeCompare(b))
  .map(([key, list]) => [key, sorted(list)]));

export function emptySnapshot(names = [], selected = null) {
  return { temporary: sorted(names), groups: {}, folders: {}, pinned: [], splits: [], selected: selected ?? names[0] ?? null };
}

export function normalizeSnapshot(snapshot) {
  return {
    temporary: sorted(snapshot?.temporary),
    groups: sortedMap(snapshot?.groups),
    folders: sortedMap(snapshot?.folders),
    pinned: sorted(snapshot?.pinned),
    splits: (snapshot?.splits ?? []).map(sorted).filter(list => list.length).sort((a, b) => a.join().localeCompare(b.join())),
    selected: snapshot?.selected ?? null,
  };
}

/** Problems with a recording, [] when it's playable. */
export function validateRecording(recording) {
  const problems = [];
  if (recording?.schema !== 1) problems.push("schema must be 1");
  if (typeof recording?.name !== "string" || !recording.name) problems.push("name is required");
  const tabs = recording?.tabs ?? [];
  if (!Array.isArray(tabs) || !tabs.length || !tabs.every(name => NAME.test(name)) || new Set(tabs).size !== tabs.length) {
    problems.push("tabs must be unique short names");
  }
  if (recording?.selected != null && !tabs.includes(recording.selected)) problems.push("selected must be one of the tabs");
  const known = new Set(tabs);
  for (const [index, step] of (recording?.steps ?? []).entries()) {
    const fields = ACTIONS[step?.action];
    if (!fields) { problems.push(`step ${index + 1}: unknown action ${step?.action}`); continue; }
    for (const field of fields) if (step[field] == null || (Array.isArray(step[field]) && !step[field].length)) problems.push(`step ${index + 1}: ${field} is required`);
    for (const name of [...(step.tabs ?? []), ...(step.tab ? [step.tab] : [])]) if (!known.has(name)) problems.push(`step ${index + 1}: unknown tab ${name}`);
  }
  if (!Array.isArray(recording?.steps) || !recording.steps.length) problems.push("steps are required");
  if (recording?.expect && recording.expect.length !== recording.steps?.length) problems.push("expect needs one snapshot per step");
  return problems;
}

function without(state, names) {
  const drop = new Set(names);
  const keep = list => list.filter(name => !drop.has(name));
  return {
    ...state,
    temporary: keep(state.temporary),
    pinned: keep(state.pinned),
    groups: Object.fromEntries(Object.entries(state.groups).map(([key, list]) => [key, keep(list)])),
    folders: Object.fromEntries(Object.entries(state.folders).map(([key, list]) => [key, keep(list)])),
    splits: state.splits.map(keep),
  };
}

/** What `step` should do. `history` holds the states before each Clear All,
 * for Undo. Returns { state, history }. */
export function model(state, step, history = []) {
  let next = normalizeSnapshot(state);
  switch (step.action) {
    case "group":
      next = without(next, step.tabs);
      next.groups[step.name] = [...(next.groups[step.name] ?? []), ...step.tabs];
      break;
    case "folder":
      next = without(next, step.tabs);
      next.folders[step.name] = [...(next.folders[step.name] ?? []), ...step.tabs];
      break;
    case "moveToFolder":
      next = without(next, [step.tab]);
      next.folders[step.folder] = [...(next.folders[step.folder] ?? []), step.tab];
      break;
    case "pin":
      next = without(next, [step.tab]);
      next.pinned.push(step.tab);
      break;
    case "unpin":
      next = without(next, [step.tab]);
      next.temporary.push(step.tab);
      break;
    case "split":
      next = without(next, step.tabs);
      next.splits.push([...step.tabs]);
      break;
    case "unsplit":
      next = without(next, step.tabs);
      next.temporary.push(...step.tabs);
      break;
    case "clearAll": {
      // Clear All keeps the tab you're on and its split view; pinned tabs
      // and folders aren't temporary.
      history = [...history, next];
      const keepSplit = next.splits.find(list => list.includes(next.selected));
      const keep = next.temporary.includes(next.selected) ? [next.selected] : [];
      next = { ...next, temporary: keep, groups: {}, splits: keepSplit ? [keepSplit] : [] };
      break;
    }
    case "undo": {
      const before = history.at(-1);
      if (before) { next = before; history = history.slice(0, -1); }
      break;
    }
  }
  return { state: normalizeSnapshot(next), history };
}

/** Every snapshot a recording should pass through, by the model. */
export function expectedStates(recording) {
  let state = emptySnapshot(recording.tabs, recording.selected);
  let history = [];
  return recording.steps.map(step => ({ state, history } = model(state, step, history)).state);
}

/** Differences between two snapshots, as readable lines ([] when equal). */
export function compareSnapshots(expected, actual) {
  const a = normalizeSnapshot(expected), b = normalizeSnapshot(actual);
  const lines = [];
  for (const key of ["temporary", "pinned"]) {
    if (a[key].join() !== b[key].join()) lines.push(`${key}: expected [${a[key]}], got [${b[key]}]`);
  }
  for (const key of ["groups", "folders"]) {
    for (const label of new Set([...Object.keys(a[key]), ...Object.keys(b[key])])) {
      const x = a[key][label] ?? [], y = b[key][label] ?? [];
      if (x.join() !== y.join()) lines.push(`${key} "${label}": expected [${x}], got [${y}]`);
    }
  }
  const splits = list => list.map(item => `[${item}]`).join(" ");
  if (splits(a.splits) !== splits(b.splits)) lines.push(`splits: expected ${splits(a.splits) || "none"}, got ${splits(b.splits) || "none"}`);
  return lines;
}

/** The recorder: which action turned `before` into `after`, or null. */
export function inferAction(before, after, { lastClear = null } = {}) {
  const a = normalizeSnapshot(before), b = normalizeSnapshot(after);
  const added = (x, y) => y.filter(name => !x.includes(name));
  // Back to how things were before the last Clear All: that's Undo.
  if (lastClear && compareSnapshots(a, lastClear).length && compareSnapshots(lastClear, b).length === 0) return { action: "undo" };
  const pinned = added(a.pinned, b.pinned);
  if (pinned.length === 1 && a.temporary.includes(pinned[0])) return { action: "pin", tab: pinned[0] };
  const unpinned = added(a.temporary, b.temporary).filter(name => a.pinned.includes(name));
  if (unpinned.length === 1) return { action: "unpin", tab: unpinned[0] };
  for (const [label, list] of Object.entries(b.folders)) {
    const gained = added(a.folders[label] ?? [], list);
    if (!gained.length) continue;
    if (!a.folders[label]) return { action: "folder", tabs: gained, name: label };
    if (gained.length === 1) return { action: "moveToFolder", tab: gained[0], folder: label };
  }
  for (const [label, list] of Object.entries(b.groups)) {
    if (!a.groups[label] && list.length) return { action: "group", tabs: list, name: label };
  }
  const oldSplits = new Set(a.splits.map(list => list.join()));
  const split = b.splits.find(list => !oldSplits.has(list.join()));
  if (split) return { action: "split", tabs: split };
  const gone = added(b.temporary, a.temporary).length + Object.values(a.groups).flat().filter(name => !Object.values(b.groups).flat().includes(name)).length;
  if (gone > 0 && !Object.keys(b.groups).length && b.temporary.length <= 1) return { action: "clearAll" };
  return null;
}
