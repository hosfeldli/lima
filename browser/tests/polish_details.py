#!/usr/bin/env python3
"""Round 8's icons in motion and in place (D2) and the twenty finishing
details (D3), in a packaged Lima with 100 tabs, against local pages.

D2: a folder's icon opens while a tab is held over it and closes when it
leaves; the broom leans and the trash lifts its lid; a live folder wears the
live folder icon; tab rows lift (dimmed, with a drag image that has room for
its shadow), the rows at Zen's drop line part, and the row settles; a button
dragged to the toolbar lifts, takes the toolbar's form while over it, opens
a slot and settles where it lands; buttons take the form of their place.

D3, one check each: favicon optical sizing (measured once, cached), the
scroll-edge fade, the selected-row glide (120 ms, ends exactly on the row),
× only on hover or the selected row, folder depth by spacing with a hover
guide, middle truncation, tabular numerals, theme-tuned text weight, tinted
hairlines, resting lime, the 40 ms hover delay, the 0.97 press scale, the
spinner in the favicon's spot, the 100 ms icon crossfade, the page frame's
radius, shadows only where layers overlap, the toolbar tint's 150 ms ease,
Lima Search growing from its trigger, "l." empty states and the arrow
cursor on sidebar rows.

Frame time: on a 100-tab sidebar, a pointer sweep (the hover delay), tab
switches (the glide) and icon changes (the crossfade) are timed with the
details on and off, interleaved; with them on, the slow frames must not
grow.

  python3 browser/tests/polish_details.py build/Lima.app
"""
import http.server
import json
from pathlib import Path
import statistics
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script
from browser_parity import COMMON


class Pages(http.server.BaseHTTPRequestHandler):
    """/p?t=<title>&icon=<kind> pages; /i/<kind>.svg icons drawn at known sizes."""
    ICONS = {
        "padded": '<rect x="10" y="10" width="12" height="12" rx="2" fill="#2a7"/>',
        "full": '<rect width="32" height="32" fill="#c33"/>',
        "circle": '<circle cx="16" cy="16" r="16" fill="#36c"/>',
    }

    def do_GET(self):
        from urllib.parse import parse_qs, urlsplit
        import html
        if self.path.startswith("/i/"):
            kind = self.path[3:].split(".")[0]
            body = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32">'
                    f'{self.ICONS.get(kind, "")}</svg>').encode()
            self.send_response(200)
            self.send_header("Content-Type", "image/svg+xml")
            self.end_headers()
            self.wfile.write(body)
            return
        query = parse_qs(urlsplit(self.path).query)
        title = html.escape(query.get("t", ["Page"])[0])
        icon = query.get("icon", [""])[0]
        link = f'<link rel="icon" href="/i/{icon}.svg">' if icon else '<link rel="icon" href="data:,">'
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(f"<!doctype html><title>{title}</title>{link}<p>{title}".encode())

    def log_message(self, *_):
        pass


PRELUDE = COMMON + r"""
const args = arguments[0];
const T = (window.limaTest ??= {});
const style = (node, prop, pseudo = null) => node ? getComputedStyle(node, pseudo).getPropertyValue(prop).trim() : null;
const at = (path, title, icon = "") => `${args.base}/${path}?t=${encodeURIComponent(title)}&icon=${icon}`;
const { LimaPolish } = ChromeUtils.importESModule("resource://lima/LimaPolish.sys.mjs");
const { LimaIconMotion } = ChromeUtils.importESModule("resource://lima/LimaIconMotion.sys.mjs");
const { LimaCustomizeDrag } = ChromeUtils.importESModule("resource://lima/LimaCustomizeDrag.sys.mjs");
const TAB_DROP_TYPE = "application/x-moz-tabbrowser-tab";
const mouse = (type, x, y, buttons = 0) => window.synthesizeMouseEvent(type, x, y, { button: 0, buttons, clickCount: type === "mousemove" ? 0 : 1 },
  { toWindow: true, isDOMEventSynthesized: false });
const center = node => { const box = node.getBoundingClientRect(); return [box.left + box.width / 2, box.top + box.height / 2]; };
const space = () => gZenWorkspaces.activeWorkspace;
const open = (url, label) => {
  const tab = gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true });
  tab.setAttribute("zen-workspace-id", space());
  return tab;
};
"""

