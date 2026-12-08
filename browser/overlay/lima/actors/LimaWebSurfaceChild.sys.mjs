/* The colour at the top of a web page, for the tinted toolbar
 * (LimaWebSurface.sys.mjs). The page's `theme-color` wins when it has one
 * (respecting its `media`); otherwise the element painted under the top
 * edge decides, found by hit testing so fixed and sticky headers count,
 * looking through transparent elements to the page's own background.
 * A gradient there gives its top colour; a picture or video is read from
 * its pixels along the edge, and only a strip that's one colour tints.
 * Busy photos and gradients leave the neutral toolbar.
 *
 * It looks again when the page scrolls or resizes (once per frame at
 * most), when its theme-color, colour scheme or header changes (classes and
 * styles, after transitions end), and when the parent asks, and only
 * reports a colour that changed. A colour that gives way to "none" waits a
 * moment first, so a passing picture or a page still loading never makes
 * the toolbar flicker. It reads styles and the top few pixels only; nothing
 * is sent anywhere but Lima's own toolbar. */

import { agree, dominant, flatten, gradientTop, key, themeColor } from "resource://lima-ui/web-surface.sys.mjs";

const REPLACED = new Set(["IMG", "VIDEO", "CANVAS", "IFRAME", "EMBED", "OBJECT", "PICTURE", "svg"]);
// Where along the top edge to look, as a share of the page's width.
const POINTS = [0.15, 0.5, 0.85];
// How far down: just under the edge (past a hairline), then the edge itself.
const ROWS = [6, 1];
/** Changes in the page itself are looked at no more often than this. */
const MUTATION_MS = 150;
/** A colour gives way to the neutral toolbar only after this long. */
const NONE_MS = 300;
/** A colour found this soon after a scroll follows the scroll (no fade). */
const SCROLLING_MS = 250;

const enabled = () => Services.prefs.getBoolPref("lima.toolbar.tint", true);

export class LimaWebSurfaceChild extends JSWindowActorChild {
  handleEvent(event) {
    if (event.type === "pagehide") { this.stop(); return; }
    // Back from the back-forward cache: the toolbar has shown other pages since.
    if (event.type === "pageshow") this.last = undefined;
    this.watch();
    this.look();
  }

  receiveMessage({ name }) {
    // How long each look takes, for the performance budget (perf_budgets.py).
    if (name === "stats") return this.stats();
    if (name !== "refresh") return null;
    this.last = undefined;
    this.theme = undefined;
    this.watch();
    this.look();
    return null;
  }

  didDestroy() { this.stop(); }

