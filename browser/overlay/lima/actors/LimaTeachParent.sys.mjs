/* Teach Lima's browser side: what a page saw you do goes to the recorder
 * (LimaAutomations), which keeps it only while you're teaching in that
 * window. */
export class LimaTeachParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    if (name !== "teach:action") return;
    const browser = this.browsingContext.top?.embedderElement;
    if (!browser) return;
    const { LimaAutomations } = ChromeUtils.importESModule("resource://lima/LimaAutomations.sys.mjs");
    LimaAutomations.teachAction(browser, data);
  }
}
