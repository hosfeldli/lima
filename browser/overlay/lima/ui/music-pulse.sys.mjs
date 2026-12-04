/* How the music player's notes keep time with the song.
 *
 * A tab playing audio sends its loudness a few times a second
 * (LimaAudioPulseChild); PulseTracker turns that into energy (how loud,
 * smoothed over about half a second) and a tempo (from the gaps between
 * beats it hears). Spotify and Music share no audio, only a tempo when the
 * track has one (Music's BPM field), so `trackPulse` derives a gentle energy
 * from that. A tab whose sound can't be read (DRM or another site's
 * audio) follows the tempo the same way. `notePlan` then says how often notes leave the icon, how far and
 * how fast they fly, and whether the icon jumps. Pure, so it's tested in Node. */

export const DEFAULT_BPM = 96;
const MIN_BPM = 70;
const MAX_BPM = 180;
// Above this the song is "going crazy": notes go wild and the icon jumps.
export const WILD = 0.72;

const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));

/** A tempo folded into the range people tap along to (halving or doubling). */
export function foldTempo(bpm) {
  if (!Number.isFinite(bpm) || bpm <= 0) return null;
  while (bpm < MIN_BPM) bpm *= 2;
  while (bpm > MAX_BPM) bpm /= 2;
  return Math.round(bpm);
}

/** Loudness (RMS of samples in −1…1) as 0…1: −42 dBFS is silence here and
 * −12 dBFS (a loud master) is full. */
export function loudness(rms) {
  if (!(rms > 0)) return 0;
  return clamp((20 * Math.log10(rms) + 42) / 30);
}

export class PulseTracker {
  constructor() { this.reset(); }

  reset() {
    this.energy = 0;
    this.baseline = null;
    this.samples = 0;
    this.fast = 0;
    this.slow = 0;
    this.lastOnset = -Infinity;
    this.gaps = [];
    this.lastSample = -Infinity;
    this.strength = 0;
  }

  /** One loudness reading at `time` (ms). Returns true on a beat. */
  feed(rms, time) {
    // A long silence in the readings (paused, or a new song) starts over.
    if (time - this.lastSample > 2000) this.reset();
    // The smoothing is tuned for a reading every 50 ms; faster readings (the
    // tab sends one every 25 ms so a beat lands within a frame) ease the same.
    const step = Number.isFinite(this.lastSample) ? Math.min(4, Math.max(0.1, (time - this.lastSample) / 50)) : 1;
    const ease = rate => 1 - (1 - rate) ** step;
    this.lastSample = time;
    const level = loudness(rms);
    this.energy += (level - this.energy) * ease(0.12);
    // The song's usual loudness: the average so far, then over about ten seconds.
    this.samples = (this.samples ?? 0) + 1;
    this.baseline = (this.baseline ?? 0) + (this.energy - (this.baseline ?? 0)) * Math.max(0.005, 1 / this.samples);
    // Beats: the sound jumps well above its recent level (in dB, so a beat
    // in a loud song counts as much as one in a quiet song).
    const db = 20 * Math.log10(Math.max(rms, 1e-5));
    if (this.samples === 1) this.fast = this.slow = db;
    this.fast += (db - this.fast) * ease(0.6);
    this.slow += (db - this.slow) * ease(0.08);
    const beat = level > 0.12 && this.fast > this.slow + 2.5 && time - this.lastOnset > 280;
    if (!beat) return false;
    const gap = time - this.lastOnset;
    if (gap < 2000) this.gaps = [...this.gaps.slice(-11), gap];
    this.lastOnset = time;
    // How hard the beat hit, 0…1: louder beats make bigger notes.
    this.strength = clamp(0.35 * level + 0.65 * clamp((this.fast - this.slow - 2.5) / 9));
    return true;
  }

  /** The tempo heard so far (null until a few beats agree). */
  get bpm() {
    if (this.gaps.length < 4) return null;
    const sorted = [...this.gaps].sort((a, b) => a - b);
    return foldTempo(60000 / sorted[Math.floor(sorted.length / 2)]);
  }

  /** How intense the song is right now, 0…1: loud counts, louder than the
   * song's usual counts more (a drop after a quiet verse), and so does a
   * fast tempo. A steadily loud song is lively; it goes wild when it surges. */
  get intensity() {
    const surge = clamp((this.energy - (this.baseline ?? this.energy)) / 0.3 + 0.5);
    const tempo = this.bpm ? clamp((this.bpm - 120) / 300, -0.1, 0.15) : 0;
    return clamp(0.5 * this.energy + 0.4 * surge + tempo);
  }

  get pulse() {
    return { bpm: this.bpm ?? DEFAULT_BPM, energy: this.intensity, heard: this.gaps.length >= 4 };
  }
}

/** Spotify or Music: the track's tempo if it has one, else a gentle default;
 * faster songs get livelier notes. */
export function trackPulse(bpm) {
  const tempo = foldTempo(bpm);
  if (!tempo) return { bpm: DEFAULT_BPM, energy: 0.35, heard: false };
  return { bpm: tempo, energy: clamp(0.2 + (tempo - MIN_BPM) / (MAX_BPM - MIN_BPM) * 0.75), heard: true };
}

/** How the notes move for a pulse; null when nothing should move. */
export function notePlan({ bpm = DEFAULT_BPM, energy = 0.35, playing = true } = {}) {
  if (!playing) return null;
  const beat = 60000 / (foldTempo(bpm) ?? DEFAULT_BPM);
  const e = clamp(energy);
  const wild = e >= WILD;
  // Quiet: a note every other beat. Busy: every beat. Wild: twice a beat.
  const perBeat = wild ? 2 : e >= 0.3 ? 1 : 0.5;
  return {
    beat: Math.round(beat),
    interval: Math.round(beat / perBeat),
    duration: Math.round(clamp(2600 - e * 1500, 1000, 2600)),
    // Notes fly in a layer above the sidebar, up to about 120 px.
    rise: Math.round(56 + e * 64),
    spread: Math.round(10 + e * 26),
    spin: Math.round(wild ? 80 : 12 + e * 36),
    scale: Math.round((0.9 + e * 0.5) * 100) / 100,
    wild,
  };
}

/** A note's size for a beat's strength (0…1): louder beats, bigger notes. */
export function noteScale(strength = 0.5, plan = notePlan()) {
  const base = plan?.scale ?? 1;
  return Math.round(base * (0.75 + clamp(strength) * 0.7) * 100) / 100;
}
