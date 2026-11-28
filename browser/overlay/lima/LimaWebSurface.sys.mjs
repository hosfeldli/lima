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
 * It follows the top of the page as you scroll (a quiet poll while the
 * window is in front), and tells the toolbar whether its ink should be dark
 * or light. Lima's own pages and blank tabs keep Lima's plain surface. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
const STRIP = 3;
const EVERY_MS = 240;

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
    let busy = false;
    let last = "";
    const clear = () => {
      root.removeAttribute("lima-surface");
      canvas.hidden = true;
      last = "";
    };
    const paint = async () => {
      if (busy || win.closed || doc.hidden || win.windowState === win.STATE_MINIMIZED) return;
      const browser = win.gBrowser?.selectedBrowser;
      const url = browser && (lazy.tabURL(win.gBrowser.selectedTab) ?? "");
      const global = browser?.browsingContext?.currentWindowGlobal;
      // Web pages only, and not while something sits over the page (Glance, full screen).
      if (!global || !/^https?:/.test(url) || root.getAttribute("inDOMFullscreen") === "true" || win.gZenGlanceManager?._animating) return clear();
      const width = Math.max(1, Math.round(browser.clientWidth || wrapper.clientWidth));
      busy = true;
      try {
        const bitmap = await global.drawSnapshot(new win.DOMRect(0, 0, width, STRIP), 1, "white");
        if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context.drawImage(bitmap, 0, 0);
        bitmap.close?.();
        // How light the strip is, for the toolbar's ink.
        const { data } = context.getImageData(0, 0, canvas.width, 1);
        let total = 0, count = 0;
        for (let i = 0; i < data.length; i += 4 * 8) { total += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]; count++; }
        const tone = total / Math.max(1, count) < 140 ? "dark" : "light";
        if (tone !== last) { root.setAttribute("lima-surface", tone); last = tone; }
        canvas.hidden = false;
      } catch { clear(); }
      finally { busy = false; }
    };
    const timer = win.setInterval(paint, EVERY_MS);
    for (const type of ["TabSelect", "TabAttrModified"]) win.gBrowser.tabContainer.addEventListener(type, () => paint());
    const prefs = () => { if (!Services.prefs.getBoolPref("lima.toolbar.webSurface", true)) { clear(); win.clearInterval(timer); } };
    Services.prefs.addObserver("lima.toolbar.webSurface", prefs);
    win.addEventListener("unload", () => { win.clearInterval(timer); Services.prefs.removeObserver("lima.toolbar.webSurface", prefs); }, { once: true });
    paint();
  },
};
