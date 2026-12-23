/* Universal Search ranking: pure functions and the ResultSet that decides
 * what the panel shows. No Gecko APIs, so `browser/tests` runs it in Node.
 *
 * Rules (docs/spec/universal-search.md):
 * - Best Match is computed synchronously from the query: an explicit URL (or
 *   the open tab already showing it), a strongly matching open tab, a native
 *   tool answer, otherwise "Search the web". Slower sources never take row
 *   one, so Enter is predictable.
 * - "In Lima" holds tabs, notes, bookmarks, history, files, commands and
 *   settings, ranked together; at most three search suggestions come last.
 * - Rows pointing at the same page merge into one row.
 * - Once the user moves the selection, the visible rows are frozen: later
 *   results only add to the hidden overflow or append below everything. */

export const INITIAL_LIMIT = 6;
export const EXPANDED_LIMIT = 40;
export const EMPTY_LIMIT = 4;
export const WEB_LIMIT = 3;

export const SECTIONS = [
  { id: "best", title: "Best match" },
  { id: "local", title: "In Lima" },
  { id: "web", title: "Search suggestions" },
];

/** Scopes, in Tab order. `prefix` is what the input accepts. */
export const SCOPES = [
  { id: null, label: "All" },
  { id: "tabs", label: "Tabs", aliases: ["tab"] },
  { id: "notes", label: "Notes", aliases: ["note"] },
  { id: "cookbook", label: "Cookbook", aliases: ["recipes", "recipe"] },
  { id: "history", label: "History" },
  { id: "bookmarks", label: "Bookmarks", aliases: ["bookmark"] },
  { id: "files", label: "Files", aliases: ["file"] },
  { id: "apps", label: "Apps", aliases: ["app"] },
  { id: "clipboard", label: "Clipboard", aliases: ["clip", "copied"] },
  { id: "mcp", label: "Connections", aliases: ["connections"] },
  { id: "reading", label: "Reading List", aliases: ["later", "readinglist"] },
  { id: "undo", label: "Undo history", aliases: ["undos"] },
  { id: "web", label: "Web" },
  { id: "page", label: "This page" },
  { id: "commands", label: "Commands", prefix: ">" },
];
export const TARGETS = SCOPES.filter(scope => scope.id).map(scope => scope.id);
const NAMES = new Map(SCOPES.flatMap(scope => scope.id ? [scope.id, ...(scope.aliases ?? [])].map(name => [name, scope.id]) : []));
const TARGET_PATTERN = new RegExp(`(^|\\s)@(${[...NAMES.keys()].sort((a, b) => b.length - a.length).join("|")})(?=\\s|$)`, "i");

export const scopeLabel = id => SCOPES.find(scope => scope.id === id)?.label ?? "All";

/** Splits a scope from the query text: `@target` anywhere, or a leading
 * `>` for commands. */
