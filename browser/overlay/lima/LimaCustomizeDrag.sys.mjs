/* Customize by dragging, without Customize mode.
 *
 * Press and drag any button in the sidebar's bottom bar, the top of the
 * sidebar or the toolbar, and drop it in another of those places (or
 * elsewhere in the same one). While you drag, every place it can go glows
 * with the signal light (ui/signal.sys.mjs, `glow`); places it can't go
 * stay as they are. The bottom bar itself moves too: drag it by its empty
 * space to the top of the sidebar, or back.
 *
 * It's built on CustomizableUI, Firefox's (and Zen's) own toolbar layout:
 * - Firefox's and Zen's buttons move between the three areas with
 *   `addWidgetToArea`, only where `canWidgetMoveToArea` allows, and
 *   CustomizableUI saves the layout as it always does.
 * - Lima's bar shortcuts (Notes, Downloads, History…) are CustomizableUI
 *   widgets too (`lima-shortcut-<id>`), placed in the top of the sidebar or
 *   the toolbar when you drop them there; the shortcut's own button moves
 *   into that item (LimaSidebar's paintRail), so it works the same. In the
 *   bar they stay in `lima.sidebar.shortcuts` (Settings → Appearance), and
 *   dropping one back puts it there, where you dropped it.
 * - The bar's place is `lima.sidebar.barPosition` ("bottom" or "top").
 *
 * The keyboard way: right-click (or Control-click, or the context menu key)
 * a button for Move To → Top of Sidebar, Bottom Bar or Toolbar; the bar's
 * own menu has Move Bar to Top of Sidebar (or Bottom). Under Reduce Motion
 * the glow is still and the button you drag doesn't animate.
 *
 * Motion (LimaSidebarMotion's drag motions): the button lifts as you pick
 * it up, takes the form of the place it's over (polish.css), the slot where
 * it will land opens, and it settles into place from where you let go.
 *
 * Out into space: drop a button well away from every place (over the page,
 * say) and it's removed: a Firefox or Zen button goes back to Customize's
 * palette, a Lima tool into More. While it's that far out the ghost fades
 * and shows a minus. One toast says so, with Undo. More itself can't be
 * removed (it holds the rest), and neither can anything Firefox marks as
 * fixed. Dropped a little outside a place, it just goes back.
 *
 * In from More: More lists every Lima tool that isn't showing; drag one out
 * of the menu onto the bar, the top of the sidebar or the toolbar, or choose
 * one that's only in More's "Add to the bar" list to put it back in the bar.
 *
 * Where things open (popupPosition, placePanel): a tool's menu or panel
 * opens from where the tool now sits, in that place's shape: above it in
 * the bottom bar, below it at the top of the sidebar and in the toolbar
 * (aligned to the nearer edge, as Firefox's own panels are). */

import { signal } from "resource://lima/ui/signal.sys.mjs";
import { dragMotion } from "resource://lima/LimaSidebarMotion.sys.mjs";
import { UTILITY_SHORTCUTS, utilityLayout } from "resource://lima-ui/sidebar-appearance.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  CustomizableUI: "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
export const BAR_PREF = "lima.sidebar.barPosition";
const SHORTCUTS_PREF = "lima.sidebar.shortcuts";
const PREFIX = "lima-shortcut-";
/** The three places, by key: the CustomizableUI area, and what to call it. */
export const PLACES = {
  top: { area: "zen-sidebar-top-buttons", label: "Top of Sidebar" },
  bar: { area: "zen-sidebar-foot-buttons", label: "Bottom Bar" },
  toolbar: { area: "nav-bar", label: "Toolbar" },
};
// A press becomes a drag after this many pixels.
const THRESHOLD = 5;
// A drop this far from every place removes what was dragged.
const SPACE = 28;
// Tools that can't be dropped out: More holds the rest.
const KEEP = new Set(["more"]);
// Items that never move this way: the address field and the spacers.
const FIXED = new Set(["urlbar-container", "vertical-spacer", "zen-workspaces-button", "lima-settings-button"]);

let widgetsMade = false;
const windows = new Set();

export const barAtTop = () => Services.prefs.getStringPref(BAR_PREF, "bottom") === "top";

