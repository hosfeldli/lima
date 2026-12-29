/* Instant first paint on restore. When Lima quits, it keeps a small picture
 * of the sidebar's rows in words (titles, icons, folders, at most 80 rows of
 * the Space you were in) in the profile. Next launch, before Zen has
 * restored the session, the first window shows those rows at once, in
 * place; when the real rows are in, they take over with a short crossfade.
 * A 500-tab restore looks ready in well under a second.
 *
 * Never for private windows, never while App Lock or Censor Mode is on (the
 * file is removed then), and only when Lima is about to restore your
 * session. The file holds what Firefox's own session file holds, less. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaAppearance: "resource://lima/LimaAppearance.sys.mjs",
  LimaCensor: "resource://lima/LimaCensor.sys.mjs",
  LimaZen: "resource://lima/LimaZenAdapter.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  AsyncShutdown: "resource://gre/modules/AsyncShutdown.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
export const FIRST_ROWS_LIMIT = 80;
const MAX_ICON = 4096;
const file = () => PathUtils.join(PathUtils.profileDir, "lima-sidebar-rows.json");
let painted = false;

/** The rows to keep, from plain row descriptions in sidebar order:
 * [{ kind: "tab"|"folder"|"essential", title, icon, depth, selected, hidden }].
 * Hidden rows (inside closed folders) and oversized icons are dropped. */
export function rowsToKeep(rows, { limit = FIRST_ROWS_LIMIT } = {}) {
  const out = [];
  for (const row of rows) {
    if (row.hidden) continue;
    const icon = typeof row.icon === "string" && row.icon.length <= MAX_ICON && /^(https?:|data:image\/|chrome:|resource:|page-icon:|moz-remote-image:)/.test(row.icon) ? row.icon : "";
    out.push({ kind: row.kind, title: String(row.title ?? "").slice(0, 120), icon, depth: Math.min(4, row.depth | 0), selected: !!row.selected });
    if (out.length >= limit) break;
  }
  return out;
}

/** Whether the next launch may paint the kept rows. */
export function mayKeepRows({ privateWindow = false, locked = false, censored = false } = {}) {
  return !privateWindow && !locked && !censored;
}

const willRestore = () => Services.prefs.getIntPref("browser.startup.page", 1) === 3
  || Services.prefs.getBoolPref("browser.sessionstore.resume_session_once", false);
const guarded = () => Services.prefs.getBoolPref("lima.lock.enabled", false) || !!lazy.LimaCensor.on;

function describe(win) {
  const doc = win.document;
  const space = doc.querySelector("zen-workspace[active]") ?? doc.querySelector("zen-workspace");
  const rows = [];
  for (const tab of doc.querySelectorAll("#zen-essentials .tabbrowser-tab:not([closing], [lima-shelf-hidden])")) {
    rows.push({ kind: "essential", title: tab.label, icon: tab.getAttribute("image") ?? "" });
  }
  for (const node of space?.querySelectorAll(".tabbrowser-tab:not([zen-empty-tab], [closing], [zen-glance-tab]), zen-folder > .tab-group-label-container") ?? []) {
    const folder = node.parentElement?.localName === "zen-folder" && node.classList.contains("tab-group-label-container") ? node.parentElement : null;
    let depth = 0;
    let hidden = false;
    for (let group = (folder ?? node).group ?? (folder ?? node).parentElement?.closest?.("zen-folder, tab-group"); group; group = group.group ?? group.parentElement?.closest?.("zen-folder, tab-group")) {
      depth++;
      if (group.collapsed && !(node.selected)) hidden = true;
    }
    if (folder) rows.push({ kind: "folder", title: folder.label, depth: Math.max(0, depth), hidden });
    else rows.push({ kind: "tab", title: node.label, icon: node.getAttribute("image") ?? "", depth, selected: node.selected, hidden });
  }
  return rows;
}

