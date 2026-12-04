/* Live Lima data in a note: a block that shows read-only data from Lima's
 * capability registry (open tabs, tabs in a folder, notes matching a search,
 * recent history for a site, bookmarks, tabs you closed). It never updates on
 * its own: the data you see is the last time you pressed Refresh, kept on
 * this Mac only (not in the note's text). Pure functions, so
 * `browser/tests/live-data.test.mjs` runs them in Node.
 *
 * A block is a fenced `lima` code block holding JSON:
 *   {"source": "history", "query": "github.com", "days": 7, "title": "GitHub this week"} */

/** Each source: the read capability it runs (a name from the typed
 * registry, `capabilities.typed`), its arguments, and how to show a row. */
export const LIVE_SOURCES = {
  tabs: { label: "Open tabs", capability: "tabs_list", list: "tabs" },
  notes: { label: "Notes matching", capability: "notes_search", list: "notes", needs: "query" },
  history: { label: "History", capability: "history_search", list: "visits" },
  bookmarks: { label: "Bookmarks matching", capability: "bookmarks_search", list: "bookmarks", needs: "query" },
  rewind: { label: "Tabs you closed", capability: "timeline_search", list: "pages" },
};

const DAY = 86_400_000;
const clean = (value, limit) => typeof value === "string" ? value.trim().slice(0, limit) : "";

/** A block's spec, checked: null when it can't be shown. */
export function liveSpec(spec) {
  if (!spec || typeof spec !== "object") return null;
  const source = LIVE_SOURCES[spec.source] ? spec.source : null;
  if (!source) return null;
  const out = { source, title: clean(spec.title, 120), query: clean(spec.query, 200), folder: clean(spec.folder, 80) };
  if (LIVE_SOURCES[source].needs === "query" && !out.query) return null;
  const days = Number(spec.days);
  if (Number.isFinite(days) && days > 0) out.days = Math.min(365, Math.round(days));
  const limit = Number(spec.limit);
  out.limit = Number.isFinite(limit) && limit > 0 ? Math.min(100, Math.round(limit)) : 20;
  return out;
}

/** The read capability and arguments for a spec, or null. Only names the
 * registry lists as `read` are used, so a block can never change anything. */
export function liveRequest(spec, registry = null, now = Date.now()) {
  const checked = liveSpec(spec);
  if (!checked) return null;
  const source = LIVE_SOURCES[checked.source];
  if (registry && !registry.some(entry => entry.name === source.capability && entry.kind === "read")) return null;
  const args = {};
  if (checked.source === "tabs") args.limit = 100;
  else args.limit = Math.max(checked.limit, 20);
  if (checked.query && checked.source !== "tabs") args.query = checked.query;
  if (checked.days && (checked.source === "history" || checked.source === "rewind")) args.since = new Date(now - checked.days * DAY).toISOString();
  return { name: source.capability, arguments: args };
}

/** Rows to show from a capability's structured result: { title, url, detail, at }. */
export function liveRows(spec, data) {
  const checked = liveSpec(spec);
  if (!checked || !data || typeof data !== "object") return [];
  let items = Array.isArray(data[LIVE_SOURCES[checked.source].list]) ? data[LIVE_SOURCES[checked.source].list] : [];
  if (checked.source === "tabs" && checked.folder) {
    const folder = checked.folder.toLowerCase();
    items = items.filter(tab => String(tab.folder ?? "").toLowerCase() === folder);
  }
  return items.slice(0, checked.limit).map(item => {
    if (checked.source === "notes") {
      return { title: String(item.title || "Untitled"), url: `about:lima?note=${encodeURIComponent(item.id ?? "")}`, detail: String(item.folder ?? "") };
    }
    const when = item.visitedAt ?? item.closedAt ?? null;
    let host = "";
    try { host = new URL(item.url).host.replace(/^www\./, ""); } catch {}
    return { title: String(item.title || item.url || ""), url: /^https?:\/\//i.test(item.url ?? "") ? item.url : null,
      detail: checked.source === "tabs" && item.folder ? String(item.folder) : host, at: when ? String(when) : null };
  });
}

/** The title a block shows when you didn't give it one. */
export function liveTitle(spec) {
  const checked = liveSpec(spec);
  if (!checked) return "Lima data";
  if (checked.title) return checked.title;
  const source = LIVE_SOURCES[checked.source];
  if (checked.source === "tabs") return checked.folder ? `Open tabs in ${checked.folder}` : "Open tabs";
  if (checked.source === "history") return checked.query ? `History for ${checked.query}` : "Recent history";
  if (checked.source === "rewind") return "Tabs you closed";
  return `${source.label} “${checked.query}”`;
}

/** Where the last refresh is kept on this Mac: one key per block spec. */
export function liveKey(spec) {
  const checked = liveSpec(spec) ?? {};
  const text = JSON.stringify([checked.source, checked.query, checked.folder, checked.days, checked.limit]);
  let hash = 5381;
  for (let index = 0; index < text.length; index++) hash = ((hash << 5) + hash + text.charCodeAt(index)) >>> 0;
  return `lima.liveData.${hash.toString(36)}`;
}
