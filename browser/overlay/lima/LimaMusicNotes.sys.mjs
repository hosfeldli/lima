/* The music player's notes, in time with the song (LimaSidebar's dock).
 *
 * Notes rise out of the playing source's icon into a window-level layer above
 * the sidebar, drift up about 20 to 40 px, staying close to the player, and
 * fade. They never leave the sidebar, so they never cover the page.
 *
 * Timing (ui/music-pulse.sys.mjs):
 * - Listening (Settings → Appearance, or "Allow" the first time music
 *   plays; macOS asks once for System Audio Recording): Lima's runtime
 *   hears what your Mac plays, from any app or tab (AudioPulse), and the
 *   notes land on the beats you hear, changing with each part of the song
 *   (quiet, groove, build, drop, break: `LiveBeat`). This comes first
 *   whenever it hears something; the ways below are the fallback.
 * - A tab playing a song file: the tab knows the song's beats ahead of time
 *   (LimaAudioPulseChild) and says so as the song's clock passes each one;
 *   the note leaves on the next frame, sized by how hard the beat hit. A
 *   quiet stretch sends no notes; a seek or pause follows the song.
 * - A tab whose song can't be read (YouTube's and Spotify's players, DRM,
 *   another site's file), Spotify or Music: the notes follow the track's
 *   tempo (Music's BPM, else a gentle default) on a grid kept in step with
 *   the song's position, and the sound popover says "Following the tempo".
 * - Paused: no more notes, and the ones in the air fade at once. Playing
 *   again starts them at once.
 * Clicking a note pops it with a small burst.
 *
 * Nothing runs unless it can be seen: no timers or audio readings while the
 * bar is hidden, the sidebar is tucked away in compact mode, the window is
 * hidden, nothing plays, Lima's personality isn't Full, or Reduce Motion is on
 * (CSS then shows one still note on the icon). */

import { DEFAULT_BPM, LiveBeat, gridDelay, noteScale, notePlan, partPlan, trackPulse } from "resource://lima-ui/music-pulse.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  watchTabAudio: "resource://lima/actors/LimaAudioPulseParent.sys.mjs",
  LimaPower: "resource://lima/LimaPower.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
});

/** "on", "off" or "ask" (not chosen yet: offered once, the first time). */
export const LISTEN_PREF = "lima.music.listen";
const OFFERED_PREF = "lima.music.listenOffered";
// The runtime stops listening by itself unless asked again within 8 s.
const LEASE_RENEW_MS = 3000;
// Heard this recently: the live beats lead.
const HEARING_MS = 1500;
const listenChoice = () => {
  const value = Services.prefs.getStringPref(LISTEN_PREF, "ask");
  return ["on", "off"].includes(value) ? value : "ask";
};
const AUDIO_SETTINGS = "x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture";

const HTML = "http://www.w3.org/1999/xhtml";
const GLYPHS = ["♪", "♫", "♪", "♬"];
const MAX_NOTES = 14;
// Beats heard this recently drive the notes; otherwise the tempo does.
const HEARD_MS = 1500;
// A frame's status older than this no longer counts.
const STATUS_TTL = 1200;

/**
 * @param win the browser window
 * @param music #lima-music
 * @param sources the bar's source-icon holder (its first child is the button)
 * @param state () => ({ source, playing, bpm, browser, positionMs, updatedAt, rate }):
 *   what plays, and where the song was (ms) when last reported, at what rate
 * @param onMode (mode, detail) => void: "heard" (the sound you hear, live),
 *   "beat" (the song's own beats), "tempo" (following the tempo because the
 *   sound can't be read) or null (nothing moving); `detail.access` is
 *   "denied" when macOS hasn't let Lima listen
 * @returns update(): call whenever what's playing or the bar's visibility changes
 */
/** System Settings' System Audio Recording list, where you allow Lima. */
export function openAudioSettings() {
  try {
    Cc["@mozilla.org/uriloader/external-protocol-service;1"].getService(Ci.nsIExternalProtocolService)
      .loadURI(Services.io.newURI(AUDIO_SETTINGS), Services.scriptSecurityManager.getSystemPrincipal());
  } catch (error) { console.error(error); }
}