SETUP = r"""
run(async () => {
  await ready();
  const search = document.getElementById("lima-search-input");
  if (search?.checkVisibility?.()) search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  Services.prefs.setIntPref("ui.prefersReducedMotion", 0);
  T.icons = { padded: open(at("p", "Padded icon", "padded")), full: open(at("p", "Full-bleed icon", "full")), circle: open(at("p", "Circle icon", "circle")),
    padded2: open(at("q", "Same padded icon again", "padded")) };
  T.long = open(at("p", "How the new sidebar works and why we changed everything about it - The Verge"));
  T.folder = gZenFolders.createFolder([open(at("p", "Folder row one")), open(at("p", "Folder row two"))], { label: "Reading", workspaceId: space() });
  T.closed = gZenFolders.createFolder([open(at("p", "Inside a closed folder"))], { label: "Archive", workspaceId: space() });
  T.closed.collapsed = true;
  // A hundred more, unloaded, so the sidebar scrolls.
  T.many = [];
  for (let i = 0; i < 92; i++) {
    const tab = gBrowser.addTab(at("p", `Row ${i}`), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      inBackground: true, createLazyBrowser: true, lazyTabTitle: `Row ${i} of a long sidebar` });
    tab.setAttribute("zen-workspace-id", space());
    T.many.push(tab);
  }
  for (const tab of Object.values(T.icons)) { gBrowser.selectedTab = tab; await wait(400); }
  gBrowser.selectedTab = T.icons.padded;
  await until(() => Object.values(T.icons).every(tab => tab.getAttribute("image")), 10000);
  await wait(1200);
  return { tabs: gBrowser.tabs.length };
});
"""

