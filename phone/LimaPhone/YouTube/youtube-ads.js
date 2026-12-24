// Lima's bottled YouTube: ads are always gone.
//
// Three layers, so one YouTube change doesn't bring the ads back:
// 1. The player is never told about ads: the ad fields are pruned from every
//    player response (the way uBlock Origin's json-prune does on youtube.com).
// 2. Ad slots in the feed, search and the watch page are hidden (AD_SELECTORS).
// 3. If an ad starts anyway, it is muted, fast-forwarded to its end and skipped.
// Lima's content rules (Blocking/) block the ad and tracking requests themselves.
// Runs in m.youtube.com's own page at document start.
(() => {
  if (window.__limaNoAds) return;
  window.__limaNoAds = true;

  // ---- 1. No ads in the player's data ---------------------------------------
  const AD_KEYS = ["adPlacements", "adSlots", "playerAds", "adBreakHeartbeatParams", "adBreakParams"];
  const prune = value => {
    if (!value || typeof value !== "object") return value;
    for (const key of AD_KEYS) if (key in value) delete value[key];
    if (value.playerResponse && typeof value.playerResponse === "object") prune(value.playerResponse);
    if (Array.isArray(value)) for (const item of value) if (item && item.playerResponse) prune(item.playerResponse);
    return value;
  };
  const looksNative = (fake, real) => {
    try { Object.defineProperty(fake, "toString", { value: () => Function.prototype.toString.call(real) }); } catch {}
    return fake;
  };

  const parse = JSON.parse;
  JSON.parse = looksNative(function () {
    const value = parse.apply(this, arguments);
    try { return prune(value); } catch { return value; }
  }, parse);

  const json = Response.prototype.json;
  Response.prototype.json = looksNative(function () {
    return json.apply(this, arguments).then(value => { try { return prune(value); } catch { return value; } });
  }, json);

  // The first page's player response arrives as a global, before any fetch.
  for (const name of ["ytInitialPlayerResponse", "playerResponse"]) {
    let held;
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        get: () => held,
        set: value => { held = prune(value); },
      });
    } catch {}
  }

  // ---- 2. No ad slots --------------------------------------------------------
  const AD_SELECTORS = [
    "ad-slot-renderer",
    "ytm-ad-slot-renderer",
    "ytm-promoted-sparkles-web-renderer",
    "ytm-promoted-sparkles-text-search-renderer",
    "ytm-promoted-video-renderer",
    "ytm-companion-ad-renderer",
    "ytm-companion-slot",
    "ytm-in-feed-ad-layout-renderer",
    "ytm-display-ad-renderer",
    "ytm-banner-promo-renderer",
    "ytm-statement-banner-renderer",
    "ytm-mealbar-promo-renderer",
    "ytm-paid-content-overlay-renderer",
    "ytm-engagement-panel-section-list-renderer[target-id='engagement-panel-ads']",
    "ytm-rich-item-renderer:has(ad-slot-renderer)",
    "ytm-rich-item-renderer:has(ytm-ad-slot-renderer)",
    "ytm-item-section-renderer:has(ad-slot-renderer)",
    "ytm-rich-section-renderer:has(ytm-statement-banner-renderer)",
    "#player-ads",
    ".ytp-ad-module",
    ".ytp-ad-overlay-container",
    ".ytp-ad-image-overlay",
    ".ytm-ad-badge",
    "panel-ad-header-image-lockup-view-model",
    "yt-mealbar-promo-renderer",
    "ytm-upsell-dialog-renderer",
    // "Open App" and other ways out to YouTube's own app.
    "ytm-button-renderer:has(> a[href^='vnd.youtube:'])",
    "a[href^='vnd.youtube:']",
    "ytm-open-app-promo-renderer",
  ];
  const style = document.createElement("style");
  style.id = "lima-no-ads";
  style.textContent = `${AD_SELECTORS.join(",\n")} { display: none !important; }`;
  const addStyle = () => { if (!style.isConnected) (document.head || document.documentElement)?.appendChild(style); };
  addStyle();
  document.addEventListener("DOMContentLoaded", addStyle);

  // ---- 3. An ad that plays anyway is skipped ---------------------------------
  const SKIP_BUTTONS = ".ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button, .ytp-ad-skip-button-slot button, button[id^='skip-button'], .ytm-skip-ad-button";
  const playerOf = video => video.closest(".html5-video-player, #movie_player");
  const isAd = player => !!player && (player.classList.contains("ad-showing") || player.classList.contains("ad-interrupting"));
  let skipping = null;

  const check = video => {
    const player = playerOf(video);
    if (isAd(player)) {
      if (!skipping) {
        skipping = { muted: video.muted, rate: video.playbackRate };
        try { window.webkit.messageHandlers.limaYouTube.postMessage({ type: "adSkipped" }); } catch {}
      }
      video.muted = true;
      if (Number.isFinite(video.duration) && video.duration > 0 && video.currentTime < video.duration - 0.2) {
        video.currentTime = Math.max(video.currentTime, video.duration - 0.1);
      } else {
        video.playbackRate = 16;
      }
      player.querySelector(SKIP_BUTTONS)?.click();
    } else if (skipping) {
      video.muted = skipping.muted;
      video.playbackRate = skipping.rate || 1;
      skipping = null;
    }
  };
  for (const name of ["loadedmetadata", "playing", "timeupdate", "durationchange"]) {
    document.addEventListener(name, event => {
      if (event.target instanceof HTMLVideoElement) check(event.target);
    }, true);
  }
})();
