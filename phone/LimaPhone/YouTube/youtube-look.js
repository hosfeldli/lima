// Lima's look for the bottled YouTube: the Mac's colours (browser/overlay/lima/ui/theme.css),
// the system font and round corners, and none of YouTube's own bars: Lima's header over the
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
    /* What sits under the video on its page left room for the top bar as well: the filters
       over its list, which stood on a strip of the list (or on the video), and the panel
       comments and the description open in. Upright only: YouTube lays it out anew on its side. */
    html.watch-scroll { scroll-padding-top: 0 !important; }
    html.watch-scroll.sticky-player { scroll-padding-top: 56.25vw !important; }
    @media (orientation: portrait) {
      /* YouTube fixes the video in place, and iOS drew it hundreds of points down the page
         through a quick flick back up. Stuck to the top instead, it scrolls with the page's
         own layers and stays put. Full screen is YouTube's. */
      body > .player-container.sticky-player:not([faux-fullscreen=true] *) { position: sticky !important; height: 56.25vw; margin-bottom: -56.25vw; }
      ytm-related-chip-cloud-renderer, ytm-related-chip-cloud-renderer.chips-visible { top: calc(56.25vw + 48px) !important; z-index: 1 !important; }
      ytm-engagement-panel:not(.is-shorts-style) { top: 56.25vw !important; }
    }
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
  // YouTube sends its whole style sheet dark or light, going by a cookie from the last visit,
  // so its words were white on white once the phone turned light. When the sheet isn't the
  // phone's, the cookie is put right and YouTube's own other sheet takes its place: nothing
  // loads again, and a video plays on.
  const DARK = 0x40000400; // In the cookie's f6: dark by the phone, dark by choice.
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  const isDark = () => (getComputedStyle(root).color.match(/\d+/g) || [0]).slice(0, 3).some(part => Number(part) > 127);
  let swapping = false;
  const follow = async () => {
    root.toggleAttribute("dark", dark.matches);
    const sheet = document.getElementById("c3-css");
    if (swapping || !sheet || isDark() === dark.matches) return;
    swapping = true;
    const wanted = dark.matches;
    try {
      const pref = new URLSearchParams((document.cookie.match(/(?:^|; )PREF=([^;]*)/) || [])[1] || "");
      const flags = ((parseInt(pref.get("f6") || "0", 16) & ~DARK) | (wanted ? 0x40000000 : 0)) >>> 0;
      if (flags) pref.set("f6", flags.toString(16)); else pref.delete("f6");
      document.cookie = `PREF=${pref}; domain=.youtube.com; path=/; max-age=31536000; secure`;
      // Read as text: YouTube's page lets no script parse HTML (TrustedHTML).
      const link = (await (await fetch("/")).text()).match(/<link[^>]*\bid="c3-css"[^>]*>/)?.[0] || "";
      const href = link.match(/\bhref="([^"]+)"/)?.[1].replace(/&amp;/g, "&");
      if (href && new URL(href, location.href).origin === location.origin && href !== sheet.getAttribute("href")) {
        await new Promise(done => { sheet.onload = sheet.onerror = done; sheet.setAttribute("href", href); setTimeout(done, 8000); });
      }
    } catch {
      // Offline: as it was, until the next page.
    } finally {
      swapping = false;
    }
    // It turned back meanwhile.
    if (dark.matches !== wanted) follow();
  };
  dark.addEventListener("change", follow);
  if (document.readyState === "complete") follow(); else addEventListener("load", follow, { once: true });
})();