export function parseQuery(raw) {
  const value = String(raw ?? "");
  const lead = value.match(/^\s*>\s*/);
  if (lead) return { text: value.slice(lead[0].length).trim(), target: "commands" };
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

/** Exact page identity when deciding whether to switch to an existing tab. */
export function sameNavigationURL(a, b) {
  try { return new URL(a).href === new URL(b).href; } catch { return false; }
}

/** The address Enter opens for URL-like input, or null. */
export function navigationURL(text) {
  if (!looksLikeURL(text)) return null;
  if (/^https?:\/\//i.test(text)) return text;
  if (/^[a-z][\w+.-]*:\/\//i.test(text)) return null;
  return /^(localhost|127\.0\.0\.1)(?=[:/]|$)/i.test(text) ? `http://${text}` : `https://${text}`;
}

/** The open tab a query means, so Return switches to it instead of opening
 * a duplicate: the address itself, a site whose domain starts with what you
 * typed ("git" → github.com, "meet" → meet.google.com, at least three
 * letters), or a tab whose title starts with it (at least four letters).
 * `tabs`: [{ url, title, lastUsed }], without the selected tab. Returns
 * { tab, by: "url" | "domain" | "title" } or null; the most recently used
 * tab wins a tie. */
export function openTabMatch(query, tabs) {
  const typed = String(query ?? "").trim();
  const q = typed.toLowerCase();
  if (q.length < 3 || q.length > 300 || !tabs?.length) return null;
  const address = navigationURL(typed);
  const hostOnly = address && /^(?:https?:\/\/)?(?:www\.)?[^/?#]+\/?$/i.test(typed) ? hostOf(address.toLowerCase()) : null;
  const domainLike = !address && /^[a-z0-9][a-z0-9.-]*$/.test(q);
  const title = q.length >= 4 && !address;
  let best = null;
  const rank = { url: 3, domain: 2, title: 1 };
  for (const tab of tabs) {
    const url = String(tab.url ?? "");
    const web = /^https?:\/\//i.test(url);
    let by = null;
    if (address) {
      if (web && sameNavigationURL(url, address)) by = "url";
      else if (web && hostOnly && hostOf(url.toLowerCase()) === hostOnly) by = "domain";
    } else {
      const host = web ? hostOf(url.toLowerCase()) : "";
      if (domainLike && host && (host.startsWith(q) || host.split(".").slice(0, -1).includes(q))) by = "domain";
      else if (title && String(tab.title ?? "").toLowerCase().startsWith(q)) by = "title";
    }
    if (!by) continue;
    // A tie goes to the tab in your container, then the most recent.
    const better = () => (tab.inCurrentContainer ? 1 : 0) - (best.tab.inCurrentContainer ? 1 : 0) || (tab.lastUsed ?? 0) - (best.tab.lastUsed ?? 0);
    if (!best || rank[by] > rank[best.by] || (rank[by] === rank[best.by] && better() > 0)) best = { tab, by };
  }
  return best;
}

/** Text relevance from 0 to 100: exact, prefix, word prefix, substring. */
export function matchScore(query, title, url) {
  return prepareMatcher(query)(title, url);
}

/* What matching needs from a candidate, worked out once and reused for every
 * keystroke: the same tabs, history and notes are scored again as you type. */
const SPLIT = /[\s\-_/.:|·]+/;
const derived = new Map();
const DERIVED_LIMIT = 200_000;
function derive(title, url) {
  // Keyed by address (no new string per candidate); a changed title rebuilds it.
  const key = url ?? "";
  let item = derived.get(key);
  if (item && item.title === title) return item;
  const name = String(title ?? "");
  const t = name.toLowerCase();
  const address = String(url ?? "").toLowerCase();
  item = { title, t, address, host: hostOf(address), name, parts: null, lowerParts: null, initials: null, capitals: null, slipWords: null };
  if (derived.size >= DERIVED_LIMIT) derived.clear();
  derived.set(key, item);
  return item;
}
const partsOf = item => (item.parts ??= item.name.split(SPLIT));
const lowerPartsOf = item => (item.lowerParts ??= item.t.split(SPLIT));

function prepareMatcher(query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return () => 0;
  const terms = q.split(/\s+/);
  // Words repeat across thousands of titles, so each word's one-slip answer
  // is worked out once per query.
  const slips = new Map(terms.map(term => [term, new Map()]));
  const near = (term, word) => {
    // The cheap first-letters test rules out most words without a lookup.
    if (!word || term.length > 2 && term[0] !== word[0] && term[1] !== word[1] && term[0] !== word[1] && term[1] !== word[0]) return false;
    const seen = slips.get(term);
    let known = seen.get(word);
    if (known === undefined) seen.set(word, known = nearly(term, word));
    return known;
  };
  return (title = "", url = "") => {
    const item = derive(title, url);
    const { t, address, host } = item;
    if (t === q || host === q || host === `${q}.com`) return 100;
    if (t.startsWith(q) || host.startsWith(q)) return 80;
    // A word can only start with it if the title has it at all.
    if (t.includes(q)) return lowerPartsOf(item).some(word => word.startsWith(q)) ? 62 : 45;
    if (address.includes(q)) return 30;
    if (terms.length > 1 && terms.every(term => t.includes(term) || address.includes(term))) return 38;
    // Abbreviations: "ln" for "Lima Notes", "gh" for "GitHub" (word or
    // capital initials).
    if (q.length >= 2 && terms.length === 1) {
      if (item.initials === null) {
        let initials = "";
        for (const word of partsOf(item)) if (word) initials += word[0];
        item.initials = initials.toLowerCase();
        item.capitals = item.name.replace(/[^A-Z]/g, "").toLowerCase();
      }
      if (item.initials.startsWith(q)) return 34;
      if (item.capitals.length >= 2 && item.capitals.startsWith(q)) return 34;
    }
    // One slip per word: "gooogle", "lmia", "recipie".
    if (q.length >= 4) {
      if (terms.every(term => term.length < 4 ? t.includes(term)
        : (item.slipWords ??= [...new Set([...lowerPartsOf(item), host.split(".")[0]])]).some(word => near(term, word)))) return 32;
    }
    return 0;
  };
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
  const match = url.match(/^[a-z][\w+.-]*:\/\/(?:www\.)?([^/:?#]+)/);
  return match?.[1] ?? "";
}

/** Key used to merge rows that point at the same page. */
const normalized = new Map();
export function normalizeURL(url) {
  if (!url) return null;
  let key = normalized.get(url);
  if (key === undefined) {
    if (normalized.size >= DERIVED_LIMIT) normalized.clear();
    normalized.set(url, key = normalizeOnce(url));
  }
  return key;
}

function normalizeOnce(url) {
  return String(url).trim().toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, "")
    .replace(/#.*$/, "")
    .replace(/\/(index\.html?)?$/, "") || null;
}

// Search order (Lima 6 brief): exact URL or domain (Best Match), open tab,
// frequent site, bookmark, history, note. A site's frecency lifts history
// toward bookmarks; only a very frequent one passes them.
const KIND_BONUS = { tab: 18, workspace: 12, bookmark: 10, command: 7, app: 7, setting: 6, chat: 5, history: 4, note: 3, file: 3, other: 0 };
const KIND_RANK = { tab: 3, note: 2, chat: 2, bookmark: 2, history: 1 };
const KIND_LABEL = { tab: "Open tab", bookmark: "Bookmarked", history: "History" };
const DAY = 86_400_000;

/** One local candidate's score. `item.score` (from the native index) counts
 * as relevance when the text match can't be computed locally. */
export function scoreItem(query, item, now = Date.now()) {
  return scoreWithMatch(prepareMatcher(query)(item.title, item.url), item, now);
}

function scoreWithMatch(relevance, item, now) {
  // A command's own match (its aliases and connection name count too).
  if (Number.isFinite(item.relevance)) relevance = Math.max(relevance, item.relevance);
  if (!relevance && Number.isFinite(item.score)) relevance = Math.min(70, Math.max(20, item.score / 15));
  if (!relevance) return 0;
  let score = relevance + (KIND_BONUS[item.kind] ?? 0);
  score += item.learned ?? 0;
  if (item.inCurrentWorkspace) score += 8;
  // From a container tab, its container's tabs rank first.
  if (item.inCurrentContainer) score += 6;
  if (item.lastUsed) score += Math.max(0, 10 - ((now - item.lastUsed) / DAY) * 2);
  // Places marks a page it's about to recount with a negative frecency
  // (-1 and below); that page still ranks, just without the lift.
  if (item.frecency > 0) score += Math.min(12, Math.log10(item.frecency + 1) * 3);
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
    const [rankNew, rankOld] = [KIND_RANK[item.kind] ?? 0, KIND_RANK[existing.kind] ?? 0];
    // The same page open in two containers: the one in yours is the row.
    const winner = rankNew > rankOld || (rankNew === rankOld && item.inCurrentContainer && !existing.inCurrentContainer) ? item : existing;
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

/** Scores, merges and orders local candidates. Ties keep arrival order.
 * With a `limit`, only the best rows are built: candidates are ordered by
 * score first, and a row's lower-ranked copies still merge into it. */
export function rankLocal(query, items, now = Date.now(), limit = Infinity) {
  const match = prepareMatcher(query);
  if (!Number.isFinite(limit)) {
    // Copy only what matches: most candidates don't.
    const scored = [];
    for (let arrival = 0; arrival < items.length; arrival++) {
      const item = items[arrival];
      const rank = scoreWithMatch(match(item.title, item.url), item, now);
      if (rank > 0) scored.push({ ...item, rank, arrival });
    }
    return dedupe(scored).sort((a, b) => b.rank - a.rank || a.arrival - b.arrival);
  }
  const ranks = [];
  for (let arrival = 0; arrival < items.length; arrival++) {
    const item = items[arrival];
    const rank = scoreWithMatch(match(item.title, item.url), item, now);
    if (rank > 0) ranks.push({ rank, arrival });
  }
  ranks.sort((a, b) => b.rank - a.rank || a.arrival - b.arrival);
  // Rows that will show, plus every lower copy of those rows (their
  // sources and recency merge in), in arrival order as dedupe expects.
  const keep = new Set();
  const kept = [];
  const rows = new Set();
  for (const { arrival } of ranks) {
    const item = items[arrival];
    const key = KIND_RANK[item.kind] ? normalizeURL(item.url) : null;
    if (key && rows.has(key)) { kept.push(arrival); continue; }
    if (keep.size >= limit) continue;
    keep.add(key ?? `#${arrival}`);
    if (key) rows.add(key);
    kept.push(arrival);
  }
  kept.sort((a, b) => a - b);
  const byArrival = new Map(ranks.map(entry => [entry.arrival, entry.rank]));
  return dedupe(kept.map(arrival => ({ ...items[arrival], rank: byArrival.get(arrival), arrival })))
    .sort((a, b) => b.rank - a.rank || a.arrival - b.arrival);
}

// MARK: Website shortcuts and search keywords

const KEYWORD = /^[\p{L}\p{N}@!._-]{1,24}$/u;

/** Your website shortcuts, one per line: "gh github.com" or
 * "w https://en.wikipedia.org/wiki/%s" (%s is what you type after it).
 * Returns [{ keyword, url }] and skips lines that aren't one. */
export function parseShortcuts(text) {
  const seen = new Set();
  const out = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const [keyword, address] = line.trim().split(/\s+/, 2);
    if (!keyword || !address || !KEYWORD.test(keyword) || seen.has(keyword.toLowerCase())) continue;
    const url = /^[a-z][\w+.-]*:/i.test(address) ? address : `https://${address}`;
    try {
      const parsed = new URL(url.replace(/%s/g, "x"));
      if (!/^https?:$/.test(parsed.protocol) || !(parsed.hostname.includes(".") || parsed.hostname === "localhost")) continue;
    } catch { continue; }
    seen.add(keyword.toLowerCase());
    out.push({ keyword: keyword.toLowerCase(), url });
    if (out.length >= 200) break;
  }
  return out;
}

export const formatShortcuts = list => (list ?? []).map(({ keyword, url }) => `${keyword} ${url.replace(/^https:\/\//, "")}`).join("\n");

/** What a typed keyword means. `shortcuts` are yours ({ keyword, url }),
 * then bookmark keywords (same shape, `kind: "bookmark"`), then search
 * engine keywords ({ keyword, engine }). A shortcut alone opens its site; a
 * keyword and words fill %s or search that engine. Returns { kind, keyword,
 * url } or { kind: "engine", keyword, engine, query }, or null. */
export function shortcutMatch(text, { shortcuts = [], bookmarks = [], engines = [] } = {}) {
  const typed = String(text ?? "").trim();
  const match = typed.match(/^(\S+)(?:\s+([\s\S]+))?$/);
  if (!match) return null;
  const keyword = match[1].toLowerCase(), rest = match[2]?.trim() ?? "";
  for (const [list, kind] of [[shortcuts, "site"], [bookmarks, "bookmark"]]) {
    const found = list.find(item => item.keyword === keyword);
    if (!found) continue;
    const filled = found.url.includes("%s");
    if (rest && !filled) continue;
    if (!rest && filled) {
      try { return { kind, keyword, url: new URL(found.url.replace(/%s/g, "")).origin + "/" }; } catch { continue; }
    }
    return { kind, keyword, url: found.url.replace(/%s/g, encodeURIComponent(rest).replace(/%20/g, "+")) };
  }
  if (rest) {
    const engine = engines.find(item => item.keyword.toLowerCase() === keyword);
    if (engine) return { kind: "engine", keyword, engine: engine.engine, query: rest };
  }
  return null;
}

// MARK: Time in a query

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const startOfDay = date => { const out = new Date(date); out.setHours(0, 0, 0, 0); return out; };
const addDays = (date, days) => { const out = new Date(date); out.setDate(out.getDate() + days); return out; };

/** A time phrase at the start or end of a query ("yesterday", "last week",
 * "this morning", "3 days ago", "on monday", "in november"), split off for
 * history and notes: { text, since, until, label } in local time, or null.
 * The rest of Search still sees the whole query. */
export function parseTimeFilter(raw, now = new Date()) {
  const text = String(raw ?? "").trim();
  if (!text || text.length > 200) return null;
  const today = startOfDay(now);
  const day = 86_400_000;
  const phrases = [
    [/today/, () => [today, now, "Today"]],
    [/yesterday/, () => [addDays(today, -1), today, "Yesterday"]],
    [/this morning/, () => [today, new Date(+today + 12 * 3600_000), "This morning"]],
    [/this afternoon/, () => [new Date(+today + 12 * 3600_000), new Date(+today + 18 * 3600_000), "This afternoon"]],
    [/(?:this evening|tonight)/, () => [new Date(+today + 17 * 3600_000), addDays(today, 1), "This evening"]],
    [/last night/, () => [new Date(+addDays(today, -1) + 17 * 3600_000), new Date(+today + 5 * 3600_000), "Last night"]],
    [/this week/, () => [addDays(today, -((today.getDay() + 6) % 7)), now, "This week"]],
    [/last week/, () => { const monday = addDays(today, -((today.getDay() + 6) % 7)); return [addDays(monday, -7), monday, "Last week"]; }],
    [/this month/, () => [new Date(today.getFullYear(), today.getMonth(), 1), now, "This month"]],
    [/last month/, () => [new Date(today.getFullYear(), today.getMonth() - 1, 1), new Date(today.getFullYear(), today.getMonth(), 1), "Last month"]],
    [/(?:past|last) (\d{1,3}) days/, n => [new Date(+now - Number(n) * day), now, `Past ${n} days`]],
    [/(\d{1,3}|a|one|two|three) (day|week)s? ago/, (n, unit) => {
      const count = { a: 1, one: 1, two: 2, three: 3 }[n] ?? Number(n);
      const start = addDays(today, -count * (unit === "week" ? 7 : 1));
      return [start, addDays(start, unit === "week" ? 7 : 1), `${count} ${unit}${count === 1 ? "" : "s"} ago`];
    }],
    [new RegExp(`(?:on |last )?(${WEEKDAYS.join("|")})`), name => {
      const back = (today.getDay() - WEEKDAYS.indexOf(name) + 7) % 7 || 7;
      const start = addDays(today, -back);
      return [start, addDays(start, 1), name[0].toUpperCase() + name.slice(1)];
    }],
  ];
  const lower = text.toLowerCase();
  for (const [pattern, range] of phrases) {
    const at = lower.match(new RegExp(`^(?:from |visited |opened )?${pattern.source}(?:\\s+|$)|\\s+(?:from |on |visited |opened )?${pattern.source}$`));
    if (!at) continue;
    const groups = at.slice(1).filter(group => group !== undefined);
    const [since, until, label] = range(...groups);
    const rest = (text.slice(0, at.index) + " " + text.slice(at.index + at[0].length)).replace(/\s+/g, " ").trim();
    return { text: rest, since: +since, until: +until, label };
  }
  return null;
}

// MARK: Intent

const QUESTION = /^(?:who|what|when|where|why|how|which|is|are|can|could|does|do|did|should|will|would)\b.*\s\S/i;
const COMMAND_VERBS = /^(?:new|open|close|clear|clean|show|hide|turn|toggle|set|use|change|save|copy|paste|format|convert|generate|make|reopen|import|export|mute|play|pause|lock|start|stop|run|add|remove|move|group|bookmark|find|compare|count|hash|encode|decode|sort|test)\b/i;

/** What someone typing `text` most likely wants, without any model:
 * "navigate" (an address), "calculate" (a sum or conversion, `answer`
 * known), "command" (a verb Lima has commands for), "question" (a web
 * question), or "lookup" (a name: tabs, notes, history first). */
export function classifyIntent(text, { answer = false } = {}) {
  const value = String(text ?? "").trim();
  if (!value) return "lookup";
  if (navigationURL(value)) return "navigate";
  if (answer) return "calculate";
  if (/\?$/.test(value) || QUESTION.test(value)) return "question";
  if (COMMAND_VERBS.test(value) && value.split(/\s+/).length <= 5) return "command";
  return "lookup";
}

// MARK: Rank fusion

/** Reciprocal rank fusion: lists ranked by different measures (bm25,
 * trigram, recency) merged by summing 1 / (k + rank). `keyOf` names an
 * item. Returns [{ item, score }], best first; ties keep first-seen order. */
export function fuseRanks(lists, { k = 60, keyOf = item => item.key } = {}) {
  const scores = new Map();
  let order = 0;
  for (const list of lists) {
    list.forEach((item, rank) => {
      const key = keyOf(item);
      const entry = scores.get(key) ?? { item, score: 0, order: order++ };
      entry.score += 1 / (k + rank + 1);
      scores.set(key, entry);
    });
  }
  return [...scores.values()].sort((a, b) => b.score - a.score || a.order - b.order).map(({ item, score }) => ({ item, score }));
}

/** Words for a SQL LIKE search: each word must appear (in the title or
 * the address), at most four, longest first. */
export function likeTerms(text) {
  const terms = [...new Set(String(text ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean))];
  return terms.sort((a, b) => b.length - a.length).slice(0, 4);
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
    this.learning = {};
    // What you taught Search: a function that moves rows you said Not This
    // to below the rest (ui/search-teach.sys.mjs sinkRows), or null.
    this.sink = null;
    this.pool = [];
    this.local = [];
    this.web = [];
    this.webExpected = webExpected && webLimit > 0;
    this.expanded = false;
    this.frozen = null;
  }

  /** Row one and up to two more (four when the empty panel suggests commands for a selection). */
  setBest(items, limit = 3) { this.best = items.slice(0, limit); }

  addLocal(items, now = Date.now()) {
    this.pool.push(...items);
    this.rank(now);
  }

  rank(now = Date.now()) {
    const best = new Set(this.best.map(item => item.key));
    const bestURLs = new Set(this.best.map(item => normalizeURL(item.url)).filter(Boolean));
    const learned = Object.keys(this.learning).length > 0;
    this.local = rankLocal(this.query, !learned ? this.pool : this.pool.map(item => this.learning[item.learningKey] ?
      { ...item, learned: this.learning[item.learningKey] } : item), now,
      // Only rows that can show are built; Best Match may hide a few.
      EXPANDED_LIMIT + 2 * this.best.length + 4)
      // A row Best Match already shows (the open tab for a typed address) isn't repeated.
      .filter(item => !best.has(item.key) && !(item.url && bestURLs.has(normalizeURL(item.url))));
    if (this.sink) this.local = this.sink(this.local);
  }

  setWeb(items) {
    const shown = new Set([...this.best, ...this.local].map(item => item.title?.toLowerCase()));
    this.web = items.filter(item => !shown.has(item.title?.toLowerCase()));
    this.webExpected = false;
  }

  webDone() { this.webExpected = false; }

  /** More rows (scrolling or arrowing past the last one). Rows already
   * shown keep their places; the rest append below them. */
  expand() {
    this.expanded = true;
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
      if (this.expanded) {
        const kept = new Set(local.map(item => item.key));
        const urls = new Set(local.map(item => normalizeURL(item.url)).filter(Boolean));
        local.push(...this.local.filter(item => !kept.has(item.key) && !(item.url && urls.has(normalizeURL(item.url))))
          .slice(0, Math.max(0, room - local.length)));
      }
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
      { ...SECTIONS[2], items: web },
    ].filter(section => section.items.length);
    const shown = sections.reduce((sum, section) => sum + section.items.length, 0);
    // Extra suggestions aren't "more results": @web shows them.
    const total = best.length + this.local.length + web.length;
    // A single section needs no heading.
    const headings = sections.length > 1;
    return { sections, headings, hidden: Math.max(0, total - shown), reserve: Math.max(0, reserve - web.length) };
  }
}
