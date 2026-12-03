/* The Dock icon's one-off flourish: on first launch and the first launch
 * after an update, the lime in the icon's corner pops and spins once
 * (about a second), then the icon is left exactly as it was.
 *
 * Gecko lets chrome draw only a badge over the Dock tile, in its top-right
 * corner (nsMacDockSupport: 12/32 of the tile at 19.5, 19.5). The Lima mark
 * keeps its lime in that corner, so each frame is that corner of the icon
 * with the lime turned a little further (browser/branding/lima-app-icon.svg). */

const lazy = {};
ChromeUtils.defineLazyGetter(lazy, "dock", () => {
  try { return Cc["@mozilla.org/widget/macdocksupport;1"].getService(Ci.nsIMacDockSupport); } catch { return null; }
});
ChromeUtils.defineLazyGetter(lazy, "imgTools", () => Cc["@mozilla.org/image/tools;1"].getService(Ci.imgITools));

const FRAMES = 22;
const FRAME_MS = 45;
const SIZE = 256;

/** Frame `index` of `count`: the lime's turn and size, easing in and out. */
export function dockFrame(index, count = FRAMES) {
  const t = count <= 1 ? 1 : index / (count - 1);
  const ease = t < .5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
  return { rotation: Math.round(ease * 135 * 10) / 10, scale: Math.round((1 + Math.sin(Math.PI * t) * 0.1) * 1000) / 1000 };
}

/** The badge corner of the icon (x 624–1008, y 16–400 of 1024) with the lime
 * turned by `rotation` degrees and grown by `scale` (never below 1, so the
 * still lime under it never shows). */
export function dockFrameSVG({ rotation = 0, scale = 1 } = {}) {
  const spokes = "M635 314 H793 M714 235 V393 M658.1 258.1 L769.9 369.9 M658.1 369.9 L769.9 258.1";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="624 16 384 384">
  <defs>
    <linearGradient id="rind" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b9d06a"/><stop offset="1" stop-color="#86a23a"/></linearGradient>
    <radialGradient id="flesh" cx=".5" cy=".42" r=".6"><stop offset="0" stop-color="#e2eea6"/><stop offset="1" stop-color="#b3cb5e"/></radialGradient>
  </defs>
  <g transform="translate(714 314) scale(${Math.max(1, scale)}) translate(-714 -314)">
    <circle cx="714" cy="314" r="104" fill="url(#rind)"/>
    <circle cx="714" cy="314" r="89.4" fill="#f1f5dc"/>
    <circle cx="714" cy="314" r="79" fill="url(#flesh)"/>
    <path d="${spokes}" transform="rotate(${22.5 + rotation} 714 314)" stroke="#f1f5dc" stroke-width="8.8" stroke-linecap="round" fill="none"/>
    <circle cx="714" cy="314" r="12.5" fill="#f1f5dc"/>
  </g>
</svg>`;
}

async function renderFrame(win, svg) {
  const image = new win.Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  // Never hang the flourish (and with it every later one) on a decode.
  await Promise.race([image.decode(), new Promise((_, reject) => win.setTimeout(() => reject(new Error("decode timed out")), 2000))]);
  const canvas = win.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
  canvas.width = canvas.height = SIZE;
  canvas.getContext("2d").drawImage(image, 0, 0, SIZE, SIZE);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  return lazy.imgTools.decodeImageFromArrayBuffer(await blob.arrayBuffer(), "image/png");
}

let playing = false;

export const LimaDockMotion = {
  get playing() { return playing; },

  /** Plays the flourish once. Does nothing under Reduce Motion, off macOS,
   * or while it's already playing. */
  async play(win) {
    const dock = lazy.dock;
    if (playing || !dock || !win || win.closed) return false;
    if (win.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
    playing = true;
    // A badge image replaces any badge text; put it back afterwards.
    let text = "";
    try { text = dock.badgeText; } catch {}
    try {
      const frames = [];
      for (let index = 0; index < FRAMES; index++) frames.push(await renderFrame(win, dockFrameSVG(dockFrame(index))));
      for (const frame of frames) {
        dock.setBadgeImage(frame);
        await new Promise(resolve => win.setTimeout(resolve, FRAME_MS));
        if (win.closed) break;
      }
      return true;
    } catch (error) {
      console.error("Lima: Dock motion", error);
      return false;
    } finally {
      try { dock.setBadgeImage(null); } catch {}
      if (text) try { dock.badgeText = text; } catch {}
      playing = false;
    }
  },
};
