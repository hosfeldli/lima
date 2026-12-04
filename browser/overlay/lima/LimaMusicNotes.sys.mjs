/* The music player's notes, in time with the song (LimaSidebar's dock).
 *
 * Notes rise out of the playing source's icon into a window-level layer above
 * the sidebar, drift up to about 120 px and fade. They never leave the
 * sidebar, so they never cover the page.
 *
 * Timing (ui/music-pulse.sys.mjs):
 * - A tab's music: the tab hears each beat itself (LimaAudioPulseChild) and
 *   says so at once; the note leaves on the next frame, sized by how hard the
 *   beat hit. No timer sits between the beat and the note.
 * - A tab whose sound can't be read (DRM, another site's audio), Spotify or
 *   Music: the notes follow the track's tempo from Now Playing (or a gentle
 *   default), and the sound popover says "Following the tempo".
 * - Paused: no more notes, and the ones in the air fade at once.
 * Clicking a note pops it with a small burst.
 *
 * Nothing runs unless it can be seen: no timers or audio readings while the
 * bar is hidden, the sidebar is tucked away in compact mode, the window is
 * hidden, nothing plays, Lima's personality isn't Full, or Reduce Motion is on
 * (CSS then shows one still note on the icon). */

import { DEFAULT_BPM, noteScale, notePlan, trackPulse } from "resource://lima-ui/music-pulse.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  watchTabAudio: "resource://lima/actors/LimaAudioPulseParent.sys.mjs",
  LimaPower: "resource://lima/LimaPower.sys.mjs",
});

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
 * @param state () => ({ source, playing, bpm, browser })
 * @param onMode (mode) => void: "beat" (hearing the tab), "tempo" (following
 *   the tempo because the sound can't be read) or null (nothing moving)
 * @returns update(): call whenever what's playing or the bar's visibility changes
 */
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
  let lastJump = 0;
  let layer = null;
  let mode = null;
  const frames = new Map();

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

  function setMode(next) {
    if (next === mode) return;
    mode = next;
    if (next) music.dataset.following = next;
    else delete music.dataset.following;
    onMode(next);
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

  function emit(current, { burst = 1, strength = 0.5 } = {}) {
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

  /** On the next frame: the note for a beat just heard (or a tempo tick). */
  function onFrame() {
    frame = 0;
    const beat = pending;
    pending = null;
    if (!beat || !live()) return;
    const current = plan();
    music.toggleAttribute("data-wild", current.wild);
    emit(current, { burst: current.wild ? 2 : 1, strength: beat.strength });
    if (current.wild) jump(current);
  }

  function queue(beat) {
    // A louder beat in the same frame wins.
    if (!pending || beat.strength > pending.strength) pending = beat;
    if (!frame) frame = win.requestAnimationFrame(onFrame);
  }

  /** Following the tempo: a tick on each note of the beat grid, kept in step
   * with the clock rather than adding up delays. */
  function startMetronome() {
    if (metronome) return;
    const tick = { start: win.performance.now(), count: 0, timer: 0 };
    metronome = tick;
    const next = () => {
      if (metronome !== tick) return;
      const current = plan();
      tick.count++;
      const due = tick.start + tick.count * current.interval;
      tick.timer = win.setTimeout(() => {
        if (metronome !== tick) return;
        if (!live()) { update(); return; }
        // Beats heard from the tab set the time themselves.
        if (Date.now() - lastBeat > HEARD_MS) queue({ strength: 0.35 + pulse.energy * 0.4 });
        next();
      }, Math.max(0, due - win.performance.now()));
    };
    queue({ strength: 0.35 + pulse.energy * 0.4 });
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
    beat({ strength, pulse: heard }) {
      if (!live()) return;
      lastBeat = Date.now();
      pulse = { ...heard, energy: heard.energy };
      queue({ strength: Number(strength) || 0.5 });
    },
    status({ readable: value, pulse: heard, intensity }, context) {
      frames.set(context?.id ?? 0, { at: Date.now(), value });
      if (Date.now() - lastBeat > HEARD_MS) {
        // Nothing heard lately: quiet music keeps a calm default time; music
        // that can't be read follows the track's tempo.
        pulse = readable() === false
          ? trackPulse(state().bpm)
          : { bpm: heard.heard ? heard.bpm : DEFAULT_BPM, energy: Math.max(0.2, Number(intensity) || 0), heard: false };
      } else pulse = { ...heard };
      update();
    },
  };

  function update() {
    const running = live();
    const current = state();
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
    if (!browser) pulse = trackPulse(current.bpm);
    const unreadable = !browser || readable() === false;
    if (!running) setMode(null);
    else setMode(unreadable ? "tempo" : "beat");
    music.toggleAttribute("data-wild", running && plan().wild);
    // The tempo keeps time while the tab's own beats aren't being heard.
    if (running) startMetronome();
    else { stopMetronome(); settle(); }
  }

  const observer = new win.MutationObserver(() => update());
  if (toolbox) observer.observe(toolbox, { attributes: true, attributeFilter: ["zen-has-hover", "zen-user-show", "zen-compact-mode-active"] });
  observer.observe(doc.documentElement, { attributes: true, attributeFilter: ["zen-compact-mode"] });
  doc.addEventListener("visibilitychange", update);
  reducedMotion.addEventListener("change", update);
  win.addEventListener("unload", () => {
    observer.disconnect();
    stopMetronome();
    if (frame) win.cancelAnimationFrame(frame);
    stopAudio?.();
    layer?.remove();
  }, { once: true });
  return update;
}
