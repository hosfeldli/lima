/* Pure helpers for Sidebar appearance (LimaSidebarAppearance.sys.mjs).
 * No Gecko globals, so browser/tests/sidebar-appearance.test.mjs can run them. */

export const CLOSE_BUTTONS = ["hover", "always", "never"];

/** Below this tab height the second line doesn't fit, so it stays hidden. */
export const DOMAIN_MIN_TAB_HEIGHT = 24;

/** Sidebars with at least this many tabs skip rendering rows off screen. */
export const LAZY_ROW_THRESHOLD = 80;

/** The site a tab shows under its title: web pages only, without "www.". */
export function tabDomain(spec) {
  if (typeof spec !== "string" || !/^https?:\/\//i.test(spec)) return "";
  let host = "";
  try { host = new URL(spec).hostname; } catch { return ""; }
  return host.replace(/^www\./i, "").replace(/\.$/, "");
}

/** Extra row height a domain line needs at a tab height: a default 26 px
 * row grows 6 px, and rows 32 px or taller already have room. */
export function domainExtraHeight(tabHeight) {
  const height = Number.isFinite(tabHeight) ? tabHeight : 26;
  return Math.max(0, Math.min(6, 32 - height));
}

/** Whether the domain line shows at all at this tab height. */
export function domainsFit(tabHeight) {
  return Number.isFinite(tabHeight) && tabHeight >= DOMAIN_MIN_TAB_HEIGHT;
}

export function shouldLazyRender(tabCount, enabled = true) {
  return enabled === true && Number.isInteger(tabCount) && tabCount >= LAZY_ROW_THRESHOLD;
}

export function closeButtonMode(value) {
  return CLOSE_BUTTONS.includes(value) ? value : "hover";
}

export const UTILITY_SHORTCUTS = {
  notes: "Notes", downloads: "Downloads", history: "History", more: "More",
  integrations: "Integrations", bookmarks: "Bookmarks", image: "Image Studio",
  screenshot: "Screenshot", clipboard: "Clipboard", settings: "Settings",
  tools: "All Tools", inbox: "Gmail", calendar: "Calendar", spotify: "Audio Controls",
  schedules: "Scheduled Tasks", mic: "Dictation", grammar: "Grammar Settings",
};

const DEFAULT_UTILITIES = new Set(["notes", "downloads", "history", "more"]);

export function utilityLayout(saved) {
  const ids = Object.keys(UTILITY_SHORTCUTS);
  const customized = Array.isArray(saved?.order);
  const known = new Set(customized ? saved.order.filter(id => ids.includes(id)) : []);
  const hidden = new Set(Array.isArray(saved?.hidden) ? saved.hidden : []);
  // Old saved layouts still mean the same thing. New utility shortcuts
  // appear only if they are among the defaults or the user enables them.
  for (const id of ids) if (!known.has(id) && !DEFAULT_UTILITIES.has(id)) hidden.add(id);
  return { order: [...known, ...ids.filter(id => !known.has(id))], hidden };
}
