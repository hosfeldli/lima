/* Browsing Rewind's timeline, as data: entries grouped into sessions, the
 * filters and search, and the virtual layout the page draws from. Pure, so
 * it's tested with node and stays fast at 10,000 entries.
 *
 * An entry: { k, kind: history|closed|cleared|archived|saved, url, title, at,
 *   id?, group?, folder?, folderId?, space?, restored?, text?, name? }
 * Saved sessions (kind "saved") show only under their own filter, one
 * session per name, and never expire. */

/** A pause this long starts a new session. */
export const SESSION_GAP = 30 * 60_000;
export const FILTERS = [["all", "All"], ["closed", "Closed"], ["cleared", "Cleared"], ["archived", "Archived"], ["saved", "Saved"]];

const HOST = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?(?:www\.)?(\[[^\]]*\]|[^/?#:]+)/i;
export function hostOf(url) {
  return HOST.exec(String(url ?? ""))?.[1]?.toLowerCase() ?? String(url ?? "");
}

const dayKey = at => { const date = new Date(at); return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`; };

export function dayLabel(at, now = Date.now()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  const days = Math.round((start - day) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return new Date(at).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric",
    ...new Date(at).getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" } });
}

export const timeOf = at => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** Lower-case words of a search, each of which must match. */
export const searchTerms = query => String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const named = (list, word) => word.length >= 3 ? list.findIndex(name => name.startsWith(word)) : -1;

/** A search's words, each with the dates it can also mean: "today",
 * "yesterday", a weekday (the last 7 days), a month, a day of the month
 * after or before a month ("dec 2", "2 december") and 2026-12-02. A word
 * that names a date matches either the date or the text, so "may" still
 * finds pages about May. Returns [{ term, date?(at) }]. */
export function searchQuery(query, now = Date.now()) {
  const terms = searchTerms(query);
  const midnight = at => { const day = new Date(at); day.setHours(0, 0, 0, 0); return day.getTime(); };
  const today = midnight(now);
  const daysAgo = at => Math.round((today - midnight(at)) / 86_400_000);
  const month = terms.findIndex(term => !/^\d+$/.test(term) && named(MONTHS, term) >= 0);
  return terms.map((term, index) => {
    if (term === "today") return { term, date: at => daysAgo(at) === 0 };
    if (term === "yesterday") return { term, date: at => daysAgo(at) === 1 };
    const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(term);
    if (iso) return { term, date: at => { const day = new Date(at); return day.getFullYear() === +iso[1] && day.getMonth() + 1 === +iso[2] && day.getDate() === +iso[3]; } };
    const weekday = /^\d/.test(term) ? -1 : named(WEEKDAYS, term);
    if (weekday >= 0) return { term, date: at => new Date(at).getDay() === weekday && daysAgo(at) < 7 };
    if (index === month) { const which = named(MONTHS, term); return { term, date: at => new Date(at).getMonth() === which }; }
    if (month >= 0 && Math.abs(index - month) === 1 && /^\d{1,2}$/.test(term) && +term >= 1 && +term <= 31) return { term, date: at => new Date(at).getDate() === +term };
    return { term };
  });
}
/** What a search looks through: title, address, site, folder, space and
 * the page's description where History has one. Built once per entry. */
function haystack(entry) {
  return entry.hay ??= [entry.title, entry.url, entry.folder, entry.space, entry.text].filter(Boolean).join("\n").toLowerCase();
}

export function matches(entry, filter, terms) {
  // Saved sessions have their own shelf.
  if (filter === "all" ? entry.kind === "saved" : entry.kind !== filter) return false;
  if (!terms.length) return true;
  const hay = haystack(entry);
  return terms.every(item => typeof item === "string" ? hay.includes(item) : hay.includes(item.term) || !!item.date?.(entry.at));
}

/** Newest first, into sessions: a new one after a 30-minute pause or at
 * midnight. Within a session each page shows once, a closed, cleared or
 * archived copy ahead of its History visit, since it can come back as it was. */
export function buildSessions(entries, { filter = "all", query = "", now = Date.now() } = {}) {
  const terms = searchQuery(query, now);
  const sorted = entries.filter(entry => matches(entry, filter, terms)).sort((a, b) => b.at - a.at);
  const sessions = [];
  let current = null;
  const saved = new Map();
  for (const entry of sorted) {
    // A saved session is one session, whenever its pages were from.
    if (entry.kind === "saved") {
      let session = saved.get(entry.group);
      if (!session) {
        session = { key: `g${entry.group}`, day: dayKey(entry.at), start: entry.at, end: entry.at, items: [], byUrl: new Map(), name: entry.name || "Saved session", group: entry.group };
        saved.set(entry.group, session);
        sessions.push(session);
      }
      session.start = entry.at;
      if (!session.byUrl.has(entry.url)) { session.byUrl.set(entry.url, entry); session.items.push(entry); }
      continue;
    }
    if (!current || current.start - entry.at > SESSION_GAP || dayKey(entry.at) !== current.day) {
      current = { key: `s${entry.at}:${entry.k}`, day: dayKey(entry.at), start: entry.at, end: entry.at, items: [], byUrl: new Map() };
      sessions.push(current);
    }
    current.start = entry.at;
    const seen = current.byUrl.get(entry.url);
    if (seen) {
      // A closed copy replaces the History visit to the same page.
      if (seen.kind === "history" && entry.kind !== "history") {
        current.items[current.items.indexOf(seen)] = entry;
        current.byUrl.set(entry.url, entry);
      }
      continue;
    }
    current.byUrl.set(entry.url, entry);
    current.items.push(entry);
  }
  for (const session of sessions) {
    delete session.byUrl;
    const counts = { history: 0, closed: 0, cleared: 0, archived: 0, saved: 0 };
    for (const item of session.items) counts[item.kind]++;
    session.counts = counts;
    session.hosts = [...new Set(session.items.map(item => hostOf(item.url)))];
  }
  return sessions;
}

/** "github.com, swift.org and 6 more" */
export function summary(session) {
  if (session.name) return session.name;
  const hosts = session.hosts;
  if (hosts.length <= 2) return hosts.join(" and ");
  return `${hosts.slice(0, 2).join(", ")} and ${hosts.length - 2} more`;
}

/** "24 pages · 3 cleared · 1 archived" */
export function countsLabel(session) {
  const { closed, cleared, archived } = session.counts;
  const total = session.items.length;
  return [`${total} ${total === 1 ? "page" : "pages"}`, closed ? `${closed} closed` : null, cleared ? `${cleared} cleared` : null,
    archived ? `${archived} archived` : null].filter(Boolean).join(" · ");
}

export function rangeLabel(session) {
  const start = timeOf(session.start), end = timeOf(session.end);
  return start === end ? start : `${start} – ${end}`;
}

/** What restoring an entry or a session asks the browser for. Cleared
 * batches come back whole (groups, order, containers); closed and
 * archived pages by ID, into their folders; History pages by address. */
export function restorePlan(items) {
  const batches = new Set(), ids = [], urls = [];
  // Some pages of a cleared batch come back by themselves, not the whole batch.
  const covered = new Set();
  for (const item of items) {
    if (item.kind === "cleared" && item.group && !item.restored) { batches.add(item.group); covered.add(item.url); }
  }
  for (const item of items) {
    if (item.kind === "history" || covered.has(item.url)) continue;
    if (item.kind === "cleared" && item.group && !item.restored) continue;
    if (item.id) { ids.push(item.id); covered.add(item.url); }
  }
  for (const item of items) if (item.kind === "history" && !covered.has(item.url)) { urls.push(item.url); covered.add(item.url); }
  return { batches: [...batches], ids, urls };
}

export const planSize = plan => plan.ids.length + plan.urls.length + plan.batches.length;

/* Virtual layout. Rows have fixed heights so the page can find the rows on
 * screen by binary search, whatever the length. */
export const SIZES = Object.freeze({ day: 52, session: 140, open: 64, cardGap: 12, cardMin: 188, cardText: 50, end: 32 });

export function columnsFor(width) {
  return Math.max(1, Math.floor((width + SIZES.cardGap) / (SIZES.cardMin + SIZES.cardGap)));
}

export function cardHeight(width, columns) {
  const card = (width - SIZES.cardGap * (columns - 1)) / columns;
  return Math.round(card * 0.625 + SIZES.cardText);
}

/** [{ type: day|session|cards, top, height, ... }] for the sessions, with
 * `expanded` (session keys) opened into card rows `columns` wide. */
export function layout(sessions, { expanded = new Set(), width = 720 } = {}) {
  const columns = columnsFor(width);
  const card = cardHeight(width, columns);
  const rows = [];
  let top = 0, day = null;
  const push = row => { rows.push({ ...row, top }); top += row.height; };
  for (const session of sessions) {
    if (session.day !== day) {
      day = session.day;
      push({ type: "day", key: `d${session.day}`, height: SIZES.day, at: session.end });
    }
    const open = expanded.has(session.key);
    push({ type: "session", key: session.key, session, open, height: open ? SIZES.open : SIZES.session });
    if (open) {
      for (let start = 0; start < session.items.length; start += columns) {
        const last = start + columns >= session.items.length;
        push({ type: "cards", key: `${session.key}:${start}`, session, start, end: Math.min(start + columns, session.items.length),
          height: card + (last ? SIZES.cardGap * 2 : SIZES.cardGap) });
      }
    }
  }
  return { rows, height: top + (rows.length ? SIZES.end : 0), columns, card };
}

/** The rows that overlap [top, top + height], with `overscan` pixels either side. */
export function visibleRows(rows, top, height, overscan = 600) {
  const from = top - overscan, to = top + height + overscan;
  let low = 0, high = rows.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (rows[mid].top + rows[mid].height <= from) low = mid + 1; else high = mid;
  }
  const shown = [];
  for (let index = low; index < rows.length && rows[index].top < to; index++) shown.push(rows[index]);
  return shown;
}

/** Every place keyboard focus can go, in reading order: each session's
 * header, then its cards when open. */
export function focusOrder(sessions, expanded) {
  const order = [];
  for (const session of sessions) {
    order.push({ key: session.key, session });
    if (expanded.has(session.key)) session.items.forEach((item, index) => order.push({ key: `${session.key}#${item.k}`, session, item, index }));
  }
  return order;
}

