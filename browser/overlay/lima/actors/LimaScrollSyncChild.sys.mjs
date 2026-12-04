/* The page side of Scroll Together (LimaSplitScroll): tells the browser how
 * far the page scrolled, and scrolls by what its neighbour in the split
 * did. Registered only while a split view scrolls together. */

export class LimaScrollSyncChild extends JSWindowActorChild {
  #last = null;

  #where() {
    const win = this.contentWindow;
    return win ? [win.scrollX, win.scrollY] : null;
  }

  handleEvent(event) {
    if (this.browsingContext.parent) return;
    if (event.type === "pageshow") { this.#last = this.#where(); return; }
    if (event.type !== "scroll" || event.target !== this.document) return;
    const now = this.#where();
    if (!now) return;
    const last = this.#last;
    this.#last = now;
    if (!last) return;
    const dx = now[0] - last[0], dy = now[1] - last[1];
    if (dx || dy) this.sendAsyncMessage("scrolled", { dx, dy });
  }

  receiveMessage({ name, data }) {
    if (this.browsingContext.parent) return;
    if (name === "start") { this.#last = this.#where(); return; }
    if (name !== "scrollBy") return;
    const dx = Number(data?.dx) || 0, dy = Number(data?.dy) || 0;
    if (Math.abs(dx) > 1e6 || Math.abs(dy) > 1e6) return;
    this.contentWindow?.scrollBy({ left: dx, top: dy, behavior: "instant" });
    // Where it landed, so the scroll event this causes isn't sent back.
    this.#last = this.#where();
  }
}
