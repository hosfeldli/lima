/* Parts of a page, in the page's process (LimaPagePopout, LimaPageWatch).
 *
 *  - pick:start  the picker, like the developer tools' inspector: the part
 *                under the pointer is outlined, a click chooses it, ↑ and ↓
 *                choose a larger or smaller part, Esc cancels. Nothing on
 *                the page reacts to those clicks and keys while it's open.
 *  - part:track  in a popout's page: keeps the part in view and reports its
 *                rectangle whenever the page lays out again.
 *  - part:read   a watch's check: the part's text, once it's there.
 *  - part:locate where the part is now, without scrolling (the snapshot
 *                popout for pages that can't load twice).
 *
 * Only the browser asks; the page can't start any of these. */

import { findPart, partLabel, partSelector, partText } from "resource://lima-ui/page-parts.sys.mjs";

const OVERLAY_STYLE = `position: fixed; z-index: 2147483647; pointer-events: none; box-sizing: border-box; border-radius: 4px;
  border: 2px solid #6586a6; background: rgb(101 134 166 / .14); transition: left 60ms, top 60ms, width 60ms, height 60ms; display: none;`;
const TAG_STYLE = `position: fixed; z-index: 2147483647; pointer-events: none; padding: 2px 6px; border-radius: 4px;
  font: 600 11px/16px -apple-system, system-ui, sans-serif; color: #fff; background: #4f545c; white-space: nowrap; display: none;`;
const HINT_STYLE = `position: fixed; z-index: 2147483647; pointer-events: none; left: 50%; top: 12px; transform: translateX(-50%);
  padding: 6px 12px; border-radius: 8px; font: 500 12px/18px -apple-system, system-ui, sans-serif; color: #fff;
  background: rgb(34 36 40 / .88); box-shadow: 0 4px 16px rgb(0 0 0 / .18); white-space: nowrap;`;
const BLOCKED = ["mousedown", "mouseup", "click", "dblclick", "pointerdown", "pointerup", "contextmenu", "auxclick"];

const rectOf = node => {
  const box = node.getBoundingClientRect();
  return { x: box.x, y: box.y, width: box.width, height: box.height };
};

export class LimaPagePartChild extends JSWindowActorChild {
  didDestroy() {
    this.stopPicking(null);
    this.untrack();
  }

  receiveMessage({ name, data }) {
    switch (name) {
      case "pick:start": return this.pick(data ?? {});
      case "pick:cancel": this.stopPicking(null); return true;
      case "part:read": return this.read(data ?? {});
      case "part:track": return this.track(data ?? {});
      case "part:untrack": this.untrack(); return true;
      case "part:locate": return this.locate(data ?? {});
      // A tab another Mac sent: where it was, if SessionStore didn't put it there.
      case "page:scroll": {
        const win = this.contentWindow;
        if (win.scrollX || win.scrollY) return false;
        win.scrollTo({ left: Number(data?.x) || 0, top: Number(data?.y) || 0, behavior: "instant" });
        return true;
      }
      // Packaged checks move a real pointer over the page (trusted events).
      case "test:mouse": {
        const utils = this.contentWindow.windowUtils;
        const clicks = data.type === "mousemove" ? 0 : 1;
        const win = this.contentWindow;
        if (typeof win.synthesizeMouseEvent === "function") win.synthesizeMouseEvent(data.type, data.x, data.y, { button: 0, clickCount: clicks }, { isDOMEventSynthesized: true });
        else utils.sendMouseEvent(data.type, data.x, data.y, 0, clicks, 0);
        return true;
      }
      case "test:key":
        this.contentWindow.dispatchEvent(new this.contentWindow.KeyboardEvent("keydown", { key: data.key, bubbles: true, cancelable: true }));
        return true;
    }
    return undefined;
  }

  // MARK: Picker

