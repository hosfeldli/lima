/* ⌥-click on a link in search results or a page of links opens it in Zen's
 * Glance (LimaGlanceLinks.sys.mjs). Registered only while the setting is on.
 * Any other click passes through untouched. */

import { linkHeavy, previewClick } from "resource://lima-ui/site-info.sys.mjs";
import { engineFor } from "resource://lima/actors/LimaSearchCleanChild.sys.mjs";

const isAlt = pref => Services.prefs.getStringPref(pref, "").trim().toLowerCase() === "alt";

export class LimaGlanceLinksChild extends JSWindowActorChild {
  handleEvent(event) {
    if (!event.altKey || event.defaultPrevented) return;
    // Zen's own ⌥ setting already previews every link.
    if (isAlt("zen.glance.activation-method") || isAlt("zen.glance.activation-modifiers")) return;
    const link = event.composedPath().find(node => node.localName === "a" && node.href);
    const href = link?.href;
    if (!previewClick(event, href) || !this.listOfLinks()) return;
    if (link.hash && href.split("#")[0] === this.document.location.href.split("#")[0]) return;
    if (event.type === "mousedown") {
      // Before Zen's click handler asks for a split view: make it a preview.
      this.sendAsyncMessage("prefer", { url: href });
      return;
    }
    // Zen splits on ⌥-click; the browser turns that split into the preview.
    if (isAlt("zen.splitView.link-activation-method")) return;
    event.preventDefault();
    event.stopPropagation();
    this.sendAsyncMessage("open", { url: href });
  }

  /** A search results page, or a page that is mostly links to other pages. */
  listOfLinks() {
    const doc = this.document;
    const engine = engineFor(doc.location.href);
    if (engine && engine !== "youtube") return true;
    if (this.heavy !== undefined) return this.heavy;
    const here = doc.location.href.split("#")[0];
    let links = 0, linkText = 0;
    for (const anchor of doc.links) {
      if (!/^https?:/.test(anchor.href) || anchor.href.split("#")[0] === here) continue;
      links++;
      linkText += anchor.textContent.trim().length;
    }
    const text = doc.body?.innerText?.trim().length ?? 0;
    this.heavy = linkHeavy({ links, linkText, text });
    return this.heavy;
  }
}
