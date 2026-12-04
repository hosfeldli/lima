/* The browser side of LimaPage. Requests start in the browser (recipe data,
 * the palette's context, a saved article or selection); the page only reports
 * your first copy, for the one-time ⌥⌘S tip, and that it shows a recipe. */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaTips: "resource://lima/LimaTips.sys.mjs",
  LimaTabIcons: "resource://lima/LimaTabIcons.sys.mjs",
  LimaWebNotes: "resource://lima/LimaWebNotes.sys.mjs",
  LimaReading: "resource://lima/LimaReading.sys.mjs",
  LimaRecipes: "resource://lima/LimaRecipes.sys.mjs",
});

export class LimaPageParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    const browser = this.browsingContext.top?.embedderElement;
    if (!browser || this.browsingContext.parent) return null;
    if (name === "tips:copied") lazy.LimaTips.copied(browser);
    // The page menu offers Save Recipe while this address is showing.
    if (name === "recipe:found" && typeof data?.url === "string") lazy.LimaRecipes.found(browser, data.url);
    if (name === "icons:themed") lazy.LimaTabIcons.apply(browser, data).catch(error => Cu.reportError(error));
    // Your highlights on this page, and a click on one.
    if (name === "highlights:want") lazy.LimaWebNotes.paint(browser).catch(error => Cu.reportError(error));
    if (name === "highlights:clicked" && typeof data?.id === "string") lazy.LimaWebNotes.showHighlight(browser, data.id).catch(error => Cu.reportError(error));
    if (name === "reading:progress") lazy.LimaReading.progress(browser, data);
    if (name === "reading:shown") lazy.LimaReading.shown(browser, data, this);
    return null;
  }
}
