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

/* MARK: Hearing the song live (LimaRuntime's AudioPulse).
 *
 * With System Audio access, the runtime hears whatever your Mac plays
 * (Spotify, Music, any tab, DRM streams included) and sends a reading every
 * 25 ms: the loudness of the whole sound, of the bass and of the treble.
 * `LiveBeat` turns those into beats, which send a note at once, and into the
 * part of the song you're in, which changes how the notes move:
 *   quiet   a soft intro or verse: few, small, slow notes;
 *   groove  the song going along: a note on each beat;
 *   build   the sound climbing (a riser, a snare roll): notes climb higher
 *           and come faster;
 *   drop    much louder than the song's usual, all at once: notes burst,
 *           go wild and the icon jumps on the beat;
 *   break   the sound falls away after a loud part: the notes rest.
 * The loudness is relative (an automatic gain), so a song played quietly
 * moves the notes as much as one played loud. */

export const PARTS = ["quiet", "groove", "build", "drop", "break"];
// How long the gain remembers a loud moment (ms to fall by half).
const GAIN_HALF_LIFE = 8000;
// Below this, nothing's playing (or macOS gives silence: no access).
export const SILENT_RMS = 0.00002;
// A part lasts at least this long, except a drop, which lands at once.
const PART_MIN_MS = 700;

export class LiveBeat {
  constructor() { this.reset(); }

  reset() {
    this.kick = new PulseTracker();
    this.full = new PulseTracker();
    this.peaks = { rms: 0, low: 0, high: 0 };
    this.lastTime = null;
    this.short = null;
    this.long = null;
    this.loudest = null;
    this.treble = null;
    this.trail = [];
    this.part = "quiet";
    this.partSince = -Infinity;
    this.lastBeat = -Infinity;
    this.heardAt = -Infinity;
    this.heardFrom = null;
  }

  /** Each band against its own loudest recent moment: that moment reads as
   * a loud master (−12 dBFS). */
  #level(band, value, step) {
    const decay = 0.5 ** (step / GAIN_HALF_LIFE);
    this.peaks[band] = Math.max(value, this.peaks[band] * decay);
    const peak = this.peaks[band];
    return peak > SILENT_RMS ? value * (0.25 / peak) : 0;
  }

  /** One reading ({ rms, low, high } at `time` ms). Returns
   * { beat, strength, part, energy, bpm, heard, silent }. */
  feed({ rms = 0, low = 0, high = 0 } = {}, time = 0) {
    if (this.lastTime != null && (time - this.lastTime > 2000 || time < this.lastTime)) this.reset();
    const step = this.lastTime == null ? 25 : Math.max(1, time - this.lastTime);
    this.lastTime = time;
    const silent = !(rms > SILENT_RMS);
    const full = this.#level("rms", rms, step);
    const bass = this.#level("low", low, step);
    const top = this.#level("high", high, step);
    if (!silent) this.heardAt = time;
    // Beats: the kick (bass) first; the whole sound when the bass is quiet
    // (a piano, a voice), but never right after a kick.
    const kicked = this.kick.feed(bass, time);
    const struck = this.full.feed(full, time);
    let beat = false;
    let strength = 0;
    if (!silent && kicked) { beat = true; strength = this.kick.strength; }
    else if (!silent && struck && time - this.lastBeat > 240 && loudness(bass) < 0.35) { beat = true; strength = this.full.strength * 0.85; }
    if (beat) this.lastBeat = time;
    // The part of the song, in decibels against the song itself: loudness
    // now (about ¾ s) against its usual (about 12 s) and its loudest lately
    // (falling 1 dB every 5 s, so a quiet song after a loud one reads quiet).
    if (!silent) {
      const db = 20 * Math.log10(Math.max(rms, 1e-6));
      const ease = tau => 1 - Math.exp(-step / tau);
      this.short = this.short == null ? db : this.short + (db - this.short) * ease(750);
      this.heardFrom ??= time;
      // The first two seconds set the song's usual level, so one kick or
      // one quiet moment at the start doesn't read as a drop or a break.
      const settling = time - this.heardFrom < 2000;
      this.long = this.long == null || settling ? this.short : this.long + (db - this.long) * ease(12000);
      this.loudest = Math.max(this.short, (this.loudest ?? this.short) - step / 5000);
      const bright = 20 * Math.log10(Math.max(high, 1e-6));
      this.treble = this.treble == null ? bright : this.treble + (bright - this.treble) * ease(1500);
      this.trail.push({ time, short: this.short, treble: this.treble });
      while (this.trail.length && time - this.trail[0].time > 3000) this.trail.shift();
    }
    const part = silent ? this.part : this.#partNow(time);
    if (part !== this.part && (part === "drop" || time - this.partSince >= PART_MIN_MS)) {
      this.part = part;
      this.partSince = time;
    }
    return { beat, strength: Math.round(strength * 100) / 100, ...this.pulse, silent };
  }

  #partNow(time) {
    const { short, long, loudest } = this;
    const oldest = this.trail[0];
    const span = oldest ? (time - oldest.time) / 1000 : 0;
    // dB a second, over the last three.
    const climb = span >= 1.5 ? (short - oldest.short) / span : 0;
    const brighter = span >= 1.5 ? (this.treble - oldest.treble) / span : 0;
    const surge = short - long;
    // A drop lands all at once (a riser climbs steadily: that's a build).
    const second = this.trail.find(item => time - item.time <= 1000) ?? oldest;
    const jump = second ? short - second.short : 0;
    if (surge > 6 && jump > 3.5 && this.part !== "drop") return "drop";
    if (this.part === "drop" && surge > 1.5) return "drop";
    // A break rests the notes a few seconds; staying down, it's a quiet part.
    if (surge < -8) return this.part === "break" && time - this.partSince > 4000 ? "quiet" : this.part === "quiet" ? "quiet" : "break";
    if (climb > 1.6 && brighter > -0.5) return "build";
    if (short < loudest - 12) return "quiet";
    return "groove";
  }

  /** How loud the song is now against its loudest lately, 0…1. */
  get level() {
    if (this.short == null) return 0;
    return clamp(1 + (this.short - this.loudest) / 18);
  }

  /** The tempo heard (the kick's, else the whole sound's), how intense the
   * song is for the notes (from the part), and whether beats are heard. */
  get pulse() {
    const bpm = this.kick.bpm ?? this.full.bpm ?? DEFAULT_BPM;
    const base = this.level;
    const energy = {
      quiet: Math.min(base, 0.25),
      groove: clamp(Math.max(0.32, base), 0, WILD - 0.04),
      build: clamp(Math.max(0.45, base + 0.1), 0, WILD - 0.02),
      drop: Math.max(WILD + 0.08, base),
      break: 0.12,
    }[this.part];
    return { bpm, energy: Math.round(energy * 100) / 100, part: this.part, heard: this.kick.gaps.length >= 3 || this.full.gaps.length >= 3 };
  }
}

/** How a part of the song changes the note plan (`notePlan`'s output). */
export function partPlan(plan, part) {
  if (!plan) return plan;
  switch (part) {
    case "build": return { ...plan, rise: plan.rise + 10, duration: Math.round(plan.duration * 0.85), part };
    case "drop": return { ...plan, wild: true, spin: Math.max(plan.spin, 80), spread: plan.spread + 6, part };
    case "break": return { ...plan, rise: Math.max(12, plan.rise - 6), scale: Math.round(plan.scale * 0.85 * 100) / 100, part };
    default: return { ...plan, part: part ?? null };
  }
}