/** The CustomizableUI widgets for Lima's shortcuts, made once. */
function makeWidgets() {
  if (widgetsMade) return;
  widgetsMade = true;
  const CUI = lazy.CustomizableUI;
  for (const [id, label] of Object.entries(UTILITY_SHORTCUTS)) {
    const widgetId = PREFIX + id;
    if (CUI.getWidget(widgetId)?.provider === CUI.PROVIDER_API) continue;
    CUI.createWidget({
      id: widgetId, type: "custom", label, tooltiptext: label, removable: true,
      onBuild(doc) {
        const item = doc.createXULElement("toolbaritem");
        item.id = widgetId;
        item.className = "lima-shortcut-item chromeclass-toolbar-additional";
        item.setAttribute("removable", "true");
        item.setAttribute("label", label);
        item.setAttribute("data-lima-shortcut-item", id);
        return item;
      },
    });
  }
  // A shortcut's item came or went: the window puts its button there, or back in the bar.
  CUI.addListener({
    onWidgetAfterDOMChange(node) {
      if (!node?.id?.startsWith(PREFIX)) return;
      const win = node.ownerGlobal;
      win?.setTimeout(() => win.limaPaintRail?.(), 0);
    },
  });
  Services.prefs.addObserver(BAR_PREF, () => { for (const win of windows) paintBar(win); });
}

/** The item holding shortcut `id` at the top of the sidebar or in the
 * toolbar, or null when it's in the bar. */
function placedShortcut(doc, id) {
  if (!widgetsMade) return null;
  const placement = lazy.CustomizableUI.getPlacementOfWidget(PREFIX + id);
  if (!placement || placement.area === PLACES.bar.area) return null;
  const node = doc.getElementById(PREFIX + id);
  return node?.isConnected && node.closest(`#${placement.area}`) ? node : null;
}

function placeOfArea(area) {
  return Object.keys(PLACES).find(key => PLACES[key].area === area) ?? null;
}

function paintBar(win) {
  win.document.documentElement.toggleAttribute("lima-bar-top", barAtTop());
}

/** What pressing on `node` would drag: a shortcut, a CustomizableUI item,
 * the bar itself, or null. */
function sourceOf(win, node) {
  const doc = win.document;
  // A tool in More's menu, dragged out of it.
  const listed = node?.closest?.("#lima-utility-menu > menuitem[data-lima-shortcut]");
  if (listed) {
    return { kind: "shortcut", id: listed.getAttribute("data-lima-shortcut"), node: listed, place: "more",
      icon: (listed.getAttribute("image") ?? "").replace("/icons/menu/", "/icons/") };
  }
  if (!node?.closest || node.closest("#lima-dock, #lima-music, menupopup, panel")) return null;
  const foot = doc.getElementById(PLACES.bar.area);
  const shortcut = node.closest("[data-lima-shortcut]");
  if (shortcut && (shortcut.closest(".lima-dock-rail") || shortcut.closest(".lima-shortcut-item"))) {
    const item = shortcut.closest(".lima-shortcut-item");
    return { kind: "shortcut", id: shortcut.dataset.limaShortcut, node: item ?? shortcut,
      place: item ? placeOfArea(lazy.CustomizableUI.getPlacementOfWidget(item.id)?.area) : "bar" };
  }
  // The outermost element with a placement in one of the three areas.
  for (let current = node; current && current !== doc.documentElement; current = current.parentNode) {
    if (!current.id || FIXED.has(current.id)) continue;
    const placement = lazy.CustomizableUI.getPlacementOfWidget(current.id);
    const place = placement && placeOfArea(placement.area);
    if (!place) continue;
    if (!lazy.CustomizableUI.isWidgetRemovable(current.id) || current.localName === "toolbarspring") return null;
    return { kind: "widget", id: current.id, node: current, place };
  }
  // The bar's own empty space (or the shortcuts row around its buttons).
  if (foot && (node === foot || node.classList?.contains("lima-dock-rail")) && foot.contains(node)) return { kind: "bar", node: foot };
  return null;
}

