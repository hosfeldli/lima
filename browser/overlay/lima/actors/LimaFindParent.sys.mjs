/* The browser side of LimaFindChild: a frame tells the find pill that "/"
 * was pressed, or that its matches changed while the pill is open. Every
 * search starts from the pill (LimaFind), which asks the frames. */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaFind: "resource://lima/LimaFind.sys.mjs",
});

export class LimaFindParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    const browser = this.browsingContext.top?.embedderElement;
    if (!browser) return null;
    if (name === "Find:Open") lazy.LimaFind.open(browser.ownerDocument.defaultView, { browser });
    else if (name === "Find:Update") lazy.LimaFind.frameUpdated(browser, this.browsingContext, data);
    return null;
  }
}