CHECKS = r"""
run(async () => {
  const out = {};
  const toolbox = document.getElementById("navigator-toolbox");
  // 1. Favicon optical sizing, measured once per icon.
  const scale = tab => Number(style(tab.querySelector(".tab-icon-image"), "scale")) || 1;
  out.optical = { padded: scale(T.icons.padded), full: scale(T.icons.full), circle: scale(T.icons.circle),
    cached: LimaPolish.opticalFor(T.icons.padded.getAttribute("image")) !== null,
    sameIconOnce: scale(T.icons.padded2) === scale(T.icons.padded), images: [T.icons.padded.getAttribute("image"), T.icons.padded2.getAttribute("image")],
    measured: LimaPolish.measured() };
  // 2. Scroll-edge fade.
  const scroller = T.many[50].closest("arrowscrollbox");
  scroller.scrollbox.scrollTo({ top: 600, behavior: "instant" });
  await wait(400);
  out.fade = { overflowing: scroller.hasAttribute("overflowing"), atStart: scroller.hasAttribute("scrolledtostart"), mask: style(scroller, "mask-image") };
  scroller.scrollbox.scrollTo({ top: 0, behavior: "instant" });
  await wait(400);
  out.fadeTop = { mask: style(scroller, "mask-image") };
  // 3. Selected-row glide: 120 ms, ending exactly on the row.
  gBrowser.selectedTab = T.icons.padded;
  await wait(300);
  const offset = tab => tab.querySelector(".tab-background").getBoundingClientRect().top - tab.querySelector(".tab-stack").getBoundingClientRect().top;
  const restingOffset = offset(T.icons.padded);
  const glidesBefore = LimaPolish.glides;
  gBrowser.selectedTab = T.icons.circle;
  const background = T.icons.circle.querySelector(".tab-background");
  const anim = background.getAnimations().find(item => item.effect.getKeyframes().some(frame => "translate" in frame));
  out.glide = { played: LimaPolish.glides - glidesBefore, duration: anim?.effect.getComputedTiming().duration ?? null };
  await wait(400);
  out.glide.landed = Math.abs(offset(T.icons.circle) - restingOffset) < 1 && background.getAnimations().length === 0;
  out.glide.offsets = [restingOffset, offset(T.icons.circle)];
  // 4. × only on hover or the row you're on.
  const close = tab => style(tab.querySelector(".tab-close-button"), "opacity");
  out.close = { selected: close(T.icons.circle), other: close(T.icons.full), setting: document.documentElement.getAttribute("lima-close-buttons") };
  // 5. Folder depth by spacing, guide only on hover.
  const guide = () => style(T.folder.querySelector(":scope > .tab-group-container"), "opacity", "::before");
  gBrowser.selectedTab = T.folder.tabs[0];
  await wait(300);
  const indentOuter = T.icons.full.querySelector(".tab-icon-image").getBoundingClientRect().left;
  const indentInner = T.folder.tabs[1].querySelector(".tab-icon-image").getBoundingClientRect().left;
  out.depth = { guideAtRest: guide(), indent: Math.round(indentInner - indentOuter) };
  T.folder.tabs[1].scrollIntoView({ block: "center" });
  await wait(200);
  mouse("mousemove", ...center(T.folder.tabs[1]));
  await wait(400);
  out.depth.guideOnHover = guide();
  // 11. The 40 ms hover delay, on the row under the pointer.
  out.hover = { delay: style(T.folder.tabs[1].querySelector(".tab-background"), "transition-delay"),
    duration: style(T.folder.tabs[1].querySelector(".tab-background"), "transition-duration") };
  // 20. Arrow cursor on sidebar rows.
  out.cursor = [T.folder.tabs[1], T.folder.tabs[1].querySelector(".tab-label"), T.folder.querySelector(".tab-group-label-container")].map(node => style(node, "cursor"));
  mouse("mousemove", 900, 500);
  // 6. Middle truncation keeps the site name.
  T.long.scrollIntoView({ block: "center" });
  await until(() => T.long.querySelector(".tab-label-container").hasAttribute("lima-short"), 3000);
  const container = T.long.querySelector(".tab-label-container");
  out.truncate = { short: container.getAttribute("lima-short"), label: T.long.label, shown: style(container, "content", "::before") };
  // 7. Tabular numerals where Lima counts.
  out.tabular = [".lima-tabs-head-count", ".lima-download-badge", ".lima-download-percent"].map(sel => style(document.querySelector(sel), "font-variant-numeric"));
  // 9. Tinted hairlines; 12. press scale; 15. page frame radius.
  const root = document.documentElement;
  out.tokens = { hairline: style(root, "--lima-hairline"), press: style(root, "--zen-active-tab-scale"),
    radius: style(root, "--zen-native-inner-radius"), border: style(root, "--zen-border-radius"), separation: style(root, "--zen-element-separation") };
  // The radius the page frame uses, resolved.
  const probe = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
  probe.style.borderRadius = "var(--zen-native-inner-radius)";
  document.documentElement.append(probe);
  out.tokens.frameRadius = style(probe, "border-top-left-radius");
  probe.remove();
  // 10. Resting lime: a glow uses the quieter mix.
  const glowing = T.icons.full;
  glowing.querySelector(".tab-background").setAttribute("lima-signal", "glow");
  await wait(300);
  out.rest = { glow: style(glowing.querySelector(".tab-background"), "box-shadow"), signal: style(root, "--lima-signal"), rest: style(root, "--lima-signal-rest") };
  glowing.querySelector(".tab-background").removeAttribute("lima-signal");
  // 13. Spinner in the favicon's spot; 14. 100 ms crossfade.
  const icon = T.icons.full.querySelector(".tab-icon-image");
  out.icon = { transition: style(icon, "transition-duration"), inAnimation: style(icon, "animation-duration") };
  T.icons.full.querySelector(".tab-throbber").setAttribute("busy", "true");
  icon.setAttribute("busy", "true");
  await wait(700);
  out.icon.busyOpacity = style(icon, "opacity");
  out.icon.spinnerInset = style(T.icons.full.querySelector(".tab-throbber"), "inset", "::before");
  T.icons.full.querySelector(".tab-throbber").removeAttribute("busy");
  icon.removeAttribute("busy");
  // 16. Shadows only where layers overlap: the selected row is flat.
  gBrowser.selectedTab = T.icons.padded;
  await wait(300);
  out.shadow = { selected: style(T.icons.padded.querySelector(".tab-background"), "box-shadow"),
    toast: null };
  {
    // Every notice, a finished download's included, is LimaToast's card.
    const { showToast } = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
    const card = showToast(window, { title: "report.pdf", detail: "Downloaded", preview: { icon: "moz-icon://.pdf?size=32" } });
    await wait(400);
    out.shadow.toast = style(card, "box-shadow");
    card?.querySelector(".lima-toast-close")?.click();
  }
  // 17. Toolbar tint eases over 150 ms.
  out.tint = style(document.getElementById("zen-appcontent-navbar-wrapper"), "transition-duration");
  // 8. Theme-tuned text weight (dark).
  Services.prefs.setStringPref("lima.theme", "dark");
  await until(() => root.getAttribute("lima-theme") === "dark", 3000);
  await wait(300);
  out.weight = { dark: style(T.icons.padded.querySelector(".tab-label"), "font-weight"), smoothing: style(toolbox, "-moz-osx-font-smoothing") };
  Services.prefs.setStringPref("lima.theme", "light");
  await until(() => root.getAttribute("lima-theme") === "light", 3000);
  await wait(200);
  out.weight.light = style(T.icons.padded.querySelector(".tab-label"), "font-weight");
  // 18. Lima Search grows from what opened it.
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const grows = LimaPolish.grows;
  const trigger = document.getElementById("lima-notes-shortcut") ?? document.querySelector(".lima-dock-rail button");
  trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  LimaSearchPanel.open(window, "");
  await wait(60);
  const panel = document.getElementById("lima-search");
  out.grow = { played: LimaPolish.grows - grows, origin: panel.style.getPropertyValue("--lima-search-origin"), animation: style(panel, "animation-name") };
  const box = panel.getBoundingClientRect(), from = trigger.getBoundingClientRect();
  const [ox, oy] = out.grow.origin.split(" ").map(parseFloat);
  // The trigger is below and left of the panel's middle: it grows from there.
  out.grow.fromTrigger = ox < box.width / 2 && oy > 0;
  document.getElementById("lima-search-input")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(300);
  // 19. "l." empty states.
  window.limaDownloads.toggle(true);
  await wait(200);
  out.empty = { downloads: style(document.querySelector(".lima-downloads-empty .lima-empty-glyph"), "mask-image") };
  window.limaDownloads.toggle(false);
  return out;
});
"""

