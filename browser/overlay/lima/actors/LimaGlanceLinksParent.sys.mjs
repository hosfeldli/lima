/* The browser side of LimaGlanceLinks. A page asks to preview a link it
 * holds; only a web address is taken, and it opens through Zen's Glance with
 * the page's own principal, as Zen's own link handling does. */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaGlanceLinks: "resource://lima/LimaGlanceLinks.sys.mjs",
});

export class LimaGlanceLinksParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    if (name !== "open" || this.browsingContext.parent) return false;
    const browser = this.browsingContext.top?.embedderElement;
    const url = String(data?.url ?? "");
    const principal = this.manager.documentPrincipal;
    try {
      Services.scriptSecurityManager.checkLoadURIStrWithPrincipal(principal, url);
    } catch {
      return false;
    }
    return lazy.LimaGlanceLinks.open(browser, url, principal);
  }
}