export const LimaFirstPaint = {
  /** Keeps the front window's rows for the next launch (at quit). */
  async save() {
    const win = Services.wm.getMostRecentWindow("navigator:browser");
    if (!win || win.limaMini || !mayKeepRows({ privateWindow: lazy.PrivateBrowsingUtils.isWindowPrivate(win), locked: guarded() })) {
      await IOUtils.remove(file(), { ignoreAbsent: true }).catch(() => {});
      return false;
    }
    const rows = rowsToKeep(describe(win));
    if (!rows.length) { await IOUtils.remove(file(), { ignoreAbsent: true }).catch(() => {}); return false; }
    const width = win.gNavToolbox?.getBoundingClientRect?.().width || 0;
    await IOUtils.writeJSON(file(), { v: 1, at: Date.now(), width, rows }, { tmpPath: `${file()}.tmp` });
    return true;
  },

  /** At quit, before the profile goes away. */
  start() {
    const blocker = () => this.save().catch(error => Services.console.logStringMessage(`[lima] first rows: ${error}`));
    Services.obs.addObserver(() => {
      try { lazy.AsyncShutdown.profileBeforeChange.addBlocker("Lima: keep the sidebar's rows", blocker()); } catch {}
    }, "quit-application-granted");
  },

  /** The first window, before Zen restores the session: the kept rows. */
  async paint(win) {
    if (painted || win.limaMini || lazy.PrivateBrowsingUtils.isWindowPrivate(win) || !willRestore() || guarded()) return false;
    painted = true;
    let kept;
    try { kept = await IOUtils.readJSON(file()); } catch { return false; }
    if (kept?.v !== 1 || !Array.isArray(kept.rows) || !kept.rows.length || win.closed) return false;
    const doc = win.document;
    const toolbox = doc.getElementById("navigator-toolbox");
    if (!toolbox) return false;
    // Real rows already here (a fast restore): nothing to stand in for.
    if (doc.querySelectorAll("zen-workspace .tabbrowser-tab:not([zen-empty-tab])").length > 1) { win.limaFirstRowsAt ??= Date.now(); return false; }
    const root = doc.documentElement;
    root.setAttribute("lima-window", "true");
    if (!root.hasAttribute("lima-theme")) root.setAttribute("lima-theme", lazy.LimaAppearance.theme());
    const layer = doc.createElementNS(HTML, "div");
    layer.id = "lima-first-rows";
    layer.setAttribute("aria-hidden", "true");
    const essentials = kept.rows.filter(row => row.kind === "essential");
    if (essentials.length) {
      const grid = doc.createElementNS(HTML, "div");
      grid.className = "lima-first-essentials";
      for (const row of essentials.slice(0, 12)) {
        const cell = doc.createElementNS(HTML, "span");
        if (row.icon) cell.style.backgroundImage = `url("${row.icon.replace(/"/g, "%22")}")`;
        grid.append(cell);
      }
      layer.append(grid);
    }
    for (const row of kept.rows.filter(item => item.kind !== "essential")) {
      const line = doc.createElementNS(HTML, "div");
      line.className = `lima-first-row lima-first-${row.kind}`;
      if (row.selected) line.setAttribute("selected", "");
      line.style.paddingInlineStart = `${10 + row.depth * 14}px`;
      const icon = doc.createElementNS(HTML, "span");
      icon.className = "lima-first-icon";
      if (row.icon) icon.style.backgroundImage = `url("${row.icon.replace(/"/g, "%22")}")`;
      const title = doc.createElementNS(HTML, "span");
      title.className = "lima-first-title";
      title.textContent = row.title;
      line.append(icon, title);
      layer.append(line);
    }
    layer.style.visibility = "hidden";
    toolbox.append(layer);
    win.limaFirstRowsPlaceholder = true;
    // Over the sidebar's rows: from where Essentials (or the tabs) start to the sidebar's foot.
    const place = (tries = 0) => {
      if (!layer.isConnected) return;
      const box = toolbox.getBoundingClientRect();
      if (!box.width) { if (tries < 60) win.requestAnimationFrame(() => place(tries + 1)); return; }
      const start = (doc.getElementById("zen-essentials") ?? doc.getElementById("tabbrowser-tabs"))?.getBoundingClientRect?.();
      const top = start && start.top > box.top ? start.top : box.top + 96;
      Object.assign(layer.style, { left: `${Math.round(box.left)}px`, top: `${Math.round(top)}px`, width: `${Math.round(box.width)}px`,
        height: `${Math.max(0, Math.round(box.bottom - top - 44))}px`, visibility: "" });
      win.limaFirstRowsAt ??= Date.now();
    };
    win.requestAnimationFrame(() => place());
    // The real rows take over once Zen and the session are ready.
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      layer.setAttribute("leaving", "");
      win.setTimeout(() => layer.remove(), 160);
    };
    const ready = async () => {
      await lazy.SessionStore.promiseAllWindowsRestored;
      await lazy.LimaZen.ready(win).catch(() => {});
      for (let i = 0; i < 100 && !win.closed && !doc.querySelector("zen-workspace[active] .tabbrowser-tab:not([zen-empty-tab]), zen-workspace[active] zen-folder"); i++) {
        await new Promise(resolve => win.setTimeout(resolve, 50));
      }
    };
    ready().then(finish, finish);
    win.setTimeout(finish, 15_000);
    return true;
  },
};