  pick({ hint = "Choose a part of the page" } = {}) {
    this.stopPicking(null);
    const win = this.contentWindow;
    const doc = this.document;
    if (!win || !doc?.documentElement) return null;
    const root = doc.documentElement;
    const make = style => {
      const node = doc.createElement("div");
      node.setAttribute("style", style);
      node.setAttribute("aria-hidden", "true");
      node.dataset.limaPicker = "";
      return node;
    };
    const outline = make(OVERLAY_STYLE);
    const tag = make(TAG_STYLE);
    const help = make(HINT_STYLE);
    help.textContent = `${hint} · ↑ larger · Esc to cancel`;
    const cursor = doc.createElement("style");
    cursor.textContent = "* { cursor: crosshair !important; }";
    root.append(outline, tag, help, cursor);
    let current = null;
    const show = node => {
      current = node;
      if (!node) { outline.style.display = tag.style.display = "none"; return; }
      const box = rectOf(node);
      Object.assign(outline.style, { display: "block", left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
      tag.textContent = `${node.localName}${node.id ? `#${node.id}` : ""} · ${Math.round(box.width)} × ${Math.round(box.height)}`;
      Object.assign(tag.style, { display: "block", left: `${Math.max(4, box.x)}px`, top: `${box.y > 24 ? box.y - 22 : box.y + box.height + 4}px` });
    };
    const usable = node => node && node.nodeType === 1 && !node.dataset?.limaPicker && node !== root && node !== doc.body;
    const under = event => {
      const node = doc.elementFromPoint(event.clientX, event.clientY);
      return usable(node) ? node : null;
    };
    return new Promise(resolve => {
      const onMove = event => show(under(event));
      const onBlocked = event => {
        if (!event.isTrusted) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.type !== "mouseup" || event.button !== 0) return;
        const node = under(event) ?? current;
        if (!node) return;
        // The click that follows this mouseup mustn't reach the page.
        const swallow = click => { click.preventDefault(); click.stopImmediatePropagation(); };
        win.addEventListener("click", swallow, { capture: true, once: true });
        win.setTimeout(() => win.removeEventListener("click", swallow, { capture: true }), 400);
        finish(node);
      };
      const onKey = event => {
        if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); finish(null); }
        else if (event.key === "ArrowUp" && current && usable(current.parentElement)) { event.preventDefault(); show(current.parentElement); }
        else if (event.key === "ArrowDown" && current?.firstElementChild) { event.preventDefault(); show(current.firstElementChild); }
        else if (event.key === "Enter" && current) { event.preventDefault(); finish(current); }
      };
      const finish = node => {
        win.removeEventListener("mousemove", onMove, true);
        for (const type of BLOCKED) win.removeEventListener(type, onBlocked, true);
        win.removeEventListener("keydown", onKey, true);
        for (const node of [outline, tag, help, cursor]) node.remove();
        this.picking = null;
        resolve(node ? this.describe(node) : null);
      };
      win.addEventListener("mousemove", onMove, true);
      for (const type of BLOCKED) win.addEventListener(type, onBlocked, true);
      win.addEventListener("keydown", onKey, true);
      this.picking = finish;
    });
  }

  stopPicking(node) {
    this.picking?.(node);
  }

  describe(node) {
    const win = this.contentWindow;
    return {
      selector: partSelector(node), label: partLabel(node), tag: node.localName, text: partText(node),
      rect: rectOf(node), scroll: { x: win.scrollX, y: win.scrollY },
      viewport: { width: win.innerWidth, height: win.innerHeight }, url: this.document.documentURI,
    };
  }

  // MARK: Reading and tracking

  /** Waits (up to `wait` ms) for the part to be on the page. */
  async waitFor(part, wait) {
    const deadline = Date.now() + Math.max(0, Math.min(20_000, wait));
    for (;;) {
      const node = findPart(this.document, part);
      if (node || Date.now() >= deadline) return node;
      await new Promise(resolve => this.contentWindow.setTimeout(resolve, 200));
    }
  }

  async read({ part, wait = 6000 }) {
    const node = await this.waitFor(part, wait);
    return node ? { found: true, text: partText(node), label: partLabel(node) } : { found: false, text: null };
  }

  async locate({ part }) {
    const node = findPart(this.document, part);
    const win = this.contentWindow;
    return node ? { found: true, rect: rectOf(node), scroll: { x: win.scrollX, y: win.scrollY } } : { found: false };
  }

  /** In a popout's page: the part in view, and its rectangle whenever it moves. */
  async track({ part, wait = 10_000 }) {
    this.untrack();
    const win = this.contentWindow;
    let node = await this.waitFor(part, wait);
    if (!node) return { found: false };
    const state = { frame: 0, last: null };
    this.tracking = state;
    const reveal = () => {
      const box = rectOf(node);
      if (box.y < 0 || box.x < 0 || box.y + Math.min(box.height, win.innerHeight) > win.innerHeight || box.x + Math.min(box.width, win.innerWidth) > win.innerWidth) {
        win.scrollTo({ left: Math.max(0, win.scrollX + box.x), top: Math.max(0, win.scrollY + box.y), behavior: "instant" });
      }
    };
    const report = () => {
      state.frame = 0;
      if (this.tracking !== state) return;
      // Re-rendered: the same part, found again.
      if (!node.isConnected) {
        const again = findPart(this.document, part);
        if (!again) return;
        node = again;
        observe();
      }
      reveal();
      const box = rectOf(node);
      const last = state.last;
      if (last && ["x", "y", "width", "height"].every(key => Math.abs(last[key] - box[key]) < 0.5)) return;
      state.last = box;
      try { this.sendAsyncMessage("part:rect", { rect: box, viewport: { width: win.innerWidth, height: win.innerHeight } }); } catch {}
    };
    const soon = () => { if (!state.frame) state.frame = win.requestAnimationFrame(report); };
    const resize = new win.ResizeObserver(soon);
    const mutations = new win.MutationObserver(soon);
    const observe = () => {
      resize.disconnect();
      resize.observe(node);
      resize.observe(this.document.documentElement);
    };
    observe();
    mutations.observe(this.document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    win.addEventListener("scroll", soon, true);
    win.addEventListener("resize", soon);
    state.stop = () => {
      resize.disconnect();
      mutations.disconnect();
      win.removeEventListener("scroll", soon, true);
      win.removeEventListener("resize", soon);
      if (state.frame) win.cancelAnimationFrame(state.frame);
    };
    reveal();
    report();
    return { found: true, rect: state.last };
  }

  untrack() {
    try { this.tracking?.stop?.(); } catch {}
    this.tracking = null;
  }
}
