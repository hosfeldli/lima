/* The colour at the top of a web page, for the tinted toolbar
 * (LimaWebSurface.sys.mjs). The page's `theme-color` wins when it has one
 * (respecting its `media`); otherwise the element painted under the top
 * edge decides, found by hit testing so fixed and sticky headers count,
 * looking through transparent elements to the page's own background.
 * Photos, gradients and video there leave the neutral toolbar.
 *
 * It looks again when the page scrolls or resizes (once per frame at
 * most), when its theme-color changes, and when the parent asks, and only
 * reports a colour that changed. It reads styles only; nothing is sent
 * anywhere but Lima's own toolbar. */

import { agree, flatten, key, themeColor } from "resource://lima-ui/web-surface.sys.mjs";

const REPLACED = new Set(["IMG", "VIDEO", "CANVAS", "IFRAME", "EMBED", "OBJECT", "PICTURE", "svg"]);
// Where along the top edge to look, as a share of the page's width.
const POINTS = [0.15, 0.5, 0.85];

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
    if (name !== "refresh") return null;
    this.last = undefined;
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
    this.onScroll = () => this.soon();
    win.addEventListener("scroll", this.onScroll, { capture: true, passive: true });
    win.addEventListener("resize", this.onScroll, { passive: true });
    this.scheme = win.matchMedia("(prefers-color-scheme: dark)");
    this.scheme.addEventListener("change", this.onScroll);
    // A page that changes its theme-color (or its header) after loading.
    this.observer = new win.MutationObserver(() => this.soon());
    if (this.document.head) {
      this.observer.observe(this.document.head, { subtree: true, childList: true, attributeFilter: ["content", "media"] });
    }
  }

  stop() {
    const win = this.contentWindow;
    if (!this.watching) return;
    this.watching = false;
    this.observer?.disconnect();
    this.scheme?.removeEventListener("change", this.onScroll);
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
    let color = null, source = "none";
    try {
      color = this.themeColor();
      if (color) source = "theme-color";
      else {
        color = this.sample();
        if (color) source = "page";
      }
    } catch {
      color = null;
    }
    const next = `${source}:${key(color)}`;
    if (next === this.last) return;
    this.last = next;
    this.sendAsyncMessage("tint", { color: color && { r: color.r, g: color.g, b: color.b }, source });
  }

  themeColor() {
    const win = this.contentWindow;
    const metas = [...this.document.querySelectorAll("meta[name='theme-color' i]")]
      .map(meta => ({ content: meta.getAttribute("content"), media: meta.getAttribute("media") }));
    if (!metas.length) return null;
    return themeColor(metas, media => { try { return win.matchMedia(media).matches; } catch { return false; } }, parse);
  }

  /** The colour under the top edge, where most of the edge agrees. */
  sample() {
    const win = this.contentWindow;
    const width = win.innerWidth;
    if (!width) return null;
    const canvas = this.canvasColor();
    if (canvas === "image") return null;
    return agree(POINTS.map(share => this.colorAt(Math.round(width * share), 1, width, canvas)));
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
      if (style.backgroundImage !== "none" && wide) return "image";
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
      if (style.backgroundImage !== "none") return "image";
      const color = parse(style.backgroundColor);
      if (color && color.a > 0) return color.a >= 0.99 ? color : flatten([color], this.defaultCanvas());
    }
    return this.defaultCanvas();
  }

  defaultCanvas() {
    const win = this.contentWindow;
    const scheme = win.getComputedStyle(this.document.documentElement).colorScheme;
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
