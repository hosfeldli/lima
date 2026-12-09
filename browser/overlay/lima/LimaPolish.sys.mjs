/* The finishing details of round 8 (D3) that need a little script; the
 * rest are CSS in polish.css. Each is cheap by construction: work happens on
 * an event (a new favicon, a tab switch, a title that overflows, Lima
 * Search opening), never on a timer, and touches only the rows involved.
 *
 *   Favicon optical sizing  each icon is measured once (ui/polish.sys.mjs,
 *                           opticalScale) and the result cached by address,
 *                           so a padded icon grows and a solid square
 *                           shrinks to the same apparent size.
 *   Selected-row glide      the row you switch to slides its highlight in
 *                           from the one you left, over 120 ms.
 *   Middle truncation       a title with a useful end (" - Site", a file's
 *                           extension) is cut in the middle, not at the end.
 *   Lima Search grows       from the control that opened it, or the address
 *                           field when a key did.
 *
 * Reduce Motion: no glide and no growing; sizing and truncation stay. */

import { SETTLE } from "resource://lima/LimaMotion.sys.mjs";
import { POLISH, hasUsefulEnd, middleTruncate, opticalScale } from "resource://lima/ui/polish.sys.mjs";

const HTML = "http://www.w3.org/1999/xhtml";
const SIZE = 32;
/** Address → { scale, x, y }, shared by every window. */
const optical = new Map();
const OPTICAL_LIMIT = 600;
const pending = new Map();
const installed = new WeakSet();

const reducedMotion = win => win.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Measures an icon once: drawn at 32 px, its alpha read back. */
function measure(win, url) {
  if (optical.has(url)) return Promise.resolve(optical.get(url));
  if (pending.has(url)) return pending.get(url);
  const job = (async () => {
    const image = new win.Image();
    image.decoding = "async";
    image.src = url;
    await image.decode();
    const canvas = win.document.createElementNS(HTML, "canvas");
    canvas.width = canvas.height = SIZE;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(image, 0, 0, SIZE, SIZE);
    const { data } = context.getImageData(0, 0, SIZE, SIZE);
    const alpha = new Uint8Array(SIZE * SIZE);
    for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
    return opticalScale(alpha, SIZE);
  })().catch(() => ({ scale: 1, x: 0, y: 0 })).then(result => {
    pending.delete(url);
    if (optical.size >= OPTICAL_LIMIT) optical.delete(optical.keys().next().value);
    optical.set(url, result);
    return result;
  });
  pending.set(url, job);
  return job;
}

/** Lima's own line icons are drawn on the family's grid already. */
const measurable = url => Boolean(url) && !/^(chrome|resource):|lima-ui(\/|%2F)icons/i.test(url);

function paintOptical(tab, result) {
  const changed = result && (result.scale !== 1 || result.x || result.y);
  if (!changed) {
    if (tab.hasAttribute("lima-optical")) {
      tab.removeAttribute("lima-optical");
      for (const name of ["--lima-icon-scale", "--lima-icon-x", "--lima-icon-y"]) tab.style.removeProperty(name);
    }
    return;
  }
  tab.style.setProperty("--lima-icon-scale", String(result.scale));
  tab.style.setProperty("--lima-icon-x", `${result.x * 16}px`);
  tab.style.setProperty("--lima-icon-y", `${result.y * 16}px`);
  tab.setAttribute("lima-optical", "");
}

function sizeIcon(win, tab) {
  const url = tab.getAttribute("image");
  if (!measurable(url)) { paintOptical(tab, null); return; }
  if (optical.has(url)) { paintOptical(tab, optical.get(url)); return; }
  // Off the critical path: the icon is drawn first, sized when idle.
  win.requestIdleCallback(() => {
    measure(win, url).then(result => { if (tab.isConnected && tab.getAttribute("image") === url) paintOptical(tab, result); });
  }, { timeout: 500 });
}