  /** Listeners for the rest of the page's life, added once. */
  watch() {
    const win = this.contentWindow;
    if (this.watching || !win || !enabled()) return;
    this.watching = true;
    this.onScroll = event => {
      // A colour found while the page scrolls shows at once, frame by frame,
      // so the toolbar moves with the page instead of fading behind it.
      if (event?.type === "scroll") this.scrolledAt = ChromeUtils.now();
      this.soon();
    };
    win.addEventListener("scroll", this.onScroll, { capture: true, passive: true });
    win.addEventListener("resize", this.onScroll, { passive: true });
    this.scheme = win.matchMedia("(prefers-color-scheme: dark)");
    this.onScheme = () => { this.theme = undefined; this.soon(); };
    this.scheme.addEventListener("change", this.onScheme);
    // A page that changes its theme-color (or its header) after loading.
    this.observer = new win.MutationObserver(() => { this.theme = undefined; this.soon(); });
    if (this.document.head) {
      this.observer.observe(this.document.head, { subtree: true, childList: true, attributeFilter: ["content", "media"] });
    }
    // A header that changes colour by class or style (a web app's theme
    // switch, a header that turns solid), or once its transition ends.
    this.pageObserver = new win.MutationObserver(() => this.later());
    const { documentElement: root, body } = this.document;
    if (root) this.pageObserver.observe(root, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-color-mode"] });
    if (body) this.pageObserver.observe(body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
    this.onSettled = event => { if (event.target === this.document.documentElement || event.target?.getBoundingClientRect?.().top < 80) this.soon(); };
    win.addEventListener("transitionend", this.onSettled, { capture: true, passive: true });
    win.addEventListener("animationend", this.onSettled, { capture: true, passive: true });
  }

  /** For changes inside the page, which can come many times a second. */
  later() {
    if (this.waiting) return;
    this.waiting = true;
    try {
      this.contentWindow.setTimeout(() => { this.waiting = false; this.soon(); }, MUTATION_MS);
    } catch { this.waiting = false; }
  }

  stop() {
    const win = this.contentWindow;
    if (!this.watching) return;
    this.watching = false;
    this.observer?.disconnect();
    this.pageObserver?.disconnect();
    try {
      win?.removeEventListener("transitionend", this.onSettled, { capture: true });
      win?.removeEventListener("animationend", this.onSettled, { capture: true });
      if (this.noneTimer) win?.clearTimeout(this.noneTimer);
    } catch {}
    this.noneTimer = 0;
    this.scheme?.removeEventListener("change", this.onScheme);
    try {
      win?.removeEventListener("scroll", this.onScroll, { capture: true });
      win?.removeEventListener("resize", this.onScroll);
      if (this.frame) win?.cancelAnimationFrame(this.frame);
    } catch {}
    this.frame = 0;
  }

  /** At most once per frame. */
  soon() {
    if (this.frame) return;
    try {
      this.frame = this.contentWindow.requestAnimationFrame(() => { this.frame = 0; this.look(); });
    } catch {}
  }

  look() {
    const doc = this.document;
    if (!doc?.documentElement || doc.hidden || !enabled()) return;
    const started = ChromeUtils.now();
    let color = null, source = "none";
    try {
      // The theme-color only changes with the page's head or colour scheme.
      if (this.theme === undefined) this.theme = this.themeColor();
      color = this.theme;
      if (color) source = "theme-color";
      else {
        color = this.sample();
        if (color) source = "page";
      }
    } catch {
      color = null;
    }
    this.measure(ChromeUtils.now() - started);
    const next = `${source}:${key(color)}`;
    if (next === this.last) { this.cancelNone(); return; }
    // From a colour to none: wait, in case it's a picture scrolling past or
    // a page still painting, and tint on if the colour comes back.
    if (!color && this.last && !this.last.startsWith("none:")) {
      if (!this.noneTimer) {
        try {
          this.noneTimer = this.contentWindow.setTimeout(() => { this.noneTimer = 0; this.report(this.pendingNone); }, NONE_MS);
        } catch { this.report({ color, source, next }); }
      }
      this.pendingNone = { color, source, next };
      return;
    }
    this.cancelNone();
    this.report({ color, source, next });
  }

  cancelNone() {
    if (!this.noneTimer) return;
    try { this.contentWindow?.clearTimeout(this.noneTimer); } catch {}
    this.noneTimer = 0;
  }

  report({ color, source, next }) {
    if (next === this.last) return;
    this.last = next;
    this.reports = (this.reports ?? 0) + 1;
    // Found while scrolling: the toolbar changes with this frame, no fade.
    const live = ChromeUtils.now() - (this.scrolledAt ?? -Infinity) < SCROLLING_MS;
    this.sendAsyncMessage("tint", { color: color && { r: color.r, g: color.g, b: color.b }, source, live });
  }

  /** Keeps the last few looks' costs (ms), for `stats`. */
  measure(ms) {
    this.costs ??= [];
    this.costs.push(ms);
    if (this.costs.length > 240) this.costs.shift();
    this.looks = (this.looks ?? 0) + 1;
  }

  stats() {
    const sorted = [...(this.costs ?? [])].sort((a, b) => a - b);
    const at = share => sorted.length ? +sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))].toFixed(3) : null;
    return { looks: this.looks ?? 0, reports: this.reports ?? 0, medianMs: at(0.5), p95Ms: at(0.95), maxMs: sorted.length ? +sorted.at(-1).toFixed(3) : null };
  }

  themeColor() {
    const win = this.contentWindow;
    const metas = [...this.document.querySelectorAll("meta[name='theme-color' i]")]
      .map(meta => ({ content: meta.getAttribute("content"), media: meta.getAttribute("media") }));
    if (!metas.length) return null;
    return themeColor(metas, media => { try { return win.matchMedia(media).matches; } catch { return false; } }, parse);
  }

  /** The colour under the top edge, where most of the edge agrees: just
   * under it first, then the edge itself. A picture there (or a page whose
   * background is one) is read from its pixels. */
  sample() {
    const win = this.contentWindow;
    const width = win.innerWidth;
    if (!width) return null;
    const canvas = this.canvasColor();
    let pictured = canvas === "image";
    for (const y of pictured ? [] : ROWS) {
      const samples = POINTS.map(share => this.colorAt(Math.round(width * share), y, width, canvas));
      const color = agree(samples);
      if (color) return color;
      pictured ||= samples.includes("image");
    }
    return pictured ? this.pixels(width) : null;
  }

  /** The colour of the strip of pixels along the top, if it's one colour. */
  pixels(width) {
    const win = this.contentWindow;
    try {
      const scale = Math.min(1, 160 / width);
      const canvas = this.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = 6;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      // Narrower, never shorter: a scaled-down row would blend with the canvas.
      context.scale(scale, 1);
      context.drawWindow(win, win.scrollX, win.scrollY + 2, width, 6, "rgb(255,255,255)");
      const data = context.getImageData(0, 3, canvas.width, 1).data;
      const strip = [];
      for (let index = 0; index < data.length; index += 4) strip.push({ r: data[index], g: data[index + 1], b: data[index + 2] });
      return dominant(strip);
    } catch {
      return null;
    }
  }

  /** What shows at one point: each element there from the top down, until
   * one is opaque, flattened onto the page's canvas. */
  colorAt(x, y, width, canvas) {
    const win = this.contentWindow;
    const layers = [];
    const { documentElement: root, body } = this.document;
    // The body's background is the canvas unless the root has its own.
    const bodyIsCanvas = !parse(win.getComputedStyle(root).backgroundColor)?.a;
    for (const element of this.document.elementsFromPoint(x, y)) {
      if (element === root || element === body && bodyIsCanvas) break;
      const style = win.getComputedStyle(element);
      if (style.opacity === "0" || style.visibility !== "visible") continue;
      // A logo or an icon is fine; something wide is a picture of the page.
      const wide = element.getBoundingClientRect().width >= width * 0.5;
      if (REPLACED.has(element.localName === "svg" ? "svg" : element.tagName)) {
        if (wide) return "image";
        continue;
      }
      if (style.backgroundImage !== "none" && wide) {
        // A gradient that starts at the top has its first colour there.
        const top = element.getBoundingClientRect().top >= y - 8 ? gradientTop(style.backgroundImage, parse) : "image";
        if (top === "image") return "image";
        layers.push(top);
        break;
      }
      const color = parse(style.backgroundColor);
      if (!color || color.a === 0) continue;
      layers.push(color);
      if (color.a >= 0.99) break;
    }
    return flatten(layers, canvas);
  }

  /** The page's own background: the root's, else the body's (which CSS
   * paints across the page when the root has none), else the browser's
   * default for the page's colour scheme. */
  canvasColor() {
    const win = this.contentWindow;
    const doc = this.document;
    for (const element of [doc.documentElement, doc.body]) {
      if (!element) continue;
      const style = win.getComputedStyle(element);
      // A gradient across the whole page shows its top colour at the top
      // until you scroll.
      if (style.backgroundImage !== "none") return win.scrollY < 8 ? gradientTop(style.backgroundImage, parse) : "image";
      const color = parse(style.backgroundColor);
      if (color && color.a > 0) return color.a >= 0.99 ? color : flatten([color], this.defaultCanvas());
    }
    return this.defaultCanvas();
  }

  defaultCanvas() {
    const win = this.contentWindow;
    // The page's colour-scheme property, or its <meta name="color-scheme">.
    const meta = this.document.querySelector("meta[name='color-scheme' i]")?.getAttribute("content") ?? "";
    const property = win.getComputedStyle(this.document.documentElement).colorScheme;
    const scheme = property && property !== "normal" ? property : meta;
    const dark = /\bdark\b/.test(scheme) && (!/\blight\b/.test(scheme) || win.matchMedia("(prefers-color-scheme: dark)").matches);
    // Gecko's Canvas colour in each scheme.
    return dark ? { r: 28, g: 27, b: 34, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
  }
}

function parse(text) {
  if (!text || text === "transparent") return null;
  const value = InspectorUtils.colorToRGBA(text);
  return value ? { r: value.r, g: value.g, b: value.b, a: value.a } : null;
}
