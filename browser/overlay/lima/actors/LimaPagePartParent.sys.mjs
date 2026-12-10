/* The browser side of LimaPagePartChild: a popout's page reports where its
 * part is now, and LimaPagePopout moves the view to match. */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaPagePopout: "resource://lima/LimaPagePopout.sys.mjs",
});

export class LimaPagePartParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    if (name !== "part:rect" || this.browsingContext.parent) return false;
    const browser = this.browsingContext.top?.embedderElement;
    if (browser) lazy.LimaPagePopout.moved(browser, data);
    return true;
  }
}
