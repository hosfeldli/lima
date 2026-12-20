/** Which sidebar folder a Notebook folder names, for notes an app files over
 * MCP (LimaNoteRows). Pure, for the tests. */

const name = text => String(text ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

/** The sidebar folder for the Notebook folder `names` (inside Notes, such as
 * ["Work", "Clients"]), or null. A folder matches when its own name and the
 * names of the folders around it, outermost first, end with `names` (case
 * and spacing aside). A match from the top of the sidebar beats one nested
 * deeper, the Space you're in beats another, and two folders that tie match
 * neither, so a note never lands in a folder you didn't mean.
 * `folders` are { id, path: ["Work", "Clients"], active }. */
export function sidebarFolderFor(names, folders) {
  const want = (names ?? []).map(name).filter(Boolean);
  if (!want.length) return null;
  const scored = folders.flatMap(folder => {
    const labels = folder.path.map(name);
    if (labels.length < want.length || labels.slice(-want.length).some((label, i) => label !== want[i])) return [];
    return [{ id: folder.id, score: (labels.length === want.length ? 2 : 0) + (folder.active ? 1 : 0) }];
  }).sort((a, b) => b.score - a.score);
  if (scored.length > 1 && scored[0].score === scored[1].score) return null;
  return scored[0]?.id ?? null;
}