/** The highlight glides from the row you left to the one you chose. */
function glide(win, from, to) {
  if (LimaPolish.paused) return;
  if (!from?.isConnected || !to?.isConnected || from === to || reducedMotion(win)) return;
  if (to.hasAttribute("zen-essential") || from.hasAttribute("zen-essential") || to.hasAttribute("zen-glance-tab")) return;
  const scroller = to.closest("arrowscrollbox");
  if (!scroller || from.closest("arrowscrollbox") !== scroller) return;
  const background = to.querySelector(":scope > .tab-stack > .tab-background");
  if (!background) return;
  const a = win.windowUtils.getBoundsWithoutFlushing(from);
  const b = win.windowUtils.getBoundsWithoutFlushing(to);
  const view = win.windowUtils.getBoundsWithoutFlushing(scroller);
  const visible = box => box.height > 4 && box.bottom > view.top && box.top < view.bottom;
  // Too far to read as one movement (or out of view): it simply appears.
  if (!visible(a) || !visible(b) || Math.abs(a.top - b.top) > b.height * 12) return;
  background.animate([
    { translate: `${a.left - b.left}px ${a.top - b.top}px`, zIndex: -1 },
    { translate: "0 0", zIndex: -1 },
  ], { duration: POLISH.glide, easing: SETTLE });
  LimaPolish.glides++;
}

/** Cuts the middle out of an overflowing title that has a useful end. */
function shorten(win, tab, context) {
  const container = tab.querySelector(".tab-label-container");
  const label = container?.querySelector(".tab-label");
  if (!container || !label) return;
  const text = tab.label ?? "";
  if (!container.hasAttribute("textoverflow") || !hasUsefulEnd(text) || tab.hasAttribute("zen-essential")) {
    if (container.hasAttribute("lima-short")) container.removeAttribute("lima-short");
    return;
  }
  const width = container.clientWidth;
  if (!width) return;
  const style = win.getComputedStyle(label);
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const short = middleTruncate(text, value => context.measureText(value).width <= width - 1);
  if (short === text) container.removeAttribute("lima-short");
  else if (container.getAttribute("lima-short") !== short) container.setAttribute("lima-short", short);
}

/** Scroll-edge fade: each space's scroll box says which edges have more
 * beyond them, checked once a frame at most while it scrolls or grows. */
function watchFade(win) {
  const pending = new Set();
  let frame = 0;
  const paint = box => {
    const scroller = box.scrollbox;
    if (!scroller) return;
    const top = scroller.scrollTop > 1;
    const bottom = scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1;
    if (box.hasAttribute("lima-fade-top") !== top) box.toggleAttribute("lima-fade-top", top);
    if (box.hasAttribute("lima-fade-bottom") !== bottom) box.toggleAttribute("lima-fade-bottom", bottom);
  };
  const schedule = box => {
    pending.add(box);
    frame ||= win.requestAnimationFrame(() => {
      frame = 0;
      for (const item of pending) if (item.isConnected) paint(item);
      pending.clear();
    });
  };
  const boxes = () => win.document.querySelectorAll("#navigator-toolbox arrowscrollbox.workspace-arrowscrollbox");
  const attach = box => {
    if (box.limaFade || !box.scrollbox) return;
    box.limaFade = true;
    box.scrollbox.addEventListener("scroll", () => schedule(box), { passive: true });
    new win.ResizeObserver(() => schedule(box)).observe(box.scrollbox);
    schedule(box);
  };
  const all = () => { for (const box of boxes()) { attach(box); schedule(box); } };
  all();
  // New spaces, and rows coming and going, change what's past each edge.
  for (const name of ["TabOpen", "TabClose", "TabGroupExpand", "TabGroupCollapse", "ZenWorkspaceAttached", "ZenWorkspacesUIUpdate"]) {
    win.addEventListener(name, all);
  }
  LimaPolish.fadeNow = all;
}