/** Where `drag` can go: [{ key, node }], lit while it's dragged. */
function targetsFor(win, drag) {
  const doc = win.document;
  if (drag.kind === "bar") return [{ key: barAtTop() ? "bar-bottom" : "bar-top", node: barSlot(win, !barAtTop()) }];
  const targets = [];
  for (const [key, { area }] of Object.entries(PLACES)) {
    const node = doc.getElementById(area);
    if (!node || !node.checkVisibility?.()) continue;
    if (drag.kind === "widget" && !lazy.CustomizableUI.canWidgetMoveToArea(drag.id, area)) continue;
    targets.push({ key, node });
  }
  return targets;
}

/** A strip where the bar can land: at the top of the sidebar or the bottom. */
function barSlot(win, top) {
  const doc = win.document;
  const foot = doc.getElementById(PLACES.bar.area);
  let slot = doc.getElementById("lima-bar-slot");
  if (!slot) {
    slot = doc.createElementNS(HTML, "div");
    slot.id = "lima-bar-slot";
    slot.setAttribute("aria-hidden", "true");
  }
  slot.toggleAttribute("data-top", top);
  if (slot.parentNode !== foot.parentNode) foot.parentNode.append(slot);
  slot.hidden = false;
  return slot;
}

/** The id in `area` that a drop at `x` goes before, or null for the end. */
function beforeIn(doc, area, x, self) {
  for (const id of lazy.CustomizableUI.getWidgetIdsInArea(area)) {
    if (id === self) continue;
    const node = doc.getElementById(id);
    const box = node?.getBoundingClientRect();
    if (!box?.width) continue;
    if (x < box.left + box.width / 2) return id;
  }
  return null;
}

function readShortcuts() {
  try { return JSON.parse(Services.prefs.getStringPref(SHORTCUTS_PREF, "{}")); } catch { return {}; }
}

/** Shortcut `id` into the bar, before the shortcut nearest `x`. */
function shortcutToBar(win, id, x) {
  const doc = win.document;
  const saved = readShortcuts();
  const rail = doc.querySelector(".lima-dock-rail");
  const shown = [...(rail?.children ?? [])].filter(node => node.dataset.limaShortcut && node.dataset.limaShortcut !== id);
  const before = x == null ? null : shown.find(node => { const box = node.getBoundingClientRect(); return x < box.left + box.width / 2; })?.dataset.limaShortcut ?? null;
  const ids = Object.keys(UTILITY_SHORTCUTS);
  let order = (Array.isArray(saved.order) ? saved.order.filter(item => ids.includes(item)) : []);
  // A layout never saved shows the defaults in their order.
  if (!order.length) order = shown.map(node => node.dataset.limaShortcut);
  order = order.filter(item => item !== id);
  const last = shown.at(-1)?.dataset.limaShortcut;
  const at = before ? order.indexOf(before) : last ? order.indexOf(last) + 1 : order.length;
  order.splice(at < 0 ? order.length : at, 0, id);
  for (const item of ids) if (!order.includes(item)) order.push(item);
  const hidden = (Array.isArray(saved.hidden) ? saved.hidden : ids.filter(item => !shown.some(node => node.dataset.limaShortcut === item) && item !== id))
    .filter(item => item !== id);
  if (lazy.CustomizableUI.getPlacementOfWidget(PREFIX + id)) lazy.CustomizableUI.removeWidgetFromArea(PREFIX + id);
  Services.prefs.setStringPref(SHORTCUTS_PREF, JSON.stringify({ order, hidden }));
}

/** What to call `drag` in its toast. */
function labelOf(doc, drag) {
  if (drag.kind === "shortcut") return UTILITY_SHORTCUTS[drag.id] ?? "Tool";
  const node = doc.getElementById(drag.id);
  return node?.getAttribute("label") || node?.getAttribute("tooltiptext") || lazy.CustomizableUI.getWidget(drag.id)?.label || "Button";
}

/** Whether `drag` may be dropped out into space. */
function removable(drag) {
  if (drag.kind === "bar" || drag.place === "more") return false;
  if (drag.kind === "shortcut") return !KEEP.has(drag.id);
  return !FIXED.has(drag.id) && lazy.CustomizableUI.isWidgetRemovable(drag.id);
}

/** Takes what `drag` holds out of its place. Returns a function that puts
 * it back where it was, or null when it can't go. */