ICONS = r"""
run(async () => {
  const out = {};
  // A folder's icon opens while a tab is held over it, and closes after.
  const dragged = T.icons.circle;
  const transfer = new DataTransfer();
  transfer.mozSetDataAt(TAB_DROP_TYPE, dragged, 0);
  const lifted = LimaIconMotion.lifted;
  gBrowser.tabContainer.dispatchEvent(new DragEvent("dragstart", { dataTransfer: transfer }));
  out.lift = { counted: LimaIconMotion.lifted - lifted, dimmed: dragged.hasAttribute("lima-lifted") };
  document.getElementById("tabbrowser-tabs").setAttribute("movingtab", "true");
  await wait(200);
  out.lift.opacity = style(dragged, "opacity");
  const label = T.closed.querySelector(":scope > .tab-group-label-container");
  label.scrollIntoView({ block: "center" });
  await wait(150);
  const folderIcon = () => style(label.querySelector(".tab-group-folder-icon"), "mask-image", "::after");
  out.folder = { before: folderIcon() };
  label.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  await wait(200);
  out.folder.held = folderIcon();
  out.folder.attr = T.closed.hasAttribute("lima-drag-hover");
  // …and closes when it leaves (held over the broom instead).
  const broom = document.querySelector(".lima-tabs-bar-clean");
  broom.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  await wait(250);
  out.folder.left = folderIcon();
  out.broom = { held: style(broom.querySelector(".lima-glyph"), "rotate") };
  // The drop slot: the rows either side of Zen's drop line part.
  const a = T.many[3], b = T.many[4];
  a.scrollIntoView({ block: "center" });
  await wait(150);
  const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
  const nav = gNavToolbox.getBoundingClientRect();
  const dnd = gBrowser.tabContainer.tabDragAndDrop;
  dnd._placeDropIndicator({ left: ra.left - nav.left + 4, width: ra.width - 8, top: (ra.bottom + rb.top) / 2 - nav.top + gNavToolbox.scrollTop });
  const indicator = gZenPinnedTabManager.dragIndicator;
  indicator.style.display = "block";
  b.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  await wait(250);
  out.slot = { above: a.getAttribute("lima-slot"), below: b.getAttribute("lima-slot"), aboveShift: style(a, "translate"), belowShift: style(b, "translate"),
    indicatorShown: indicator.checkVisibility() };
  // The row lands and settles.
  const settled = LimaIconMotion.settled;
  transfer.dropEffect = "move";
  window.dispatchEvent(new DragEvent("dragend", { dataTransfer: transfer }));
  document.getElementById("tabbrowser-tabs").removeAttribute("movingtab");
  indicator.style.display = "";
  await wait(80);
  const settle = dragged.getAnimations().find(item => item.effect.getKeyframes().some(frame => "scale" in frame));
  out.settle = { counted: LimaIconMotion.settled - settled, duration: settle?.effect.getComputedTiming().duration ?? null };
  await wait(300);
  out.settle.cleared = !dragged.hasAttribute("lima-lifted") && !a.hasAttribute("lima-slot") && !T.closed.hasAttribute("lima-drag-hover");
  out.broom.after = style(broom.querySelector(".lima-glyph"), "rotate");
  // The trash lifts its lid when pointed at.
  const trash = document.createElementNS("http://www.w3.org/1999/xhtml", "button");
  trash.className = "lima-test-trash";
  trash.style.cssText = "position: fixed; left: 600px; top: 300px; width: 40px; height: 40px;";
  const glyph = document.createElementNS("http://www.w3.org/1999/xhtml", "span");
  glyph.className = "lima-glyph";
  glyph.style.maskImage = 'url("resource://lima-ui/icons/trash.svg")';
  trash.append(glyph);
  document.documentElement.append(trash);
  out.trash = { rest: style(glyph, "mask-image") };
  mouse("mousemove", 620, 320);
  await wait(200);
  out.trash.hover = style(glyph, "mask-image");
  mouse("mousemove", 900, 600);
  trash.remove();
  // A live folder says so.
  T.folder.isLiveFolder = true;
  T.folder.dispatchEvent(new CustomEvent("TabGroupUpdate", { bubbles: true }));
  await wait(150);
  out.live = { attr: T.folder.hasAttribute("lima-live-folder"),
    icon: style(T.folder.querySelector(":scope > .tab-group-label-container > .tab-group-folder-icon"), "mask-image", "::after") };
  T.folder.isLiveFolder = false;
  T.folder.dispatchEvent(new CustomEvent("TabGroupUpdate", { bubbles: true }));
  // A button dragged to the toolbar lifts, takes the toolbar's form, opens a slot and settles.
  const notes = document.querySelector('.lima-dock-rail [data-lima-shortcut="notes"]');
  const forward = document.getElementById("forward-button").getBoundingClientRect();
  const [x, y] = center(notes), to = [forward.right + 4, forward.top + forward.height / 2];
  const settledBefore = LimaCustomizeDrag.settled;
  mouse("mousedown", x, y, 1);
  const seen = { places: new Set(), lifted: false, slot: false };
  for (let i = 1; i <= 14; i++) {
    mouse("mousemove", x + (to[0] - x) * i / 14, y + (to[1] - y) * i / 14, 1);
    await wait(24);
    const ghost = document.getElementById("lima-drag-ghost");
    if (ghost) {
      seen.places.add(ghost.dataset.place);
      seen.lifted ||= ghost.getAnimations().some(item => item.effect.getKeyframes().some(frame => "scale" in frame)) || Number(style(ghost, "scale")) > 1;
      seen.slot ||= Boolean(document.querySelector("[lima-slot-before], [lima-slot-end]"));
    }
  }
  mouse("mouseup", to[0], to[1], 0);
  await wait(400);
  const placed = document.querySelector('#nav-bar [data-lima-shortcut="notes"]');
  out.customize = { places: [...seen.places], lifted: seen.lifted, slot: seen.slot, landed: Boolean(placed), settled: LimaCustomizeDrag.settled - settledBefore,
    slotCleared: !document.querySelector("[lima-slot-before], [lima-slot-end]") };
  // Buttons take the form of their place.
  out.forms = { toolbar: placed ? Math.round(placed.getBoundingClientRect().width) : null,
    toolbarGlyph: placed ? Math.round(placed.querySelector(".lima-glyph").getBoundingClientRect().width) : null };
  LimaCustomizeDrag.move(window, "notes", "top");
  await wait(300);
  const top = document.querySelector('#zen-sidebar-top-buttons [data-lima-shortcut="notes"]');
  out.forms.top = top ? Math.round(top.getBoundingClientRect().width) : null;
  out.forms.topGlyph = top ? Math.round(top.querySelector(".lima-glyph").getBoundingClientRect().width) : null;
  LimaCustomizeDrag.move(window, "notes", "bar");
  await wait(300);
  const bar = document.querySelector('.lima-dock-rail [data-lima-shortcut="notes"]');
  out.forms.bar = bar ? Math.round(bar.getBoundingClientRect().width) : null;
  out.forms.barGlyph = bar ? Math.round(bar.querySelector(".lima-glyph").getBoundingClientRect().width) : null;
  return out;
});
"""

