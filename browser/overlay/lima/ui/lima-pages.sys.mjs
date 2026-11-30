/* Lima's own pages, listed once: the strip above each of them (app.js) and
 * the Companion (assistant.js) both read this. They share one tab
 * (isUtilityURL in LimaTabs.sys.mjs). Pure, so `browser/tests` runs it in Node. */

/** id, label, icon, the view it opens, and other views that belong to it. */
export const LIMA_PAGES = [
  { id: "briefing", label: "Briefing", icon: "calendar", group: "Your day" },
  { id: "activity", label: "Activity", icon: "activity", group: "Your day", also: ["context"] },
  { id: "schedules", label: "Scheduled", icon: "history", group: "Your day" },
  { id: "notes", label: "Notes", icon: "note", group: "Make", also: ["notes-help"] },
  { id: "automations", label: "Automations", icon: "bolt", group: "Make" },
  { id: "tools", label: "All tools", icon: "app", group: "Make", also: ["audio"] },
  { id: "rewind", label: "Closed pages", icon: "redo", group: "Browsing" },
  { id: "cleanup", label: "Review tabs", icon: "broom", group: "Browsing" },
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