function removeFrom(win, drag) {
  const CUI = lazy.CustomizableUI;
  if (!removable(drag)) return null;
  if (drag.kind === "widget") {
    const placement = CUI.getPlacementOfWidget(drag.id);
    if (!placement) return null;
    CUI.removeWidgetFromArea(drag.id);
    return () => CUI.addWidgetToArea(drag.id, placement.area, placement.position);
  }
  const widgetId = PREFIX + drag.id;
  const placement = CUI.getPlacementOfWidget(widgetId);
  const had = Services.prefs.prefHasUserValue(SHORTCUTS_PREF) ? Services.prefs.getStringPref(SHORTCUTS_PREF) : null;
  if (placement) CUI.removeWidgetFromArea(widgetId);
  const { order, hidden } = utilityLayout(readShortcuts());
  hidden.add(drag.id);
  Services.prefs.setStringPref(SHORTCUTS_PREF, JSON.stringify({ order, hidden: [...hidden] }));
  win.limaPaintRail?.();
  return () => {
    if (had == null) Services.prefs.clearUserPref(SHORTCUTS_PREF);
    else Services.prefs.setStringPref(SHORTCUTS_PREF, had);
    if (placement) CUI.addWidgetToArea(widgetId, placement.area, placement.position);
    win.limaPaintRail?.();
  };
}

/** Removes `drag` and says so, with Undo. Returns whether it went. */
function removeWithUndo(win, drag) {
  const label = labelOf(win.document, drag);
  const undo = removeFrom(win, drag);
  if (!undo) return false;
  lazy.showToast(win, { title: `${label} removed`, detail: drag.kind === "shortcut" ? "It's in More" : "It's in Customize Toolbar",
    undo: () => { undo(); LimaCustomizeDrag.restored++; } });
  LimaCustomizeDrag.removed++;
  return true;
}

/** "toolbar", "top" or "bar": the place `node` sits in now, or null. */
export function placeOf(node) {
  if (!node?.closest) return null;
  if (node.closest("#nav-bar")) return "toolbar";
  if (node.closest("#zen-sidebar-top-buttons")) return "top";
  if (node.closest("#zen-sidebar-foot-buttons, .lima-dock-rail")) return "bar";
  return null;
}

/** Where a XUL menu or panel anchored on `node` opens: above it in the
 * bottom bar (below it when the bar is at the top), below it at the top of
 * the sidebar, and below it in the toolbar, kept to the nearer edge. */
export function popupPosition(node) {
  const place = placeOf(node);
  if (place === "toolbar") {
    const win = node.ownerDocument.defaultView;
    const box = node.getBoundingClientRect();
    return box.left + box.width / 2 > win.innerWidth / 2 ? "after_end" : "after_start";
  }
  if (place === "top" || (place === "bar" && barAtTop())) return "after_start";
  return "before_start";
}

/** Lays an HTML panel that normally floats above the dock (Downloads) out
 * as a popover from `button` when the button sits at the top of the
 * sidebar or in the toolbar, kept inside the window; in the bar it goes
 * back into `home`. Sets `data-place` for its shape (polish.css). */
export function placePanel(panel, button, home) {
  const doc = panel.ownerDocument;
  const win = doc.defaultView;
  const place = placeOf(button) ?? "bar";
  panel.dataset.place = place;
  if (place === "bar" && !barAtTop()) {
    if (home && panel.parentNode !== home) home.prepend(panel);
    for (const side of ["left", "top", "right"]) panel.style.removeProperty(side);
    return place;
  }
  if (panel.parentNode !== doc.documentElement) doc.documentElement.append(panel);
  const box = button.getBoundingClientRect();
  const width = Math.min(340, win.innerWidth - 16);
  const left = box.left + box.width / 2 > win.innerWidth / 2 ? box.right - width : box.left;
  panel.style.left = `${Math.round(Math.max(8, Math.min(left, win.innerWidth - width - 8)))}px`;
  panel.style.top = `${Math.round(box.bottom + 6)}px`;
  panel.style.setProperty("inline-size", `${width}px`);
  return place;
}

/** Puts shortcut `id` back in the bar, at its end (More's "Add to the bar"). */
function restoreShortcut(win, id) {
  if (!Object.hasOwn(UTILITY_SHORTCUTS, id)) return false;
  shortcutToBar(win, id, null);
  win.limaPaintRail?.();
  return true;
}

