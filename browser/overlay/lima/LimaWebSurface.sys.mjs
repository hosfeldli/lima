/* Extended Web Surface: the toolbar sits on the page rather than above it.
 *
 * Gecko doesn't expose a page's background separately, so Lima extends the
 * page's uppermost rendered pixels: a strip a few pixels tall, read from the
 * compositor and stretched behind the toolbar. That carries photos, textures
 * and gradients upward, column by column, but never the page's text, logos
 * or buttons (they sit below that edge). The page keeps its size and
 * position; the controls stay Lima's own chrome on top, and pages can't draw
 * anything there but that edge.
 *
 * It follows the top of the page: about 30 samples a second while the page
 * is moving (scrolling wakes it at once), easing between samples on every
 * frame, and a quiet poll when nothing changes or the window is behind
 * others. It also tells the toolbar whether its ink should be dark or light.
 * Lima's own pages and blank tabs keep Lima's plain surface. */

import { HOLD_MS, SETTLE_MS, blendAmount, readStrip, sampleDelay, stripChanged, surfaceTone } from "resource://lima-ui/web-surface.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
const STRIP = 3;
const SCROLL_KEYS = new Set([" ", "PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"]);

export const LimaWebSurface = {
  install(win) {
    if (win.limaWebSurface || win.document.documentElement.hasAttribute("lima-mini")) return;
    if (!Services.prefs.getBoolPref("lima.toolbar.webSurface", true)) return;
    const doc = win.document;
    const wrapper = doc.getElementById("zen-appcontent-navbar-wrapper");
    if (!wrapper) return;
    win.limaWebSurface = true;
    const canvas = doc.createElementNS(HTML, "canvas");
    canvas.id = "lima-web-surface";
    canvas.setAttribute("aria-hidden", "true");
    canvas.height = STRIP;
    wrapper.prepend(canvas);
    const root = doc.documentElement;
    const context = canvas.getContext("2d");
    // The newest sample, which the visible canvas eases towards.
    const target = doc.createElementNS(HTML, "canvas");
    target.height = STRIP;
    const targetContext = target.getContext("2d", { willReadFrequently: true });
    const still = win.matchMedia("(prefers-reduced-motion: reduce)");
    const clock = () => win.performance.now();
    let stopped = false, busy = false, again = false;
    let timer = 0, dueAt = 0, frame = 0;
    let tone = "", marks = null, page = null;
    let activeSince = 0, activeUntil = 0;
    let blendedAt = 0, targetAt = 0;

    const clear = () => {
      root.removeAttribute("lima-surface");
      canvas.hidden = true;
      if (frame) win.cancelAnimationFrame(frame);
      frame = 0;
      tone = "";
      marks = page = null;
    };
    const draw = amount => {
      context.globalAlpha = amount;
      context.drawImage(target, 0, 0);
      context.globalAlpha = 1;
    };
    const blend = () => {
      frame = 0;
      const now = clock();
      // Mixing 8-bit colours never quite arrives, so it ends on the sample itself.
      if (now - targetAt >= SETTLE_MS) { draw(1); return; }
      draw(blendAmount(now - blendedAt));
      blendedAt = now;
      frame = win.requestAnimationFrame(blend);
    };
    const schedule = delay => {
      if (stopped) return;
      const at = clock() + delay;
      if (timer && dueAt <= at) return;
      win.clearTimeout(timer);
      dueAt = at;
      timer = win.setTimeout(() => { timer = 0; sample(); }, delay);
    };
    const active = () => {
      const now = clock();
      if (now >= activeUntil) activeSince = now;
      activeUntil = now + HOLD_MS;
    };
    /** Look now: the page is about to move, or is a different page. */
    const wake = () => {
      active();
      if (busy) again = true;
      else schedule(0);
    };
    const sample = async () => {
      if (stopped || busy || win.closed) return;
      const started = clock();
      busy = true;
      try { await read(); } catch { clear(); }
      busy = false;
      if (stopped || win.closed) return;
      const now = clock();
      const delay = sampleDelay({ now, activeUntil, activeSince, focused: Services.focus.activeWindow === win });
      // Counted from when this one began, so slow pages aren't slowed further.
      schedule(again ? 0 : Math.max(4, delay - (now - started)));
      again = false;
    };
    const read = async () => {
      if (doc.hidden || win.windowState === win.STATE_MINIMIZED) return;
      const browser = win.gBrowser?.selectedBrowser;
      const url = browser && (lazy.tabURL(win.gBrowser.selectedTab) ?? "");
      const global = browser?.browsingContext?.currentWindowGlobal;
      // Web pages only, and not while something sits over the page (Glance, full screen).
      if (!global || !/^https?:/.test(url) || root.getAttribute("inDOMFullscreen") === "true" || win.gZenGlanceManager?._animating) return clear();
      const width = Math.max(1, Math.round(browser.clientWidth || wrapper.clientWidth));
      const bitmap = await global.drawSnapshot(new win.DOMRect(0, 0, width, STRIP), 1, "white");
      // You changed tab or page while it was being read: that picture is of the old one.
      if (stopped || win.gBrowser?.selectedBrowser !== browser || browser.browsingContext?.currentWindowGlobal !== global) {
        bitmap.close?.();
        again = true;
        return;
      }
      const resized = target.width !== bitmap.width;
      if (resized) target.width = canvas.width = bitmap.width;
      targetContext.drawImage(bitmap, 0, 0);
      bitmap.close?.();
      const strip = readStrip(targetContext.getImageData(0, 0, target.width, 1).data);
      const fresh = page !== global || resized || canvas.hidden;
      const changed = fresh || stripChanged(marks, strip.marks);
      page = global;
      marks = strip.marks;
      const next = surfaceTone(strip.luma, fresh ? "" : tone);
      if (next !== tone) { root.setAttribute("lima-surface", next); tone = next; }
      canvas.hidden = false;
      if (!changed) return;
      targetAt = clock();
      if (fresh || still.matches) {
        if (frame) win.cancelAnimationFrame(frame);
        frame = 0;
        draw(1);
        // A new page isn't movement; a change on the same one is.
        if (!fresh) active();
        return;
      }
      active();
      if (!frame) { blendedAt = targetAt; frame = win.requestAnimationFrame(blend); }
    };

    // Scrolling reaches this window before the page, so it's a head start.
    const scrollKey = event => { if (SCROLL_KEYS.has(event.key)) wake(); };
    win.addEventListener("wheel", wake, { capture: true, passive: true });
    win.addEventListener("keydown", scrollKey, true);
    win.addEventListener("activate", wake);
    win.gBrowser.tabContainer.addEventListener("TabSelect", wake);
    win.gBrowser.tabContainer.addEventListener("TabAttrModified", event => { if (event.target.selected) schedule(0); });
    const stop = () => {
      stopped = true;
      win.clearTimeout(timer);
      clear();
      win.removeEventListener("wheel", wake, { capture: true });
      win.removeEventListener("keydown", scrollKey, true);
      win.removeEventListener("activate", wake);
      win.gBrowser?.tabContainer.removeEventListener("TabSelect", wake);
    };
    const prefs = () => { if (!Services.prefs.getBoolPref("lima.toolbar.webSurface", true)) stop(); };
    Services.prefs.addObserver("lima.toolbar.webSurface", prefs);
    win.addEventListener("unload", () => { stop(); Services.prefs.removeObserver("lima.toolbar.webSurface", prefs); }, { once: true });
    schedule(0);
  },
};
