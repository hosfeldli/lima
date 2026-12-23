/* The browser side of LimaFirefoxPageChild: what the error page may know
 * about its own tab, and the few things it may ask for. The page is
 * untrusted (an error page lives in the failed site's process), so every
 * answer is about this tab only and every address comes from the tab, not
 * the page. */

import { errorPageOf } from "resource://lima-ui/error-page.sys.mjs";
import { firefoxPageOf } from "resource://lima-ui/firefox-pages.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaAppearance: "resource://lima/LimaAppearance.sys.mjs",
  LimaConnectionCheck: "resource://lima/LimaConnectionCheck.sys.mjs",
  LimaFirefoxPages: "resource://lima/LimaFirefoxPages.sys.mjs",
  LimaSiteHealth: "resource://lima/LimaSiteHealth.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

export const BEST_PREF = "lima.errorPage.orbitBest";

export class LimaFirefoxPageParent extends JSWindowActorParent {
  get browser() {
    const element = this.browsingContext?.top?.embedderElement;
    return element?.localName === "browser" ? element : null;
  }

  /** The kind of page this actor's document is, or null (then it may ask nothing). */
  pageKind() {
    const uri = this.manager?.documentURI?.spec ?? "";
    return errorPageOf(uri)?.page ?? (firefoxPageOf(uri) || null);
  }

  async receiveMessage(message) {
    const kind = this.pageKind();
    const browser = this.browser;
    if (!kind || !browser) return null;
    const win = browser.ownerDocument?.defaultView;
    switch (message.name) {
      case "facts": return lazy.LimaFirefoxPages.factsFor(browser, kind);
      case "check": {
        if (!errorPageOf(this.manager.documentURI.spec)) return null;
        const result = await lazy.LimaConnectionCheck.check(browser);
        return result ? { summary: result.summary, lines: result.lines.map(({ tone, text }) => ({ tone, text })) } : null;
      }
      case "saved": return lazy.LimaFirefoxPages.openSavedCopy(browser);
      case "search": {
        const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
        // The start page is an empty tab, so what you pick opens here (as ⌘L).
        if (win === Services.focus.activeWindow || win?.document?.hasFocus()) LimaSearchPanel.open(win, "", { mode: "here" });
        return null;
      }
      case "best": {
        const score = Math.floor(Number(message.data?.score));
        if (!errorPageOf(this.manager.documentURI.spec) || !Number.isFinite(score) || score < 0 || score > 100000) return null;
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
        if (score > Services.prefs.getIntPref(BEST_PREF, 0)) Services.prefs.setIntPref(BEST_PREF, score);
        return null;
      }
    }
    return null;
  }
}
