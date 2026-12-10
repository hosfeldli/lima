/* The browser side of LimaRecall. Only top-level pages; LimaRecall checks
 * again, for every message, that the page may have what it sends. */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaRecall: "resource://lima/LimaRecall.sys.mjs",
});

export class LimaRecallParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    if (this.browsingContext.parent) return null;
    const browser = this.browsingContext.top?.embedderElement;
    if (!browser) return null;
    return lazy.LimaRecall.receive(this, browser, name, data && typeof data === "object" ? data : {});
  }
}
