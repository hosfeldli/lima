/* The browser side of ⇧⌘V in a page: reads the clipboard and cleans it
 * (LimaPastePlain), so the page never reads the clipboard itself. */
import { LimaPastePlain, cleanedClipboard } from "resource://lima/LimaPastePlain.sys.mjs";

export class LimaPastePlainParent extends JSWindowActorParent {
  receiveMessage({ name }) {
    if (name !== "read") return null;
    // Only just after you pressed ⇧⌘V in this tab, and only for the frame
    // that has focus there.
    const browser = this.browsingContext.top.embedderElement;
    if (!LimaPastePlain.pressed(browser)) return null;
    const focused = Services.focus.focusedContentBrowsingContext;
    if (focused && focused !== this.browsingContext) return null;
    return cleanedClipboard(browser.ownerGlobal);
  }
}