/** Moves what `drag` holds to place `key` (at `x` when dropped there). */
function moveTo(win, drag, key, x = null) {
  const doc = win.document;
  const CUI = lazy.CustomizableUI;
  if (drag.kind === "bar") {
    Services.prefs.setStringPref(BAR_PREF, key === "bar-top" ? "top" : "bottom");
    return true;
  }
  const area = PLACES[key]?.area;
  if (!area) return false;
  if (drag.kind === "shortcut") {
    if (key === "bar") { shortcutToBar(win, drag.id, x); return true; }
    const widgetId = PREFIX + drag.id;
    const before = x == null ? null : beforeIn(doc, area, x, widgetId);
    const ids = CUI.getWidgetIdsInArea(area);
    CUI.addWidgetToArea(widgetId, area, before ? ids.indexOf(before) : undefined);
    win.limaPaintRail?.();
    return true;
  }
  if (!CUI.canWidgetMoveToArea(drag.id, area)) return false;
  const before = x == null ? null : beforeIn(doc, area, x, drag.id);
  const ids = CUI.getWidgetIdsInArea(area);
  CUI.addWidgetToArea(drag.id, area, before ? ids.indexOf(before) : undefined);
  return true;
}

function attachDrag(win) {
  const doc = win.document;
  let press = null;
  let drag = null;

  function start(event) {
    drag = { ...press, targets: targetsFor(win, press) };
    press = null;
    // Out of More: the menu closes and the tool comes with the pointer.
    if (drag.place === "more") drag.node.closest("menupopup")?.hidePopup();
    drag.ends = drag.targets.map(target => signal(target.node, "glow", { until: () => !drag }));
    for (const target of drag.targets) target.node.setAttribute("lima-drop-target", target.key);
    doc.documentElement.setAttribute("lima-customize-drag", drag.kind);
    drag.node.setAttribute("lima-dragging", "true");
    const ghost = doc.createElementNS(HTML, "div");
    ghost.id = "lima-drag-ghost";
    ghost.setAttribute("aria-hidden", "true");
    const fromMore = drag.place === "more";
    const box = fromMore ? new win.DOMRect(drag.x - 14, drag.y - 14, 28, 28) : drag.node.getBoundingClientRect();
    const copy = drag.kind === "bar" || fromMore ? doc.createElementNS(HTML, fromMore ? "button" : "div") : drag.node.cloneNode(true);
    if (fromMore) {
      const icon = doc.createElementNS(HTML, "span");
      icon.className = "lima-glyph";
      if (drag.icon) icon.style.maskImage = `url("${drag.icon}")`;
      copy.append(icon);
    }
    for (const node of [copy, ...copy.querySelectorAll("[id]")]) node.removeAttribute?.("id");
    if (drag.kind === "bar") copy.className = "lima-drag-bar";
    ghost.append(copy);
    Object.assign(ghost.style, { width: `${box.width}px`, height: `${box.height}px` });
    // Held where you pressed it, however far the pointer went before the drag began.
    drag.offset = { x: drag.x - box.left, y: drag.y - box.top };
    drag.ghost = ghost;
    ghost.dataset.place = fromMore ? "bar" : drag.place ?? "bar";
    doc.documentElement.append(ghost);
    follow(event);
    dragMotion(win, ghost, "lift");
  }

  /** Opens the slot where a drop at `x` over `target` would land. */
  function openSlot(target, x) {
    let before = null, end = null;
    if (target && drag.kind !== "bar") {
      if (target.key === "bar") {
        const rail = doc.querySelector(".lima-dock-rail");
        const shown = [...(rail?.children ?? [])].filter(node => node !== drag.node && node.dataset?.limaShortcut);
        before = shown.find(node => { const box = node.getBoundingClientRect(); return x < box.left + box.width / 2; }) ?? null;
        end = before ? null : rail;
      } else {
        const area = PLACES[target.key]?.area;
        const id = area ? beforeIn(doc, area, x, drag.kind === "shortcut" ? PREFIX + drag.id : drag.id) : null;
        before = id ? doc.getElementById(id) : null;
        end = before ? null : doc.getElementById(area === "nav-bar" ? "nav-bar-customization-target" : area);
      }
    }
    if (drag.slotBefore !== before) { drag.slotBefore?.removeAttribute("lima-slot-before"); before?.setAttribute("lima-slot-before", ""); }
    if (drag.slotEnd !== end) { drag.slotEnd?.removeAttribute("lima-slot-end"); end?.setAttribute("lima-slot-end", ""); }
    drag.slotBefore = before;
    drag.slotEnd = end;
  }

  function hit(event) {
    return drag?.targets.find(({ node }) => {
      const box = node.getBoundingClientRect();
      return event.clientX >= box.left - 6 && event.clientX <= box.right + 6 && event.clientY >= box.top - 6 && event.clientY <= box.bottom + 6;
    }) ?? null;
  }

  /** Whether the pointer is well away from every place. */
  function far(event) {
    return drag.targets.every(({ node }) => {
      const box = node.getBoundingClientRect();
      return event.clientX < box.left - SPACE || event.clientX > box.right + SPACE || event.clientY < box.top - SPACE || event.clientY > box.bottom + SPACE;
    });
  }

  function follow(event) {
    drag.ghost.style.transform = `translate(${event.clientX - drag.offset.x}px, ${event.clientY - drag.offset.y}px)`;
    const over = hit(event);
    for (const target of drag.targets) target.node.toggleAttribute("lima-drop-over", target === over);
    // Far out in space, letting go removes it.
    const out = !over && removable(drag) && far(event);
    if (drag.ghost.hasAttribute("data-remove") !== out) drag.ghost.toggleAttribute("data-remove", out);
    // The ghost takes the form of the place it's over.
    const place = over?.key && PLACES[over.key] ? over.key : drag.place && PLACES[drag.place] ? drag.place : "bar";
    if (drag.ghost.dataset.place !== place) drag.ghost.dataset.place = place;
    openSlot(over, event.clientX);
  }

  function finish(event, cancelled = false) {
    const current = drag;
    const over = !cancelled && event ? hit(event) : null;
    const out = !cancelled && event && !over && removable(current) && far(event);
    drag = null;
    for (const end of current.ends) end();
    for (const target of current.targets) { target.node.removeAttribute("lima-drop-target"); target.node.removeAttribute("lima-drop-over"); }
    doc.documentElement.removeAttribute("lima-customize-drag");
    current.node.removeAttribute("lima-dragging");
    current.slotBefore?.removeAttribute("lima-slot-before");
    current.slotEnd?.removeAttribute("lima-slot-end");
    const letGo = current.ghost.getBoundingClientRect();
    current.ghost.remove();
    const slot = doc.getElementById("lima-bar-slot");
    if (slot) slot.hidden = true;
    if (out) {
      try { removeWithUndo(win, current); } catch (error) { console.error("Lima: customize drag", error); }
    } else if (over) {
      try { moveTo(win, current, over.key, event.clientX); } catch (error) { console.error("Lima: customize drag", error); }
      // It settles into its new place from where it was let go.
      win.requestAnimationFrame(() => {
        const landed = current.kind === "shortcut" ? doc.querySelector(`[data-lima-shortcut="${win.CSS.escape(current.id)}"]`)
          : current.kind === "widget" ? doc.getElementById(current.id) : null;
        if (landed?.isConnected) { dragMotion(win, landed, "settle", { from: letGo }); LimaCustomizeDrag.settled++; }
      });
    }
    // The press that ended the drag isn't also a click on what's under it.
    const swallow = clicked => { clicked.preventDefault(); clicked.stopPropagation(); };
    win.addEventListener("click", swallow, { capture: true, once: true });
    win.setTimeout(() => win.removeEventListener("click", swallow, { capture: true }), 400);
  }

  win.addEventListener("mousedown", event => {
    if (event.button !== 0 || drag || doc.documentElement.hasAttribute("customizing")) return;
    const source = sourceOf(win, event.target);
    press = source ? { ...source, x: event.clientX, y: event.clientY } : null;
  }, true);
  win.addEventListener("mousemove", event => {
    if (drag) { follow(event); event.preventDefault(); return; }
    if (!press) return;
    if (!(event.buttons & 1)) { press = null; return; }
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < THRESHOLD) return;
    start(event);
    event.preventDefault();
  }, true);
  win.addEventListener("mouseup", event => {
    press = null;
    if (!drag) return;
    event.preventDefault();
    event.stopPropagation();
    finish(event);
  }, true);
  win.addEventListener("keydown", event => {
    if (drag && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(null, true); }
  }, true);
  win.addEventListener("blur", () => { press = null; if (drag) finish(null, true); });
}

