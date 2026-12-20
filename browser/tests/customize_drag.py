#!/usr/bin/env python3
"""Customize by dragging (LimaCustomizeDrag) in a packaged Lima.

With real mouse events in the browser window:
- the Notes shortcut is dragged from the bottom bar to the toolbar: while it
  moves, the top of the sidebar, the bottom bar and the toolbar glow with the
  signal light and the tabs don't; dropped, it's a CustomizableUI item in the
  toolbar that still opens Notes;
- Zen's compact-mode button is dragged from the top of the sidebar to the
  bottom bar;
- the bar itself is dragged by its empty space to the top of the sidebar:
  only the place at the top glows (not the toolbar);
- the keyboard way: the toolbar menu's Move To → Top of Sidebar moves History;
- after a restart everything is where it was left, and Notes drags back into
  the bar;
- under Reduce Motion the glow is still;
- dropped out over the page, Notes and Zen's compact-mode button are
  removed with an Undo toast, and Undo puts them back; More can't be
  dropped out;
- More lists a removed tool under "Add to the bar" (and its own tools as
  draggable items), and choosing it puts it back;
- moved to the toolbar, More's menu and the Downloads panel open below
  their buttons; in the bar, above.

  python3 browser/tests/customize_drag.py build/Lima.app
"""
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima, run_script

COMMON = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0] ?? {};
const { CustomizableUI } = ChromeUtils.importESModule("moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const mouse = (type, x, y, buttons = 1) => window.synthesizeMouseEvent(type, x, y, { button: 0, buttons, clickCount: 1 },
  { toWindow: true, isDOMEventSynthesized: false });
const center = node => { const box = node.getBoundingClientRect(); return [box.left + box.width / 2, box.top + box.height / 2]; };
const placement = id => CustomizableUI.getPlacementOfWidget(id)?.area ?? null;
const glowing = () => ["zen-sidebar-top-buttons", "zen-sidebar-foot-buttons", "nav-bar", "lima-bar-slot", "tabbrowser-tabs"]
  .filter(id => document.getElementById(id)?.getAttribute("lima-signal") === "glow");
