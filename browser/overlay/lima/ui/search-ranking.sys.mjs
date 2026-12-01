/* Universal Search ranking: pure functions and the ResultSet that decides
 * what the panel shows. No Gecko APIs, so `browser/tests` runs it in Node.
 *
 * Rules (docs/spec/universal-search.md):
 * - Best Match is computed synchronously from the query: an explicit URL (or
 *   the open tab already showing it), a strongly matching open tab, a native
 *   tool answer, otherwise "Search the web". Slower sources never take row
 *   one, so Enter is predictable.
 * - "In Lima" holds tabs, notes, workspaces, bookmarks, history, files and
 *   commands; "Web & AI" always offers web search, Ask Lima and (for tasks)
 *   Assign to an agent; at most three search suggestions come last.
 * - Rows pointing at the same page merge into one row.
 * - Once the user moves the selection, the visible rows are frozen: later
 *   results only add to the hidden overflow or append below everything. */

export const INITIAL_LIMIT = 8;
export const EXPANDED_LIMIT = 40;
export const EMPTY_LIMIT = 4;
export const AI_THRESHOLD = 0.6;
export const WEB_LIMIT = 3;

export const SECTIONS = [
  { id: "best", title: "Best match" },
  { id: "local", title: "In Lima" },
  { id: "ai", title: "Web & AI" },
  { id: "web", title: "Search suggestions" },
];

/** Scopes, in Tab order. `prefix` is what the input accepts. */
export const SCOPES = [
  { id: null, label: "All" },
  { id: "tabs", label: "Tabs", aliases: ["tab"] },
  { id: "notes", label: "Notes", aliases: ["note"] },
  { id: "files", label: "Files", aliases: ["file"] },
  { id: "workspace", label: "Workspaces", aliases: ["workspaces"] },
  { id: "history", label: "History" },
  { id: "bookmarks", label: "Bookmarks", aliases: ["bookmark"] },
  { id: "clipboard", label: "Clipboard", aliases: ["clip", "copied"] },
  { id: "web", label: "Web" },
  { id: "page", label: "This page" },
  { id: "commands", label: "Commands", prefix: ">" },
  { id: "ask", label: "Ask Lima", prefix: "?" },
];
export const TARGETS = SCOPES.filter(scope => scope.id).map(scope => scope.id);
const NAMES = new Map(SCOPES.flatMap(scope => scope.id ? [scope.id, ...(scope.aliases ?? [])].map(name => [name, scope.id]) : []));
const TARGET_PATTERN = new RegExp(`(^|\\s)@(${[...NAMES.keys()].sort((a, b) => b.length - a.length).join("|")})(?=\\s|$)`, "i");

export const scopeLabel = id => SCOPES.find(scope => scope.id === id)?.label ?? "All";

/** Splits a scope from the query text: `@target` anywhere, or a leading
 * `>` (commands) or `?` (ask Lima). */
export function parseQuery(raw) {
  const value = String(raw ?? "");
  const lead = value.match(/^\s*([>?])\s*/);
  if (lead) return { text: value.slice(lead[0].length).trim(), target: lead[1] === ">" ? "commands" : "ask" };
  const match = value.match(TARGET_PATTERN);
  if (!match) return { text: value.trim(), target: null };
  const text = (value.slice(0, match.index) + match[1] + value.slice(match.index + match[0].length)).replace(/\s+/g, " ").trim();
  return { text, target: NAMES.get(match[2].toLowerCase()) };
}

/** A scope the user started typing at the end of the input ("@no"), as
 * candidates for Tab to complete. */
export function partialScopes(raw) {
  const partial = String(raw ?? "").match(/(?:^|\s)@([a-z]*)$/i)?.[1]?.toLowerCase();
  if (partial === undefined) return [];
  return [...new Set([...NAMES].filter(([name]) => name.startsWith(partial)).map(([, id]) => id))];
}

/** The parts of a search suggestion that differ from the query, for bold:
 * [{ text, strong }]. */