/** Move To in the toolbar's menu: the keyboard way to do the same. */
function attachMenu(win) {
  const doc = win.document;
  const menu = doc.getElementById("toolbar-context-menu");
  if (!menu || doc.getElementById("lima-move-to")) return;
  const separator = doc.createXULElement("menuseparator");
  separator.id = "lima-move-to-separator";
  const moveMenu = doc.createXULElement("menu");
  moveMenu.id = "lima-move-to";
  moveMenu.setAttribute("label", "Move To");
  const list = doc.createXULElement("menupopup");
  list.id = "lima-move-to-list";
  moveMenu.append(list);
  for (const [key, { label }] of Object.entries(PLACES)) {
    const item = doc.createXULElement("menuitem");
    item.id = `lima-move-to-${key}`;
    item.setAttribute("label", label);
    item.addEventListener("command", () => { if (menu.limaSource) moveTo(win, menu.limaSource, key); });
    list.append(item);
  }
  const moveBar = doc.createXULElement("menuitem");
  moveBar.id = "lima-move-bar";
  moveBar.addEventListener("command", () => Services.prefs.setStringPref(BAR_PREF, barAtTop() ? "bottom" : "top"));
  menu.append(separator, moveMenu, moveBar);
  menu.addEventListener("popupshowing", event => {
    if (event.target !== menu) return;
    const trigger = menu.triggerNode;
    const source = sourceOf(win, trigger);
    menu.limaSource = source?.kind === "bar" ? null : source;
    moveMenu.hidden = !menu.limaSource;
    for (const [key, { area }] of Object.entries(PLACES)) {
      const item = doc.getElementById(`lima-move-to-${key}`);
      item.disabled = !source || source.place === key || (source.kind === "widget" && !lazy.CustomizableUI.canWidgetMoveToArea(source.id, area));
    }
    const inBar = !!trigger?.closest?.(`#${PLACES.bar.area}`);
    moveBar.hidden = !inBar;
    moveBar.setAttribute("label", barAtTop() ? "Move Bar to Bottom of Sidebar" : "Move Bar to Top of Sidebar");
    separator.hidden = moveMenu.hidden && moveBar.hidden;
  });
}

