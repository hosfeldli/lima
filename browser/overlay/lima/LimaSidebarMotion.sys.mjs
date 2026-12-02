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
 * own motion for dragging and for opening tabs.
 *
 * Zen also animates closing tabs, and opening and closing folders. Lima only
 * changes how long those take, on the animation Zen has just started. If Zen
 * changes or drops it, there's nothing to change, and Zen's own still plays. */
import { SETTLE } from "resource://lima/LimaMotion.sys.mjs";

const HTML = "http://www.w3.org/1999/xhtml";
const ROWS = ".tabbrowser-tab:not([zen-empty-tab], [zen-essential], [zen-glance-tab]), .tab-group-label-container";
const REORDER_MS = 180;
const MOVE_MS = 220;
const PIN_MS = 260;
const RESTORE_MS = 200;
const CLOSE_MS = 140;
const EXPAND_MS = 160;
const COLLAPSE_MS = 160;
const LEAVE_MS = 220;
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
function fadeOut(win, gone, batch) {
  const doc = win.document;
  const layer = doc.createElementNS(HTML, "div");
  layer.className = "lima-motion-layer";
  layer.setAttribute("aria-hidden", "true");
  const targets = [];
  for (const { box, label, image, to } of gone) {
    targets.push(to);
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
  // One that went into a closed folder travels to it. Others fade in place.
  const frames = index => [{ opacity: 1, scale: "1", translate: "0 0" }, { opacity: 0, scale: ".96",
    translate: targets[index] ? `${targets[index].left - gone[index].box.left}px ${targets[index].top - gone[index].box.top}px` : "0 0" }];
  const grouped = batch || gone.length > GROUP_ROWS;
  const animations = (grouped ? [layer] : [...layer.children]).map((node, index) => node.animate(grouped ? [{ opacity: 1 }, { opacity: 0 }] : frames(index),
    { duration: targets[index] && !grouped ? MOVE_MS : LEAVE_MS, delay: Math.min(index * STAGGER_MS, STAGGER_CAP_MS), easing: SETTLE, fill: "both" }));
  Promise.allSettled(animations.map(animation => animation.finished)).then(() => layer.remove());
}

export function captureSidebar(win, options) {
  const play = capture(win, options);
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
function capture(win, { quiet = false, batch = false } = {}) {
  if (win.closed || win.matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};
  const before = visibleRows(win);
  const looks = new Map([...before.keys()].map(row => [row, row.localName === "tab"
    ? { label: row.label, image: row.getAttribute("image") }
    : { label: row.parentElement.label, image: row.parentElement.iconURL }]));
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
        // A new folder's row. Its tabs travel to their places in it.
        const made = row.parentElement?.isZenFolder && row.parentElement.limaMade;
        if (made) animate(row, [{ opacity: 0, translate: "0 -8px" }, { opacity: 1, translate: "0 0" }], { duration: MOVE_MS });
        else if (!quiet) animate(row, [{ opacity: 0 }, { opacity: 1 }], { duration: RESTORE_MS });
        continue;
      }
      const x = old.left - box.left, y = old.top - box.top;
      if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
      // Rows that changed folder set off one by one; the rest close up at once.
      const delay = old.parent === box.parent ? 0 : Math.min(regrouped++ * STAGGER_MS, STAGGER_CAP_MS);
      // In a cleanup, what changed folder is also highlighted as it goes.
      const lit = !quiet && old.parent !== box.parent ? [{ backgroundColor: "var(--lima-hover)", borderRadius: "7px" }, { backgroundColor: "transparent", borderRadius: "7px" }] : [{}, {}];
      animate(row, [{ translate: `${x}px ${y}px`, ...lit[0] }, { translate: "0 0", ...lit[1] }], { duration: old.parent === box.parent ? REORDER_MS : MOVE_MS, delay });
    }
    // A tab that became an Essential travels up to its tile.
    for (const [row, old] of before) {
      if (after.has(row) || !row.isConnected || row.closing || !row.hasAttribute("zen-essential")) continue;
      const box = row.getBoundingClientRect();
      if (box.width > 4) animate(row, [{ translate: `${old.left - box.left}px ${old.top - box.top}px`, opacity: .6 }, { translate: "0 0", opacity: 1 }], { duration: PIN_MS });
    }
    const filed = row => {
      if (row.localName !== "tab" || !row.isConnected || row.closing || after.has(row) || row.parentElement === before.get(row).parent || row.hasAttribute("zen-essential")) return null;
      for (let group = row.group; group; group = group.group) {
        const label = after.get(group.querySelector(":scope > .tab-group-label-container"));
        if (label) return label;
      }
      return null;
    };
    const gone = [...before].filter(([row]) => looks.has(row))
      .map(([row, box]) => ({ box, ...looks.get(row), to: filed(row),
        left: !quiet && (!row.isConnected || row.closing || (row.localName !== "tab" && !row.parentElement?.tabs?.length)) }))
      .filter(item => item.to || item.left);
    if (gone.length) fadeOut(win, gone, batch);
  };
}

