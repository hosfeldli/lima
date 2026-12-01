/* The file explorer's logic. Pure (no Gecko APIs), so `browser/tests` runs it
 * in Node. Paths are relative to the project folder, which is "". */
export const STATE_LABELS = { modified: "Modified", added: "Added", deleted: "Deleted", renamed: "Renamed", untracked: "New" };

export const parentOf = path => path.split("/").slice(0, -1).join("/");
export const nameOf = path => path.split("/").at(-1);
export const joinPath = (folder, name) => folder ? `${folder}/${name}` : name;

/** [[name, path]] from the project folder down to `path`. */
export function breadcrumbs(path, project) {
  const parts = path ? path.split("/") : [];
  return [[project, ""], ...parts.map((part, index) => [part, parts.slice(0, index + 1).join("/")])];
}

/** Back and forward, like a browser's. Going somewhere new clears forward. */
export function createHistory(start) {
  const places = [start];
  let at = 0;
  return {
    get current() { return places[at]; },
    get canBack() { return at > 0; },
    get canForward() { return at < places.length - 1; },
    go(place) {
      if (JSON.stringify(place) === JSON.stringify(places[at])) return;
      places.splice(++at, Infinity, place);
      if (places.length > 100) { places.shift(); at--; }
    },
    back() { if (at > 0) at--; return places[at]; },
    forward() { if (at < places.length - 1) at++; return places[at]; },
  };
}

/** A row's change: its own, or for a folder, how many changes are inside. */
export function changeFor(entry, changes) {
  const own = changes.find(change => change.path === entry.path);
  if (own) return { state: own.state, label: STATE_LABELS[own.state] ?? own.state };
  if (entry.kind !== "folder") return null;
  const inside = changes.filter(change => change.path.startsWith(`${entry.path}/`)).length;
  return inside ? { state: "inside", label: `${inside} changed` } : null;
}

/** Deleted files have no row on disk, so their folder lists them here. */
export function deletedIn(folder, changes) {
  return changes.filter(change => change.state === "deleted" && parentOf(change.path) === folder)
    .map(change => ({ name: nameOf(change.path), path: change.path, kind: "deleted", size: 0, modified: 0 }));
}

export function fileSize(bytes) {
  if (bytes < 1000) return `${bytes} B`;
  for (const [unit, size] of [["GB", 1e9], ["MB", 1e6], ["KB", 1e3]]) {
    if (bytes >= size) return `${(bytes / size).toFixed(bytes / size < 10 ? 1 : 0)} ${unit}`;
  }
}

/** A unified diff's lines: [{ kind, text }]. Headers count only before the
 * first hunk, so a changed line that starts with "--" is still a change. */
export function diffLines(text) {
  let inHunk = false;
  return String(text).split("\n").map(line => {
    if (line.startsWith("diff --git ")) inHunk = false;
    if (line.startsWith("@@")) { inHunk = true; return { kind: "hunk", text: line }; }
    if (!inHunk) return { kind: "meta", text: line };
    return { kind: line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : line.startsWith("\\") ? "meta" : "same", text: line };
  });
}

/** What Ask in Chat adds after whatever you'd already written. */
export function withMention(draft, path) {
  const mention = `\`${path.replaceAll("`", "'")}\``;
  return draft.trim() ? `${draft.replace(/\s+$/, "")}\n\n${mention} ` : `${mention} `;
}
