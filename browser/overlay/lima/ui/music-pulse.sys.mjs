/* How the music player's notes keep time with the song.
 *
 * A tab's song is read ahead of time, never while it plays (capturing a
 * playing element silenced YouTube): LimaAudioPulseChild fetches the file
 * the page plays, decodes it apart from the page, and `beatMap` runs
 * PulseTracker over it in 25 ms steps, giving each beat's time in the
 * song, how hard it hit, the tempo and how intense the song is there. As
 * the song plays, `beatsBetween` finds the beats its clock just passed, so
 * the notes follow seeking, pausing and the playback rate. PulseTracker
 * turns loudness into energy (how loud, smoothed over about half a second)
 * and a tempo (from the gaps between beats).
 *
 * Streams that can't be fetched (YouTube's and Spotify's players, DRM,
 * another site's file without CORS), Spotify and Music share no audio, so
 * the notes follow a tempo (Music's BPM field, else a gentle default; see
 * `trackPulse`) kept in step with the song's position (`gridDelay`).
 * `notePlan` then says how often notes leave the icon, how far and how fast
 * they fly, and whether the icon jumps. Pure, so it's tested in Node. */

export const DEFAULT_BPM = 96;
const MIN_BPM = 70;
const MAX_BPM = 180;
// Above this the song is "going crazy": notes go wild and the icon jumps.
export const WILD = 0.72;

// A beat is a jump of at least this much (dB) over the quietest reading in
// the last this many ms.
const RISE_DB = 3;
const RISE_MS = 110;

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
    this.recent = [];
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
    // ...and rises sharply right now: a song that turns loud (a drop after a
    // quiet verse) stays above its recent level for a second or so, and
    // that's not a beat every 280 ms.
    this.recent = this.recent.filter(reading => time - reading.time <= RISE_MS);
    const floor = this.recent.reduce((low, reading) => Math.min(low, reading.db), Infinity);
    this.recent.push({ time, db });
    const rising = !Number.isFinite(floor) || db - floor >= RISE_DB;
    const beat = level > 0.12 && this.fast > this.slow + 2.5 && rising && time - this.lastOnset > 280;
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
    duration: Math.round(clamp(1500 - e * 700, 800, 1500)),
    // Notes stay close to the player: up to about 40 px above the icon.
    rise: Math.round(18 + e * 22),
    spread: Math.round(8 + e * 18),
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

/** Where the beats are in a whole song, from its decoded sound: `samples`
 * (mono, −1…1) at `rate` Hz, read the way PulseTracker would hear it
 * playing (an RMS reading every `step` ms). Each beat is { time (seconds
 * into the song), strength, bpm, energy, heard }. */
export function beatMap(samples, rate, step = 25) {
  return beatsFrom(samples, rate, { step });
}

/** The beats in one piece of a song that starts `start` seconds in (a
 * streaming player's cluster). Give the same `tracker` to the pieces that
 * follow one another, so it keeps the song's loudness and tempo across them;
 * a piece that doesn't follow on (a seek) starts it over. */
export function beatsFrom(samples, rate, { start = 0, tracker = new PulseTracker(), step = 25 } = {}) {
  const size = Math.max(1, Math.round(rate * step / 1000));
  const beats = [];
  const offset = start * 1000;
  if (offset < tracker.lastSample) tracker.reset();
  for (let first = 0, index = 0; first + size <= samples.length; first += size, index++) {
    let sum = 0;
    for (let at = first; at < first + size; at++) sum += samples[at] * samples[at];
    const time = offset + index * step;
    if (tracker.feed(Math.sqrt(sum / size), time)) {
      beats.push({ time: Math.round(time) / 1000, strength: Math.round(tracker.strength * 100) / 100, ...tracker.pulse });
    }
  }
  return beats;
}

/** The parts of a song read so far (sorted [from, to] seconds) with
 * `from`…`to` added: overlapping or touching parts become one, since pieces
 * decode a hair longer or shorter than the gap to the next. */
export function addRange(ranges, from, to, slack = 0.05) {
  const all = [...ranges, [from, to]].sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [start, end] of all) {
    const last = merged.at(-1);
    if (last && start <= last[1] + slack) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged.slice(-400);
}

/** `beats` with a piece's beats in place of whatever was between `from` and
 * `to` seconds (a piece the page appended again), kept in time order. */
export function mergeBeats(beats, piece, from, to) {
  const kept = beats.filter(beat => beat.time < from || beat.time >= to);
  if (!piece.length) return kept;
  const merged = [];
  let index = 0;
  for (const beat of kept) {
    while (index < piece.length && piece[index].time <= beat.time) merged.push(piece[index++]);
    merged.push(beat);
  }
  while (index < piece.length) merged.push(piece[index++]);
  return merged;
}

/** The beats the song's clock passed going from `from` to `to` seconds
 * (`beats` sorted by time; a beat exactly at `to` counts, one at `from`
 * doesn't). */
export function beatsBetween(beats, from, to) {
  if (!(to > from) || !beats?.length) return [];
  let low = 0, high = beats.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (beats[middle].time <= from) low = middle + 1; else high = middle;
  }
  const passed = [];
  for (let index = low; index < beats.length && beats[index].time <= to; index++) passed.push(beats[index]);
  return passed;
}

/** The beat at or just before `time`: the song's tempo and energy there. */
export function beatBefore(beats, time) {
  let found = null;
  for (const beat of beats ?? []) {
    if (beat.time > time) break;
    found = beat;
  }
  return found;
}

/** Following a tempo in step with the song: how long (ms) until the next
 * tick of an `interval`-ms grid that starts at the song's beginning, when
 * the song is at `positionMs` and plays at `rate`. A pause, a seek or a
 * resume lands back on the same grid. */
export function gridDelay(positionMs, interval, rate = 1) {
  if (!(interval > 0)) return 0;
  if (!Number.isFinite(positionMs)) return interval;
  const speed = rate > 0 ? rate : 1;
  const into = ((positionMs % interval) + interval) % interval;
  // Just past a tick counts as on it, so a resume doesn't skip a beat.
  const ahead = into < 15 ? 0 : interval - into;
  return ahead / speed;
}
