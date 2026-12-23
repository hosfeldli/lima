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
    case "miniMode": return `${from} → ${to} in Mini Lima`;
    case "routing": return `${from} → ${to}`;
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
    case "miniMode": return to === "Kept" ? `You keep Mini Lima pages from ${from}` : `You let Mini Lima pages from ${from} go`;
    case "routing": return `You read ${from} in ${to}`;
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

// MARK: Today → What Lima learned

/** Local midnight at the start of yesterday: "new since yesterday" starts here. */
export function sinceYesterday(now = Date.now()) {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - 1);
  return day.getTime();
}

/** A learned habit in plain words: "github.com pages go to Development". */
/** Today's review wording for one habit (Settings uses habitText). */
export function reviewHabitText({ model, context = "", from, to }) {
  switch (model) {
    case "placement":
      if (context.startsWith("word:")) return `Pages about ${from} go to ${to}`;
      if (context.startsWith("path:")) return `Pages with ${from.replace(/ in the address$/, "")} in the address go to ${to}`;
      return `${from} pages go to ${to}`;
    case "search": return `${from} finds ${to}`;
    case "command": return `${from} runs ${to}`;
    case "revisit": return `You come back to ${from}`;
    case "session": return `You bring back ${from}`;
    case "noteFolder": return `Notes about ${from} go in ${to}`;
    case "noteTag": return `Notes about ${from} get #${to}`;
    case "miniMode": return to === "Kept" ? `Pages from ${from} stay in Mini Lima` : `Pages from ${from} are quick reads`;
    case "routing": return `${from} links open in ${to}`;
    default: return `${from} → ${to}`;
  }
}

/** Lessons you taught Lima Search since `since` (ms), as Today's lines:
 * { kind: "taught", text, lesson } (Forget sends `lesson`, its id). */
export function taughtSince(snapshot, since) {
  return (snapshot?.lessons ?? []).filter(lesson => (lesson.at ?? 0) >= since).map(lesson => ({ kind: "taught", text: lesson.text, habit: lesson.text,
    ref: null, lesson: lesson.id, eventId: null, at: lesson.at, strength: 1 }));
}

const sameRef = (a, b) => a.model === b.model && a.context === b.context && a.label === b.label;

/** Today's short review, from LimaLearning's real snapshot: how many tabs
 * Lima filed your way since yesterday (`filed`, counted as Cleanup did it),
 * then each habit learned or confirmed since yesterday, newest first, with
 * what Forget (`ref`) and Undo (`eventId`, the action that taught it) need.
 * Nothing is made up: an empty snapshot gives an empty review. */
export function learnedReview(snapshot, { now = Date.now(), filed = 0, limit = 5 } = {}) {
  const since = sinceYesterday(now);
  const items = (snapshot?.models ?? []).flatMap(model => model.items ?? []);
  const events = snapshot?.recent ?? [];
  const lines = [];
  for (const item of items) {
    const fresh = item.learnedAt != null && item.learnedAt >= since;
    const surer = !fresh && item.confirmedAt != null && item.confirmedAt >= since;
    if (!fresh && !surer) continue;
    const ref = { model: item.model, context: item.context, label: item.label };
    const event = events.find(entry => entry.at >= since && (entry.associations ?? []).some(other => sameRef(other, ref)));
    lines.push({ kind: fresh ? "new" : "surer", text: `${fresh ? "New" : "More sure"}: ${reviewHabitText(item)}`, habit: reviewHabitText(item),
      ref, eventId: event?.id ?? null, at: fresh ? item.learnedAt : item.confirmedAt, strength: item.strength ?? 0 });
  }
  // What you taught Search since yesterday (explicit, so it leads; Forget
  // takes it back).
  lines.push(...taughtSince(snapshot, since));
  // Taught, then new, then surer; a whole site reads better than a word, so sites lead.
  const order = { taught: 0, new: 1, surer: 2 };
  const site = line => (line.ref?.context?.startsWith("site:") ? 0 : 1);
  lines.sort((a, b) => order[a.kind] - order[b.kind] || site(a) - site(b) || b.at - a.at || b.strength - a.strength);
  const count = Math.max(0, Math.round(Number(filed) || 0));
  return {
    lead: count ? `Filed ${count} ${count === 1 ? "tab" : "tabs"} the way you do` : null,
    lines: lines.slice(0, limit),
    more: Math.max(0, lines.length - limit),
    habits: snapshot?.totals?.associations ?? items.length,
  };
}

/** The habits the network draws: every kind of habit gets its strongest
 * one first (so Mini Lima's and where links open show beside the many
 * folder habits), then the strongest of the rest, up to `limit`. */
export function networkItems(snapshot, limit = 9) {
  const byStrength = (a, b) => (b.strength ?? 0) - (a.strength ?? 0) || String(a.context).localeCompare(String(b.context));
  const all = (snapshot?.models ?? []).flatMap(model => (model.items ?? []).map(item => ({ ...item, kind: model.id, kindTitle: model.title })))
    .sort(byStrength);
  const picked = [];
  const kinds = new Set();
  for (const item of all) if (!kinds.has(item.kind) && picked.length < limit) { kinds.add(item.kind); picked.push(item); }
  for (const item of all) if (picked.length < limit && !picked.includes(item)) picked.push(item);
  return picked.sort(byStrength);
}