export function suggestionParts(query, suggestion) {
  const q = String(query ?? "").trim().toLowerCase();
  const s = String(suggestion ?? "");
  if (q && s.toLowerCase().startsWith(q)) {
    return [{ text: s.slice(0, q.length), strong: false }, { text: s.slice(q.length), strong: true }].filter(part => part.text);
  }
  const typed = new Set(q.split(/\s+/).filter(Boolean));
  return s.split(/(\s+)/).filter(Boolean).map(text => ({ text, strong: !/^\s+$/.test(text) && !typed.has(text.toLowerCase()) }));
}

export function looksLikeURL(text) {
  if (!text || /\s/.test(text)) return false;
  return /^[a-z][\w+.-]*:\/\//i.test(text) ||
    /^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(text) ||
    /^[\w-]+(\.[\w-]+)*\.[a-z][a-z0-9-]{1,62}(:\d+)?([/?#].*)?$/i.test(text);
}

/** The address Enter opens for URL-like input, or null. */
export function navigationURL(text) {
  if (!looksLikeURL(text)) return null;
  if (/^https?:\/\//i.test(text)) return text;
  if (/^[a-z][\w+.-]*:\/\//i.test(text)) return null;
  return /^(localhost|127\.0\.0\.1)(?=[:/]|$)/i.test(text) ? `http://${text}` : `https://${text}`;
}

const WH = /^(what|who|whom|whose|why|how|when|where|which)\b/i;
const AUX = /^(is|are|was|were|can|could|does|do|did|should|would|will|has|have|may|might)\b/i;
const ASK_VERB = /^(explain|define|summarize|summarise|tell me|translate)\b/i;
const TASK_VERB = /^(research|create|build|make|write|draft|plan|organize|organise|refactor|fix|implement|migrate|analyze|analyse|automate|prepare|review|set up|clean up|investigate|compile|collect|find and|compare and|update|debug)\b/i;

/** Confidence (0–1) that a query is a question for Lima or a task to delegate.
 * Single words, URLs and short phrases never qualify. */
export function aiIntent(text) {
  const query = String(text ?? "").trim();
  const words = query ? query.split(/\s+/).length : 0;
  if (words < 2 || looksLikeURL(query)) return { ask: 0, task: 0 };
  const lima = /\blima\b/i.test(query);
  const body = query.replace(/^(hey\s+|ask\s+)?lima[,:]?\s*/i, "");
  let ask = 0;
  let task = 0;
  if (/\?\s*$/.test(query)) ask += 0.55;
  if (WH.test(body)) {
    ask += 0.4;
    if (AUX.test(body.replace(WH, "").trim())) ask += 0.2;
  } else if (AUX.test(body)) ask += 0.4;
  if (ASK_VERB.test(body)) ask += 0.45;
  if (words >= 4) ask += 0.15;
  if (lima) ask += 0.6;
  if (TASK_VERB.test(body)) task += 0.45;
  if (words >= 4) task += 0.2;
  if (/\b(and then|then|and also|after that|step by step)\b|,\s*and\b/i.test(body)) task += 0.2;
  if (/\bfor me\b/i.test(body)) task += 0.1;
  if (words < 3) task = Math.min(task, 0.4);
  if (task >= AI_THRESHOLD && TASK_VERB.test(body)) ask = Math.min(ask, task - 0.05);
  const clamp = value => Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;
  return { ask: clamp(ask), task: clamp(task) };
}

/** The one AI suggestion Best Match may carry: "ask", "delegate" or null. */
export function aiSuggestion(text) {
  const { ask, task } = aiIntent(text);
  if (Math.max(ask, task) < AI_THRESHOLD) return null;
  return task > ask ? "delegate" : "ask";
}

/** Text relevance from 0 to 100: exact, prefix, word prefix, substring. */
export function matchScore(query, title = "", url = "") {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return 0;
  const t = String(title ?? "").toLowerCase();
  const host = hostOf(url);
  if (t === q || host === q || host === `${q}.com`) return 100;
  if (t.startsWith(q) || host.startsWith(q)) return 80;
  // A word can only start with it if the title has it at all.
  if (t.includes(q)) return t.split(/[\s\-_/.:|·]+/).some(word => word.startsWith(q)) ? 62 : 45;
  if (String(url ?? "").toLowerCase().includes(q)) return 30;
  const terms = q.split(/\s+/);
  if (terms.length > 1 && terms.every(term => t.includes(term) || String(url ?? "").toLowerCase().includes(term))) return 38;
  // Abbreviations: "ln" for "Lima Notes", "gh" for "GitHub" (word or
  // capital initials).
  let parts;
  if (q.length >= 2 && terms.length === 1) {
    const name = String(title ?? "");
    parts = name.split(/[\s\-_/.:|·]+/);
    let initials = "";
    for (const word of parts) if (word) initials += word[0];
    if (initials.toLowerCase().startsWith(q)) return 34;
    const capitals = name.replace(/[^A-Z]/g, "").toLowerCase();
    if (capitals.length >= 2 && capitals.startsWith(q)) return 34;
  }
  // One slip per word: "gooogle", "lmia", "recipie".
  if (q.length >= 4) {
    let words;
    if (terms.every(term => term.length < 4 ? t.includes(term)
      : (words ??= [...(parts ? parts.map(word => word.toLowerCase()) : t.split(/[\s\-_/.:|·]+/)), host.split(".")[0]]).some(word => nearly(term, word)))) return 32;
  }
  return 0;
}

/** True when `a` and `b` are at most one edit apart (insert, delete,
 * substitute, or swap two neighbours), or `a` is one edit from a prefix of
 * `b` at least as long as `a`. */
export function nearly(a, b) {
  if (!a || !b || Math.abs(a.length - b.length) > 1 && b.length < a.length) return false;
  // One edit can't change both of the first two letters, unless it swaps
  // them, so most words are ruled out here.
  if (a.length > 2 && a[0] !== b[0] && a[1] !== b[1] && a[0] !== b[1] && a[1] !== b[0]) return false;
  const candidates = [b, b.slice(0, a.length), b.slice(0, a.length + 1), b.slice(0, a.length - 1)];
  return candidates.some(word => word.length >= a.length - 1 && withinOneEdit(a, word));
}

/** One pass, because this runs for every word of every candidate: find the
 * first difference, then what's left has to match after a single edit. */
function withinOneEdit(a, b) {
  if (a.length < b.length) return withinOneEdit(b, a);
  if (a.length - b.length > 1) return false;
  let at = 0;
  while (at < b.length && a[at] === b[at]) at++;
  if (a.length > b.length) return a.endsWith(b.slice(at)) && a.length - at - 1 === b.length - at;
  if (at >= a.length - 1) return true;
  if (a.slice(at + 1) === b.slice(at + 1)) return true;
  return a[at] === b[at + 1] && a[at + 1] === b[at] && a.slice(at + 2) === b.slice(at + 2);
}

function hostOf(url) {
  const match = String(url ?? "").toLowerCase().match(/^[a-z][\w+.-]*:\/\/(?:www\.)?([^/:?#]+)/);
  return match?.[1] ?? "";
}

/** Key used to merge rows that point at the same page. */
export function normalizeURL(url) {
  if (!url) return null;
  return String(url).trim().toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, "")
    .replace(/#.*$/, "")
    .replace(/\/(index\.html?)?$/, "") || null;
}

const KIND_BONUS = { tab: 14, workspace: 12, bookmark: 9, note: 8, command: 8, app: 7, chat: 6, file: 5, history: 0, other: 0 };
const KIND_RANK = { tab: 3, note: 2, chat: 2, bookmark: 2, history: 1 };
const KIND_LABEL = { tab: "Open tab", bookmark: "Bookmarked", history: "History" };
const DAY = 86_400_000;

/** One local candidate's score. `item.score` (from the native index) counts
 * as relevance when the text match can't be computed locally. */
export function scoreItem(query, item, now = Date.now()) {
  let relevance = matchScore(query, item.title, item.url);
  if (!relevance && Number.isFinite(item.score)) relevance = Math.min(70, Math.max(20, item.score / 15));
  if (!relevance) return 0;
  let score = relevance + (KIND_BONUS[item.kind] ?? 0);
  score += item.learned ?? 0;
  if (item.inCurrentWorkspace) score += 8;
  if (item.lastUsed) score += Math.max(0, 10 - ((now - item.lastUsed) / DAY) * 2);
  if (item.frecency) score += Math.min(8, Math.log10(item.frecency + 1) * 2);
  if (Number.isFinite(item.score) && item.score >= 1000) score += 30;
  return Math.round(score * 10) / 10;
}

/** Merges tabs, bookmarks and history for the same page into one row:
 * the open tab wins, and its subtitle names every source. */
export function dedupe(items) {
  const byURL = new Map();
  const out = [];
  for (const item of items) {
    const key = KIND_RANK[item.kind] ? normalizeURL(item.url) : null;
    const existing = key && byURL.get(key);
    if (!existing) {
      const copy = { ...item, sources: KIND_RANK[item.kind] ? [item.kind] : [] };
      if (key) byURL.set(key, copy);
      out.push(copy);
      continue;
    }
    const sources = [...new Set([...existing.sources, item.kind])];
    const winner = (KIND_RANK[item.kind] ?? 0) > (KIND_RANK[existing.kind] ?? 0) ? item : existing;
    const note = sources.includes("note") && (item.kind === "note" ? item : existing);
    const highlights = note?.highlights;
    const subtitle = highlights?.length ? note.subtitle : winner.subtitle;
    Object.assign(existing, { ...winner, sources, subtitle, highlights, rank: Math.max(existing.rank ?? 0, item.rank ?? 0),
      lastUsed: Math.max(existing.lastUsed ?? 0, item.lastUsed ?? 0) || undefined,
      frecency: Math.max(existing.frecency ?? 0, item.frecency ?? 0) || undefined,
      inCurrentWorkspace: existing.inCurrentWorkspace || item.inCurrentWorkspace });
  }
  for (const item of out) if (item.sources.length > 1 && !item.highlights?.length) item.subtitle = mergedSubtitle(item);
  return out;
}

function mergedSubtitle(item) {
  const labels = item.sources.sort((a, b) => KIND_RANK[b] - KIND_RANK[a]).map(kind => KIND_LABEL[kind] ?? (kind === "note" ? "Note" : "AI chat"));
  const where = item.kind === "tab" && item.group ? `Tab in ${item.group}` : labels[0];
  return [where, ...labels.slice(1).filter(label => label !== "History")].join(" · ");
}

/** Scores, merges and orders local candidates. Ties keep arrival order. */
export function rankLocal(query, items, now = Date.now()) {
  // Copy only what matches: most candidates don't.
  const scored = [];
  for (let arrival = 0; arrival < items.length; arrival++) {
    const rank = scoreItem(query, items[arrival], now);
    if (rank > 0) scored.push({ ...items[arrival], rank, arrival });
  }
  return dedupe(scored).sort((a, b) => b.rank - a.rank || a.arrival - b.arrival);
}

/** Empty query: the last meaningful destinations, at most four. Unfinished
 * work (a running chat) outranks plain recency. */
export function recentDestinations(items, limit = EMPTY_LIMIT, now = Date.now()) {
  const seen = new Set();
  return items
    .filter(item => item.when && item.title)
    .map(item => ({ ...item, weight: item.when + (item.unfinished ? 3 * DAY : 0) + (item.kind === "workspace" ? DAY / 4 : 0) }))
    .sort((a, b) => b.weight - a.weight)
    .filter(item => {
      const key = normalizeURL(item.url) ?? item.key;
      if (seen.has(key)) return false;
      seen.add(key);
      return now - item.when < 30 * DAY || item.unfinished;
    })
    .slice(0, limit);
}

/** Holds one query's results and decides which rows are visible. */
export class ResultSet {
  constructor(query = "", { webExpected = true, limit = INITIAL_LIMIT, webLimit = WEB_LIMIT } = {}) {
    this.query = query;
    this.limit = limit;
    this.webLimit = webLimit;
    this.best = [];
    this.ai = [];
    this.learning = {};
    this.pool = [];
    this.local = [];
    this.web = [];
    this.webExpected = webExpected && webLimit > 0;
    this.expanded = false;
    this.frozen = null;
  }

  setBest(items) { this.best = items.slice(0, 3); }

  /** Web search, Ask Lima and Assign to an agent (whichever Best Match
   * doesn't already hold). */
  setAI(items) {
    const best = new Set(this.best.map(item => item.key));
    this.ai = items.filter(item => !best.has(item.key));
  }

  addLocal(items, now = Date.now()) {
    this.pool.push(...items);
    this.rank(now);
  }

  rank(now = Date.now()) {
    const best = new Set(this.best.map(item => item.key));
    const bestURLs = new Set(this.best.map(item => normalizeURL(item.url)).filter(Boolean));
    const learned = Object.keys(this.learning).length > 0;
    this.local = rankLocal(this.query, !learned ? this.pool : this.pool.map(item => this.learning[item.learningKey] ?
      { ...item, learned: this.learning[item.learningKey] } : item), now)
      // A row Best Match already shows (the open tab for a typed address) isn't repeated.
      .filter(item => !best.has(item.key) && !(item.url && bestURLs.has(normalizeURL(item.url))));
  }

  setWeb(items) {
    const shown = new Set([...this.best, ...this.local].map(item => item.title?.toLowerCase()));
    this.web = items.filter(item => !shown.has(item.title?.toLowerCase()));
    this.webExpected = false;
  }

  webDone() { this.webExpected = false; }

  expand() {
    this.expanded = true;
    this.frozen = null;
  }

  /** Called when the user moves the selection: what's visible stays put. */
  freeze() {
    if (this.frozen) return;
    const sections = this.layout().sections;
    this.frozen = sections.flatMap(section => section.items.map(item => item.key));
    this.frozenLocal = sections.find(section => section.id === "local")?.items ?? [];
  }

  layout() {
    const cap = this.expanded ? EXPANDED_LIMIT : this.limit;
    const best = this.best;
    const ai = this.ai;
    const webCap = this.expanded ? EXPANDED_LIMIT : this.webLimit;
    // Room for suggestions is kept while they load, so their arrival fills
    // reserved space instead of pushing rows around.
    const reserve = this.expanded ? 0 : this.web.length ? Math.min(this.web.length, webCap) : this.webExpected ? webCap : 0;
    const room = Math.max(0, cap - best.length);
    let local = this.local.slice(0, room);
    let web = this.web.slice(0, Math.max(0, webCap));

    if (this.frozen) {
      const visible = new Set(this.frozen);
      const current = new Map(this.local.map(item => [item.key, item]));
      local = this.frozenLocal.filter(item => visible.has(item.key)).map(item => {
        const exact = current.get(item.key);
        if (exact) return exact;
        const merged = this.local.find(row => item.url && normalizeURL(row.url) === normalizeURL(item.url));
        // Keep the destination and action the user was about to choose.
        return merged?.highlights?.length ? { ...item, subtitle: merged.subtitle, highlights: merged.highlights } : item;
      });
      // Suggestions are the last section, so new ones can only append below.
      const kept = this.web.filter(item => visible.has(item.key));
      const spare = Math.max(0, webCap - kept.length);
      web = [...kept, ...this.web.filter(item => !visible.has(item.key)).slice(0, spare)];
    }

    // `titles` renames sections for a view that isn't a query (the empty
    // panel: "Start" and "Recent").
    const sections = [
      { ...SECTIONS[0], title: this.titles?.[0] ?? SECTIONS[0].title, items: best },
      { ...SECTIONS[1], title: this.titles?.[1] ?? SECTIONS[1].title, items: local },
      { ...SECTIONS[2], items: ai },
      { ...SECTIONS[3], items: web },
    ].filter(section => section.items.length);
    const shown = sections.reduce((sum, section) => sum + section.items.length, 0);
    // Extra suggestions aren't "more results": @web shows them.
    const total = best.length + ai.length + this.local.length + web.length;
    // A single section needs no heading.
    const headings = sections.length > 1;
    return { sections, headings, hidden: Math.max(0, total - shown), reserve: Math.max(0, reserve - web.length) };
  }
}