/** Lima Search grows out of what opened it. */
function watchSearch(win) {
  const doc = win.document;
  let trigger = null;
  // The last control pressed in the chrome (not the page), for a moment.
  win.addEventListener("pointerdown", event => {
    const node = event.target?.closest?.("button, toolbarbutton, .urlbar-input-container, #urlbar, .tabbrowser-tab, [role='button']");
    trigger = node && !node.closest("browser, #lima-search") ? { node, at: Date.now() } : null;
  }, true);
  const grow = scrim => {
    const panel = scrim.querySelector("#lima-search");
    if (!panel || reducedMotion(win)) return;
    const recent = trigger && Date.now() - trigger.at < 800 && trigger.node.isConnected ? trigger.node : null;
    const source = recent ?? doc.getElementById("urlbar");
    const from = source?.getBoundingClientRect();
    const box = panel.getBoundingClientRect();
    trigger = null;
    if (!from?.width || !box.width) { panel.style.removeProperty("--lima-search-origin"); }
    else {
      const x = Math.max(0, Math.min(box.width, from.left + from.width / 2 - box.left));
      const y = Math.max(-box.height, Math.min(box.height, from.top + from.height / 2 - box.top));
      panel.style.setProperty("--lima-search-origin", `${Math.round(x)}px ${Math.round(y)}px`);
    }
    panel.removeAttribute("lima-grow");
    void panel.getBoundingClientRect();
    panel.setAttribute("lima-grow", "");
    LimaPolish.grows++;
  };
  const observe = scrim => {
    if (scrim.limaGrowWatched) return;
    scrim.limaGrowWatched = true;
    new win.MutationObserver(() => { if (!scrim.hidden) grow(scrim); }).observe(scrim, { attributes: true, attributeFilter: ["hidden"] });
    if (!scrim.hidden) grow(scrim);
  };
  const existing = doc.getElementById("lima-search-scrim");
  if (existing) observe(existing);
  else {
    const watcher = new win.MutationObserver(() => {
      const scrim = doc.getElementById("lima-search-scrim");
      if (scrim) { watcher.disconnect(); observe(scrim); }
    });
    watcher.observe(doc.documentElement, { childList: true });
  }
}

export const LimaPolish = {
  /** Counters for the packaged check, and a switch it uses to time the
   * sidebar with and without the glide. */
  paused: false,
  glides: 0,
  grows: 0,
  measured: () => optical.size,
  opticalFor: url => optical.get(url) ?? null,

  install(win) {
    if (installed.has(win)) return;
    installed.add(win);
    const container = win.gBrowser.tabContainer;
    const context = win.document.createElementNS(HTML, "canvas").getContext("2d");

    // Favicons: on every icon change, and once for what's already open.
    container.addEventListener("TabAttrModified", event => {
      const changed = event.detail?.changed ?? [];
      if (changed.includes("image")) sizeIcon(win, event.target);
      if (changed.includes("label")) queueShorten(event.target);
    });
    for (const tab of win.gBrowser.tabs) sizeIcon(win, tab);

    container.addEventListener("TabSelect", event => {
      try { glide(win, event.detail?.previousTab, event.target); } catch (error) { Cu.reportError(error); }
    });

    // Titles: only ones that overflow, batched into one frame.
    const queue = new Set();
    let frame = 0;
    function queueShorten(tab) {
      queue.add(tab);
      if (frame) return;
      frame = win.requestAnimationFrame(() => {
        frame = 0;
        for (const item of queue) if (item.isConnected) shorten(win, item, context);
        queue.clear();
      });
    }
    // Firefox marks a label that overflows (textoverflow) as it happens.
    new win.MutationObserver(records => {
      for (const record of records) {
        const tab = record.target.closest?.(".tabbrowser-tab");
        if (tab) queueShorten(tab);
      }
    }).observe(container, { subtree: true, attributes: true, attributeFilter: ["textoverflow"] });
    // A wider or narrower sidebar changes what fits.
    let width = 0;
    new win.ResizeObserver(entries => {
      const next = Math.round(entries[0]?.contentRect.width ?? 0);
      if (next === width) return;
      width = next;
      for (const node of container.querySelectorAll(".tab-label-container:is([textoverflow], [lima-short])")) {
        const tab = node.closest(".tabbrowser-tab");
        if (tab) queueShorten(tab);
      }
    }).observe(container);
    for (const node of container.querySelectorAll(".tab-label-container[textoverflow]")) queueShorten(node.closest(".tabbrowser-tab"));

    watchSearch(win);
    watchFade(win);
  },
};
