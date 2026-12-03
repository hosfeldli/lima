/* What each Notebook view shows. Pure (no Gecko APIs), so `browser/tests`
 * runs it in Node. `summary` is a row of notes.list. */
export const COLLECTIONS = [
  ["all", "All Notes"], ["favorites", "Favorites"], ["recent", "Recent"], ["folders", "Folders"], ["trash", "Trash"],
];
const RECENT_MS = 14 * 86_400_000;

export function showsNote({ collection = "all", summary, folder, now = Date.now() }) {
  if (!summary || summary.trashed || collection === "trash") return false;
  // Archived notes show only in Archive.
  const archived = !!folder?.archived || !!summary.archived;
  if (collection === "archive") return archived;
  if (archived) return false;
  switch (collection) {
    case "recent": return now - (summary.modifiedAt || 0) <= RECENT_MS;
    case "favorites": return !!summary.favorite;
    case "folders": return !folder?.isDefault;
    default: return true;
  }
}

/** Pinned notes first, followed by the most recent edits in Recent. */
export function sortNotes(rows, { collection = "all" } = {}) {
  return [...rows].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) ||
    (collection === "recent" ? (b.modifiedAt || 0) - (a.modifiedAt || 0) : 0));
}

/** Today's note. The template fills in {date}, {weekday} and {time}; the
 * title is the date written out ("Wednesday, December 2, 2026"). */
export const DAILY_TEMPLATE = "## Plan\n\n- [ ] \n\n## Notes\n";
export function dailyNote(template, now = new Date(), locale = undefined) {
  const title = now.toLocaleDateString(locale, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const fill = {
    date: now.toLocaleDateString(locale, { month: "long", day: "numeric", year: "numeric" }),
    weekday: now.toLocaleDateString(locale, { weekday: "long" }),
    time: now.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" }),
  };
  const text = typeof template === "string" && template.trim() ? template : DAILY_TEMPLATE;
  return { title, markdown: text.replace(/\{(date|weekday|time)\}/g, (_, key) => fill[key]) };
}
