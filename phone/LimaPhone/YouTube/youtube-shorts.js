// Lima's bottled YouTube: Shorts are always gone.
//
// Runs in m.youtube.com's own page at document start. When YouTube changes its
// markup, this is the file to update: SELECTORS for what's hidden, and
// shortsID/watchURL for links. Kept cheap: one style sheet does most of the work,
// and a single MutationObserver, batched to one pass a frame, does the rest.
(() => {
  if (window.__limaShorts) return;
  window.__limaShorts = true;

  // Everything that is a Short or a shelf of them. :has() lets one rule hide the
  // card around a Shorts link wherever YouTube puts it.
  const SELECTORS = [
    "ytm-reel-shelf-renderer",
    "ytm-shorts-lockup-view-model",
    "ytm-shorts-lockup-view-model-v2",
    "ytm-reel-item-renderer",
    "ytm-rich-section-renderer:has(ytm-reel-shelf-renderer)",
    "ytm-rich-section-renderer:has(ytm-shorts-lockup-view-model)",
    "ytm-rich-section-renderer:has(ytm-shorts-lockup-view-model-v2)",
    "ytm-rich-section-renderer:has(a[href^='/shorts/'])",
    "ytm-rich-item-renderer:has(a[href^='/shorts/'])",
    "ytm-video-with-context-renderer:has(a[href^='/shorts/'])",
    "ytm-compact-video-renderer:has(a[href^='/shorts/'])",
    "ytm-item-section-renderer:has(> lazy-list > ytm-reel-shelf-renderer)",
    "grid-shelf-view-model:has(ytm-shorts-lockup-view-model)",
    "grid-shelf-view-model:has(ytm-shorts-lockup-view-model-v2)",
    "ytm-pivot-bar-item-renderer:has(.pivot-shorts)",
    "ytm-pivot-bar-item-renderer:has([class*='shorts' i])",
    "a[href$='/shorts'][role='tab']",
    "yt-tab-shape:has(a[href$='/shorts'])",
    "ytm-tab-renderer:has(a[href$='/shorts'])",
  ];
  const CHIP_TEXT = /^shorts$/i;

  const style = document.createElement("style");
  style.id = "lima-no-shorts";
  style.textContent = `${SELECTORS.join(",\n")} { display: none !important; }`;
  const addStyle = () => {
    if (style.isConnected) return;
    (document.head || document.documentElement)?.appendChild(style);
  };
  addStyle();

  // /shorts/ID (and youtube.com/shorts/ID) as the ordinary watch page.
  const shortsID = href => {
    try {
      const url = new URL(href, location.href);
      if (!/(^|\.)youtube\.com$|^youtu\.be$/.test(url.hostname)) return null;
      const match = /^\/shorts\/([A-Za-z0-9_-]{6,})/.exec(url.pathname);
      return match ? match[1] : null;
    } catch {
      return null;
    }
  };
  const watchURL = id => `/watch?v=${id}`;
  window.__limaWatchURL = href => {
    const id = shortsID(href);
    return id ? watchURL(id) : null;
  };

  const leaveShorts = () => {
    const id = shortsID(location.href);
    if (id) location.replace(watchURL(id));
  };
  leaveShorts();

  // YouTube is a single-page app: catch its own navigations to a Short.
  for (const name of ["pushState", "replaceState"]) {
    const original = history[name];
    history[name] = function (state, title, url) {
      const id = url != null ? shortsID(String(url)) : null;
      if (id) {
        location.replace(watchURL(id));
        return;
      }
      return original.apply(this, arguments);
    };
  }
  window.addEventListener("popstate", leaveShorts, true);

  // A tap on any link to a Short opens the video instead.
  document.addEventListener("click", event => {
    const link = event.target?.closest?.("a[href]");
    const id = link && shortsID(link.getAttribute("href"));
    if (!id) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    location.assign(watchURL(id));
  }, true);

  // Links rewritten as they arrive, and the "Shorts" filter chips hidden.
  let queued = false;
  const pass = () => {
    queued = false;
    addStyle();
    for (const link of document.querySelectorAll("a[href*='/shorts/']")) {
      const id = shortsID(link.getAttribute("href"));
      if (id) link.setAttribute("href", watchURL(id));
    }
    for (const chip of document.querySelectorAll("ytm-chip-cloud-chip-renderer, yt-chip-cloud-chip-renderer, chip-shape, .chip-container")) {
      if (chip.style.display !== "none" && CHIP_TEXT.test(chip.textContent.trim())) chip.style.display = "none";
    }
  };
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(pass);
  });
  const start = () => {
    observer.observe(document.documentElement, { childList: true, subtree: true });
    pass();
  };
  if (document.documentElement) start();
  else document.addEventListener("readystatechange", start, { once: true });
})();
