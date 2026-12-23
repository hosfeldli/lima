/* Sidebar motion: named moves, one engine (FLIP).
 *
 *   gather   Cleanup and grouping. Rows travel into their groups one after
 *            another; a new group's name fades in last. 220 ms.
 *   sweep    Clear All. The cleared rows rise away together as one block and
 *            the rest close up. 220 ms.
 *   return   Undo. Rows come back to where they were. 220 ms.
 *   lift, slot, settle
 *            Dragging a row or a button: it lifts (a little larger, with a
 *            shadow), the place it will land opens, and it settles as it
 *            lands. 140, 140 and 220 ms; see `dragMotion`.
 *
 * (The brief's fourth move, capture, belonged to screenshot capture and the
 * image editor, which Lima 6 drops, so it has no motion here.)
 *
 * Everything else is an ordinary move (180 ms) or opening and closing a
 * folder or tab (140 ms). Use it like this:
 *
 *   const play = captureSidebar(win, { motion: "gather" });  // First
 *   ...change tabs at once...
 *   play();                                                 // Last, Invert, Play
 *
 * The change never waits for motion, so an interrupted animation still leaves
 * the right sidebar: capturing again part-way starts from where rows are on
 * screen, and the stand-ins of an earlier move are dropped. Batch moves play
 * as one block. Only rows in view move, and nothing is rebuilt. Motion uses
 * `translate`, which leaves Zen's own transforms alone.
 *
 * Under Reduce Motion nothing travels: rows that come and go crossfade, and
 * rows that only change place are still.
 *
 * Everyday moves, pinning and Essentials are captured automatically: Zen's
 * move events come after the move, so `install` wraps the functions that make
 * one. Changes in the same frame play once, before it's drawn. Zen keeps its
 * own motion for dragging and for opening tabs; Lima only retimes its folder
 * and close animations, on the animation Zen has just started. */
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";
import { SETTLE } from "resource://lima/LimaMotion.sys.mjs";

const HTML = "http://www.w3.org/1999/xhtml";
const ROWS = ".tabbrowser-tab:not([zen-empty-tab], [zen-essential], [zen-glance-tab]), .tab-group-label-container";

/** The named timings, in milliseconds. Dragging has three of its own
 * (LimaIconMotion, LimaCustomizeDrag): lift as a row or button is picked
 * up, slot as the place it will land opens, settle as it lands. */
export const MOTION = Object.freeze({ open: 140, move: 180, return: 220, gather: 220, sweep: 220, lift: 140, slot: 140, settle: 220 });
const EXIT = "cubic-bezier(.5, 0, .75, .2)";
const STAGGER_MS = 24;
const STAGGER_CAP_MS = 120;
/** Beyond this many leaving rows, they go as one block. */
const GROUP_ROWS = 24;
const running = new WeakMap();
const layers = new WeakMap();
/** Windows with a capture of their own under way (cleanup, Clear, Undo). */
const manual = new WeakMap();
const MANUAL_LIMIT_MS = 1000;

const reducedMotion = win => win.matchMedia("(prefers-reduced-motion: reduce)").matches;

function visibleRows(win) {
  const space = LimaZen.activeSpace(win) ?? win.gBrowser.tabContainer;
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

/** Drops the stand-ins of an earlier move, so a new one starts clean. */
function dropLayer(win) {
  layers.get(win)?.remove();
  layers.delete(win);
}

/** Stand-ins for rows that are gone, so they leave instead of vanishing. */
function fadeOut(win, gone, { motion, still }) {
  const doc = win.document;
  dropLayer(win);
  const layer = doc.createElementNS(HTML, "div");
  layer.className = "lima-motion-layer";
  layer.setAttribute("aria-hidden", "true");
  layer.dataset.motion = motion;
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
  layers.set(win, layer);
  const length = MOTION[motion] ?? MOTION.move;
  let animations;
  if (still) {
    // Reduce Motion: a crossfade, nothing travels.
    animations = [layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: length, easing: SETTLE, fill: "both" })];
  } else if (motion === "sweep" || gone.length > GROUP_ROWS) {
    // Clear All: the cleared rows rise away together.
    animations = [layer.animate([{ opacity: 1, translate: "0 0" }, { opacity: 0, translate: motion === "sweep" ? "0 -14px" : "0 0" }],
      { duration: length, easing: EXIT, fill: "both" })];
  } else {
    // One that went into a closed folder travels to it. Others fade in place.
    animations = [...layer.children].map((node, index) => {
      const to = targets[index];
      const frames = [{ opacity: 1, scale: "1", translate: "0 0" }, { opacity: 0, scale: ".96",
        translate: to ? `${to.left - gone[index].box.left}px ${to.top - gone[index].box.top}px` : "0 0" }];
      return node.animate(frames, { duration: length, delay: Math.min(index * STAGGER_MS, STAGGER_CAP_MS), easing: to ? SETTLE : EXIT, fill: "both" });
    });
  }
  Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
    layer.remove();
    if (layers.get(win) === layer) layers.delete(win);
  });
}