export function attachMusicNotes(win, { music, sources, state, onMode = () => {} }) {
  const doc = win.document;
  const toolbox = doc.getElementById("navigator-toolbox");
  const reducedMotion = win.matchMedia("(prefers-reduced-motion: reduce)");
  let pulse = trackPulse(null);
  let metronome = null;
  let frame = 0;
  let pending = null;
  let stopAudio = null;
  let watched = null;
  let lastBeat = -Infinity;
  // What each tab last said about its song: true (its beats are known), false
  // (they can't be), for the page it's on. A pause doesn't forget it, so playing
  // again starts on the beat; another page starts over.
  const answers = new WeakMap();
  const known = browser => {
    const entry = browser && answers.get(browser);
    return entry && entry.page === browser.currentURI?.spec ? entry.value : null;
  };
  let lastJump = 0;
  let layer = null;
  let mode = null;
  const frames = new Map();
  // Listening live (AudioPulse in the runtime).
  const liveBeat = new LiveBeat();
  let part = null;
  let hearingAt = -Infinity;
  let listening = null;
  let access = null;
  let silenceTimer = 0;

  const sidebarShown = () => doc.documentElement.getAttribute("zen-compact-mode") !== "true"
    || !!toolbox?.matches("[zen-has-hover], [zen-user-show], [zen-compact-mode-active], [flash-popup], [has-popup-menu]");
  const button = () => sources.firstElementChild;

  function live() {
    const current = state();
    // Paused on battery or in Low Power Mode (LimaPower).
    return current.playing && music.dataset.personality === "full" && !reducedMotion.matches && !doc.hidden && !lazy.LimaPower.saving()
      && !music.hidden && sidebarShown() && !!button()?.checkVisibility?.();
  }

  const hearing = () => Date.now() - hearingAt < HEARING_MS;
  function plan() { return partPlan(notePlan({ ...pulse, playing: true }), hearing() ? part : null); }

  /** Whether the watched tab's sound can be read: true, false (DRM, CORS) or
   * null (no frame has said yet). */
  function readable() {
    const now = Date.now();
    let answer = null;
    for (const [key, { at, value }] of frames) {
      if (now - at > STATUS_TTL) { frames.delete(key); continue; }
      if (value === true) return true;
      if (value === false) answer = false;
    }
    return answer;
  }

  let modeAccess = null;
  function setMode(next) {
    if (next === mode && access === modeAccess) return;
    mode = next;
    modeAccess = access;
    if (next) music.dataset.following = next;
    else delete music.dataset.following;
    onMode(next, { access });
  }

  /** The runtime's readings, while listening. */
  function heard(reading) {
    if (!listening || !live()) return;
    const now = Date.now();
    const result = liveBeat.feed(reading, now);
    if (result.silent) return;
    const wasHearing = hearing();
    hearingAt = now;
    pulse = { bpm: result.bpm, energy: result.energy, heard: result.heard };
    if (part !== result.part) {
      part = result.part;
      music.dataset.part = part;
    }
    if (!wasHearing) update();
    // When the sound stops (or comes from somewhere Lima can't hear), the
    // fallback takes over again.
    win.clearTimeout(silenceTimer);
    silenceTimer = win.setTimeout(update, HEARING_MS + 50);
    if (result.beat) queue({ strength: Math.max(0.3, result.strength), kind: "heard" });
  }

  /** Listening runs while the notes do, and only when you've allowed it. */
  function listen(want) {
    if (!want) {
      if (!listening) return;
      win.clearInterval(listening.renew);
      listening.unsubscribe();
      listening = null;
      hearingAt = -Infinity;
      part = null;
      delete music.dataset.part;
      lazy.LimaBridge.request("media.pulse.stop").catch(() => {});
      return;
    }
    if (listening) return;
    const lease = () => lazy.LimaBridge.request("media.pulse.start").then(answer => {
      if (answer?.access && answer.access !== access) { access = answer.access; update(); }
    }, error => { console.warn("Lima's music notes can't listen:", error?.message ?? error); });
    listening = {
      unsubscribe: lazy.LimaBridge.onEvent(message => { if (message?.event === "media.pulse") heard(message.data ?? {}); }),
      renew: win.setInterval(lease, LEASE_RENEW_MS),
    };
    liveBeat.reset();
    lease();
  }

  /** The first time the notes run: may they listen? Once, ever. */
  function offerListening() {
    if (listenChoice() !== "ask" || Services.prefs.getBoolPref(OFFERED_PREF, false)) return;
    Services.prefs.setBoolPref(OFFERED_PREF, true);
    lazy.showToast(win, {
      title: "Let the notes follow the beat?",
      detail: "Lima can listen to how loud your Mac's music is, from any app, to time the notes. Nothing is recorded or kept.",
      tone: "ask",
      duration: 14000,
      actions: [
        ["Allow", async () => {
          Services.prefs.setStringPref(LISTEN_PREF, "on");
          const answer = await lazy.LimaBridge.request("media.pulse.requestAccess").catch(() => null);
          access = answer?.access ?? access;
          update();
        }],
        ["Not Now", () => Services.prefs.setStringPref(LISTEN_PREF, "off")],
      ],
    })?.querySelector(".lima-toast-actions button")?.classList.add("lima-toast-primary");
  }

  /** The layer the notes fly in: over the sidebar, clipped to it. */
  function ensureLayer() {
    const box = toolbox?.getBoundingClientRect();
    if (!box?.width) return null;
    if (!layer?.isConnected) {
      layer = doc.createElementNS(HTML, "div");
      layer.className = "lima-music-notes-layer";
      layer.setAttribute("aria-hidden", "true");
      layer.addEventListener("mousedown", pop);
      doc.documentElement.append(layer);
    }
    Object.assign(layer.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    return { layer, box };
  }

  function emit(current, { burst = 1, strength = 0.5, at = null, kind = "tempo" } = {}) {
    const target = button();
    const holder = target && ensureLayer();
    if (!holder) return;
    const from = target.getBoundingClientRect();
    const x = from.left + from.width / 2 - holder.box.left;
    const y = from.top + from.height * 0.3 - holder.box.top;
    const scale = noteScale(strength, current);
    holder.layer.toggleAttribute("data-wild", current.wild);
    for (let index = 0; index < burst; index++) {
      if (holder.layer.childElementCount >= MAX_NOTES) return;
      const note = doc.createElementNS(HTML, "span");
      note.className = "lima-music-note";
      note.textContent = GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
      note.style.left = `${x.toFixed(1)}px`;
      note.style.top = `${y.toFixed(1)}px`;
      // What set it off: a beat of the song (and where in the song), or the tempo.
      note.dataset.kind = kind;
      if (at != null) note.dataset.at = at.toFixed(3);
      holder.layer.append(note);
      const side = Math.random() < 0.5 ? -1 : 1;
      const dx = side * current.spread * (0.45 + Math.random() * 0.55);
      const spin = side * current.spin * (0.5 + Math.random() * 0.5);
      const wobble = current.wild ? side * -current.spread * 0.5 : 0;
      // Never higher than the sidebar's top.
      const rise = Math.min(current.rise * (0.8 + Math.random() * 0.25) * (0.85 + strength * 0.3), y - 8);
      note.animate([
        { opacity: 0, transform: "translate(-50%, -50%) scale(.5)" },
        { opacity: 0.95, offset: 0.14, transform: `translate(calc(-50% + ${(dx * 0.2 + wobble).toFixed(1)}px), calc(-50% - ${(rise * 0.22).toFixed(1)}px)) rotate(${(spin * 0.25).toFixed(0)}deg) scale(${scale})` },
        { opacity: 0.8, offset: 0.6, transform: `translate(calc(-50% + ${(dx * 0.75 - wobble * 0.4).toFixed(1)}px), calc(-50% - ${(rise * 0.7).toFixed(1)}px)) rotate(${(spin * 0.7).toFixed(0)}deg) scale(${scale})` },
        { opacity: 0, transform: `translate(calc(-50% + ${dx.toFixed(1)}px), calc(-50% - ${rise.toFixed(1)}px)) rotate(${spin.toFixed(0)}deg) scale(${(scale * 0.9).toFixed(2)})` },
      ], { duration: current.duration * (0.85 + Math.random() * 0.3), easing: "cubic-bezier(.2, .7, .3, 1)", delay: index * 60 })
        .finished.catch(() => {}).finally(() => note.remove());
    }
  }

  /** A click on a note pops it: a small burst where it was. */
  function pop(event) {
    const note = event.target?.closest?.(".lima-music-note");
    if (!note || note.dataset.popped) return;
    event.preventDefault();
    event.stopPropagation();
    note.dataset.popped = "true";
    const { left, top, width, height } = note.getBoundingClientRect();
    const box = layer.getBoundingClientRect();
    const cx = left + width / 2 - box.left;
    const cy = top + height / 2 - box.top;
    for (const animation of note.getAnimations()) animation.pause();
    note.animate([{ transform: getComputedTransform(note), opacity: 1 }, { transform: `${getComputedTransform(note)} scale(1.6)`, opacity: 0 }],
      { duration: 160, easing: "ease-out", fill: "forwards" }).finished.catch(() => {}).finally(() => note.remove());
    for (let index = 0; index < 6; index++) {
      const spark = doc.createElementNS(HTML, "span");
      spark.className = "lima-music-spark";
      spark.style.left = `${cx.toFixed(1)}px`;
      spark.style.top = `${cy.toFixed(1)}px`;
      layer.append(spark);
      const angle = (index / 6) * Math.PI * 2 + Math.random() * 0.4;
      const far = 10 + Math.random() * 6;
      spark.animate([
        { transform: "translate(-50%, -50%) scale(1)", opacity: 1 },
        { transform: `translate(calc(-50% + ${(Math.cos(angle) * far).toFixed(1)}px), calc(-50% + ${(Math.sin(angle) * far).toFixed(1)}px)) scale(.3)`, opacity: 0 },
      ], { duration: 320, easing: "cubic-bezier(.2, .7, .3, 1)" }).finished.catch(() => {}).finally(() => spark.remove());
    }
  }
  const getComputedTransform = node => win.getComputedStyle(node).transform.replace(/^none$/, "");

  /** The icon hops on the beat while the song is wild. */
  function jump(current) {
    const icon = button()?.firstElementChild;
    const now = Date.now();
    if (!icon || now - lastJump < current.beat * 0.7) return;
    lastJump = now;
    const tilt = (Math.random() < 0.5 ? -1 : 1) * (5 + Math.random() * 5);
    icon.animate([
      { transform: "none" },
      { transform: `translateY(-4px) rotate(${tilt.toFixed(0)}deg) scale(1.14)`, offset: 0.35 },
      { transform: "translateY(0) scale(.96, 1.04)", offset: 0.75 },
      { transform: "none" },
    ], { duration: Math.min(360, current.beat * 0.8), easing: "ease-out" });
  }

  /** On the next frame: the note for a beat of the song (or a tempo tick). */
  function onFrame() {
    frame = 0;
    const beat = pending;
    pending = null;
    if (!beat || !live()) return;
    const current = plan();
    music.toggleAttribute("data-wild", current.wild);
    emit(current, { burst: current.wild ? 2 : 1, strength: beat.strength, at: beat.at ?? null, kind: beat.kind ?? "tempo" });
    if (current.wild) jump(current);
  }

  function queue(beat) {
    // A louder beat in the same frame wins.
    if (!pending || beat.strength > pending.strength) pending = beat;
    if (!frame) frame = win.requestAnimationFrame(onFrame);
  }

  /** Where the song is now (ms), from the player's last report, or null. */
  function songPosition() {
    const current = state();
    if (!Number.isFinite(current.positionMs) || !Number.isFinite(current.updatedAt)) return null;
    const rate = current.rate > 0 ? current.rate : 1;
    return current.positionMs + Math.max(0, Date.now() - current.updatedAt) * rate;
  }

  /** Following the tempo: a tick on each note of the beat grid. With the
   * song's position known, the grid is the song's own (from its start), so
   * pausing, seeking and resuming land back in step; otherwise it starts
   * when the song does. Either way it's kept to the clock rather than
   * adding up delays. */
  function startMetronome() {
    if (metronome) return;
    const tick = { start: win.performance.now(), count: 0, timer: 0, last: -Infinity };
    metronome = tick;
    const fire = () => {
      tick.last = win.performance.now();
      const at = songPosition();
      queue({ strength: 0.35 + pulse.energy * 0.4, at: at == null ? null : at / 1000, kind: "tempo" });
    };
    const next = () => {
      if (metronome !== tick) return;
      const { interval } = plan();
      const at = songPosition();
      let wait;
      if (at != null) {
        // From just past now, so the tick that just played isn't played twice.
        wait = gridDelay(at + 15, interval, state().rate) + 15;
      } else {
        tick.count++;
        wait = tick.start + tick.count * interval - win.performance.now();
      }
      tick.timer = win.setTimeout(() => {
        if (metronome !== tick) return;
        if (!live()) { update(); return; }
        if (win.performance.now() - tick.last > interval * 0.5) fire();
        next();
      }, Math.max(0, wait));
    };
    // Playing starts the notes at once when the song is on a tick (or its
    // position is unknown); otherwise the first waits for the grid.
    const at = songPosition();
    if (at == null || gridDelay(at, plan().interval, state().rate) === 0) fire();
    next();
  }

  function stopMetronome() {
    if (!metronome) return;
    win.clearTimeout(metronome.timer);
    metronome = null;
  }

  /** Paused: notes in the air fade at once. */
  function settle() {
    if (frame) win.cancelAnimationFrame(frame);
    frame = 0;
    pending = null;
    if (!layer?.isConnected) return;
    for (const note of layer.children) {
      const fading = note.animate([{ opacity: win.getComputedStyle(note).opacity }, { opacity: 0 }], { duration: 120, fill: "forwards" });
      fading.finished.catch(() => {}).finally(() => note.remove());
    }
  }

  const listener = {
    beat({ strength, at, pulse: heard }) {
      // What you hear, live, leads.
      if (!live() || hearing()) return;
      lastBeat = Date.now();
      pulse = { ...heard };
      queue({ strength: Number(strength) || 0.5, at: Number.isFinite(at) ? at : null, kind: "beat" });
    },
    status({ readable: value, pulse: heard, intensity }, context) {
      frames.set(context?.id ?? 0, { at: Date.now(), value });
      if (hearing()) return;
      if (value !== null && watched) answers.set(watched, { page: watched.currentURI?.spec, value: readable() ?? value });
      if (known(watched) !== true) pulse = trackPulse(state().bpm);
      else if (Date.now() - lastBeat > HEARD_MS) {
        // A quiet stretch: no notes, and the song's tempo and energy there.
        pulse = { bpm: heard.heard ? heard.bpm : DEFAULT_BPM, energy: Number(intensity) || 0, heard: false };
      } else pulse = { ...heard };
      update();
    },
  };

  function update() {
    const running = live();
    const current = state();
    if (running) offerListening();
    listen(running && listenChoice() === "on");
    const browser = running && current.source === "browser" ? current.browser ?? null : null;
    if (browser !== watched) {
      stopAudio?.();
      stopAudio = null;
      watched = browser;
      frames.clear();
      lastBeat = -Infinity;
      if (browser) {
        pulse = trackPulse(null);
        try { stopAudio = lazy.watchTabAudio(win, browser, listener); } catch (error) { console.error(error); }
      }
    }
    if (!browser && !hearing()) pulse = trackPulse(current.bpm);
    // What you hear first; else the song's own beats once the tab knows
    // them; until then, and for a song it can't read (an element it can't
    // find, a stream, DRM), the tempo.
    const following = hearing() ? "heard" : !browser || known(browser) !== true ? "tempo" : "beat";
    setMode(running ? following : null);
    music.toggleAttribute("data-wild", running && plan().wild);
    if (running && following === "tempo") startMetronome();
    else stopMetronome();
    if (!running) settle();
  }

  const observer = new win.MutationObserver(() => update());
  if (toolbox) observer.observe(toolbox, { attributes: true, attributeFilter: ["zen-has-hover", "zen-user-show", "zen-compact-mode-active"] });
  observer.observe(doc.documentElement, { attributes: true, attributeFilter: ["zen-compact-mode"] });
  doc.addEventListener("visibilitychange", update);
  Services.prefs.addObserver(LISTEN_PREF, update);
  reducedMotion.addEventListener("change", update);
  win.addEventListener("unload", () => {
    observer.disconnect();
    Services.prefs.removeObserver(LISTEN_PREF, update);
    listen(false);
    stopMetronome();
    if (frame) win.cancelAnimationFrame(frame);
    stopAudio?.();
    layer?.remove();
  }, { once: true });
  return update;
}
