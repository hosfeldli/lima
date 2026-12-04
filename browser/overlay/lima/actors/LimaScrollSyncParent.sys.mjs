/* The browser side of Scroll Together: a page in a split scrolled; its
 * neighbours follow (LimaSplitScroll decides which, if any). */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaSplitScroll: "resource://lima/LimaSplitScroll.sys.mjs",
});

export class LimaScrollSyncParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    if (name !== "scrolled" || this.browsingContext.parent) return;
    const dx = Number(data?.dx) || 0, dy = Number(data?.dy) || 0;
    const browser = this.browsingContext.top?.embedderElement;
    if (browser) lazy.LimaSplitScroll.scrolled(browser, dx, dy);
  }
}
