/* The music player's notes, in time with the song (LimaSidebar's dock).
 *
 * Notes leave the playing source's icon in the bar. How often, how far and how
 * fast follows the song (ui/music-pulse.sys.mjs): a tab's loudness and beats
 * (LimaAudioPulse actor), or a Spotify / Music track's tempo, or a gentle
 * default. When the song goes wild, so do the notes and the icon jumps on the
 * beat. Paused, everything settles.
 *
 * Nothing runs unless it can be seen: no timers or audio readings while the
 * bar is hidden, the sidebar is tucked away in compact mode, the window is
 * hidden, nothing plays, Lima's personality isn't Full, or Reduce Motion is on
 * (CSS then shows one still note). */

import { DEFAULT_BPM, PulseTracker, notePlan, trackPulse } from "resource://lima-ui/music-pulse.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  watchTabAudio: "resource://lima/actors/LimaAudioPulseParent.sys.mjs",
  LimaPower: "resource://lima/LimaPower.sys.mjs",
});

const GLYPHS = ["♪", "♫", "♪", "♬"];
const MAX_NOTES = 9;
// Beats heard this recently drive the notes; otherwise a steady timer does.
const HEARD_MS = 1500;

/**
 * @param win the browser window
 * @param music #lima-music
 * @param sources the bar's source-icon holder (its first child is the button)
 * @param state () => ({ source, playing, bpm, browser })
 * @returns update(): call whenever what's playing or the bar's visibility changes
 */
export function attachMusicNotes(win, { music, sources, state }) {
  const doc = win.document;
  const toolbox = doc.getElementById("navigator-toolbox");
  const reducedMotion = win.matchMedia("(prefers-reduced-motion: reduce)");
  const tracker = new PulseTracker();
  let pulse = trackPulse(null);
  let timer = null;
  let stopAudio = null;
  let watched = null;
  let lastNote = 0;
  let lastBeat = -Infinity;
  let lastJump = 0;

  const sidebarShown = () => doc.documentElement.getAttribute("zen-compact-mode") !== "true"
    || !!toolbox?.matches("[zen-has-hover], [zen-user-show], [zen-compact-mode-active], [flash-popup], [has-popup-menu]");
  const button = () => sources.firstElementChild;

  function live() {
    const current = state();
    // Paused on battery or in Low Power Mode (LimaPower).
    return current.playing && music.dataset.personality === "full" && !reducedMotion.matches && !doc.hidden && !lazy.LimaPower.saving()
      && !music.hidden && sidebarShown() && !!button()?.checkVisibility?.();
  }

  function plan() { return notePlan({ ...pulse, playing: true }); }

  function emit(current, { burst = 1 } = {}) {
    const target = button();
    if (!target) return;
    lastNote = Date.now();
    for (let index = 0; index < burst; index++) {
      if (target.querySelectorAll(".lima-music-note").length >= MAX_NOTES) return;
      const note = doc.createElement("span");
      note.className = "lima-music-note";
      note.setAttribute("aria-hidden", "true");
      note.textContent = GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
      target.append(note);
      const side = Math.random() < 0.5 ? -1 : 1;
      const dx = side * current.spread * (0.45 + Math.random() * 0.55);
      const spin = side * current.spin * (0.5 + Math.random() * 0.5);
      const wobble = current.wild ? side * -current.spread * 0.6 : 0;
      note.animate([
        { opacity: 0, transform: "translate(-50%, 4px) scale(.6)" },
        { opacity: 0.95, offset: 0.18, transform: `translate(calc(-50% + ${(dx * 0.25 + wobble).toFixed(1)}px), -${(current.rise * 0.3).toFixed(1)}px) rotate(${(spin * 0.3).toFixed(0)}deg) scale(${current.scale})` },
        { opacity: 0, transform: `translate(calc(-50% + ${dx.toFixed(1)}px), -${current.rise}px) rotate(${spin.toFixed(0)}deg) scale(${current.scale})` },
      ], { duration: current.duration * (0.85 + Math.random() * 0.3), easing: "cubic-bezier(.2, .7, .3, 1)", delay: index * 70 })
        .finished.catch(() => {}).finally(() => note.remove());
    }
  }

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

  function schedule(delay) {
    win.clearTimeout(timer);
    timer = win.setTimeout(() => {
      timer = null;
      if (!live()) { update(); return; }
      const current = plan();
      music.toggleAttribute("data-wild", current.wild);
      // Beats heard from the tab set the time themselves.
      if (Date.now() - lastBeat > HEARD_MS) {
        emit(current, { burst: current.wild ? 2 : 1 });
        if (current.wild) jump(current);
      }
      schedule(current.interval);
    }, delay);
  }

  function onLevels({ rms, interval }) {
    if (!live()) return;
    const now = Date.now();
    rms.forEach((value, index) => {
      const time = now - (rms.length - 1 - index) * interval;
      if (!tracker.feed(value, time)) return;
      lastBeat = time;
      pulse = { ...tracker.pulse };
      const current = plan();
      // Wild songs fling two notes a beat; calm ones skip some beats.
      if (now - lastNote >= current.interval * 0.6 || current.wild) emit(current, { burst: current.wild ? 2 : 1 });
      if (current.wild) jump(current);
    });
    if (!tracker.pulse.heard) pulse = { bpm: DEFAULT_BPM, energy: Math.max(0.2, tracker.intensity), heard: false };
    else pulse = { ...tracker.pulse };
  }

  function update() {
    const running = live();
    const current = state();
    const browser = running && current.source === "browser" ? current.browser ?? null : null;
    if (browser !== watched) {
      stopAudio?.();
      stopAudio = null;
      watched = browser;
      tracker.reset();
      lastBeat = -Infinity;
      if (browser) {
        pulse = trackPulse(null);
        try { stopAudio = lazy.watchTabAudio(win, browser, onLevels); } catch (error) { console.error(error); }
      }
    }
    if (!browser) pulse = trackPulse(current.bpm);
    music.toggleAttribute("data-wild", running && plan().wild);
    if (running && !timer) schedule(0);
    if (!running && timer) { win.clearTimeout(timer); timer = null; }
  }

  const observer = new win.MutationObserver(() => update());
  if (toolbox) observer.observe(toolbox, { attributes: true, attributeFilter: ["zen-has-hover", "zen-user-show", "zen-compact-mode-active"] });
  observer.observe(doc.documentElement, { attributes: true, attributeFilter: ["zen-compact-mode"] });
  doc.addEventListener("visibilitychange", update);
  reducedMotion.addEventListener("change", update);
  win.addEventListener("unload", () => {
    observer.disconnect();
    win.clearTimeout(timer);
    stopAudio?.();
  }, { once: true });
  return update;
}