/** Where an arrow key goes from `at` in the focus order. */
export function moveFocus(order, at, key, columns) {
  const here = order[at];
  if (!here) return 0;
  const step = here.item ? { ArrowLeft: -1, ArrowRight: 1 }[key] : undefined;
  if (step !== undefined) {
    const next = order[at + step];
    return next?.item && next.session === here.session ? at + step : at;
  }
  if (key === "Home") return 0;
  if (key === "End") return order.length - 1;
  if (key === "ArrowDown" || key === "ArrowUp") {
    const down = key === "ArrowDown";
    if (here.item) {
      // Up and down move a row of cards, then off the grid.
      const target = here.index + (down ? columns : -columns);
      if (target >= 0 && target < here.session.items.length) return at + (target - here.index);
      if (!down) return order.findIndex(item => item.key === here.session.key);
      const last = order.findIndex(item => item.key === here.session.key) + here.session.items.length;
      return Math.min(order.length - 1, last + 1);
    }
    return Math.max(0, Math.min(order.length - 1, at + (down ? 1 : -1)));
  }
  return at;
}

/** A session as a research note: "## site" then its pages as links, each
 * page once, sites in the order you first visited them. */
export function sessionMarkdown(session, when = "") {
  const bySite = new Map();
  const seen = new Set();
  for (const item of [...(session?.items ?? [])].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))) {
    if (!/^https?:/.test(item.url ?? "") || seen.has(item.url)) continue;
    seen.add(item.url);
    const site = hostOf(item.url);
    if (!bySite.has(site)) bySite.set(site, []);
    const label = String(item.title || item.url).replace(/[\r\n]+/g, " ").replace(/([\[\]\\])/g, "\\$1");
    bySite.get(site).push(`- [${label}](${item.url.replace(/[()\s]/g, char => ({ "(": "%28", ")": "%29" })[char] ?? encodeURIComponent(char))})`);
  }
  const parts = when ? [`Pages from ${when}.`] : [];
  for (const [site, links] of bySite) parts.push(`## ${site}`, links.join("\n"));
  parts.push("## Notes", "");
  return parts.join("\n\n");
}

