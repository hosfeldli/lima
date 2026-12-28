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

  // ---- Playing until you pause --------------------------------------------------
  // Once a video plays, it plays on until you pause it: with a pause button (YouTube's
  // own, the mini player's, the Lock Screen's, the car's, AirPods'). Any other pause,
  // from opening or leaving Lima, the page moving between windows, or WebKit or YouTube
  // pausing it, is undone. A call or Siri holds it, and it plays on after. Kept in the
  // tab's session storage, since a chosen video can start in a new page load.
  const WANT = "__limaWant";
  let wanted = (() => { try { return sessionStorage.getItem(WANT) === "1"; } catch { return false; } })();
  // A call or Siri has the sound, and you paused: both hold through a new page load too.
  const flag = name => ({
    get: () => { try { return sessionStorage.getItem(name) === "1"; } catch { return false; } },
    set: on => { try { sessionStorage.setItem(name, on ? "1" : "0"); } catch {} },
  });
  const heldFlag = flag("__limaHeld"), pausedFlag = flag("__limaPaused");
  let held = heldFlag.get();
  const hold = on => { held = !!on; heldFlag.set(held); };
  const want = on => { wanted = !!on; try { sessionStorage.setItem(WANT, wanted ? "1" : "0"); } catch {} };
  const isMain = v => v instanceof HTMLVideoElement && !!videoID() && !!v.closest("#movie_player, #player");
  const atEnd = v => !!v && (v.ended || (Number.isFinite(v.duration) && v.duration > 0 && v.currentTime >= v.duration - 0.6));
  // A pause right after your finger was on the player is yours.
  let touched = { at: 0, player: false };
  // YouTube draws its buttons over the video, not always inside its player.
  const onVideo = event => {
    const point = event.touches?.[0] || event, box = video()?.getBoundingClientRect();
    return !!videoID() && !!box && box.width > 0 && event.type !== "keydown" && !event.target?.closest?.("a[href*='/watch']")
      && point.clientX >= box.left && point.clientX <= box.right && point.clientY >= box.top && point.clientY <= box.bottom;
  };
  let tappedVideo = 0;
  for (const name of ["pointerdown", "touchstart", "click", "keydown"]) {
    document.addEventListener(name, event => {
      // A video you tap, or the player, is yours to start.
      if (event.isTrusted && event.target?.closest?.("a[href*='/watch']")) tappedVideo = Date.now();
      if (event.isTrusted && (event.target?.closest?.("a[href*='/watch'], #player, #movie_player, ytm-player") || onVideo(event))) pausedFlag.set(false);
      if (event.isTrusted) touched = { at: Date.now(), player: !!event.target?.closest?.("#player, #movie_player, ytm-custom-control, .player-controls-content, ytm-player") || onVideo(event) };
    }, true);
  }
  // A link out of the video's page (its channel, a hashtag): Lima opens it beside the
  // video, which plays on in the small window (YouTubePlayer.shrink).
  window.addEventListener("click", event => {
    const link = videoID() && event.target?.closest?.("a[href]");
    if (!link) return;
    let to;
    try { to = new URL(link.href, location.href); } catch { return; }
    if (to.hostname !== location.hostname || to.pathname === location.pathname || /^\/(watch|shorts|redirect|signin|logout)/.test(to.pathname)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    post({ type: "leave", href: to.href });
  }, true);
  const tappedPause = () => touched.player && Date.now() - touched.at < 1500;
  // The floating window (Picture in Picture) and iOS's own full screen have buttons of
  // their own, which no touch in the page tells of: there, a pause or a play is yours,
  // unless the video is just moving in or out, or a call took the sound (`held`, told a
  // moment later, so the pause waits for it).
  const outside = v => !!v?.webkitPresentationMode && v.webkitPresentationMode !== "inline";
  let movedAt = 0, outsideTimer = 0, closedAt = 0, pausedAt = 0;
  const playOn = () => { want(true); pausedFlag.set(false); if (!held) resume(); };
  // WebKit pauses a floating video too, about a second after Lima leaves the screen.
  const moving = () => Date.now() - movedAt < 2000;
  document.addEventListener("webkitpresentationmodechanged", event => {
    if (!isMain(event.target)) return;
    movedAt = Date.now();
    // Out of full screen as you left: iOS floated it, and it's back in its page when you return.
    if (lastMode === "fullscreen" && event.target.webkitPresentationMode === "picture-in-picture") floated = true;
    lastMode = event.target.webkitPresentationMode;
    if (!outside(event.target)) {
      floated = false;
      // Closing the floating window only puts it away: the video plays on, heard from
      // the background. iOS pauses it as it closes, a moment before or after; one you had
      // paused already stays paused.
      closedAt = Date.now();
      clearTimeout(outsideTimer);
      if (wanted || closedAt - pausedAt < 700) playOn();
    }
  }, true);
  // Whether it floated as you left, so it goes back into its page when you return.
  let floated = false, landing = 0, lastMode = "inline";
  // iOS floats a video by itself when you leave Lima from full screen. YouTube takes that
  // for the end of full screen and leaves it once more, which closes the floating window
  // a moment after it opened: not while it floats.
  for (const name of ["webkitExitFullscreen", "webkitExitFullScreen"]) {
    const real = HTMLVideoElement.prototype[name];
    if (!real) continue;
    HTMLVideoElement.prototype[name] = looksNative(function () {
      if (this.webkitPresentationMode === "picture-in-picture") return;
      return real.call(this);
    }, real);
  }
  let resumeTimers = [];
  const resume = () => {
    resumeTimers.forEach(clearTimeout);
    resumeTimers = [50, 400, 1200, 2500, 5000, 9000].map(ms => setTimeout(() => {
      const v = video();
      if (!wanted || held || !isMain(v) || !v.paused || atEnd(v) || isAd(v)) return;
      const p = player();
      if (p?.playVideo) p.playVideo();
      setTimeout(() => { if (wanted && !held && v.paused && !atEnd(v)) v.play().catch(() => {}); }, 150);
    }, ms));
    // Still paused after all of that: the app looks after it (YouTubePlayer.watchOver).
    resumeTimers.push(setTimeout(() => { const v = video(); if (wanted && !held && isMain(v) && v.paused && !atEnd(v) && !isAd(v)) post({ type: "stuck", id: videoID() }); }, 12000));
  };
  // You paused it, or got out of the car: it stays paused, whatever loads or retries.
  const stop = v => { const p = player(); if (p?.pauseVideo) p.pauseVideo(); else v?.pause(); };
  // Paused without your seeing or hearing it start, but on its picture, not black.
  const rest = v => {
    if (!v.requestVideoFrameCallback) { stop(v); return; }
    const muted = v.muted;
    let done = false;
    const now = () => { if (done) return; done = true; if (pausedFlag.get()) stop(v); v.muted = muted; };
    v.muted = true;
    v.requestVideoFrameCallback(now);
    setTimeout(now, 1500);
  };
  const pausedByYou = () => {
    if (wanted) pausedAt = Date.now();
    want(false);
    pausedFlag.set(true);
    resumeTimers.forEach(clearTimeout);
    post({ type: "pausedByYou" });
  };
  // Something was chosen, or play pressed: it's wanted, with its sound, and whoever held
  // the sound before no longer does.
  const begin = () => { want(true); hold(false); pausedFlag.set(false); wantSound(); };
  document.addEventListener("pause", event => {
    const v = event.target;
    if (!isMain(v) || isAd(v)) return;
    if (atEnd(v)) { nearEnd(v); return; }
    if (tappedPause()) { pausedByYou(); return; }
    if (outside(v) && moving()) { if (wanted && !held) resume(); return; }
    if (outside(v) && !held) {
      clearTimeout(outsideTimer);
      // No earlier try to play on may answer your pause.
      resumeTimers.forEach(clearTimeout);
      outsideTimer = setTimeout(() => {
        if (!v.paused || held || !wanted) return;
        if (outside(v)) pausedByYou(); else resume();
      }, 600);
      return;
    }
    if (wanted && !held) resume();
  }, true);
  document.addEventListener("playing", event => {
    const v = event.target;
    if (!isMain(v) || isAd(v)) return;
    // YouTube starting a page's video by itself, after you paused.
    if (pausedFlag.get() && outside(v) && !moving()) begin();
    if (pausedFlag.get() && !touched.player) { rest(v); return; }
    want(true);
    remember();
    if (repeating && repeating !== videoID()) { repeating = null; v.loop = false; post({ type: "repeat", on: false }); }
  }, true);
  // Waiting for data, or broken: the app looks after it if it doesn't go on by itself.
  let waitingTimer = 0;
  for (const name of ["waiting", "error"]) {
    document.addEventListener(name, event => {
      const v = event.target;
      if (!isMain(v) || !wanted) return;
      const at = v.currentTime, id = videoID();
      clearTimeout(waitingTimer);
      waitingTimer = setTimeout(() => { if (wanted && !held && videoID() === id && video()?.currentTime === at && !atEnd(v)) post({ type: "stuck", id }); }, name === "error" ? 1500 : 12000);
    }, true);
  }

  // The videos that played, for the car's previous. In the tab's session storage.
  const PAST = "__limaPast";
  const past = () => { try { return JSON.parse(sessionStorage.getItem(PAST)) || []; } catch { return []; } };
  const setPast = ids => { try { sessionStorage.setItem(PAST, JSON.stringify(ids.slice(-30))); } catch {} };
  const remember = () => { const id = videoID(), ids = past(); if (id && ids.at(-1) !== id) setPast([...ids, id]); };
  // A video you chose (here, in the car, or next) that loads paused starts.
  for (const name of ["loadeddata", "canplay"]) {
    document.addEventListener(name, event => {
      if (wanted && !held && isMain(event.target) && event.target.paused) resume();
    }, true);
  }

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
      // Whether it plays on (false once you've paused it).
      wanted,
      ad: isAd(v),
    };
  };
  // Whether YouTube says this video can't play here (gone, private, not in browsers).
  const problem = () => {
    const answer = player()?.getPlayerResponse?.();
    const status = answer?.playabilityStatus?.status;
    const about = answer?.videoDetails?.videoId;
    return !!status && status !== "OK" && (!about || about === videoID());
  };
  let lastReport = "", reportedAt = 0, reportedPlaying = false;
  const report = () => {
    const now = metadata();
    if (!now.id) { if (lastReport) post({ type: "stopped" }); lastReport = ""; return; }
    const key = `${now.id}|${now.playing}|${now.title}|${Math.round(now.duration)}`;
    if (key === lastReport) return;
    lastReport = key;
    reportedAt = now.position;
    reportedPlaying = now.playing;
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

  // Where it is, every ten seconds of it, so its place is kept however Lima ends; and at
  // once when it plays though the last word was that it didn't (WebKit can play on without
  // saying so when Lima comes and goes).
  document.addEventListener("timeupdate", event => {
    const v = event.target;
    if (isMain(v) && !isAd(v) && (Math.abs(v.currentTime - reportedAt) >= 10 || (!reportedPlaying && !v.paused && !v.ended))) { lastReport = ""; report(); }
  }, true);
  // A speed you set in YouTube's own menu is the car's too.
  document.addEventListener("ratechange", event => {
    const v = event.target;
    if (isMain(v) && Date.now() - touched.at < 3000) post({ type: "rate", rate: v.playbackRate });
  }, true);

  // Repeat holds for one video: YouTube plays the next in the same video element.
  let repeating = null;
  document.addEventListener("loadstart", event => {
    const v = event.target;
    if (!(v instanceof HTMLVideoElement) || !repeating || repeating === videoID()) return;
    repeating = null;
    v.loop = false;
    post({ type: "repeat", on: false });
  }, true);

  // A video that ends plays the first one you chose with Play Next, before
  // YouTube's own autoplay (the app answers null when nothing is queued).
  // A video can also stop a moment short of its end (off the screen, mostly), and YouTube
  // never says it ended: over all the same. Never asked to play on there: YouTube takes
  // that as playing it again.
  let finishedAt = 0, endTimer = 0;
  const nearEnd = v => {
    if (endTimer || !wanted || !isMain(v)) return;
    const id = videoID();
    endTimer = setTimeout(() => {
      endTimer = 0;
      if (wanted && !held && !repeating && videoID() === id && video() === v && atEnd(v) && !isAd(v)) finished(v);
    }, 1500);
  };
  for (const name of ["timeupdate", "seeked", "waiting"]) {
    document.addEventListener(name, event => { if (event.target instanceof HTMLVideoElement && atEnd(event.target)) nearEnd(event.target); }, true);
  }
  // Once for each ending: the address names the next video before the player has it.
  const finished = async v => {
    // During a call it waits (`hold`).
    if (held || Date.now() - finishedAt < 4000) return;
    finishedAt = Date.now();
    // YouTube's own next starts muted without a tap: it goes on with sound, as this one had it.
    if (isMain(v) && wanted && !v.muted) wantSound();
    const queued = await ask({ type: "queueNext" });
    if (typeof queued === "string" && queued) { window.__limaYT?.playVideo(queued); return; }
    // In the car, or with Lima off the screen, the next one starts at once: once the sound
    // stops, iOS may stop Lima before YouTube's own countdown is over.
    // With Lima in front, YouTube's countdown shows first, and a touch on the player stops
    // it. With YouTube's Autoplay switch off, nothing follows.
    if (document.querySelector(".ytwAutonavToggleButtonHost")?.getAttribute("aria-pressed") === "false") return;
    const ended = Date.now(), id = videoID();
    if (await ask({ type: "goOn" }) !== true) await new Promise(done => setTimeout(done, 9000));
    if (wanted && !held && videoID() === id && atEnd(v) && !(touched.player && touched.at > ended)) window.__limaYT?.next();
  };
  document.addEventListener("ended", event => {
    if (event.target instanceof HTMLVideoElement && !isAd(event.target)) finished(event.target);
  }, true);

  // ---- Sound for videos Lima started ------------------------------------------------
  // A video that starts without a tap in the page (from the car, Play Next, next) is
  // started muted by YouTube. Lima turns the sound on for the main player of a watch
  // page it asked for; Home's silent previews stay silent. Kept in the tab's session
  // storage, since a video can start in a new page load.
  const SOUND = "__limaSound";
  const wantSound = () => { try { sessionStorage.setItem(SOUND, String(Date.now())); } catch {} };
  const soundWanted = () => { try { return Date.now() - Number(sessionStorage.getItem(SOUND) || 0) < 600000; } catch { return false; } };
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
    // Lima left the screen, came back, or moved the page: plays on if it was playing.
    background() { if (outside(video())) movedAt = Date.now(); if (wanted && !held) resume(); },
    // You're back: a video iOS floated as you left goes back into its page.
    land() {
      const v = video();
      if (!floated || !outside(v)) return false;
      // Asked again until it's there: iOS ignores it while the window is still opening.
      const back = () => {
        if (!floated || !outside(v) || --tries < 0) { clearInterval(landing); return; }
        movedAt = Date.now();
        v.webkitSetPresentationMode("inline");
      };
      let tries = 8;
      clearInterval(landing);
      landing = setInterval(back, 400);
      back();
      return true;
    },
    // Lima is off the screen: a video that floats stays there.
    away() { clearInterval(landing); this.background(); },
    // A call or Siri has the audio (on), and gave it back (off).
    // Over for good (another app plays now): as a pause.
    hold(on, forGood) { hold(on); if (forGood) { if (wanted) this.pause(); } else if (!held && wanted) { const v = video(); if (isMain(v) && atEnd(v)) finished(v); else resume(); } },
    wanted: () => wanted,
    // Through YouTube's own player where it has one: it pauses a video started
    // behind its back again, so Now Playing's play didn't hold.
    play() {
      begin();
      const p = player();
      if (soundOn(video())) return;
      if (p?.playVideo) p.playVideo(); else video()?.play().catch(() => {});
      resume();
    },
    // The app's, while a start isn't playing yet: never against your pause or a call.
    nudge() { if (!pausedFlag.get() && !held) this.play(); },
    pause() { pausedByYou(); stop(video()); },
    // A video shown again, paused: YouTube starting it by itself is stopped at its first
    // picture (`playing`, above).
    rest() {
      pausedByYou();
      const v = video(), id = videoID();
      if (!v || !id) return;
      // Its thumbnail until there's a picture of its own.
      v.style.background = `center / cover no-repeat url("https://i.ytimg.com/vi/${id}/hqdefault.jpg")`;
      v.addEventListener("loadstart", () => { v.style.background = ""; }, { once: true });
      if (!v.paused) rest(v);
    },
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
      begin();
      const queued = await ask({ type: "queueNext" });
      if (typeof queued === "string" && queued) return this.playVideo(queued) && "queue";
      const from = videoID();
      const own = document.querySelector(".player-control-next-button:not([disabled]), button[aria-label='Next video' i]:not([disabled])");
      if (problem()) {
        const other = await ask({ type: "anyNext", from });
        return typeof other === "string" && other ? this.playVideo(other) : false;
      }
      if (own) { post({ type: "starting", id: null, from }); own.click(); return "button"; }
      const current = from;
      const link = [...document.querySelectorAll("ytm-playlist-panel-video-renderer a[href*='/watch'], ytm-video-with-context-renderer a[href*='/watch'], ytm-compact-video-renderer a[href*='/watch'], a.compact-media-item-image[href*='/watch']")]
        .find(a => { try { const id = new URL(a.href, location.href).searchParams.get("v"); return id && id !== current; } catch { return false; } });
      if (link) { post({ type: "starting", id: new URL(link.href, location.href).searchParams.get("v"), from }); link.click(); return "link"; }
      // No tiles drawn: from the page's data, else from what the app last listed.
      const listed = upNext().items.find(item => item.id !== from)?.id || await ask({ type: "anyNext", from });
      return typeof listed === "string" && listed ? this.playVideo(listed) : false;
    },
    previous() {
      const v = video();
      if (v && v.currentTime > 3) { this.seek(0); return "start"; }
      // The one that played before, never YouTube's Home. With none, the start.
      const ids = past(), now = videoID();
      while (ids.length && ids.at(-1) === now) ids.pop();
      const before = ids.pop();
      if (before) { setPast(ids); this.playVideo(before); return "before"; }
      this.seek(0);
      if (v?.paused) this.play();
      return "start";
    },
    // CarPlay's list: plays one of the videos upNext() listed, through its own
    // link (YouTube's in-page navigation, so it keeps playing with the screen off).
    playVideo(id) {
      if (!/^[\w-]{6,20}$/.test(String(id))) return false;
      begin();
      const from = videoID();
      post({ type: "starting", id, from });
      if (id === from && !problem()) { if (atEnd(video())) this.seek(0); this.play(); return "same"; }
      // After a video that can't play, YouTube's player stays broken within the page: a new one.
      const link = !problem() && [...document.querySelectorAll(`a[href*='v=${id}']`)].find(a => a.closest(VIDEO_ITEMS));
      if (link) { link.click(); return "link"; }
      location.assign(`/watch?v=${id}`);
      return "load";
    },
    upNext: () => upNext(),
    // CarPlay's Now Playing buttons: the speed (through YouTube's player, which keeps
    // it), and playing this video again and again until another one starts.
    rate(value) {
      const r = Math.min(2, Math.max(0.5, Number(value) || 1));
      const p = player();
      if (p?.setPlaybackRate) p.setPlaybackRate(r);
      const v = video();
      if (v) v.playbackRate = r;
      return r;
    },
    repeat(on) {
      const v = video();
      repeating = on ? videoID() : null;
      if (v) v.loop = !!on;
      return !!repeating;
    },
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
    // For the app's watch over a start: metadata, and whether it can and does go on.
    state() {
      const v = video(), b = v?.buffered;
      const now = metadata();
      // The video the player has: the page's address can be ahead of it.
      const has = player()?.getVideoData?.()?.video_id;
      if (has && now.id && has !== now.id) now.playing = false;
      return { ...now, chosen: tappedVideo && Date.now() - tappedVideo < 20000, muted: !!v?.muted, problem: problem(), held, paused: pausedFlag.get(), buffered: b?.length ? b.end(b.length - 1) : 0 };
    },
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
  // The videos in the page's own data, for when YouTube hasn't drawn its tiles (youtube-feed.js).
  const dataItems = seen => window.__limaFeed?.items(seen) ?? [];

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
    // Films YouTube sells ("Drama • 1956", no views) don't play here.
    const plays = items.filter(item => item.views || !/ • (19|20)\d\d$/.test(item.channel || ""));
    return { type: "upNext", watching: !!current, items: plays };
  }
  let lastUpNext = "";
  let upNextTimer = 0;
  // YouTube goes on to another video by itself too (its own countdown), and its player can
  // stop dead there: the app looks after that video like one Lima started.
  let arrivedAt = null;
  const lookAfterArrival = () => {
    const id = videoID();
    if (id === arrivedAt) return;
    arrivedAt = id;
    if (!id) return;
    setTimeout(() => {
      if (!wanted || held || videoID() !== id || window.__limaYT.state().playing) return;
      if (player()?.getVideoData?.()?.video_id === id && atEnd(video())) return;
      post({ type: "stuck", id });
    }, 4000);
  };
  const sendUpNext = () => {
    upNextTimer = 0;
    lookAfterArrival();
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
      // iOS's own, as the floating window closes, isn't yours.
      pause: () => { if (wanted && Date.now() - closedAt < 1000) playOn(); else api.pause(); },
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