export const LimaCustomizeDrag = {
  PLACES,
  /** Drops that settled into place, tools dropped out into space and ones
   * Undo put back, for the packaged check. */
  settled: 0,
  removed: 0,
  restored: 0,
  placeOf,
  popupPosition,
  placePanel,
  restoreShortcut,
  /** For tests: drop a shortcut or button by id out into space, as a drag would. */
  remove(win, id) {
    const shortcut = id.startsWith(PREFIX) ? id.slice(PREFIX.length) : Object.hasOwn(UTILITY_SHORTCUTS, id) ? id : null;
    const place = placeOfArea(lazy.CustomizableUI.getPlacementOfWidget(shortcut ? PREFIX + shortcut : id)?.area);
    return removeWithUndo(win, shortcut ? { kind: "shortcut", id: shortcut, place: place ?? "bar" } : { kind: "widget", id, place });
  },
  install(win) {
    if (windows.has(win)) return;
    makeWidgets();
    windows.add(win);
    paintBar(win);
    attachDrag(win);
    attachMenu(win);
    win.addEventListener("unload", () => windows.delete(win), { once: true });
  },
  placedShortcut,
  /** For tests and Lima Search: move a shortcut or button by id to "top", "bar" or "toolbar". */
  move(win, id, key) {
    const shortcut = id.startsWith(PREFIX) ? id.slice(PREFIX.length) : Object.hasOwn(UTILITY_SHORTCUTS, id) ? id : null;
    const place = placeOfArea(lazy.CustomizableUI.getPlacementOfWidget(shortcut ? PREFIX + shortcut : id)?.area);
    return moveTo(win, shortcut ? { kind: "shortcut", id: shortcut, place: place ?? "bar" } : { kind: "widget", id, place }, key);
  },
};
