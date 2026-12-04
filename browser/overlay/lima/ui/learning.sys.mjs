/* On-device learning, the browser's side: pure decisions about how what
 * Lima learned (LimaLearning in the runtime) is used. No Gecko APIs, so
 * `browser/tests` runs them in Node. Learned answers only ever rank or place
 * things: explicit Folder Rules come first, and nothing here closes, deletes
 * or unloads anything that wasn't already going to be. */

/** Settings → Privacy → "Learn from how I organize" (off until you turn it on). */
export const LEARNING_PREF = "lima.learning.enabled";

/** Below this a tab counts as one you rarely come back to. */
export const REVISIT_STRONG = 0.5;

/** Which loose tabs the broom files by what Lima learned. `candidates` are
 * plain tabs Cleanup may move; `ruled` the ids your Folder Rules already
 * placed (rules always win); `placements` the runtime's answer
 * ({ tabId: { folder, confidence, because } }); `folders` the folders a tab
 * may go into now ({ id, label, kept }: live folders are `kept`). Returns
 * [{ tabId, folder, label, because }]. */
export function learnedFilings(candidates, { placements = {}, ruled = new Set(), folders = [] } = {}) {
  const open = new Map(folders.filter(folder => !folder.kept).map(folder => [folder.id, folder]));
  const out = [];
  for (const tab of candidates) {
    const placed = placements[tab.id];
    if (!placed || ruled.has(tab.id) || tab.folderId === placed.folder) continue;
    // Only loose tabs, never pinned, essential, protected or arranged ones.
    if (tab.pinned || tab.essential || tab.arranged || tab.folderId || !tab.temporary) continue;
    const folder = open.get(placed.folder);
    if (!folder) continue;
    out.push({ tabId: tab.id, folder: folder.id, label: folder.label, because: placed.because ?? "", confidence: placed.confidence ?? 0 });
  }
  return out;
}

/** How long a loose tab waits before unloading: tabs you often come back
 * to wait up to twice as long; the rest, as long as you set. Tabs in
 * folders, pinned tabs and Essentials keep your setting exactly. Only the
 * order changes: nothing unloads sooner than you chose. */
export function unloadDelay(after, { score = 0, loose = true } = {}) {
  if (!after || !loose || !(score > 0)) return after;
  return Math.round(after * (1 + Math.min(1, score)));
}

/** Background tabs offered for unloading, least likely to be revisited
 * first, then least recently used. `revisit` is { url: 0–1 }. */
export function unloadOrder(tabs, revisit = {}) {
  return [...tabs].sort((a, b) => (revisit[a.url] ?? 0) - (revisit[b.url] ?? 0) || (a.lastAccessed || 0) - (b.lastAccessed || 0));
}

/** "Recent" items for the snapshot view, newest first, at most `limit`. */
export function recentActions(snapshot, limit = 5) {
  return (snapshot?.recent ?? []).slice(0, limit);
}

/** What Settings shows under "What Lima has learned": each model that has
 * learned something, with its strongest items in words. */
export function learnedSections(snapshot) {
  return (snapshot?.models ?? []).filter(model => model.items?.length).map(model => ({
    id: model.id,
    title: model.title,
    summary: `${model.associations} ${model.associations === 1 ? "thing" : "things"} learned from ${model.actions} ${model.actions === 1 ? "action" : "actions"}`,
    items: model.items.map(item => ({ ...item, text: itemText(model.id, item) })),
  }));
}

/** One learned association as a sentence. */
export function itemText(model, { from, to }) {
  switch (model) {
    case "placement": return `${from} → ${to}`;
    case "search": return `${from} → ${to}`;
    case "command": return `${from} → ${to}`;
    case "noteFolder": return `${from} → ${to}`;
    case "noteTag": return `${from} → tag ${to}`;
    case "revisit": return `You come back to ${from}`;
    case "session": return `You bring back ${from}`;
    default: return `${from} → ${to}`;
  }
}

/** One learned habit in plain words, for "What Lima has learned". */
export function habitText(model, { from, to }) {
  switch (model) {
    case "placement": return `Tabs from ${from} go in ${to}`;
    case "search": return `When you search ${from}, you pick ${to}`;
    case "command": return `Typing ${from} in Lima Search runs ${to}`;
    case "noteFolder": return `Notes like ${from} go in ${to}`;
    case "noteTag": return `Notes like ${from} get the tag ${to}`;
    case "revisit": return `You often come back to ${from}`;
    case "session": return `You often bring back ${from}`;
    default: return `${from} → ${to}`;
  }
}

/** How sure Lima is, in words: still learning, fairly sure or sure. */
export function sureness(strength = 0) {
  if (strength >= 0.67) return "sure";
  if (strength >= 0.34) return "fairly sure";
  return "still learning";
}

/** The evidence behind a habit: "From 6 things you did · fairly sure". */
export function evidenceText({ actions = 0, strength = 0 } = {}) {
  return `From ${actions} ${actions === 1 ? "thing" : "things"} you did · ${sureness(strength)}`;
}

/** What Settings' privacy screen shows: habits grouped by model with their
 * evidence, how many there are in all, the actions behind them, and the
 * most recent actions (each with Undo). */
export function learnedHabits(snapshot) {
  const groups = (snapshot?.models ?? []).filter(model => model.items?.length).map(model => ({
    id: model.id,
    title: model.title,
    items: model.items.map(item => ({ ...item, text: habitText(model.id, item), evidence: evidenceText(item) })),
  }));
  const habits = snapshot?.totals?.associations ?? groups.reduce((sum, group) => sum + group.items.length, 0);
  const actions = (snapshot?.models ?? []).reduce((sum, model) => sum + (model.actions ?? 0), 0);
  return { groups, habits, actions, recent: recentActions(snapshot, 8) };
}

/** Rewind sessions worth a "You often bring these back" mark: relevance at
 * or above `threshold`, at most `limit`, strongest first. */
export function relevantSessions(relevance = {}, { threshold = 0.5, limit = 3 } = {}) {
  return new Set(Object.entries(relevance).filter(([, value]) => value >= threshold)
    .sort((a, b) => b[1] - a[1]).slice(0, limit).map(([key]) => key));
}

/** Hosts in a Rewind session, for its relevance. */
export function sessionHosts(session) {
  const hosts = new Set();
  for (const item of session?.items ?? []) {
    try { hosts.add(new URL(item.url).hostname.replace(/^www\./, "")); } catch {}
  }
  return [...hosts].slice(0, 50);
}
