/* The browser side of LimaWebSurface: a page reports the colour at its top.
 * It comes from web content, so only three channel numbers are taken. */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaWebSurface: "resource://lima/LimaWebSurface.sys.mjs",
});

const channel = value => Number.isInteger(value) && value >= 0 && value <= 255;

export class LimaWebSurfaceParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    if (name !== "tint" || this.browsingContext.parent) return null;
    const browser = this.browsingContext.top?.embedderElement;
    if (!browser) return null;
    const { r, g, b } = data?.color ?? {};
    const color = [r, g, b].every(channel) ? { r, g, b, a: 1 } : null;
    const offset = value => (Number.isFinite(value) ? Math.max(0, value) : 0);
    const scroll = { x: offset(data?.scroll?.x), y: offset(data?.scroll?.y) };
    lazy.LimaWebSurface.report(browser, color, String(data?.source ?? ""), data?.live === true, scroll);
    return null;
  }
}
