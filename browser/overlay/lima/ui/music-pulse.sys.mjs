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
    // The full engine, when the readings carry the spectrum.
    this.onsets = new FluxOnsets();
    this.clock = new BeatClock();
    this.melody = new MelodyHeight();
    this.sections = new SongSections();
    this.sound = new SoundKind();
    this.latency = 0;
    this.beatGaps = [];
  }

  /** The tempo of the beats heard, whatever heard them (onsets included). */
  get onsetBpm() {
    if (this.beatGaps.length < 4) return null;
    const sorted = [...this.beatGaps].sort((a, b) => a - b);
    return foldTempo(60000 / sorted[Math.floor(sorted.length / 2)]);
  }

  /** Each band against its own loudest recent moment: that moment reads as
   * a loud master (−12 dBFS). */
  #level(band, value, step) {
    const decay = 0.5 ** (step / GAIN_HALF_LIFE);
    this.peaks[band] = Math.max(value, this.peaks[band] * decay);
    const peak = this.peaks[band];
    return peak > SILENT_RMS ? value * (0.25 / peak) : 0;
  }

  /** One reading ({ rms, low, high, and with the full engine flux, bands,
   * pitch, clarity, sound, latency } at `time` ms). Returns { beat,
   * strength, part, energy, bpm, heard, silent, height, section, sound,
   * instrument, locked, latency }. */
  feed(reading = {}, time = 0) {
    const { rms = 0, low = 0, high = 0 } = reading;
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
    // Spectral flux hears onsets the loudness misses (a strum, a syllable).
    const flux = !silent && this.onsets.feed(reading.flux, time);
    let beat = false;
    let strength = 0;
    // Without a kick lately (a guitar, a piano, a voice), the onsets lead.
    const noKick = loudness(bass) < 0.35 || (flux && time - this.kick.lastOnset > 1500);
    if (!silent && kicked) { beat = true; strength = this.kick.strength; }
    else if (!silent && (struck || flux) && time - this.lastBeat > 240 && noKick) {
      beat = true;
      strength = Math.max(struck ? this.full.strength * 0.85 : 0, flux ? this.onsets.strength * 0.8 : 0);
    }
    // Someone talking (a podcast, a call) isn't a song: no beats.
    this.sound.feed(reading.sound);
    if (this.sound.resting) beat = false;
    if (Number.isFinite(reading.latency)) this.latency = reading.latency;
    if (!silent) {
      this.melody.feed(reading.pitch, reading.clarity ?? 0, time);
      this.sections.feed(reading, time);
    }
    if (beat) {
      const gap = time - this.lastBeat;
      if (gap < 2000) this.beatGaps = [...this.beatGaps.slice(-11), gap];
      this.lastBeat = time;
      this.clock.tempo(this.kick.bpm ?? this.full.bpm ?? this.onsetBpm);
      this.clock.beat(time);
    }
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
    return {
      beat, strength: Math.round(strength * 100) / 100, ...this.pulse, silent,
      height: Math.round(this.melody.height * 100) / 100, section: this.sections.current,
      sound: this.sound.kind, instrument: this.sound.label, locked: this.clock.locked, latency: this.latency,
    };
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
    const bpm = this.kick.bpm ?? this.full.bpm ?? this.onsetBpm ?? DEFAULT_BPM;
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

/* MARK: The full engine (AudioPulse's spectrum, docs/architecture/music-notes.md).
 *
 * Besides loudness, each reading may carry `flux` (how much the spectrum
 * rose: onsets a loudness jump misses, like a strum or a sung syllable),
 * `bands` (six band energies), `centroid` (brightness, Hz), `pitch` (the
 * melody as a MIDI note) with its `clarity`, `sound` (what Apple's
 * classifier hears: talking, singing, music or an instrument, every 1.5 s
 * over 3 s) and `latency` (ms from the tap to your ears). */

/** Onsets from spectral flux: a reading whose flux stands well above the
 * flux of the last second (its median plus a margin) and above the reading
 * before it. */
export class FluxOnsets {
  constructor({ window = 1000, gap = 110, factor = 1.6, floor = 0.002 } = {}) {
    Object.assign(this, { windowMs: window, gap, factor, floor });
    this.reset();
  }

  reset() {
    this.recent = [];
    this.previous = 0;
    this.lastOnset = -Infinity;
    this.strength = 0;
  }

  /** One flux value at `time` (ms): true on an onset. */
  feed(flux, time) {
    if (!Number.isFinite(flux)) return false;
    while (this.recent.length && time - this.recent[0].time > this.windowMs) this.recent.shift();
    const values = this.recent.map(item => item.flux).sort((a, b) => a - b);
    const median = values.length ? values[Math.floor(values.length / 2)] : flux;
    const mean = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : flux;
    const threshold = Math.max(this.floor, median * this.factor + mean * 0.3);
    const onset = values.length >= 8 && flux > threshold && flux >= this.previous && time - this.lastOnset >= this.gap;
    this.recent.push({ time, flux });
    this.previous = flux;
    if (onset) {
      this.lastOnset = time;
      this.strength = clamp((flux - threshold) / (threshold * 2) + 0.3);
    }
    return onset;
  }
}

/** A beat clock that predicts the next beat, like a phase-locked loop:
 * each heard beat nudges its phase (and a little its period) toward where
 * the beat really was, so the notes can land on beats before (or without)
 * hearing each one, and a missed kick doesn't lose the time. Its
 * `confidence` (0…1) rises while the heard beats land where it said. */
export class BeatClock {
  constructor() { this.reset(); }

  reset() {
    this.period = null;
    this.anchor = null;
    this.confidence = 0;
    this.lastError = 0;
  }

  /** The tempo heard (bpm) sets the period when the clock has none or
   * drifted from it by more than 4%. */
  tempo(bpm) {
    if (!(bpm > 0)) return;
    const period = 60000 / bpm;
    if (this.period == null || Math.abs(period - this.period) / this.period > 0.04) {
      this.period = period;
      this.confidence *= 0.5;
    }
  }

  /** A beat heard at `time` (ms). Returns how far (ms) it was from the
   * beat the clock expected. */
  beat(time) {
    if (this.period == null || this.anchor == null) { this.anchor = time; return 0; }
    const near = this.nearest(time);
    const error = time - near;
    // Off the grid by more than a third of a beat: a syncopated hit, not a
    // beat; the clock keeps its time.
    if (Math.abs(error) > this.period / 3) { this.confidence = Math.max(0, this.confidence - 0.1); return error; }
    this.anchor = near + error * 0.35;
    this.period += clamp(error * 0.05, -this.period * 0.01, this.period * 0.01);
    this.confidence = clamp(this.confidence + (Math.abs(error) < 45 ? 0.15 : -0.05));
    this.lastError = error;
    return error;
  }

  nearest(time) {
    if (this.period == null || this.anchor == null) return time;
    return this.anchor + Math.round((time - this.anchor) / this.period) * this.period;
  }

  /** The next beat after `time` (ms), or null before the clock has time. */
  next(time) {
    if (this.period == null || this.anchor == null) return null;
    return this.anchor + Math.floor((time - this.anchor) / this.period + 1) * this.period;
  }

  get locked() { return this.confidence >= 0.5; }
}

/** When a note for a beat heard should appear (ms, the same clock as
 * `now`): the moment of the beat (the reading's time less the analysis
 * window's lag), snapped to the clock's beat when it's locked and close,
 * plus the output's latency, since the tap hears the sound before the
 * speakers (or AirPods) play it. Never in the past. */
export const ANALYSIS_LAG_MS = 20;
export function noteTime({ now, at = null, latency = 0, clock = null }) {
  const heardAt = Number.isFinite(at) ? Math.min(now, at) - ANALYSIS_LAG_MS : now;
  let beat = heardAt;
  if (clock?.locked) {
    const near = clock.nearest(heardAt);
    if (Math.abs(near - heardAt) <= 70) beat = near;
  }
  return Math.max(now, beat + clamp(latency || 0, 0, 500));
}

/** The melody's height: clear pitches over the last 20 s set the range,
 * and `height` is where the melody is in it, 0 (its lowest) … 1 (its
 * highest), smoothed over three readings so a vibrato doesn't jitter. */
export class MelodyHeight {
  constructor({ window = 20000, clear = 0.25 } = {}) {
    Object.assign(this, { windowMs: window, clear });
    this.reset();
  }

  reset() {
    this.pitches = [];
    this.last = [];
    this.height = 0.5;
  }

  feed(pitch, clarity, time) {
    while (this.pitches.length && time - this.pitches[0].time > this.windowMs) this.pitches.shift();
    if (!(Number.isFinite(pitch) && clarity >= this.clear)) return this.height;
    this.pitches.push({ time, pitch });
    this.last = [...this.last.slice(-2), pitch];
    const smooth = [...this.last].sort((a, b) => a - b)[Math.floor(this.last.length / 2)];
    const sorted = this.pitches.map(item => item.pitch).sort((a, b) => a - b);
    const low = sorted[Math.floor(sorted.length * 0.05)];
    const high = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
    // Less than a fourth of range: the middle (a drone, one note).
    this.height = high - low < 5 ? 0.5 : clamp((smooth - low) / (high - low));
    return this.height;
  }
}

/** Song sections from the sound's colour: each second's band energies and
 * loudness become a signature; when the last 4 s differ enough from the
 * rest of the section, a new section began where the colour jumped (at
 * most every 8 s), and is named once 4 s of it are heard. A section that sounds
 * like an earlier one gets its letter again (A, B, A, C…), so a chorus that
 * comes back looks the same. */
export class SongSections {
  constructor({ novelty = 0.22, minMs = 8000 } = {}) {
    Object.assign(this, { novelty, minMs });
    this.reset();
  }

  reset() {
    this.seconds = [];
    this.bucket = null;
    this.sections = [];
    this.since = null;
    this.changed = false;
    this.pending = null;
  }

  /** A reading's bands (and rms) at `time` ms. Returns the section now:
   * { letter, index, returning, since, changed } (changed: just began). */
  feed({ bands, rms = 0 } = {}, time = 0) {
    this.changed = false;
    if (!Array.isArray(bands) || !bands.length) return this.current;
    this.since ??= time;
    const second = Math.floor(time / 1000);
    if (!this.bucket || this.bucket.second !== second) {
      if (this.bucket?.count) this.#close(this.bucket);
      this.bucket = { second, count: 0, sums: new Array(bands.length + 1).fill(0) };
    }
    const vector = [...bands.map(value => Math.log10(Math.max(value, 1e-6)) / 6 + 1), clamp((20 * Math.log10(Math.max(rms, 1e-6)) + 60) / 60)];
    vector.forEach((value, index) => { this.bucket.sums[index] += value; });
    this.bucket.count++;
    if (!this.sections.length) this.sections.push({ letter: "A", start: time, signature: null });
    return this.current;
  }

  #close(bucket) {
    const vector = bucket.sums.map(sum => sum / bucket.count);
    const at = bucket.second * 1000;
    this.seconds.push({ time: at, vector });
    if (this.seconds.length > 60) this.seconds.shift();
    const section = this.sections.at(-1);
    // The first section's colour, once heard.
    if (!section.signature && !this.pending) {
      const heard = this.seconds.filter(item => item.time >= section.start);
      if (heard.length >= 4) section.signature = mean(heard.slice(0, 4).map(item => item.vector));
    }
    if (this.pending) {
      // A new section began: once 4 s of it are heard, name it.
      const heard = this.seconds.filter(item => item.time > this.pending.start);
      if (heard.length < 4) return;
      const signature = mean(heard.slice(0, 4).map(item => item.vector));
      let letter = null, best = Infinity;
      for (const earlier of this.sections) {
        if (!earlier.signature) continue;
        const apart = distance(signature, earlier.signature);
        if (apart < best) { best = apart; letter = earlier.letter; }
      }
      const returning = best < this.novelty * 0.6 && letter !== section.letter;
      if (!returning) letter = String.fromCharCode(65 + Math.min(25, new Set(this.sections.map(item => item.letter)).size));
      this.sections.push({ letter, start: this.pending.start, signature, returning });
      if (this.sections.length > 40) this.sections.shift();
      this.pending = null;
      this.changed = true;
      return;
    }
    // The last 4 s against the rest of this section (at least 4 s of it).
    const recent = this.seconds.slice(-4);
    const before = this.seconds.filter(item => item.time >= section.start && item.time < recent[0].time);
    if (recent.length < 4 || before.length < 4 || at - section.start < this.minMs) return;
    if (distance(mean(recent.map(item => item.vector)), mean(before.map(item => item.vector))) < this.novelty) return;
    // Where it changed: the biggest step between two seconds lately.
    let start = recent[0].time, step = -1;
    const span = [before.at(-1), ...recent];
    for (let index = 1; index < span.length; index++) {
      const jump = distance(span[index].vector, span[index - 1].vector);
      if (jump > step) { step = jump; start = span[index].time; }
    }
    this.pending = { start };
  }

  get current() {
    const section = this.sections.at(-1);
    if (!section) return null;
    return { letter: section.letter, index: this.sections.length - 1, returning: !!section.returning, since: section.start, changed: this.changed };
  }
}

