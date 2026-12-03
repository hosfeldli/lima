/* ⌥-click on a link in search results or a page of links opens it in Zen's
 * Glance (LimaGlanceLinks.sys.mjs). Registered only while the setting is on.
 * Any other click passes through untouched. */

import { linkHeavy, previewClick } from "resource://lima-ui/site-info.sys.mjs";
import { engineFor } from "resource://lima/actors/LimaSearchCleanChild.sys.mjs";

const ZEN_KEY = "zen.glance.activation-method";

export class LimaGlanceLinksChild extends JSWindowActorChild {
  handleEvent(event) {
    if (event.type !== "click" || event.defaultPrevented || !event.altKey) return;
    // Zen's own ⌥ setting already previews every link.
    if (Services.prefs.getStringPref(ZEN_KEY, "").trim().toLowerCase() === "alt") return;
    const link = event.composedPath().find(node => node.localName === "a" && node.href);
    const href = link?.href;
    if (!previewClick(event, href) || !this.listOfLinks()) return;
    if (link.hash && link.href.split("#")[0] === this.document.location.href.split("#")[0]) return;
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