# Each round times one action with the details on or off.
FRAMES = r"""
run(async () => {
  const [mode, kind] = args.round;
  const sss = Cc["@mozilla.org/content/style-sheet-service;1"].getService(Ci.nsIStyleSheetService);
  const sheet = Services.io.newURI("resource://lima/polish.css");
  const on = mode === "on";
  if (on && !sss.sheetRegistered(sheet, sss.AUTHOR_SHEET)) sss.loadAndRegisterSheet(sheet, sss.AUTHOR_SHEET);
  if (!on && sss.sheetRegistered(sheet, sss.AUTHOR_SHEET)) sss.unregisterSheet(sheet, sss.AUTHOR_SHEET);
  LimaPolish.paused = !on;
  await wait(400);
  const rows = T.many.slice(10, 50);
  rows[0].scrollIntoView({ block: "start" });
  // Load the rows the glide visits once, so neither side times page loads.
  if (!T.warm) {
    for (const row of rows.slice(0, 12)) { gBrowser.selectedTab = row; await wait(150); }
    T.warm = true;
    await wait(800);
  }
  await wait(300);
  const frames = [];
  let last = performance.now(), going = true;
  const tick = now => { frames.push(now - last); last = now; if (going) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  const icons = ["data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#3a6"/></svg>'),
    "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="#a36"/></svg>')];
  for (let i = 0; i < 60; i++) {
    if (kind === "hover") {
      const row = rows[i % rows.length];
      const box = row.getBoundingClientRect();
      mouse("mousemove", box.left + 40, box.top + box.height / 2);
    } else if (kind === "glide") {
      gBrowser.selectedTab = rows[(i * 3) % 12];
    } else {
      for (const row of rows.slice(0, 20)) gBrowser.setIcon(row, icons[i % 2]);
    }
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 8)));
  }
  await wait(300);
  going = false;
  mouse("mousemove", 900, 600);
  if (!sss.sheetRegistered(sheet, sss.AUTHOR_SHEET)) sss.loadAndRegisterSheet(sheet, sss.AUTHOR_SHEET);
  LimaPolish.paused = false;
  return { frames: frames.slice(2) };
});
"""


