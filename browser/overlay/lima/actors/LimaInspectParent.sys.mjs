/* The browser side of LimaInspect: every request starts in the browser
 * (LimaPageInspector); the page sends nothing on its own. */
export class LimaInspectParent extends JSWindowActorParent {
  receiveMessage() { return null; }
}
