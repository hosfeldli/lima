// Lima's bottled YouTube: playing with the screen off, Picture in Picture, the
// lock screen's Now Playing, and sponsor skipping (SponsorBlock).
//
// Runs in m.youtube.com's own page at document start. The app talks to it through
// window.__limaYT and hears from it on the limaYouTube message handler
// (YouTubeFeature.swift).
(() => {
  if (window.__limaYT) return;
  const post = message => { try { window.webkit.messageHandlers.limaYouTube.postMessage(message); } catch {} };
  const ask = async message => { try { return await window.webkit.messageHandlers.limaYouTube.postMessage(message); } catch { return null; } };

  // ---- Keep playing with the screen off --------------------------------------
  // YouTube pauses when the page is hidden. The page is never told it is.
  const define = (target, name, value) => {
    try { Object.defineProperty(target, name, { configurable: true, get: () => value }); } catch {}
  };
  define(Document.prototype, "hidden", false);
  define(Document.prototype, "webkitHidden", false);
  define(Document.prototype, "visibilityState", "visible");
  define(Document.prototype, "webkitVisibilityState", "visible");
  const swallow = event => event.stopImmediatePropagation();
  for (const name of ["visibilitychange", "webkitvisibilitychange", "pagehide", "freeze"]) {
    window.addEventListener(name, swallow, true);
    document.addEventListener(name, swallow, true);
  }

  const video = () => {
    const all = [...document.querySelectorAll("video")];
    return all.find(v => !v.paused) || all.find(v => v.readyState > 0 && v.src) || all[0] || null;
  };
  const isAd = v => !!v?.closest(".ad-showing, .ad-interrupting");
  const player = () => document.getElementById("movie_player");
  const looksNative = (fake, real) => {
    try { Object.defineProperty(fake, "toString", { value: () => Function.prototype.toString.call(real) }); } catch {}
    return fake;
  };

  let keepPlaying = false;
  let playingBefore = false;
  let pausedByUser = false;
  document.addEventListener("pause", event => {
    // A pause while Lima is in the background that you didn't ask for is the page's.
    if (keepPlaying && !pausedByUser && event.target instanceof HTMLVideoElement && !event.target.ended) {
      setTimeout(() => event.target.play().catch(() => {}), 50);
    }
  }, true);

  // ---- Now Playing -------------------------------------------------------------
  const videoID = () => new URL(location.href).searchParams.get("v");
  // Beside a playing video (the playlist, then YouTube's own Up Next), and on Home and the
  // other feeds, where each video is a rich item.
  const VIDEO_ITEMS = "ytm-playlist-panel-video-renderer, ytm-video-with-context-renderer, ytm-compact-video-renderer, ytm-rich-item-renderer";
  const ADS = ".ad-showing, ytm-promoted-video-renderer, ytm-ad-slot-renderer, ad-slot-renderer";
  const isAdItem = item => !!(item.closest(ADS) || item.querySelector(ADS));
  const metadata = () => {
    const session = navigator.mediaSession?.metadata;
    const v = video();
    const title = session?.title || document.querySelector(".slim-video-metadata-title, .slim-video-information-title, h2.slim-video-metadata-title-modern")?.textContent?.trim()
      || document.title.replace(/ - YouTube$/, "");
    const artist = session?.artist || document.querySelector(".slim-owner-channel-name, .slim-owner-icon-and-title .subhead, ytm-slim-owner-renderer a")?.textContent?.trim() || "";
    const id = videoID();
    const artwork = session?.artwork?.at(-1)?.src || (id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : "");
    return {
      type: "nowPlaying", id, title, artist, artwork,
      duration: Number.isFinite(v?.duration) ? v.duration : 0,
      position: v?.currentTime || 0,
      playing: !!v && !v.paused && !v.ended,
      ad: isAd(v),
    };
  };
  let lastReport = "";
  const report = () => {
    const now = metadata();
    if (!now.id) { if (lastReport) post({ type: "stopped" }); lastReport = ""; return; }
    const key = `${now.id}|${now.playing}|${now.title}|${Math.round(now.duration)}`;
    if (key === lastReport) return;
    lastReport = key;
    post(now);
  };
  for (const name of ["playing", "pause", "ended", "loadedmetadata", "durationchange", "seeked", "ratechange"]) {
    document.addEventListener(name, event => {
      if (event.target instanceof HTMLVideoElement) {
        if (name === "seeked") lastReport = "";
        report();
      }
    }, true);
  }

  // A video that ends plays the first one you chose with Play Next, before
  // YouTube's own autoplay (the app answers null when nothing is queued).
  document.addEventListener("ended", async event => {
    const v = event.target;
    if (!(v instanceof HTMLVideoElement) || isAd(v)) return;
    const queued = await ask({ type: "queueNext" });
    if (typeof queued === "string" && queued) window.__limaYT?.playVideo(queued);
  }, true);

  // ---- Sound for videos Lima started ------------------------------------------------
  // A video that starts without a tap in the page (from the car, Play Next, next) is
  // started muted by YouTube. Lima turns the sound on for the main player of a watch
  // page it asked for; Home's silent previews stay silent. Kept in the tab's session
  // storage, since a video can start in a new page load.
  const SOUND = "__limaSound";
  const wantSound = () => { try { sessionStorage.setItem(SOUND, String(Date.now())); } catch {} };
  const soundWanted = () => { try { return Date.now() - Number(sessionStorage.getItem(SOUND) || 0) < 60000; } catch { return false; } };
  const soundOn = v => {
    if (!(v instanceof HTMLVideoElement) || !v.muted || isAd(v) || !videoID() || !v.closest("#movie_player, #player")) return false;
    try { sessionStorage.removeItem(SOUND); } catch {}
    const p = player();
    if (p?.unMute) p.unMute();
    v.muted = false;
    if (v.paused) v.play().catch(() => {});
    return true;
  };
  document.addEventListener("playing", event => { if (soundWanted()) soundOn(event.target); }, true);

  // ---- Sponsor skipping ---------------------------------------------------------
  let segments = [];
  let segmentsFor = null;
  const skipped = new Set();
  const loadSegments = async () => {
    const id = videoID();
    if (!id || id === segmentsFor) return;
    segmentsFor = id;
    segments = [];
    skipped.clear();
    const reply = await ask({ type: "segments", id });
    if (segmentsFor === id && Array.isArray(reply)) segments = reply;
  };
  document.addEventListener("timeupdate", event => {
    const v = event.target;
    if (!(v instanceof HTMLVideoElement) || isAd(v)) return;
    if (videoID() !== segmentsFor) { loadSegments(); return; }
    const t = v.currentTime;
    for (const segment of segments) {
      const [start, end] = segment.segment;
      if (t >= start && t < end - 0.3 && !skipped.has(segment.UUID)) {
        skipped.add(segment.UUID);
        v.currentTime = end;
        post({ type: "skipped", category: segment.category, seconds: Math.round(end - start) });
      }
    }
  }, true);
  document.addEventListener("loadedmetadata", () => loadSegments(), true);

  // ---- What the app can ask -------------------------------------------------------
  window.__limaYT = {
    background(on) {
      keepPlaying = on;
      if (on) pausedByUser = false;
      const v = video();
      if (on && v && v.paused && !v.ended && v.currentTime > 0 && playingBefore) v.play().catch(() => {});
    },
    willBackground() {
      const v = video();
      playingBefore = !!v && !v.paused && !v.ended;
    },
    // Through YouTube's own player where it has one: it pauses a video started
    // behind its back again, so Now Playing's play didn't hold.
    play() {
      pausedByUser = false;
      wantSound();
      const p = player();
      if (soundOn(video())) return;
      if (p?.playVideo) p.playVideo(); else video()?.play().catch(() => {});
      setTimeout(() => { const v = video(); if (v?.paused && !pausedByUser) v.play().catch(() => {}); }, 400);
    },
    pause() { pausedByUser = true; const p = player(); if (p?.pauseVideo) p.pauseVideo(); else video()?.pause(); },
    toggle() { const v = video(); if (!v || v.paused) this.play(); else this.pause(); },
    seek(seconds) {
      const p = player(), to = Math.max(0, seconds);
      if (p?.seekTo) p.seekTo(to, true); else { const v = video(); if (v) v.currentTime = to; }
    },
    skip(by) { const v = video(); if (v) this.seek(v.currentTime + by); },
    // The car's, the AirPods' and Control Center's next and previous: like a music
    // player. Next is YouTube's own next (the playlist's, else Up next); previous
    // goes back to the start, or to the video before if it's in its first seconds.
    // Play Next comes first: a video you chose in Lima plays before YouTube's own.
    async next() {
      pausedByUser = false;
      wantSound();
      const queued = await ask({ type: "queueNext" });
      if (typeof queued === "string" && queued) return this.playVideo(queued) && "queue";
      const own = document.querySelector(".player-control-next-button:not([disabled]), button[aria-label='Next video' i]:not([disabled])");
      if (own) { own.click(); return "button"; }
      const current = videoID();
      const link = [...document.querySelectorAll("ytm-playlist-panel-video-renderer a[href*='/watch'], ytm-video-with-context-renderer a[href*='/watch'], ytm-compact-video-renderer a[href*='/watch'], a.compact-media-item-image[href*='/watch']")]
        .find(a => { try { const id = new URL(a.href, location.href).searchParams.get("v"); return id && id !== current; } catch { return false; } });
      if (link) { link.click(); return "link"; }
      return false;
    },
    previous() {
      const v = video();
      if (v && v.currentTime > 3) { this.seek(0); return "start"; }
      const own = document.querySelector(".player-control-previous-button:not([disabled]), button[aria-label='Previous video' i]:not([disabled])");
      if (own) { own.click(); return "button"; }
      if (history.length > 1) { pausedByUser = false; wantSound(); history.back(); return "back"; }
      if (v) v.currentTime = 0;
      return "start";
    },
    // CarPlay's list: plays one of the videos upNext() listed, through its own
    // link (YouTube's in-page navigation, so it keeps playing with the screen off).
    playVideo(id) {
      if (!/^[\w-]{6,20}$/.test(String(id))) return false;
      pausedByUser = false;
      wantSound();
      const link = [...document.querySelectorAll(`a[href*='v=${id}']`)].find(a => a.closest(VIDEO_ITEMS));
      if (link) { link.click(); return "link"; }
      location.assign(`/watch?v=${id}`);
      return "load";
    },
    upNext: () => upNext(),
    // One listed video's title, channel, length and views (Play Next from a link's menu).
    describe(id) {
      if (!/^[\w-]{6,20}$/.test(String(id))) return null;
      for (const item of document.querySelectorAll(VIDEO_ITEMS)) {
        const link = item.querySelector(`a[href*='v=${id}']`);
        if (link && !isAdItem(item)) return describeItem(item, id);
      }
      return null;
    },
    pip() {
      const v = video();
      if (!v) return false;
      if (v.webkitSupportsPresentationMode?.("picture-in-picture")) {
        v.webkitSetPresentationMode(v.webkitPresentationMode === "picture-in-picture" ? "inline" : "picture-in-picture");
        return true;
      }
      if (document.pictureInPictureEnabled) { v.requestPictureInPicture().catch(() => {}); return true; }
      return false;
    },
    state: metadata,
  };

  // ---- Up next, for CarPlay ---------------------------------------------------------
  // The videos the page lists (a video's Up next, else the home feed's), each with
  // its title, length and views as YouTube shows them. Sent when the list changes.
  function describeItem(item, id) {
    const text = selector => item.querySelector(selector)?.textContent?.trim() || "";
    const title = text(".media-item-headline, .compact-media-item-headline, h3, h4");
    if (!title) return null;
    const bylines = [...item.querySelectorAll(".ytmBadgeAndBylineRendererItemByline, .media-item-byline, .compact-media-item-byline")].map(node => node.textContent.trim());
    return {
      id, title,
      channel: bylines.find(line => !/\bviews?\b|\bwatching\b/i.test(line)) || "",
      length: text("ytm-thumbnail-overlay-time-status-renderer, .ytBadgeShapeText"),
      views: bylines.find(line => /\bviews?\b|\bwatching\b/i.test(line)) || "",
      thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    };
  }
  // YouTube only draws the tiles that are on screen, and Lima's page isn't on one while
  // you're on another tab or the phone is locked in the car. The videos are still in the
  // data the page loaded with, so Up Next reads them from there when no tiles are drawn.
  // That data belongs to the address the page loaded at: YouTube keeps it as it is when
  // you move to another page inside it.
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
  function upNext() {
    const current = videoID();
    const seen = new Set(current ? [current] : []);
    const items = [];
    for (const item of document.querySelectorAll(VIDEO_ITEMS)) {
      const link = item.querySelector("a[href*='/watch']");
      let id = null;
      try { id = link && new URL(link.href, location.href).searchParams.get("v"); } catch {}
      if (!id || seen.has(id) || isAdItem(item)) continue;
      const described = describeItem(item, id);
      // Courses and playlists ("10 lessons") aren't one video to play.
      if (!described || (described.length && !/^\d+(:\d\d)+$/.test(described.length))) continue;
      seen.add(id);
      items.push(described);
      if (items.length >= 20) break;
    }
    if (!items.length) items.push(...dataItems(seen));
    // Home's tiles don't always show the channel and views; the page's data has them.
    else if (items.some(item => !item.channel || !item.views)) {
      const known = new Map(dataItems(new Set()).map(item => [item.id, item]));
      for (const item of items) {
        const data = known.get(item.id);
        if (!data) continue;
        item.channel ||= data.channel;
        item.views ||= data.views;
        item.length ||= data.length;
      }
    }
    return { type: "upNext", watching: !!current, items };
  }
  let lastUpNext = "";
  let upNextTimer = 0;
  const sendUpNext = () => {
    upNextTimer = 0;
    const list = upNext();
    const key = JSON.stringify(list);
    if (key !== lastUpNext) { lastUpNext = key; post(list); }
  };
  new MutationObserver(() => { if (!upNextTimer) upNextTimer = setTimeout(sendUpNext, 1500); })
    .observe(document, { childList: true, subtree: true });
  window.addEventListener("load", () => setTimeout(sendUpNext, 500));

  // ---- The Lock Screen's, Control Center's, the car's and AirPods' buttons --------
  // WebKit hands every one of them to the page's media session, never to the app,
  // so Lima answers them here, and YouTube's own handlers for them aren't taken.
  const session = navigator.mediaSession;
  if (session?.setActionHandler) {
    const api = window.__limaYT;
    const offset = details => Number(details?.seekOffset) > 0 ? Number(details.seekOffset) : 10;
    const ours = {
      play: () => api.play(),
      pause: () => api.pause(),
      stop: () => api.pause(),
      seekforward: details => api.skip(offset(details)),
      seekbackward: details => api.skip(-offset(details)),
      seekto: details => { if (Number.isFinite(details?.seekTime)) api.seek(details.seekTime); },
      nexttrack: () => api.next(),
      previoustrack: () => api.previous(),
    };
    const set = session.setActionHandler;
    for (const [action, handler] of Object.entries(ours)) {
      // The last few, for checking on a phone by hand (window.__limaActions).
      const heard = details => { const log = window.__limaActions ||= []; log.push(action); log.splice(0, log.length - 20); handler(details); };
      try { set.call(session, action, heard); } catch {}
    }
    try {
      session.setActionHandler = looksNative(function (action, handler) {
        if (action in ours) return;
        return set.call(this, action, handler);
      }, set);
    } catch {}
  }
})();
