/* Sidebar motion (FLIP): tabs and folders travel to where they end up.
 *
 *   const play = captureSidebar(win);   // First: where every row is
 *   ...change tabs at once...
 *   play();                             // Last, Invert, Play
 *
 * The change itself never waits for motion, so an interrupted animation still
 * leaves the right sidebar. Capturing again part-way starts from where rows
 * are on screen. Only rows in view move, and nothing is rebuilt. Motion uses
 * `translate`, which leaves Zen's own transforms alone.
 *
 * Everyday moves, pinning and Essentials are captured automatically: Zen's
 * move events come after the move, so `install` wraps the functions that make
 * one. Changes in the same frame play once, before it's drawn. Zen keeps its
 * own motion for dragging, opening and closing tabs, and folders. */
import { SETTLE } from "resource://lima/LimaMotion.sys.mjs";

const HTML = "http://www.w3.org/1999/xhtml";
const ROWS = ".tabbrowser-tab:not([zen-empty-tab], [zen-essential], [zen-glance-tab]), .tab-group-label-container";
const REORDER_MS = 180;
const MOVE_MS = 240;
const PIN_MS = 260;
const ENTER_MS = 140;
const LEAVE_MS = 200;
const STAGGER_MS = 30;
const STAGGER_CAP_MS = 150;
/** Beyond this many leaving rows, they go as one group. */
const GROUP_ROWS = 24;
const running = new WeakMap();
/** Windows with a capture of their own under way (cleanup, Clear, Undo). */
const manual = new WeakMap();
const MANUAL_LIMIT_MS = 1000;

function visibleRows(win) {
  const space = win.gZenWorkspaces?.activeWorkspaceElement ?? win.gBrowser.tabContainer;
  const rows = new Map();
  for (const row of space.querySelectorAll(ROWS)) {
    if (row.closing) continue;
    const { left, top, width, height } = row.getBoundingClientRect();
    if (width > 4 && height > 4 && top + height > 0 && top < win.innerHeight) rows.set(row, { left, top, width, height, parent: row.parentElement });
  }
  return rows;
}

function animate(row, frames, options) {
  running.get(row)?.cancel();
  const animation = row.animate(frames, { easing: SETTLE, fill: "backwards", ...options });
  running.set(row, animation);
  animation.finished.then(() => { if (running.get(row) === animation) running.delete(row); }, () => {});
}

/** Stand-ins for rows that are gone, so they fade instead of vanishing. */
function fadeOut(win, gone) {
  const doc = win.document;
  const layer = doc.createElementNS(HTML, "div");
  layer.className = "lima-motion-layer";
  layer.setAttribute("aria-hidden", "true");
  for (const { box, label, image } of gone) {
    const ghost = doc.createElementNS(HTML, "div");
    ghost.className = "lima-motion-ghost";
    Object.assign(ghost.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    const icon = doc.createElementNS(HTML, "span");
    if (image) icon.style.backgroundImage = `url("${image.replace(/["\\\n]/g, encodeURIComponent)}")`;
    const text = doc.createElementNS(HTML, "span");
    text.textContent = label;
    ghost.append(icon, text);
    layer.append(ghost);
  }
  doc.documentElement.append(layer);
  const frames = [{ opacity: 1, scale: "1" }, { opacity: 0, scale: ".96" }];
  const grouped = gone.length > GROUP_ROWS;
  const animations = (grouped ? [layer] : [...layer.children]).map((node, index) => node.animate(grouped ? [{ opacity: 1 }, { opacity: 0 }] : frames,
    { duration: LEAVE_MS, delay: Math.min(index * STAGGER_MS, STAGGER_CAP_MS), easing: SETTLE, fill: "both" }));
  Promise.allSettled(animations.map(animation => animation.finished)).then(() => layer.remove());
}

export function captureSidebar(win) {
  const play = capture(win);
  const token = {};
  manual.set(win, token);
  const release = () => { if (manual.get(win) === token) manual.delete(win); };
  // In case an error means it's never played.
  win.setTimeout(release, MANUAL_LIMIT_MS);
  return () => {
    play();
    release();
  };
}

/** `quiet` leaves rows that come and go to Zen's own motion. */
function capture(win, { quiet = false } = {}) {
  if (win.closed || win.matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};
  const before = visibleRows(win);
  const looks = new Map([...before.keys()].filter(row => row.localName === "tab")
    .map(row => [row, { label: row.label, image: row.getAttribute("image") }]));
  let played = false;
  return () => {
    if (played || win.closed) return;
    played = true;
    for (const row of before.keys()) { running.get(row)?.cancel(); running.delete(row); }
    const after = visibleRows(win);
    // Read every position first, then start every animation.
    let regrouped = 0;
    for (const [row, box] of after) {
      const old = before.get(row);
      if (!old) {
        if (!quiet) animate(row, [{ opacity: 0 }, { opacity: 1 }], { duration: ENTER_MS });
        continue;
      }
      const x = old.left - box.left, y = old.top - box.top;
      if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
      // Rows that changed folder set off one by one; the rest close up at once.
      const delay = old.parent === box.parent ? 0 : Math.min(regrouped++ * STAGGER_MS, STAGGER_CAP_MS);
      animate(row, [{ translate: `${x}px ${y}px` }, { translate: "0 0" }], { duration: old.parent === box.parent ? REORDER_MS : MOVE_MS, delay });
    }
    // A tab that became an Essential travels up to its tile.
    for (const [row, old] of before) {
      if (after.has(row) || !row.isConnected || row.closing || !row.hasAttribute("zen-essential")) continue;
      const box = row.getBoundingClientRect();
      if (box.width > 4) animate(row, [{ translate: `${old.left - box.left}px ${old.top - box.top}px`, opacity: .6 }, { translate: "0 0", opacity: 1 }], { duration: PIN_MS });
    }
    if (quiet) return;
    const gone = [...before].filter(([row]) => (!row.isConnected || row.closing) && looks.has(row)).map(([row, box]) => ({ box, ...looks.get(row) }));
    if (gone.length) fadeOut(win, gone);
  };
}

const MOVES = {
  gBrowser: ["moveTabTo", "moveTabBefore", "moveTabAfter", "moveTabsBefore", "moveTabsAfter", "pinTab", "unpinTab", "ungroupTab"],
  gZenPinnedTabManager: ["addToEssentials", "removeEssentials"],
};
const installed = new WeakSet();

export const LimaSidebarMotion = {
  /** Automatic animations played, for the smoke test. */
  played: 0,

  install(win) {
    if (installed.has(win)) return;
    installed.add(win);
    let pending = null;
    const still = () => win.document.hidden || manual.has(win) || win.gBrowser.tabContainer.hasAttribute("movingtab") ||
      win.gZenWorkspaces?.isChangingWorkspace || win.gZenFolders?._sessionRestoring || !win.gBrowserInit?.delayedStartupFinished;
    const before = () => {
      if (pending || still()) return;
      pending = capture(win, { quiet: true });
      win.requestAnimationFrame(() => {
        const play = pending;
        pending = null;
        // Cleanup or a drag that started since has motion of its own.
        if (still()) return;
        play();
        this.played++;
      });
    };
    for (const [owner, names] of Object.entries(MOVES)) {
      const target = win[owner];
      for (const name of names) {
        const real = target?.[name];
        if (typeof real !== "function") continue;
        target[name] = function (...args) {
          try { before(); } catch (error) { Cu.reportError(error); }
          return real.apply(this, args);
        };
      }
    }
  },
};
