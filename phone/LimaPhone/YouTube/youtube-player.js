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
    play() { pausedByUser = false; video()?.play().catch(() => {}); },
    pause() { pausedByUser = true; video()?.pause(); },
    toggle() { const v = video(); if (v?.paused) this.play(); else this.pause(); },
    seek(seconds) { const v = video(); if (v) v.currentTime = Math.max(0, seconds); },
    skip(by) { const v = video(); if (v) v.currentTime = Math.max(0, v.currentTime + by); },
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
})();
