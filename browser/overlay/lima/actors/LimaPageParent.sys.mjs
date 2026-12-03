/* The browser side of LimaPage. Requests start in the browser (recipe data,
 * the palette's context, a saved article or selection); the page only reports
 * your first copy, for the one-time ⌥⌘S tip. */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaTips: "resource://lima/LimaTips.sys.mjs",
});

export class LimaPageParent extends JSWindowActorParent {
  receiveMessage({ name }) {
    const browser = this.browsingContext.top?.embedderElement;
    if (!browser || this.browsingContext.parent) return null;
    if (name === "tips:copied") lazy.LimaTips.copied(browser);
    return null;
  }
}
