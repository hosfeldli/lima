// Lima's look for the bottled YouTube: the Mac's colours (browser/overlay/lima/ui/theme.css),
// the system font and round corners, and none of YouTube's own bars: Lima's bar under the
// page does what they did (YouTubeBar.swift). Only looks: the feed and player are YouTube's.
//
// Runs in m.youtube.com's own page at document start. When YouTube changes its markup and
// something looks off, this is the file to update; nothing else depends on it.
(() => {
  if (window.__limaLook || !/(^|\.)youtube\.com$/.test(location.hostname)) return;
  window.__limaLook = true;
  const css = `
    :root { --l-bg: #ffffff; --l-side: #f2f3f5; --l-raised: #eceef1; --l-line: #e2e4e8; --l-ink: #222428; --l-soft: #4f545c; --l-muted: #666b73; --l-act: #2c2f34; --l-on: #ffffff; }
    @media (prefers-color-scheme: dark) {
      :root { --l-bg: #1c1d1f; --l-side: #202124; --l-raised: #313338; --l-line: #3a3d42; --l-ink: #ecedef; --l-soft: #c3c6cc; --l-muted: #a2a6ae; --l-act: #e8e9ec; --l-on: #1c1d1f; }
    }
    html, html[darker-dark-theme], html[darker-dark-theme][dark], ytm-app {
      --yt-spec-base-background: var(--l-bg) !important; --yt-spec-raised-background: var(--l-bg) !important; --yt-spec-menu-background: var(--l-bg) !important;
      --yt-spec-general-background-a: var(--l-bg) !important; --yt-spec-general-background-b: var(--l-side) !important;
      --yt-spec-brand-background-primary: var(--l-bg) !important; --yt-spec-brand-background-solid: var(--l-bg) !important;
      --yt-spec-text-primary: var(--l-ink) !important; --yt-spec-text-secondary: var(--l-muted) !important;
      --yt-spec-icon-inactive: var(--l-soft) !important; --yt-spec-icon-active-other: var(--l-soft) !important;
      --yt-spec-badge-chip-background: var(--l-raised) !important; --yt-spec-additive-background: var(--l-raised) !important; --yt-spec-mono-tonal-hover: var(--l-raised) !important;
      --yt-spec-10-percent-layer: var(--l-line) !important; --yt-spec-outline: var(--l-line) !important;
      --yt-spec-call-to-action: var(--l-ink) !important; --yt-spec-themed-blue: var(--l-ink) !important; --yt-spec-mono-filled-hover: var(--l-act) !important;
    }
    html, body, ytm-app { background: var(--l-bg) !important; }
    body, body *:not(#movie_player *) { font-family: -apple-system, system-ui, sans-serif !important; font-stretch: normal !important; font-variation-settings: normal !important; }
    ytm-mobile-topbar-renderer, .mobile-topbar-header-background, ytm-pivot-bar-renderer { display: none !important; }
    /* An empty Home's own search box opens in the top bar, which is Lima's bar now. */
    .search-bar-entry-point-buttons { display: none !important; }
    .feed-nudge-content-wrapper, ytm-sign-in-promo-with-background-renderer, ytm-promo, a.sign-in-header { background: var(--l-bg) !important; }
    .ytSpecButtonShapeNextFilled.ytSpecButtonShapeNextCallToAction { background: var(--l-act) !important; color: var(--l-on) !important; }
    ytm-app:not(:has(ytm-watch)) .page-container { padding-top: 10px !important; }
    /* The filters stood under the top bar. */
    .chip-bar { top: 0 !important; background: var(--l-bg) !important; }
    ytm-rich-item-renderer .ytLockupViewModelVertical > a.ytLockupViewModelContentImage:not(:has(yt-collections-stack)) { width: auto !important; margin: 0 12px !important; border-radius: 12px !important; overflow: hidden !important; }
    ytm-app { padding-top: 0 !important; padding-bottom: 0 !important; }
    #player-container-id, .player-container.sticky-player { top: 0 !important; }
    .media-item-thumbnail-container:not(.stacked) { margin-left: 12px !important; margin-right: 12px !important; }
    .video-thumbnail-container-large, .media-item-thumbnail-container img, .video-thumbnail-img { border-radius: 12px !important; }
    .media-item-headline, .media-item-headline *, .compact-media-item-headline, .compact-media-item-headline *, .ytVideoMetadataViewModelTitle, .ytVideoMetadataViewModelTitle * { font-weight: 600 !important; }
    ytm-chip-cloud-chip-renderer .chip-container, chip-shape .ytChipShapeChip { border-radius: 8px !important; }
  `;
  const style = document.createElement("style");
  style.id = "lima-look";
  style.textContent = css;
  const add = () => { if (!style.isConnected) (document.head || document.documentElement)?.appendChild(style); };
  add();
  document.addEventListener("DOMContentLoaded", add, { once: true });
})();
