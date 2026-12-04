/* Find in the sidebar: with the sidebar focused (a tab or folder row, or
 * the sidebar itself, not a text field), start typing to filter tabs and
 * folders in place. A small field at the top of the tabs shows what you
 * typed and how many match; rows that don't match fade back, and nothing
 * moves, opens or closes.
 *
 *   ↑ ↓        move between matches
 *   Return     switch to the match
 *   ⌘A         select every match (then Group Tabs, Move to Folder or ⌘W)
 *   Esc        stop (the rows come back)
 *
 * Matches by title, address and folder name. Nothing is kept. */
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";

/** Whether a row matches `query` (every word appears in its title, address or folder). */
export function rowMatches({ title = "", url = "", folder = "" }, query) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const haystack = `${title} ${url.replace(/^https?:\/\/(www\.)?/, "")} ${folder}`.toLowerCase();
  return words.every(word => haystack.includes(word));
}

/** A key that starts a find: one printable character, no ⌘, ⌃ or ⌥. */
export function startsFind(event) {
  return event.key?.length === 1 && event.key.trim() !== "" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing;
}

export const LimaSidebarFind = {
  install(win) {
    const doc = win.document;
    const toolbox = win.gNavToolbox ?? doc.getElementById("navigator-toolbox");
    if (!toolbox || win.limaSidebarFind) return;
    win.limaSidebarFind = true;
    let field = null;
    let matches = [];
    let current = -1;

    const rows = () => [...LimaZen.allTabs(win)].filter(tab => LimaZen.inActiveSpace(win, tab) && !tab.hidden && !tab.closing &&
      !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab"));
    const folderOf = tab => {
      const names = [];
      for (let group = tab.group; group; group = group.group) if (group.label) names.push(group.label);
      return names.join(" ");
    };
    const mark = () => {
      const query = field?.querySelector("input")?.value ?? "";
      const all = rows();
      matches = all.filter(tab => rowMatches({ title: tab.label ?? "", url: lazy.tabURL(tab) ?? "", folder: folderOf(tab) }, query));
      const hit = new Set(matches);
      for (const tab of all) tab.toggleAttribute("lima-find-miss", !hit.has(tab));
      // A folder or group with a match stays bright; the rest fade with their tabs.
      for (const group of toolbox.querySelectorAll("zen-folder, tab-group")) {
        const inside = matches.some(tab => group.contains(tab)) || rowMatches({ title: group.label ?? "" }, query);
        group.toggleAttribute("lima-find-miss", !inside);
      }
      current = matches.length ? Math.min(Math.max(current, 0), matches.length - 1) : -1;
      show();
    };
    const show = () => {
      for (const tab of toolbox.querySelectorAll(".tabbrowser-tab[lima-find-current]")) tab.removeAttribute("lima-find-current");
      const tab = matches[current];
      tab?.setAttribute("lima-find-current", "");
      tab?.scrollIntoView?.({ block: "nearest" });
      const count = field?.querySelector(".lima-sidebar-find-count");
      if (count) count.textContent = field.querySelector("input").value ? `${matches.length}` : "";
      field?.querySelector("input")?.setAttribute("aria-activedescendant", "");
    };
    const stop = ({ refocus = true } = {}) => {
      if (!field) return;
      for (const node of toolbox.querySelectorAll("[lima-find-miss], [lima-find-current]")) {
        node.removeAttribute("lima-find-miss");
        node.removeAttribute("lima-find-current");
      }
      const tab = matches[current];
      field.remove();
      field = null;
      matches = [];
      current = -1;
      toolbox.removeAttribute("lima-finding");
      if (refocus) (tab ?? win.gBrowser.selectedTab)?.focus?.();
    };
    const start = text => {
      if (!field) {
        field = doc.createElementNS(HTML, "div");
        field.id = "lima-sidebar-find";
        field.setAttribute("role", "search");
        const input = doc.createElementNS(HTML, "input");
        input.type = "search";
        input.placeholder = "Find in sidebar";
        input.setAttribute("aria-label", "Find tabs and folders");
        const count = doc.createElementNS(HTML, "span");
        count.className = "lima-sidebar-find-count";
        count.setAttribute("aria-live", "polite");
        field.append(input, count);
        input.addEventListener("input", () => { current = 0; mark(); });
        input.addEventListener("blur", () => win.setTimeout(() => { if (field && doc.activeElement !== input) stop({ refocus: false }); }, 0));
        input.addEventListener("keydown", event => {
          if (event.key === "Escape") { event.preventDefault(); stop(); return; }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (matches.length) current = (current + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
            show();
            return;
          }
          if (event.key === "Enter") {
            event.preventDefault();
            const tab = matches[current];
            if (tab) win.gBrowser.selectedTab = tab;
            stop({ refocus: false });
            return;
          }
          if (event.key === "a" && event.metaKey && !event.shiftKey && !event.altKey && input.value && matches.length) {
            // Every match, selected together for Group Tabs, Move to Folder or Close.
            event.preventDefault();
            const keep = matches.slice();
            const gBrowser = win.gBrowser;
            if (!keep.includes(gBrowser.selectedTab)) gBrowser.selectedTab = keep[0];
            gBrowser.clearMultiSelectedTabs?.();
            for (const tab of keep) gBrowser.addToMultiSelectedTabs(tab);
            stop({ refocus: false });
            gBrowser.selectedTab.focus?.();
          }
        });
        const tabs = doc.getElementById("tabbrowser-tabs");
        (tabs?.parentNode ?? toolbox).insertBefore(field, tabs ?? null);
        toolbox.setAttribute("lima-finding", "");
      }
      const input = field.querySelector("input");
      input.value += text;
      input.focus();
      current = 0;
      mark();
    };

    // Typing with focus on the sidebar (not in a field, a menu or the page).
    toolbox.addEventListener("keydown", event => {
      if (field || !startsFind(event) || event.defaultPrevented) return;
      const target = event.composedTarget ?? event.target;
      if (target?.closest?.("input, textarea, [contenteditable], #urlbar, menupopup, panel, findbar, browser, #lima-search-scrim")) return;
      if (doc.querySelector("menupopup[open]")) return;
      event.preventDefault();
      event.stopPropagation();
      start(event.key);
    });
    win.limaSidebarFind = { start, stop, matches: () => matches.slice() };
  },
};
