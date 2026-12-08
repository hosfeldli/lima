/* Lima's own pages, listed once: the strip above each of them (app.js) and
 * the Companion (assistant.js) both read this. They share one tab
 * (isUtilityURL in LimaTabs.sys.mjs). Pure, so `browser/tests` runs it in Node. */

/** id, label, icon, the view it opens, and other views that belong to it. */
export const LIMA_PAGES = [
  { id: "notes", label: "Notes", icon: "note", group: "Make", also: ["notes-help"] },
  { id: "tools", label: "All tools", icon: "app", group: "Make", also: ["audio"] },
  { id: "automations", label: "Automations", icon: "bolt", group: "Make", also: ["schedules"] },
  { id: "rewind", label: "Browsing Rewind", icon: "history", group: "Browsing" },
  { id: "cleanup", label: "Cleanup", icon: "broom", group: "Browsing" },
  { id: "whats-new", label: "What’s New", icon: "spark", group: "Lima" },
  { id: "integrations", label: "Settings", icon: "integrations", group: "Lima", also: ["help", "legal", "values"] },
];

export const pageURL = page => `about:lima?view=${page.id}`;

/** The page a view belongs to, or null for notes, chats, captures and other work. */
export function limaPage(view) {
  return LIMA_PAGES.find(page => page.id === view || page.also?.includes(view)) ?? null;
}

/** [[group, pages]] in order. */
export function limaPageGroups() {
  const groups = new Map();
  for (const page of LIMA_PAGES) {
    if (!groups.has(page.group)) groups.set(page.group, []);
    groups.get(page.group).push(page);
  }
  return [...groups];
}