/** Presses on `from`, moves in steps to `to` ([x, y]), reports what glowed halfway, and drops. */
async function dragTo(from, to) {
  const [x, y] = Array.isArray(from) ? from : center(from);
  mouse("mousedown", x, y);
  // A quick flick: the first move is long, past the drag's threshold at once.
  const steps = 12;
  let during = null;
  for (let i = 1; i <= steps; i++) {
    mouse("mousemove", x + (to[0] - x) * i / steps, y + (to[1] - y) * i / steps);
    await wait(16);
    if (i === Math.round(steps / 2)) {
      // What you drag stays where you hold it: under the pointer, at the point you pressed.
      const ghost = document.getElementById("lima-drag-ghost")?.getBoundingClientRect();
      const px = x + (to[0] - x) * i / steps, py = y + (to[1] - y) * i / steps;
      const held = !ghost || (px >= ghost.left - 1 && px <= ghost.right + 1 && py >= ghost.top - 1 && py <= ghost.bottom + 1);
      during = { glowing: glowing(), dragging: document.documentElement.getAttribute("lima-customize-drag"), held };
    }
  }
  const over = glowing().filter(id => document.getElementById(id).hasAttribute("lima-drop-over"));
  mouse("mouseup", to[0], to[1], 0);
  await wait(300);
  return { during, over, after: glowing() };
}
/** Lima Search may be open over the window at launch (a new tab opens it). */
async function closeSearch() {
  const input = document.getElementById("lima-search-input");
  if (input?.checkVisibility?.()) input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(400);
}
const run = task => task().then(done, error => done({ error: String(error), stack: error.stack }));
"""

FIRST = COMMON + r"""
run(async () => {
  await wait(1500);
  await closeSearch();
  const results = {};
  const nav = document.getElementById("nav-bar");
  const notes = document.querySelector('.lima-dock-rail [data-lima-shortcut="notes"]');
  if (!notes) throw new Error("No Notes shortcut in the bar");
  // Drop it just after the forward button.
  const forward = document.getElementById("forward-button").getBoundingClientRect();
  results.notes = await dragTo(notes, [forward.right + 4, forward.top + forward.height / 2]);
  results.notes.placement = placement("lima-shortcut-notes");
  results.notes.inToolbar = !!document.querySelector('#nav-bar [data-lima-shortcut="notes"]');
  results.notes.inBar = !!document.querySelector('.lima-dock-rail [data-lima-shortcut="notes"]');
  results.notes.afterForward = CustomizableUI.getWidgetIdsInArea("nav-bar").indexOf("lima-shortcut-notes")
    === CustomizableUI.getWidgetIdsInArea("nav-bar").indexOf("forward-button") + 1;
  // It still opens Notes.
  const tabs = gBrowser.tabs.length;
  document.querySelector('#nav-bar [data-lima-shortcut="notes"]')?.click();
  await wait(800);
  results.notes.opens = gBrowser.tabs.length > tabs || gBrowser.selectedBrowser.currentURI.spec.startsWith("about:lima");

  // Zen's compact-mode button from the top of the sidebar to the bottom bar.
  const compact = document.getElementById("zen-toggle-compact-mode");
  const foot = document.getElementById("zen-sidebar-foot-buttons").getBoundingClientRect();
  results.compact = await dragTo(compact, [foot.left + 6, foot.top + foot.height / 2]);
  results.compact.placement = placement("zen-toggle-compact-mode");

  // The bar itself, by its empty space, to the top of the sidebar.
  const footNode = document.getElementById("zen-sidebar-foot-buttons");
  const box = footNode.getBoundingClientRect();
  let empty = null;
  for (let x = box.right - 3; x > box.left && !empty; x -= 3) {
    const y = box.top + box.height / 2;
    const at = document.elementFromPoint(x, y);
    if (at === footNode || at?.classList?.contains("lima-dock-rail")) empty = [x, y];
  }
  if (!empty) throw new Error("No empty space in the bar to drag it by");
  mouse("mousedown", ...empty);
  mouse("mousemove", empty[0], empty[1] - 20);
  await wait(50);
  const slot = document.getElementById("lima-bar-slot");
  const slotBox = slot?.getBoundingClientRect();
  results.bar = { during: { glowing: glowing(), dragging: document.documentElement.getAttribute("lima-customize-drag"), slotTop: slotBox?.top ?? null } };
  if (slotBox) {
    for (let i = 1; i <= 8; i++) { mouse("mousemove", empty[0] + (slotBox.left + 20 - empty[0]) * i / 8, empty[1] + (slotBox.top + slotBox.height / 2 - empty[1]) * i / 8); await wait(16); }
    mouse("mouseup", slotBox.left + 20, slotBox.top + slotBox.height / 2, 0);
  } else mouse("mouseup", ...empty, 0);
  await wait(300);
  results.bar.pref = Services.prefs.getStringPref("lima.sidebar.barPosition", "bottom");
  results.bar.attribute = document.documentElement.hasAttribute("lima-bar-top");
  const top = document.getElementById("zen-sidebar-top-buttons").getBoundingClientRect();
  results.bar.nearTop = footNode.getBoundingClientRect().top < window.innerHeight / 3;

  // The keyboard way: Move To in the toolbar menu.
  const history = document.querySelector('.lima-dock-rail [data-lima-shortcut="history"]');
  const menu = document.getElementById("toolbar-context-menu");
  const shown = new Promise(resolve => menu.addEventListener("popupshown", resolve, { once: true }));
  const [hx, hy] = center(history);
  for (const type of ["mousedown", "contextmenu", "mouseup"]) {
    window.synthesizeMouseEvent(type, hx, hy, { button: 2, buttons: type === "mouseup" ? 0 : 2, clickCount: 1 }, { toWindow: true, isDOMEventSynthesized: false });
  }
  await Promise.race([shown, wait(2000)]);
  const item = document.getElementById("lima-move-to-top");
  results.menu = { open: menu.state, moveTo: !document.getElementById("lima-move-to")?.hidden, barItem: document.getElementById("lima-move-bar")?.getAttribute("label"),
    bottomDisabled: document.getElementById("lima-move-to-bar")?.disabled };
  item?.doCommand();
  menu.hidePopup();
  await wait(300);
  results.menu.placement = placement("lima-shortcut-history");
  results.menu.inTop = !!document.querySelector('#zen-sidebar-top-buttons [data-lima-shortcut="history"]');
  return results;
});
"""

AFTER_RESTART = COMMON + r"""
run(async () => {
  await wait(2000);
  await closeSearch();
  const results = {
    notes: placement("lima-shortcut-notes"), notesInToolbar: !!document.querySelector('#nav-bar [data-lima-shortcut="notes"]'),
    history: placement("lima-shortcut-history"), historyInTop: !!document.querySelector('#zen-sidebar-top-buttons [data-lima-shortcut="history"]'),
    compact: placement("zen-toggle-compact-mode"), barTop: document.documentElement.hasAttribute("lima-bar-top"),
  };
  // Reduce Motion: the glow holds still while dragging.
  Services.prefs.setIntPref("ui.prefersReducedMotion", 1);
  await wait(200);
  const notes = document.querySelector('#nav-bar [data-lima-shortcut="notes"]');
  const rail = document.querySelector(".lima-dock-rail");
  const railBox = rail.getBoundingClientRect();
  const [x, y] = center(notes);
  mouse("mousedown", x, y);
  for (let i = 1; i <= 6; i++) { mouse("mousemove", x + (railBox.left + 4 - x) * i / 6, y + (railBox.top + railBox.height / 2 - y) * i / 6); await wait(16); }
  const glow = document.getElementById("nav-bar");
  results.reducedAnimations = glow.getAnimations().filter(animation => animation.animationName === "lima-signal-glow-in").map(animation => animation.playState);
  results.reducedGlowing = glowing();
  mouse("mouseup", railBox.left + 4, railBox.top + railBox.height / 2, 0);
  await wait(300);
  Services.prefs.clearUserPref("ui.prefersReducedMotion");
  results.back = { placement: placement("lima-shortcut-notes"), inBar: !!document.querySelector('.lima-dock-rail [data-lima-shortcut="notes"]'),
    first: rail.firstElementChild?.dataset.limaShortcut, saved: JSON.parse(Services.prefs.getStringPref("lima.sidebar.shortcuts", "{}")) };
  return results;
});
"""

SPACE_AND_MORE = COMMON + r"""
run(async () => {
  await closeSearch();
  const { LimaCustomizeDrag } = ChromeUtils.importESModule("resource://lima/LimaCustomizeDrag.sys.mjs");
  Services.prefs.setStringPref("lima.sidebar.barPosition", "bottom");
  await wait(300);
  const results = {};
  const undoLast = async text => {
    const toast = [...document.querySelectorAll("#lima-toasts .lima-toast")].find(node => node.textContent.includes(text));
    toast?.querySelector(".lima-toast-undo")?.click();
    await wait(400);
    return !!toast;
  };
  const inBar = id => !!document.querySelector(`.lima-dock-rail [data-lima-shortcut="${id}"]`);
  const space = [window.innerWidth * 0.62, window.innerHeight * 0.55];
  // Notes out into space.
  const notes = document.querySelector('.lima-dock-rail [data-lima-shortcut="notes"]');
  const [x, y] = center(notes);
  mouse("mousedown", x, y);
  for (let i = 1; i <= 10; i++) { mouse("mousemove", x + (space[0] - x) * i / 10, y + (space[1] - y) * i / 10); await wait(16); }
  const marked = document.getElementById("lima-drag-ghost")?.hasAttribute("data-remove");
  mouse("mouseup", ...space, 0);
  await wait(400);
  const hidden = JSON.parse(Services.prefs.getStringPref("lima.sidebar.shortcuts", "{}")).hidden ?? [];
  results.notesOut = { marked, gone: !inBar("notes") && hidden.includes("notes"), toast: await undoLast("Notes removed"), back: inBar("notes") };
  // Zen's compact-mode button (in the bar since the first run) out and back.
  const compact = document.getElementById("zen-toggle-compact-mode");
  results.compactOut = { before: placement("zen-toggle-compact-mode") };
  if (compact?.checkVisibility()) {
    await dragTo(compact, space);
    results.compactOut.after = placement("zen-toggle-compact-mode");
    results.compactOut.toast = await undoLast("removed");
    results.compactOut.back = placement("zen-toggle-compact-mode");
  }
  // A drop just outside a place only goes back.
  const rail = document.querySelector(".lima-dock-rail").getBoundingClientRect();
  const history = document.querySelector('[data-lima-shortcut="history"]');
  const near = [rail.left + rail.width / 2, rail.top - 16];
  const before = placement("lima-shortcut-history");
  await dragTo(document.querySelector('.lima-dock-rail [data-lima-shortcut="more"]'), space);
  results.moreKept = inBar("more");
  if (history) await dragTo(history, near);
  results.nearKept = !!history && placement("lima-shortcut-history") === before && !!document.querySelector('[data-lima-shortcut="history"]');
  // More lists what you took out, and choosing it puts it back.
  LimaCustomizeDrag.remove(window, "notes");
  await wait(200);
  const more = document.querySelector('.lima-dock-rail [data-lima-shortcut="more"]');
  const menu = document.getElementById("lima-utility-menu");
  const shown = new Promise(resolve => menu.addEventListener("popupshown", resolve, { once: true }));
  more.click();
  await Promise.race([shown, wait(2000)]);
  const items = [...menu.children];
  const back = items.find(item => item.getAttribute("data-lima-shortcut") === "notes");
  const moreBox = more.getBoundingClientRect(), menuBox = menu.getBoundingClientRect();
  results.more = { addHeading: items.some(item => item.getAttribute("label") === "Add to the bar"), listed: !!back,
    draggable: items.filter(item => item.hasAttribute("data-lima-shortcut")).length >= 6, above: menuBox.bottom <= moreBox.top + 2,
    position: LimaCustomizeDrag.popupPosition(more) };
  back?.doCommand();
  menu.hidePopup();
  await wait(300);
  results.more.restored = inBar("notes");
  // In the toolbar, More's menu and Downloads open below their buttons.
  LimaCustomizeDrag.move(window, "more", "toolbar");
  LimaCustomizeDrag.move(window, "downloads", "toolbar");
  await wait(400);
  const moreThere = document.querySelector('#nav-bar [data-lima-shortcut="more"]');
  const downloads = document.querySelector('#nav-bar [data-lima-shortcut="downloads"]');
  results.toolbar = { more: LimaCustomizeDrag.popupPosition(moreThere), place: LimaCustomizeDrag.placeOf(downloads) };
  window.limaDownloads.toggle(true);
  await wait(300);
  const panel = window.limaDownloads.panel, panelBox = panel.getBoundingClientRect(), buttonBox = downloads.getBoundingClientRect();
  results.toolbar.panel = { place: panel.dataset.place, below: panelBox.top >= buttonBox.bottom, inside: panelBox.right <= window.innerWidth && panelBox.left >= 0 };
  window.limaDownloads.toggle(false);
  LimaCustomizeDrag.move(window, "downloads", "bar");
  LimaCustomizeDrag.move(window, "more", "bar");
  await wait(300);
  window.limaDownloads.toggle(true);
  await wait(200);
  results.toolbar.home = window.limaDownloads.panel.dataset.place;
  window.limaDownloads.toggle(false);
  return results;
});
"""


def check(failures, ok, label):
    print(("ok   " if ok else "FAIL ") + label)
    if not ok:
        failures.append(label)


def main(app):
    failures = []
    with tempfile.TemporaryDirectory(prefix="lima-customize-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            first = run_script(lima.send, "chrome", FIRST)
            print(json.dumps(first, indent=2))
            if "error" in first:
                raise RuntimeError(first)
            notes = first["notes"]
            check(failures, notes["during"].get("held") is True, f"the button you drag stays under the pointer ({notes['during']})")
            check(failures, set(notes["during"]["glowing"]) == {"zen-sidebar-top-buttons", "zen-sidebar-foot-buttons", "nav-bar"},
                  f"dragging a shortcut lights the top, the bar and the toolbar, and not the tabs ({notes['during']})")
            check(failures, notes["over"] == ["nav-bar"], "the toolbar is the place under the pointer")
            check(failures, notes["after"] == [], "the glow ends with the drop")
            check(failures, notes["placement"] == "nav-bar" and notes["inToolbar"] and not notes["inBar"], "Notes dropped in the toolbar is a toolbar item")
            check(failures, notes["afterForward"], "it landed where it was dropped (after Forward)")
            check(failures, notes["opens"], "the moved Notes button still opens Notes")
            compact = first["compact"]
            check(failures, "zen-sidebar-foot-buttons" in compact["during"]["glowing"], f"Zen's compact-mode button can go to the bar ({compact['during']})")
            check(failures, compact["placement"] == "zen-sidebar-foot-buttons", "Zen's compact-mode button moved to the bottom bar")
            bar = first["bar"]
            check(failures, bar["during"]["glowing"] == ["lima-bar-slot"] and bar["during"]["dragging"] == "bar",
                  f"dragging the bar lights only the place at the top, not the toolbar ({bar['during']})")
            check(failures, bar["pref"] == "top" and bar["attribute"] and bar["nearTop"], "the bar moved to the top of the sidebar")
            menu = first["menu"]
            check(failures, menu["moveTo"] and menu["bottomDisabled"], f"the toolbar menu offers Move To for a bar shortcut ({menu})")
            check(failures, menu["barItem"] == "Move Bar to Bottom of Sidebar", "the bar's menu offers to move it back")
            check(failures, menu["placement"] == "zen-sidebar-top-buttons" and menu["inTop"], "Move To → Top of Sidebar moved History")

            lima.quit()
            lima.start()
            after = run_script(lima.send, "chrome", AFTER_RESTART)
            print(json.dumps(after, indent=2))
            if "error" in after:
                raise RuntimeError(after)
            check(failures, after["notes"] == "nav-bar" and after["notesInToolbar"], "after a restart Notes is still in the toolbar")
            check(failures, after["history"] == "zen-sidebar-top-buttons" and after["historyInTop"], "after a restart History is still at the top")
            check(failures, after["compact"] == "zen-sidebar-foot-buttons", "after a restart Zen's button is still in the bar")
            check(failures, after["barTop"], "after a restart the bar is still at the top")
            check(failures, "nav-bar" in after["reducedGlowing"] and after["reducedAnimations"] in ([], ["finished"]),
                  f"under Reduce Motion the places glow without animating ({after['reducedAnimations']})")
            back = after["back"]
            check(failures, back["placement"] is None and back["inBar"] and back["first"] == "notes", f"Notes dragged back into the bar, first ({back})")

            space = run_script(lima.send, "chrome", SPACE_AND_MORE)
            print(json.dumps(space, indent=2))
            if "error" in space:
                raise RuntimeError(space)
            out = space["notesOut"]
            check(failures, out["marked"] and out["gone"] and out["toast"] and out["back"], f"Notes dropped into space is removed, and Undo brings it back ({out})")
            compact = space["compactOut"]
            check(failures, compact.get("after") is None and compact.get("toast") and compact.get("back") == compact["before"],
                  f"Zen's button dropped into space is removed, and Undo puts it back ({compact})")
            check(failures, space["moreKept"], "More can't be dropped out")
            check(failures, space["nearKept"], "a drop just outside a place changes nothing")
            more = space["more"]
            check(failures, more["addHeading"] and more["listed"] and more["draggable"] and more["restored"],
                  f"More lists a removed tool under Add to the bar and puts it back ({more})")
            check(failures, more["above"] and more["position"] == "before_start", "More's menu opens above it in the bottom bar")
            toolbar = space["toolbar"]
            check(failures, toolbar["more"] in ("after_start", "after_end") and toolbar["place"] == "toolbar", f"in the toolbar, More opens below it ({toolbar})")
            check(failures, toolbar["panel"]["place"] == "toolbar" and toolbar["panel"]["below"] and toolbar["panel"]["inside"],
                  "in the toolbar, Downloads opens as a popover below its button")
            check(failures, toolbar["home"] == "bar", "back in the bar, Downloads opens above the dock again")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    if failures:
        print("\n".join(["", "Failed:"] + failures))
        sys.exit(1)
    print("customize by dragging: all checks passed")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
