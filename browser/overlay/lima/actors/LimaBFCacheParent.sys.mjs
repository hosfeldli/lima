/* Back-forward cache results from LimaBFCacheChild, kept by site (LimaBFCache). */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBFCache: "resource://lima/LimaBFCache.sys.mjs",
});

export class LimaBFCacheParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    const browser = this.browsingContext?.top?.embedderElement;
    const key = browser?.browserId ?? 0;
    // Private windows aren't recorded at all.
    if (this.browsingContext?.usePrivateBrowsing) return;
    if (name === "Hidden") lazy.LimaBFCache.hidden(key, data.url, data.reasons);
    else if (name === "Shown") lazy.LimaBFCache.shown(key, data.url, data.restored);
  }
}