/** Captures the sidebar before a change; the returned function plays the
 * named `motion` from there. `batch` is the old name for a sweep. */
export function captureSidebar(win, { motion = "move", batch = false } = {}) {
  const play = capture(win, { motion: batch ? "sweep" : motion });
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
function capture(win, { quiet = false, motion = "move" } = {}) {
  if (win.closed) return () => {};
  const still = reducedMotion(win);
  // Under Reduce Motion an everyday move has nothing to show.
  if (still && quiet) return () => {};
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
    const travel = MOTION[motion] ?? MOTION.move;
    // Read every position first, then start every animation.
    let regrouped = 0;
    const arrivals = [];
    for (const [row, box] of after) {
      const old = before.get(row);
      if (!old) { arrivals.push(row); continue; }
      if (still) continue;
      const x = old.left - box.left, y = old.top - box.top;
      if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
      // Rows that changed folder set off one by one; the rest close up at once.
      const changed = old.parent !== box.parent;
      const delay = changed ? Math.min(regrouped++ * STAGGER_MS, STAGGER_CAP_MS) : 0;
      // What changed folder in a gather is lit as it goes.
      const lit = !quiet && changed ? [{ backgroundColor: "var(--lima-state-hover)", borderRadius: "8px" }, { backgroundColor: "transparent", borderRadius: "8px" }] : [{}, {}];
      animate(row, [{ translate: `${x}px ${y}px`, ...lit[0] }, { translate: "0 0", ...lit[1] }], { duration: changed ? travel : MOTION.move, delay });
    }
    // New rows: a group's name fades in last, after its rows have gathered.
    const settled = Math.min(regrouped * STAGGER_MS, STAGGER_CAP_MS) + (still ? 0 : travel * .6);
    for (const row of arrivals) {
      const made = row.parentElement?.isZenFolder && row.parentElement.limaMade;
      const label = row.localName !== "tab";
      if (still) { if (!quiet) animate(row, [{ opacity: 0 }, { opacity: 1 }], { duration: MOTION.open }); continue; }
      if (made || (label && motion === "gather")) animate(row, [{ opacity: 0, translate: "0 -4px" }, { opacity: 1, translate: "0 0" }], { duration: MOTION.open, delay: settled });
      else if (!quiet) animate(row, [{ opacity: 0, translate: motion === "return" ? "0 -6px" : "0 0" }, { opacity: 1, translate: "0 0" }], { duration: motion === "return" ? MOTION.return : MOTION.open });
    }
    // A tab that became an Essential travels up to its tile.
    if (!still) {
      for (const [row, old] of before) {
        if (after.has(row) || !row.isConnected || row.closing || !row.hasAttribute("zen-essential")) continue;
        const box = row.getBoundingClientRect();
        if (box.width > 4) animate(row, [{ translate: `${old.left - box.left}px ${old.top - box.top}px`, opacity: .6 }, { translate: "0 0", opacity: 1 }], { duration: MOTION.move });
      }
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
      .map(([row, box]) => ({ box, ...looks.get(row), to: still ? null : filed(row),
        left: !quiet && (!row.isConnected || row.closing || (row.localName !== "tab" && !row.parentElement?.tabs?.length)) }))
      .filter(item => item.to || item.left);
    if (gone.length && !(still && quiet)) fadeOut(win, gone, { motion: motion === "gather" || motion === "return" ? "move" : motion, still });
  };
}

/** Sets how long Zen's folder animation takes, and eases it out. Zen waits
 * for it to finish, however long it takes, before tidying up. It doesn't
 * follow Reduce Motion, so this does. */
function retimeFolder(win, folder, duration) {
  const reduced = reducedMotion(win);
  for (const animation of folder.getAnimations({ subtree: true })) {
    const own = animation instanceof win.CSSTransition || animation instanceof win.CSSAnimation;
    if (own || animation.playState !== "running" || running.get(animation.effect?.target) === animation) continue;
    // Only what has just begun, and never something that repeats.
    const { duration: length, iterations } = animation.effect.getTiming();
    if (iterations !== 1 || !(length > 0) || (!reduced && (animation.currentTime ?? 0) > 1)) continue;
    animation.effect.updateTiming({ duration: reduced ? 0 : duration, easing: SETTLE });
  }
}

/** Ends every one-off animation in `node` each frame until `until` settles
 * (or a second passes). Repeating ones, like a loading ring, are left. */
function settleWhile(win, node, until) {
  let done = false;
  Promise.resolve(until).finally(() => { done = true; });
  const started = Date.now();
  const step = () => {
    for (const animation of node.getAnimations({ subtree: true })) {
      try { if (animation.effect?.getTiming().iterations === 1 && animation.playState === "running") animation.finish(); } catch {}
    }
    if (!done && Date.now() - started < 1000) win.requestAnimationFrame(step);
  };
  step();
}

/** Plays one of the drag motions on `node`: "lift" (picked up), "settle"
 * (landed, from `from`, a DOMRect where it was let go, when given). Under
 * Reduce Motion nothing travels or scales; a settle is a short fade. */
export function dragMotion(win, node, motion, { from = null } = {}) {
  if (!node?.isConnected) return null;
  const still = reducedMotion(win);
  running.get(node)?.cancel();
  let frames;
  if (motion === "lift") {
    if (still) return null;
    frames = [{ scale: "1" }, { scale: "1.04" }];
  } else if (motion === "settle") {
    if (still) frames = [{ opacity: .6 }, { opacity: 1 }];
    else {
      const box = node.getBoundingClientRect();
      const shift = from?.width ? `${from.left - box.left}px ${from.top - box.top}px` : "0 0";
      frames = [{ translate: shift, scale: "1.04" }, { translate: "0 0", scale: "1" }];
    }
  } else return null;
  const animation = node.animate(frames, { duration: MOTION[motion] ?? MOTION.move, easing: SETTLE, fill: motion === "lift" ? "forwards" : "none" });
  running.set(node, animation);
  animation.finished.then(() => { if (running.get(node) === animation) running.delete(node); }, () => {});
  return animation;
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
      LimaZen.isChangingSpace(win) || win.gZenFolders?._sessionRestoring || !win.gBrowserInit?.delayedStartupFinished;
    const before = motion => {
      if (pending || still()) return;
      pending = capture(win, { quiet: true, motion });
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
        // Making a folder around tabs gathers them; everything else is a move.
        const motion = name === "createFolder" ? "gather" : "move";
        target[name] = function (...args) {
          try { before(motion); } catch (error) { Cu.reportError(error); }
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
        win.setTimeout(() => { delete item.limaMade; }, MOTION.gather);
        return undefined;
      };
    }
    if (typeof close === "function") {
      rows.animateItemClose = function (...args) {
        // Zen (1.27 on) returns a promise rather than its animation, so the
        // animation is caught as Zen starts it.
        let motion = null, animate = null, started = null;
        try {
          motion = win.gZenUIManager?.motion;
          animate = motion?.animate;
          if (typeof animate === "function") motion.animate = function (...rest) { return started = animate.apply(this, rest); };
        } catch (error) { Cu.reportError(error); }
        let result;
        try { result = close.apply(this, args); } finally { if (typeof animate === "function") motion.animate = animate; }
        try {
          // Lasts as long as you can see it going. Zen's is over in 200 ms.
          const playing = started ?? result;
          if (playing?.duration > 0 && typeof playing.speed === "number") playing.speed = playing.duration * 1000 / MOTION.open;
        } catch (error) { Cu.reportError(error); }
        return result;
      };
    }
    // Zen starts its animation as it handles the event, and this runs after.
    const retime = event => {
      const folder = event.target;
      if (!folder.isZenFolder) return;
      Promise.resolve().then(() => retimeFolder(win, folder, MOTION.open)).catch(Cu.reportError);
      // Zen starts some of its moves a frame later; under Reduce Motion
      // those end at once too.
      if (reducedMotion(win)) {
        win.requestAnimationFrame(() => retimeFolder(win, folder, 0));
        win.setTimeout(() => retimeFolder(win, folder, 0), 60);
      }
    };
    win.addEventListener("TabGroupExpand", retime);
    win.addEventListener("TabGroupCollapse", retime);
    // Override: Zen's folder open and close play in steps, some of them a
    // few frames in, whatever Reduce Motion says. Under Reduce Motion each
    // step ends as it starts, so the folder simply opens or closes.
    for (const name of ["animateCollapse", "animateExpand", "animateSelect", "animateUnload", "animateUnloadAll"]) {
      const real = folders?.[name];
      if (typeof real !== "function") continue;
      folders[name] = function (group, ...rest) {
        const result = real.call(this, group, ...rest);
        if (reducedMotion(win) && group?.getAnimations) settleWhile(win, group, result);
        return result;
      };
    }
  },
};