def check(failures, ok, message):
    print(("ok   " if ok else "FAIL ") + message)
    if not ok:
        failures.append(message)


def stats(frames):
    frames = sorted(frames)
    return {"mean": round(statistics.mean(frames), 2), "p95": round(frames[int(len(frames) * .95) - 1], 2),
            "slow": sum(1 for f in frames if f > 34), "count": len(frames)}


def main(app):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    failures = []
    with tempfile.TemporaryDirectory(prefix="lima-polish-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()

            def phase(body, extra=None):
                result = run_script(lima.send, "chrome", PRELUDE + body, [{"base": base, **(extra or {})}])
                if not isinstance(result, dict) or "error" in result:
                    raise RuntimeError(result)
                return result

            print(json.dumps(phase(SETUP)))
            out = phase(CHECKS)
            print(json.dumps(out, indent=2))
            optical = out["optical"]
            check(failures, optical["padded"] > 1.1 and optical["full"] < 1 and 0.9 < optical["circle"] < 1,
                  f"1 favicons are sized by eye: a padded icon grows, a full square shrinks a little ({optical})")
            check(failures, optical["cached"] and optical["sameIconOnce"], f"1 each icon is measured once and cached ({optical['images']})")
            check(failures, out["fade"]["overflowing"] and not out["fade"]["atStart"] and "linear-gradient" in out["fade"]["mask"],
                  "2 rows fade into the edge they're scrolled past")
            check(failures, "to top" in out["fadeTop"]["mask"] and "calc" not in out["fadeTop"]["mask"],
                  f"2 at the top only the bottom edge fades ({out['fadeTop']['mask'][:60]})")
            glide = out["glide"]
            check(failures, glide["played"] == 1 and glide["duration"] == 120 and glide["landed"],
                  f"3 the selection glides to the new row in 120 ms and lands exactly on it ({glide})")
            check(failures, out["close"]["selected"] == "1" and out["close"]["other"] == "0", f"4 × shows only on the selected or pointed row ({out['close']})")
            depth = out["depth"]
            check(failures, depth["guideAtRest"] == "0" and float(depth["guideOnHover"]) > 0.2 and depth["indent"] >= 8,
                  f"5 folder depth reads by spacing; the guide shows on hover ({depth})")
            check(failures, out["truncate"]["short"].endswith("- The Verge") and "…" in out["truncate"]["short"],
                  f"6 a long title is cut in the middle and keeps its site ({out['truncate']['short']})")
            check(failures, all("tabular-nums" in (value or "") for value in out["tabular"]), f"7 counts use tabular numerals ({out['tabular']})")
            weight = out["weight"]
            check(failures, weight["dark"] == "470" and weight["smoothing"] == "grayscale" and weight["light"] == "500",
                  f"8 text weight is tuned per theme ({weight})")
            tokens = out["tokens"]
            check(failures, "oklab" in tokens["hairline"], f"9 hairlines are tinted by their surface ({tokens['hairline'][:60]})")
            check(failures, "60%" in out["rest"]["rest"] or out["rest"]["glow"] and "signal" not in out["rest"]["glow"],
                  f"10 resting lime is the quieter mix ({out['rest']['glow'][:80]})")
            check(failures, out["hover"]["delay"] == "0.04s", f"11 a row lights 40 ms after the pointer arrives ({out['hover']})")
            check(failures, tokens["press"] in (".97", "0.97"), f"12 a pressed row gives to 0.97 ({tokens['press']})")
            icon = out["icon"]
            check(failures, icon["busyOpacity"] == "0" and icon["spinnerInset"].startswith("2px"),
                  f"13 a loading row's spinner takes the favicon's spot ({icon})")
            check(failures, icon["transition"] == "0.1s" and icon["inAnimation"] == "0.1s", f"14 icons crossfade in 100 ms ({icon})")
            check(failures, tokens["frameRadius"] == f"{max(5, int(tokens['border'][:-2]) - int(tokens['separation'][:-2]))}px",
                  f"15 the page's corners follow the window's ({tokens['radius']}, frame {tokens['frameRadius']})")
            check(failures, (out["shadow"]["selected"] == "none" or out["shadow"]["selected"].startswith(("rgb", "oklab", "oklch", "color(")) and " 0px 0px 0px " in out["shadow"]["selected"] + " ")
                  and out["shadow"]["toast"] not in ("none", ""), f"16 rows sit flat; only floating layers cast shadows ({out['shadow']})")
            check(failures, out["tint"].startswith("0.15s"), f"17 the toolbar tint eases over 150 ms ({out['tint']})")
            grow = out["grow"]
            check(failures, grow["played"] >= 1 and grow["animation"] == "lima-search-grow" and grow["fromTrigger"], f"18 Lima Search grows from what opened it ({grow})")
            check(failures, "icons/lima.svg" in out["empty"]["downloads"], "19 empty lists show the l. mark")
            check(failures, all(cursor == "default" for cursor in out["cursor"]), f"20 sidebar rows keep the arrow cursor ({out['cursor']})")

            icons = phase(ICONS)
            print(json.dumps(icons, indent=2))
            check(failures, icons["lift"]["counted"] == 1 and icons["lift"]["dimmed"] and float(icons["lift"]["opacity"]) < 0.6,
                  f"a dragged row lifts and the row it left dims ({icons['lift']})")
            folder = icons["folder"]
            check(failures, "folder.svg" in folder["before"] and "folder-open.svg" in folder["held"] and folder["attr"] and "folder.svg" in folder["left"],
                  f"a folder opens while a tab is held over it and closes when it leaves ({folder})")
            check(failures, icons["broom"]["held"] == "-14deg" and icons["broom"]["after"] in ("0deg", "none"), f"the broom leans when something is held over it ({icons['broom']})")
            check(failures, "trash.svg" in icons["trash"]["rest"] and "trash-open.svg" in icons["trash"]["hover"], "the trash lifts its lid when pointed at")
            slot = icons["slot"]
            check(failures, slot["above"] == "above" and slot["below"] == "below" and "-3px" in slot["aboveShift"] and "3px" in slot["belowShift"],
                  f"the rows at the drop line part to open the slot ({slot})")
            settle = icons["settle"]
            check(failures, settle["counted"] >= 1 and settle["duration"] == 220 and settle["cleared"], f"the row settles as it lands (220 ms) ({settle})")
            check(failures, icons["live"]["attr"] and "folder-live.svg" in icons["live"]["icon"], "a live folder wears the live folder icon")
            custom = icons["customize"]
            check(failures, custom["lifted"] and "toolbar" in custom["places"] and "bar" in custom["places"] and custom["slot"]
                  and custom["landed"] and custom["settled"] == 1 and custom["slotCleared"],
                  f"a dragged button lifts, takes the toolbar's form over it, opens a slot and settles ({custom})")
            forms = icons["forms"]
            check(failures, forms["toolbarGlyph"] == 16 and forms["topGlyph"] == 14 and forms["barGlyph"] == 15
                  and forms["toolbar"] > forms["top"] and forms["bar"] == 28, f"buttons take the form of their place ({forms})")

            # Frame time on a 100-tab sidebar, details on and off, interleaved.
            timings = {kind: {"on": [], "off": []} for kind in ("hover", "glide", "crossfade")}
            for _ in range(2):
                for kind in timings:
                    for mode in ("on", "off"):
                        timings[kind][mode] += phase(FRAMES, {"round": [mode, kind]})["frames"]
            for kind, pair in timings.items():
                on, off = stats(pair["on"]), stats(pair["off"])
                print(f"frames {kind:9} on {on}  off {off}")
                check(failures, on["p95"] <= off["p95"] + 4 and on["slow"] <= off["slow"] + 3,
                      f"{kind}: the details add no slow frames on a 100-tab sidebar (p95 {on['p95']} vs {off['p95']} ms)")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    server.shutdown()
    if failures:
        print("\n".join(["", "Failed:"] + failures))
        sys.exit(1)
    print("polish details: all checks passed")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
