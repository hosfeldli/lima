/* What each Notebook view shows. Pure (no Gecko APIs), so `browser/tests`
 * runs it in Node. `summary` is a row of notes.list. */
export const COLLECTIONS = [
  ["all", "All Notes"], ["recent", "Recent"], ["favorites", "Favorites"], ["unfiled", "Unfiled"], ["archive", "Archive"],
];
const RECENT_MS = 14 * 86_400_000;

/** `folder` is the note's folder ({ archived, isDefault }), `workspaces` the
 * ids it's linked to, and `project` the workspace being shown, or null.
 * Unfiled notes are in no folder of yours and no workspace. */
export function showsNote({ collection = "all", project = null, summary, folder, workspaces = [], now = Date.now() }) {
  if (!summary || summary.trashed) return false;
  if (project && !workspaces.includes(project)) return false;
  // Archived notes show only in Archive.
  const archived = !!folder?.archived || !!summary.archived;
  if (collection === "archive") return archived;
  if (archived) return false;
  switch (collection) {
    case "recent": return now - (summary.modifiedAt || 0) <= RECENT_MS;
    case "favorites": return !!summary.favorite;
    case "unfiled": return !!folder?.isDefault && !workspaces.length;
    default: return true;
  }
}

/** Pinned in this workspace first, then (in Recent) the latest change. */
export function sortNotes(rows, { collection = "all", pinned = new Set() } = {}) {
  return [...rows].sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)) ||
    (collection === "recent" ? (b.modifiedAt || 0) - (a.modifiedAt || 0) : 0));
}
