/* The browser side of a view-only page (LimaViewOnlyChild): a click or key
 * the page kept out nudges the bar that says why. */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaTabHandoff: "resource://lima/LimaTabHandoff.sys.mjs",
});

export class LimaViewOnlyParent extends JSWindowActorParent {
  receiveMessage({ name }) {
    if (name !== "blocked") return;
    const browser = this.browsingContext.top?.embedderElement;
    if (browser) lazy.LimaTabHandoff.nudge(browser);
  }
}
