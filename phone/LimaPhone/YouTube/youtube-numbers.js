// The numbers on YouTube's videos in Lima, for "Play number three in Lima" (VideoVoice):
// the first 20 videos a page lists, in its order, each with its number on its picture.
// The number is an attribute drawn by a style, so nothing is added to YouTube's own tiles.
//
// Runs in both of Lima's YouTube pages at document start, after youtube-player.js or
// youtube-browse.js. The app reads the list through window.__limaNumbers.items().
(() => {
  if (window.__limaNumbers || !/(^|\.)youtube\.com$/.test(location.hostname)) return;
  const MOST = 20, MARK = "data-lima-number";
  const TILES = "ytm-playlist-panel-video-renderer, ytm-video-with-context-renderer, ytm-compact-video-renderer, ytm-rich-item-renderer, ytm-playlist-video-renderer, ytm-media-item, yt-lockup-view-model";
  const NOT = "ytm-promoted-video-renderer, ytm-ad-slot-renderer, ad-slot-renderer, ytm-reel-shelf-renderer, #movie_player";
  const picture = "img, .video-thumbnail-img, yt-image, yt-thumbnail-view-model";
  let on = false;

  function listed() {
    const now = new URLSearchParams(location.search).get("v");
    const seen = new Set(now ? [now] : []), found = [];
    for (const link of document.querySelectorAll("a[href*='/watch']")) {
      if (found.length >= MOST) break;
      let query;
      try { query = new URL(link.href, location.href).searchParams; } catch { continue; }
      const id = query.get("v");
      // A mix is an endless list, not one video.
      if (!id || seen.has(id) || query.get("start_radio") || !link.querySelector(picture)) continue;
      const tile = link.closest(TILES);
      if (!tile || tile.closest(NOT) || tile.querySelector("ytm-ad-slot-renderer, ad-slot-renderer, ytm-promoted-video-renderer") || !link.getClientRects().length) continue;
      const title = tile.querySelector(".media-item-headline, .compact-media-item-headline, h3, h4")?.textContent?.trim();
      if (!title) continue;
      seen.add(id);
      found.push({ id, title, link });
    }
    return found;
  }

  function draw() {
    const found = on ? listed() : [];
    const numbers = new Map(found.map(({ link }, index) => [link, String(index + 1)]));
    for (const link of document.querySelectorAll(`[${MARK}]`)) if (!numbers.has(link)) link.removeAttribute(MARK);
    for (const [link, number] of numbers) if (link.getAttribute(MARK) !== number) link.setAttribute(MARK, number);
  }

  const style = document.createElement("style");
  style.textContent = `
    /* Isolated, so a number never rises over the player or the filters its picture scrolls under. */
    a[${MARK}] { position: relative !important; z-index: 0 !important; isolation: isolate; }
    a[${MARK}]::before { content: attr(${MARK}); position: absolute; top: 8px; left: 8px; z-index: 2; min-width: 22px; height: 22px; padding: 0 6px;
      box-sizing: border-box; border-radius: 11px; background: rgba(28, 29, 31, .82); color: #fff; font: 600 13px/22px -apple-system, system-ui, sans-serif; text-align: center; pointer-events: none; }`;
  const add = () => { if (!style.isConnected) (document.head || document.documentElement)?.appendChild(style); };

  let timer = 0;
  const soon = () => { if (on && !timer) timer = setTimeout(() => { timer = 0; draw(); }, 200); };
  // The links' addresses too: YouTube gives a tile it already has to another video.
  new MutationObserver(soon).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });

  window.__limaNumbers = {
    show(value) { on = !!value; add(); draw(); return on; },
    items() {
      return listed().map(({ id, title }) => ({
        channel: "", length: "", views: "", ...window.__limaYT?.describe?.(id), id, title,
        thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
      }));
    },
  };
  const ask = () => window.webkit?.messageHandlers?.limaYouTube?.postMessage({ type: "numbers" })
    ?.then?.(value => window.__limaNumbers.show(value), () => {});
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ask, { once: true }); else ask();
})();