/** The living network: what Lima learned as a small neural-network picture.
 * Three layers, left to right: what it noticed (a site, a word, what you
 * typed), the kind of habit, and where it leads (a folder, a command). One
 * node per thing, one link per learned association, thicker as the habit is
 * confirmed. Habits learned since yesterday are `isNew`. Positions are 0–1,
 * and the same snapshot always draws the same picture. */
export function habitNetwork(snapshot, { now = Date.now(), limit = 9 } = {}) {
  const since = sinceYesterday(now);
  const items = networkItems(snapshot, limit);
  const nodes = new Map();
  const links = new Map();
  const node = (id, layer, label, item) => {
    const fresh = item.learnedAt != null && item.learnedAt >= since;
    const known = nodes.get(id);
    if (known) {
      known.strength = Math.max(known.strength, item.strength ?? 0);
      known.isNew = known.isNew && fresh;
      return known;
    }
    const made = { id, layer, label, strength: item.strength ?? 0, isNew: fresh, order: nodes.size };
    nodes.set(id, made);
    return made;
  };
  const link = (from, to, item) => {
    const id = `${from.id}→${to.id}`;
    const fresh = item.learnedAt != null && item.learnedAt >= since;
    const known = links.get(id);
    const strength = Math.min(1, (known?.strength ?? 0) + (item.strength ?? 0));
    const actions = (known?.actions ?? 0) + (item.actions ?? 1);
    links.set(id, { id, from: from.id, to: to.id, strength, actions, isNew: (known ? known.isNew : true) && fresh });
  };
  for (const item of items) {
    const input = node(`in:${item.model}:${item.context}`, 0, item.from, item);
    const kind = node(`kind:${item.kind}`, 1, item.kindTitle ?? item.kind, item);
    const output = node(`out:${item.model}:${item.label}`, 2, item.to, item);
    link(input, kind, item);
    link(kind, output, item);
  }
  // Each layer in order of its links' targets, so lines cross as little as possible.
  const layers = [[], [], []];
  for (const entry of nodes.values()) layers[entry.layer].push(entry);
  const rank = new Map(layers[1].map((entry, index) => [entry.id, index]));
  const via = id => [...links.values()].find(entry => entry.from === id || entry.to === id);
  const side = (entry, end) => { const other = via(entry.id); return rank.get(end === "from" ? other?.to : other?.from) ?? 0; };
  layers[0].sort((a, b) => side(a, "from") - side(b, "from") || a.order - b.order);
  layers[2].sort((a, b) => side(a, "to") - side(b, "to") || a.order - b.order);
  for (const [index, layer] of layers.entries()) {
    layer.forEach((entry, position) => {
      entry.x = index / 2;
      entry.y = layer.length === 1 ? 0.5 : 0.08 + (position / (layer.length - 1)) * 0.84;
    });
  }
  return {
    nodes: layers.flat().map(({ order, ...entry }) => entry),
    links: [...links.values()].map(entry => ({ ...entry, width: Math.round((0.8 + entry.strength * 3.2 + Math.min(1.5, Math.log2(entry.actions) * 0.5)) * 10) / 10 })),
  };
}

/** Tabs Cleanup filed by what Lima learned, per day (`{ "YYYY-MM-DD": n }`),
 * with one more on `day`; only today and yesterday are kept. */
export function countFiled(record, day, yesterday, add = 1) {
  const kept = Object.fromEntries(Object.entries(record ?? {}).filter(([key]) => key === day || key === yesterday));
  kept[day] = (Number(kept[day]) || 0) + add;
  return kept;
}

// MARK: Where links open (auto-routing, suggestions only)

/** What each place reads as. */
export const ROUTE_NAMES = Object.freeze({ glance: "Glance", mini: "Mini Lima", tab: "a full tab" });

/** The one suggestion for the page in front, from what Lima learned about
 * where you read its site, or null. Never a move: the chip offers it and
 * nothing happens until you choose.
 *   where      "tab", "glance" or "mini": where the page is now
 *   route      LimaLearning.route's answer ({ to, confidence }) or null
 *   placement  a learned folder for a loose tab ({ folder, name, confidence }) or null
 *   inFolder   the tab is already in a folder (no folder suggestion)
 *   dismissed  sites you said "Not for This Site" to
 * A place (Glance, Mini Lima) wins over a folder; a full tab is never
 * suggested for a page that's already one. */
export function routeSuggestion({ url, where = "tab", route = null, placement = null, inFolder = false, dismissed = [], minConfidence = 0.65 } = {}) {
  let host = "";
  try {
    const parsed = new URL(String(url ?? ""));
    if (!/^https?:$/.test(parsed.protocol)) return null;
    host = parsed.hostname.replace(/^www\./, "");
  } catch { return null; }
  if (!host || dismissed.includes(host)) return null;
  const to = route?.to;
  if (to && to !== where && to !== "tab" && ROUTE_NAMES[to] && (Number(route.confidence) || 0) >= minConfidence && where === "tab") {
    return { kind: to, host, name: ROUTE_NAMES[to], text: `${ROUTE_NAMES[to]}?`, why: `You usually read ${host} in ${ROUTE_NAMES[to]}` };
  }
  if (placement?.folder && !inFolder && where === "tab" && (Number(placement.confidence) || 0) >= minConfidence) {
    const name = String(placement.name || "your folder");
    return { kind: "folder", host, folder: placement.folder, name, text: `${name}?`, why: `You usually keep ${host} in ${name}` };
  }
  return null;
}
