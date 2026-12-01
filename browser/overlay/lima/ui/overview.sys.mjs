/* A project overview's recent activity. Pure (no Gecko APIs), so
 * `browser/tests` runs it in Node. Every row is a time Lima saved; nothing
 * here guesses what happened. */
const ms = value => (value && value < 1e12 ? value * 1000 : value) || 0;

const RAN = run => run.error ? "Didn't start" : run.manual ? "Started by you" : "Started on schedule";

/** Newest first: [{ kind, id, title, detail, at }]. `chats` are chat.list
 * rows, `notes` notes.list rows, and `tasks` schedule.list rows, all already
 * narrowed to this workspace. */
export function recentActivity({ chats = [], notes = [], tasks = [], limit = 8 } = {}) {
  const rows = [
    // A chat nobody has written in has nothing to show.
    ...chats.filter(chat => chat.lastStatus || chat.running).map(chat => ({ kind: "chat", id: chat.id, title: chat.title, at: ms(chat.updatedAt),
      detail: chat.running ? "Working now" : chat.lastStatus === "failed" ? (chat.lastErrorKind === "cancelled" ? "Stopped" : "Couldn't finish") : "Last message" })),
    ...notes.filter(note => !note.trashed && !note.archived).map(note => ({ kind: "note", id: note.id, title: note.title || "Untitled",
      at: ms(note.modifiedAt), detail: "Edited" })),
    ...tasks.flatMap(task => (task.runs ?? []).slice(-1).map(run => ({ kind: "task", id: task.id, title: task.title, at: ms(run.at), detail: RAN(run) }))),
  ];
  return rows.filter(row => row.at > 0).sort((a, b) => b.at - a.at).slice(0, limit);
}

/** The workspace's web pages, then pages only linked to it, one row each. */
export function overviewPages(tabs = [], links = []) {
  const pages = new Map();
  for (const tab of tabs) if (/^https?:/.test(tab.url)) pages.set(tab.url, { url: tab.url, title: tab.label ?? tab.title ?? tab.url, open: true, linked: false });
  for (const link of links) {
    if (link.kind !== "page" || !/^https?:/.test(link.reference)) continue;
    const page = pages.get(link.reference);
    if (page) page.linked = true;
    else pages.set(link.reference, { url: link.reference, title: link.title ?? link.reference, open: false, linked: true });
  }
  return [...pages.values()];
}
