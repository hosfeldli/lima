/* The browser side of LimaPage. Every request starts in the browser
 * (recipe data, the palette's context, a saved article or selection), so
 * the page has nothing to send it. */
export class LimaPageParent extends JSWindowActorParent {
  receiveMessage() {
    return null;
  }
}