/** Sets how long Zen's folder animation takes, and eases it out. Zen waits
 * for it to finish, however long it takes, before tidying up. It doesn't
 * follow Reduce Motion, so this does. */
function retimeFolder(win, folder, duration) {
  const reduced = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
  for (const animation of folder.getAnimations({ subtree: true })) {
    const own = animation instanceof win.CSSTransition || animation instanceof win.CSSAnimation;
    if (own || animation.playState !== "running" || running.get(animation.effect?.target) === animation) continue;
    // Only what has just begun, and never something that repeats.
    const { duration: length, iterations } = animation.effect.getTiming();
    if (iterations !== 1 || !(length > 0) || (animation.currentTime ?? 0) > 1) continue;
    animation.effect.updateTiming({ duration: reduced ? 0 : duration, easing: SETTLE });
  }
}

const MOVES = {
  gBrowser: ["moveTabTo", "moveTabBefore", "moveTabAfter", "moveTabsBefore", "moveTabsAfter", "pinTab", "unpinTab", "ungroupTab"],
  gZenPinnedTabManager: ["addToEssentials", "removeEssentials"],
  gZenFolders: ["createFolder"],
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
    const { gZenFolders: folders, gZenVerticalTabsManager: rows } = win;
    // A folder made around tabs grows around them, so Zen's fade, which would
    // hide them too, doesn't play. An empty folder keeps Zen's.
    const create = folders?.createFolder, open = rows?.animateItemOpen, close = rows?.animateItemClose;
    let around = false;
    if (typeof create === "function" && typeof open === "function") {
      folders.createFolder = function (tabs = [], ...rest) {
        const outer = around;
        around = tabs.length > 0;
        try { return create.call(this, tabs, ...rest); } finally { around = outer; }
      };
      rows.animateItemOpen = function (item, ...rest) {
        if (!around || !item?.isZenFolder || !(pending || manual.has(win))) return open.call(this, item, ...rest);
        item.limaMade = true;
        win.setTimeout(() => { delete item.limaMade; }, MOVE_MS);
        return undefined;
      };
    }
    if (typeof close === "function") {
      rows.animateItemClose = function (...args) {
        const playing = close.apply(this, args);
        try {
          // Lasts as long as you can see it going. Zen's is over in 100 ms.
          if (playing?.duration > 0 && typeof playing.speed === "number") playing.speed = playing.duration * 1000 / CLOSE_MS;
        } catch (error) { Cu.reportError(error); }
        return playing;
      };
    }
    // Zen starts its animation as it handles the event, and this runs after.
    const retime = duration => event => {
      const folder = event.target;
      if (folder.isZenFolder) Promise.resolve().then(() => retimeFolder(win, folder, duration)).catch(Cu.reportError);
    };
    win.addEventListener("TabGroupExpand", retime(EXPAND_MS));
    win.addEventListener("TabGroupCollapse", retime(COLLAPSE_MS));
  },
};