/** Rewind's "Coming back" shelf: snoozed tabs in the order they wake (each
 * with when, as `label` from the browser, and `soon` within the hour), and
 * saved sessions, newest first, with their page counts. Saved sessions stay
 * until you forget them. */
export function comingBack({ snoozed = [], entries = [], now = Date.now() } = {}) {
  const tabs = [...snoozed].filter(item => Number.isFinite(item?.until)).sort((a, b) => a.until - b.until)
    .map(item => ({ id: item.id, title: item.title || hostOf(item.url) || "Untitled", host: hostOf(item.url), url: item.url,
      until: item.until, label: item.label ?? "", soon: item.until - now <= 60 * 60_000 }));
  const groups = new Map();
  for (const entry of entries) {
    if (entry.kind !== "saved" || !entry.group) continue;
    const group = groups.get(entry.group) ?? { group: entry.group, key: `g${entry.group}`, name: entry.name || "Saved session", urls: new Set(), at: 0 };
    group.urls.add(entry.url);
    group.at = Math.max(group.at, entry.at ?? 0);
    groups.set(entry.group, group);
  }
  const saved = [...groups.values()].sort((a, b) => b.at - a.at).map(({ urls, ...group }) => ({ ...group, count: urls.size }));
  return { snoozed: tabs, saved };
}

/** Rewind's "From other apps" shelf: pages you opened from another app in
 * Mini Lima and dismissed (Esc, or clicking away), for 7 days, newest first,
 * one per address, with the app they came from (the record's `name`, which
 * only pages from another app have). Nothing is recorded for this beyond
 * the dismissed page. */
export const FROM_APPS_DAYS = 7;
export function fromOtherApps(entries = [], now = Date.now()) {
  const since = now - FROM_APPS_DAYS * 86_400_000;
  const seen = new Set();
  return [...entries].filter(entry => entry?.reason === "dismissed" && entry.name && entry.at >= since && !entry.restored && /^https?:/i.test(entry.url ?? ""))
    .sort((a, b) => b.at - a.at)
    .filter(entry => !seen.has(entry.url) && seen.add(entry.url))
    .map(entry => ({ id: entry.id, k: entry.k, url: entry.url, title: entry.title || hostOf(entry.url), host: hostOf(entry.url), app: String(entry.name ?? ""), at: entry.at }));
}
