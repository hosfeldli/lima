// The YouTube page beside the video: for finding things, never for playing them. A video
// chosen here plays in the player's page (YouTubePlayer.watch), which has the sound, the
// Lock Screen, the car and sponsor skipping.
(() => {
  if (window.__limaYT) return;
  const post = message => { try { window.webkit.messageHandlers.limaYouTube.postMessage(message); } catch {} };
  const watch = href => {
    try {
      const url = new URL(href, location.href);
      return /(^|\.)youtube\.com$/.test(url.hostname) && url.pathname === "/watch" && url.searchParams.get("v") ? url.href : null;
    } catch { return null; }
  };
  window.addEventListener("click", event => {
    const href = watch(event.target?.closest?.("a[href]")?.getAttribute("href"));
    if (!href) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    post({ type: "open", href });
  }, true);
  // A video opened some other way than by its link.
  const push = history.pushState;
  history.pushState = function (state, title, url) {
    const href = url != null && watch(String(url));
    if (href) { post({ type: "open", href }); return; }
    return push.apply(this, arguments);
  };
  window.__limaYT = {
    // A listed video's title and channel, for Play Next from its menu.
    describe(id) {
      if (!/^[\w-]{6,20}$/.test(String(id))) return null;
      const link = document.querySelector(`a[href*='v=${id}']`);
      const item = link?.closest("ytm-rich-item-renderer, ytm-video-with-context-renderer, ytm-compact-video-renderer, ytm-media-item, yt-lockup-view-model");
      const text = selector => item?.querySelector(selector)?.textContent?.trim() || "";
      const title = text(".media-item-headline, .compact-media-item-headline, h3, h4");
      if (!title) return null;
      return {
        id, title, channel: text(".ytmBadgeAndBylineRendererItemByline, .media-item-byline, .compact-media-item-byline"),
        length: text("ytm-thumbnail-overlay-time-status-renderer, .ytBadgeShapeText"), views: "",
        thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
      };
    },
  };
})();
