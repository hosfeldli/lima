import { CLOSE_BUTTONS } from "resource://lima-ui/sidebar-appearance.sys.mjs";

/* Shared plumbing for sidebar actions and appearance:
 *  - an action registry the per-type context menus are built from, and
 *  - the `lima.sidebar.*` preferences Settings may read and change. */

const actions = [];

/** Adds an item to the context menu of a row kind ("tab", "folder",
 * "workspace", "note"). `when(win, target)` hides it; `run(win, target)`
 * acts. Lower `order` comes first; `section` groups items between separators. */
export function registerSidebarAction(action) {
  const index = actions.findIndex(item => item.id === action.id);
  if (index >= 0) actions.splice(index, 1, action);
  else actions.push(action);
}

export function sidebarActions(...kinds) {
  return actions.filter(action => action.kinds.some(kind => kinds.includes(kind)))
    .sort((a, b) => (a.section ?? 50) - (b.section ?? 50) || (a.order ?? 50) - (b.order ?? 50));
}

/** Preferences Settings → Sidebar may read and write: name → [pref, type, default, (min, max | choices)]. */
export const SIDEBAR_PREFS = {
  density: ["lima.tabs.height", "int", 28, 22, 40],
  tabPreviews: ["browser.tabs.hoverPreview.enabled", "bool", false],
  showDomains: ["lima.sidebar.showDomains", "bool", false],
  showGuides: ["lima.sidebar.showGuides", "bool", true],
  closeButtons: ["lima.sidebar.closeButtons", "choice", "hover", CLOSE_BUTTONS],
  lazyRows: ["lima.sidebar.lazyRows", "bool", true],
};

export function readSidebarPrefs() {
  const out = {};
  for (const [name, [pref, type, fallback]] of Object.entries(SIDEBAR_PREFS)) {
    if (type === "bool") out[name] = Services.prefs.getBoolPref(pref, fallback);
    else if (type === "int") out[name] = Services.prefs.getIntPref(pref, fallback);
    else out[name] = Services.prefs.getStringPref(pref, fallback);
  }
  return out;
}

export function writeSidebarPref(name, value) {
  const entry = SIDEBAR_PREFS[name];
  if (!entry) throw new Error(`Unknown sidebar setting ${name}`);
  const [pref, type, , a, b] = entry;
  if (type === "bool") Services.prefs.setBoolPref(pref, value === true);
  else if (type === "int" && Number.isInteger(value)) Services.prefs.setIntPref(pref, Math.max(a ?? value, Math.min(b ?? value, value)));
  else if (type === "choice" && Array.isArray(a) && a.includes(value)) Services.prefs.setStringPref(pref, value);
  else if (type === "string" && typeof value === "string") Services.prefs.setStringPref(pref, value.slice(0, 4000));
  else throw new Error(`Invalid value for ${name}`);
  return readSidebarPrefs();
}

/** Use the same width property and persisted XUL attribute as Zen's splitter. */
export function sidebarWidth(win, requested) {
  const toolbox = win.gNavToolbox;
  if (Number.isInteger(requested)) {
    const width = `${Math.max(200, Math.min(360, requested))}px`;
    toolbox.style.width = width;
    toolbox.style.setProperty("--zen-sidebar-width", width);
    toolbox.setAttribute("width", width);
    win.dispatchEvent(new win.Event("resize"));
  }
  return Math.max(200, Math.min(360, parseInt(toolbox.getAttribute("width"), 10) || 260));
}