function mean(vectors) {
  const out = new Array(vectors[0].length).fill(0);
  for (const vector of vectors) vector.forEach((value, index) => { out[index] += value / vectors.length; });
  return out;
}

function distance(a, b) {
  let sum = 0;
  for (let index = 0; index < a.length; index++) sum += (a[index] - b[index]) ** 2;
  return Math.sqrt(sum / a.length) * 4;
}

/** What the classifier hears, steadied over its last three answers:
 * "talking" (a podcast, a video call: the notes rest), "singing",
 * "instrument" (with `label`, its family), "music" or "other". */
export class SoundKind {
  constructor() { this.answers = []; this.kind = null; this.label = null; }

  feed(sound) {
    if (!sound?.kind) return this.kind;
    this.answers = [...this.answers.slice(-2), sound];
    const counts = new Map();
    for (const answer of this.answers) counts.set(answer.kind, (counts.get(answer.kind) ?? 0) + (answer.confidence ?? 0.5));
    this.kind = [...counts].sort((a, b) => b[1] - a[1])[0][0];
    this.label = this.kind === "instrument" ? this.answers.filter(answer => answer.kind === "instrument").at(-1)?.label ?? null : null;
    return this.kind;
  }

  /** Talking, steadily: no notes for a voice that isn't singing. */
  get resting() { return this.kind === "talking" && this.answers.filter(answer => answer.kind === "talking").length >= 2; }
}

/** The glyphs for a section: each letter its own mix, so a chorus that
 * comes back brings its notes back. */
const SECTION_GLYPHS = [["♪", "♫", "♪", "♬"], ["♩", "♪", "♩", "♫"], ["♫", "♬", "♫", "♪"], ["♬", "♩", "♬", "♪"]];
export function glyphsFor(letter) {
  if (!letter) return SECTION_GLYPHS[0];
  return SECTION_GLYPHS[(letter.charCodeAt(0) - 65) % SECTION_GLYPHS.length];
}

/** A note's rise for the melody's height (0…1): high notes fly higher,
 * low ones stay near the icon, within the plan's rise ±35%. */
export function melodyRise(rise, height) {
  if (!Number.isFinite(height)) return rise;
  return Math.round(rise * (0.65 + clamp(height) * 0.7));
}
