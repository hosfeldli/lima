/* Sidebar motion (FLIP): tabs and folders travel to where they end up.
 *
 *   const play = captureSidebar(win);   // First: where every row is
 *   ...change tabs at once...
 *   play();                             // Last, Invert, Play
 *
 * The change itself never waits for motion, so an interrupted animation still
 * leaves the right sidebar. Capturing again part-way starts from where rows
 * are on screen. Only rows in view move, and nothing is rebuilt. Motion uses
 * `translate`, which leaves Zen's own transforms alone. */
import { SETTLE } from "resource://lima/LimaMotion.sys.mjs";

const HTML = "http://www.w3.org/1999/xhtml";
const ROWS = ".tabbrowser-tab:not([zen-empty-tab], [zen-essential], [zen-glance-tab]), .tab-group-label-container";
const MOVE_MS = 240;
const ENTER_MS = 140;
const LEAVE_MS = 200;
const STAGGER_MS = 30;
const STAGGER_CAP_MS = 150;
/** Beyond this many leaving rows, they go as one group. */
const GROUP_ROWS = 24;
const running = new WeakMap();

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
        animate(row, [{ opacity: 0 }, { opacity: 1 }], { duration: ENTER_MS });
        continue;
      }
      const x = old.left - box.left, y = old.top - box.top;
      if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
      // Rows that changed folder set off one by one; the rest close up at once.
      const delay = old.parent === box.parent ? 0 : Math.min(regrouped++ * STAGGER_MS, STAGGER_CAP_MS);
      animate(row, [{ translate: `${x}px ${y}px` }, { translate: "0 0" }], { duration: MOVE_MS, delay });
    }
    const gone = [...before].filter(([row]) => (!row.isConnected || row.closing) && looks.has(row)).map(([row, box]) => ({ box, ...looks.get(row) }));
    if (gone.length) fadeOut(win, gone);
  };
}
