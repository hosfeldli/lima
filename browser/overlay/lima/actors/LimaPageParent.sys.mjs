/* The browser side of LimaPage: Teach Lima's recorder asks whether its tab
 * is being recorded and reports steps. Messages come from web content, so
 * they're only taken from the tab you're recording, and only as data. */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaTeach: "resource://lima/LimaTeach.sys.mjs",
  LimaTips: "resource://lima/LimaTips.sys.mjs",
});

export class LimaPageParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    const browser = this.browsingContext.top?.embedderElement;
    if (!browser || this.browsingContext.parent) return false;
    if (name === "teach:status") return lazy.LimaTeach.pageLoaded(browser, String(data?.url ?? ""));
    if (name === "teach:step") lazy.LimaTeach.addStep(browser, data);
    if (name === "tips:copied") lazy.LimaTips.copied(browser);
    return null;
  }
}
