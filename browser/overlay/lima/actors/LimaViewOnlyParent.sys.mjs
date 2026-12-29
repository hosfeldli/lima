/* The browser side of a view-only or followed page (LimaViewOnlyChild): the
 * first click or key in a view-only page takes it over, a view-only page
 * that loaded asks for the live view again, and the page this Mac holds
 * hands over where it's scrolled to and its fields for the Macs following
 * it (LimaTabHandoff). */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaTabHandoff: "resource://lima/LimaTabHandoff.sys.mjs",
});

export class LimaViewOnlyParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    const browser = this.browsingContext.top?.embedderElement;
    if (!browser) return;
    if (name === "activate") lazy.LimaTabHandoff.activate(browser);
    else if (name === "moved") lazy.LimaTabHandoff.hidePresence(browser);
    else if (name === "ready") lazy.LimaTabHandoff.applyView(browser);
    else if (name === "state" && !this.browsingContext.parent) lazy.LimaTabHandoff.viewChanged(browser, data);
  }
}
