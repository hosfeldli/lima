import { CLOSE_BUTTONS } from "resource://lima-ui/sidebar-appearance.sys.mjs";

/* Shared plumbing for the sidebar features (layouts, focus, organize,
 * appearance, spaces), so each lives in its own module:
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
  // Layouts
  // Focus
  workspaceFocus: ["lima.sidebar.workspaceFocus", "bool", true],
  workspaceSummaries: ["lima.sidebar.workspaceSummaries", "bool", true],
  // Organize
  // Appearance
  shadeWorkspaces: ["lima.sidebar.shadeWorkspaces", "bool", true],
  density: ["lima.tabs.height", "int", 28, 22, 40],
  showDomains: ["lima.sidebar.showDomains", "bool", false],
  showGuides: ["lima.sidebar.showGuides", "bool", true],
  closeButtons: ["lima.sidebar.closeButtons", "choice", "hover", CLOSE_BUTTONS],
  lazyRows: ["lima.sidebar.lazyRows", "bool", true],
  // Spaces
  spaces: ["lima.sidebar.spaces", "bool", false],
};

/** Watch a boolean setting for the lifetime of a browser window. */
export function watchSidebarToggle(win, key, update) {
  const [pref, , fallback] = SIDEBAR_PREFS[key];
  const refresh = () => update(Services.prefs.getBoolPref(pref, fallback));
  Services.prefs.addObserver(pref, refresh);
  win.addEventListener("unload", () => Services.prefs.removeObserver(pref, refresh), { once: true });
  refresh();
}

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
