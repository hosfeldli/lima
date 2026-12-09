/* Icons and rows in motion and in place (round 8, D2).
 *
 * Dragging a tab or folder in the sidebar, on top of Zen's own drag:
 *   lift    the drag image gets the selected row's surface and a soft shadow
 *           (polish.css), with room around it so the shadow isn't cut off;
 *           the row left behind dims.
 *   slot    the rows either side of Zen's drop line part a few pixels, so
 *           the place it will land opens smoothly.
 *   settle  the row lands with a small settle (LimaSidebarMotion's named
 *           "settle").
 *
 * Location-aware icons:
 *   - a folder's icon opens while a tab is held over it and closes when it
 *     leaves (LimaSidebarOrganize opens a collapsed folder after a pause);
 *   - the broom leans into a sweep and the trash lifts its lid when pointed
 *     at or when something is held over them (polish.css);
 *   - a live folder shows the live folder icon;
 *   - buttons take the form of the place they're in (polish.css, by
 *     LimaCustomizeDrag's places), and the downloads arrow points toward
 *     where a finished file went (LimaDownloads).
 *
 * Under Reduce Motion nothing lifts, parts or settles; the icons still
 * change form. */

import { dragMotion, MOTION } from "resource://lima/LimaSidebarMotion.sys.mjs";

const TAB_DROP_TYPE = "application/x-moz-tabbrowser-tab";
const ROW = ".tabbrowser-tab, zen-folder > .tab-group-label-container";
// Room around the drag image for its shadow, in CSS pixels.
const LIFT_ROOM = 8;
const installed = new WeakSet();

const reducedMotion = win => win.matchMedia("(prefers-reduced-motion: reduce)").matches;
const isTabDrag = event => [...(event.dataTransfer?.types ?? [])].includes(TAB_DROP_TYPE);

/** Marks every Zen live folder, so its icon can say so. */
function paintLiveFolders(win) {
  for (const folder of win.gBrowser.tabContainer.querySelectorAll("zen-folder")) {
    folder.toggleAttribute("lima-live-folder", Boolean(folder.isLiveFolder));
  }
}

export const LimaIconMotion = {
  /** Counters for the packaged check. */
  lifted: 0,
  settled: 0,

  install(win) {
    if (installed.has(win)) return;
    installed.add(win);
    const doc = win.document;
    const container = win.gBrowser.tabContainer;
    let sources = [];
    let hovered = new Set();
    let slot = { above: null, below: null, top: NaN };

    const setHover = nodes => {
      for (const node of hovered) if (!nodes.has(node)) node.removeAttribute("lima-drag-hover");
      for (const node of nodes) if (!hovered.has(node)) node.setAttribute("lima-drag-hover", "");
      hovered = nodes;
    };
    const setSlot = (above, below, top) => {
      if (slot.above !== above) { slot.above?.removeAttribute("lima-slot"); above?.setAttribute("lima-slot", "above"); }
      if (slot.below !== below) { slot.below?.removeAttribute("lima-slot"); below?.setAttribute("lima-slot", "below"); }
      slot = { above, below, top };
    };
    const clear = () => {
      setHover(new Set());
      setSlot(null, null, NaN);
      for (const node of sources) node.removeAttribute("lima-lifted");
    };

    // Lift: after Zen has made its drag image. Zen handles the event on the
    // tab strip and stops it there, so this listens on the tab strip too,
    // registered after Zen's.
    container.addEventListener("dragstart", event => {
      if (!isTabDrag(event)) return;
      try {
        const dragged = event.dataTransfer.mozGetDataAt(TAB_DROP_TYPE, 0);
        const dnd = container.tabDragAndDrop;
        const many = dragged?.multiselected ? win.gBrowser.selectedTabs : [dragged];
        sources = many.map(item => item?.isZenFolder ? item.labelElement?.parentElement ?? item : item).filter(Boolean);
        for (const node of sources) node.setAttribute("lima-lifted", "");
        // Give the drag image room for its shadow, and keep the pointer
        // where it was on the row.
        const [image, x, y] = dnd?.originalDragImageArgs ?? [];
        if (image && !image.limaRoom && !reducedMotion(win)) {
          image.limaRoom = true;
          image.style.padding = `${LIFT_ROOM}px`;
          image.style.boxSizing = "content-box";
          dnd.originalDragImageArgs = [image, x + LIFT_ROOM, y + LIFT_ROOM];
          event.dataTransfer.setDragImage(image, x + LIFT_ROOM, y + LIFT_ROOM);
        }
        this.lifted++;
      } catch (error) { Cu.reportError(error); }
    });

    // While a tab is held: folders open their icon, the broom and trash
    // react, and the rows at Zen's drop line part. Seen first, on the way
    // down (Zen stops it on the tab strip); LimaSidebarOrganize also calls
    // it before it claims a drop for itself.
    const over = event => {
      if (event.limaIconSeen || !isTabDrag(event)) return;
      event.limaIconSeen = true;
      const target = event.target;
      const nodes = new Set();
      const folder = target?.closest?.("zen-folder > .tab-group-label-container")?.parentElement;
      if (folder?.isZenFolder && !sources.includes(folder) && !sources.includes(folder.labelElement?.parentElement)) nodes.add(folder);
      const reactive = target?.closest?.(".lima-tabs-bar-clean, .lima-tabs-bar-button, [data-lima-drop-react]");
      if (reactive) nodes.add(reactive);
      setHover(nodes);
      if (reducedMotion(win)) return;
      const indicator = win.gZenPinnedTabManager?.dragIndicator;
      const line = indicator?.isConnected && indicator.checkVisibility?.() ? win.windowUtils.getBoundsWithoutFlushing(indicator) : null;
      if (!line?.width || folder) { setSlot(null, null, NaN); return; }
      const top = Math.round(line.top + line.height / 2);
      if (top === slot.top) return;
      const x = line.left + Math.min(24, line.width / 2);
      const rowAt = y => doc.elementFromPoint(x, y)?.closest?.(ROW);
      const above = rowAt(top - 6);
      const below = rowAt(top + 6);
      setSlot(above && above !== below ? above : null, below && below !== above ? below : null, top);
    };
    win.limaIconDragOver = over;
    win.addEventListener("dragover", over, true);

    // Settle: the rows that moved land.
    win.addEventListener("dragend", event => {
      const landed = sources.slice();
      const tabDrag = isTabDrag(event) || landed.length;
      clear();
      sources = [];
      if (!tabDrag || event.dataTransfer?.dropEffect === "none") return;
      win.requestAnimationFrame(() => win.requestAnimationFrame(() => {
        for (const node of landed) {
          const row = node.localName === "tab" ? node : node.closest?.(".tab-group-label-container") ?? node;
          if (!row.isConnected || row.closing) continue;
          if (dragMotion(win, row, "settle")) this.settled++;
        }
      }));
    }, true);
    win.addEventListener("drop", () => win.setTimeout(clear, MOTION.slot), true);

    paintLiveFolders(win);
    for (const name of ["TabGroupCreate", "TabGroupUpdate", "SSWindowRestored"]) win.addEventListener(name, () => paintLiveFolders(win));
  },
};
