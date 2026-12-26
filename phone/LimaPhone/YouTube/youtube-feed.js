// The videos in the data YouTube loads each page with (window.ytInitialData): Home
// and a watch page's Up next. YouTube draws only the tiles that are on screen, and
// Lima's pages often aren't on one: the YouTube tab while you're on another, and the
// hidden page CarPlay's Home tab is read from.
//
// Runs at document start in m.youtube.com's page, before youtube-player.js, and
// answers through window.__limaFeed.items().
(() => {
  if (window.__limaFeed) return;
  // The path and the video, not the whole address: YouTube adds its own parameters
  // (?ra=m) to the address after loading, on the same page.
  const pageKey = () => location.pathname + "|" + (new URLSearchParams(location.search).get("v") || "");
  const loadedAt = pageKey();
  const content = text => (typeof text === "string" ? text : text?.content || text?.simpleText
    || (text?.runs || []).map(run => run.text).join("") || "").trim();
  function dataItem(key, value) {
    if (key === "lockupViewModel") {
      if (value.contentType !== "LOCKUP_CONTENT_TYPE_VIDEO" || !value.contentId) return null;
      const meta = value.metadata?.lockupMetadataViewModel;
      const parts = (meta?.metadata?.contentMetadataViewModel?.metadataRows || [])
        .flatMap(row => (row.metadataParts || []).map(part => content(part.text)));
      const badges = (value.contentImage?.thumbnailViewModel?.overlays || [])
        .flatMap(overlay => overlay.thumbnailBottomOverlayViewModel?.badges || [])
        .map(badge => badge.thumbnailBadgeViewModel?.text || "");
      return { id: value.contentId, title: content(meta?.title), parts, length: badges.find(Boolean) || "" };
    }
    if (/^(videoRenderer|compactVideoRenderer|playlistPanelVideoRenderer|videoWithContextRenderer)$/.test(key)) {
      if (!value.videoId) return null;
      const parts = [content(value.shortBylineText || value.longBylineText || value.ownerText), content(value.shortViewCountText || value.viewCountText)];
      return { id: value.videoId, title: content(value.title || value.headline), parts, length: content(value.lengthText) };
    }
    return null;
  }
  function dataItems(seen) {
    const data = window.ytInitialData;
    if (!data || pageKey() !== loadedAt) return [];
    const items = [];
    const walk = (node, depth) => {
      if (!node || typeof node !== "object" || depth > 60 || items.length >= 20) return;
      for (const [key, value] of Object.entries(node)) {
        if (!value || typeof value !== "object") continue;
        // Ads, Shorts and whatever YouTube marks as promoted are left out, with all inside them.
        if (/^(adSlotRenderer|promotedVideoRenderer|promotedSparklesWebRenderer|reelShelfRenderer|reelItemRenderer|shortsLockupViewModel|richShelfRenderer)$/.test(key)) continue;
        const found = dataItem(key, value);
        if (found) {
          if (found.title && !seen.has(found.id) && /^[\w-]{6,}$/.test(found.id)) {
            seen.add(found.id);
            const views = found.parts.find(part => /\bviews?\b|\bwatching\b/i.test(part)) || "";
            items.push({
              id: found.id, title: found.title,
              channel: found.parts.find(part => part && part !== views && !/\bago\b/i.test(part)) || "",
              length: found.length, views,
              thumbnail: `https://i.ytimg.com/vi/${found.id}/mqdefault.jpg`,
            });
          }
          continue;
        }
        walk(value, depth + 1);
      }
    };
    walk(data, 0);
    return items;
  }
  window.__limaFeed = { items: (seen = new Set()) => dataItems(seen) };
})();
