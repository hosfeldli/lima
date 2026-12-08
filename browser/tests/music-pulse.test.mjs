import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_BPM, PulseTracker, beatBefore, beatMap, beatsBetween, foldTempo, gridDelay, loudness, noteScale, notePlan, trackPulse } from "../overlay/lima/ui/music-pulse.sys.mjs";

// A synthetic song: `bpm` kicks of `peak` RMS over a `floor`, read at 20 Hz.
function play(tracker, { bpm, peak, floor, seconds, start = 0, step = 50 }) {
  const beat = 60000 / bpm;
  let beats = 0;
  for (let time = start; time < start + seconds * 1000; time += step) {
    const sinceBeat = (time - start) % beat;
    if (tracker.feed(sinceBeat < 50 ? peak : floor, time)) beats++;
  }
  return beats;
}

test("tempos fold into the range people tap along to", () => {
  assert.equal(foldTempo(60), 120);
  assert.equal(foldTempo(240), 120);
  assert.equal(foldTempo(128), 128);
  assert.equal(foldTempo(0), null);
  assert.equal(foldTempo(NaN), null);
});

test("loudness maps quiet to near zero and a loud master to one", () => {
  assert.equal(loudness(0), 0);
  assert.ok(loudness(0.005) < 0.1);
  assert.equal(loudness(0.3), 1);
});

test("the tracker hears the tempo and energy of a loud section", () => {
  const tracker = new PulseTracker();
  play(tracker, { bpm: 120, peak: 0.5, floor: 0.12, seconds: 8 });
  const { bpm, energy, heard } = tracker.pulse;
  assert.ok(heard);
  assert.ok(Math.abs(bpm - 120) <= 6, `bpm ${bpm}`);
  assert.ok(energy > 0.5, `energy ${energy}`);
});

test("a quiet section is calm and a loud one goes wild", () => {
  const quiet = new PulseTracker();
  play(quiet, { bpm: 90, peak: 0.02, floor: 0.006, seconds: 6 });
  const loud = new PulseTracker();
  play(loud, { bpm: 150, peak: 0.7, floor: 0.25, seconds: 6 });
  const calm = notePlan(quiet.pulse);
  const wild = notePlan(loud.pulse);
  assert.equal(calm.wild, false);
  assert.equal(wild.wild, true);
  assert.ok(wild.interval < calm.interval);
  assert.ok(wild.duration < calm.duration);
  assert.ok(wild.rise > calm.rise && wild.spin > calm.spin);
});

test("a steadily loud song is lively, and goes wild when it surges", () => {
  const steady = new PulseTracker();
  play(steady, { bpm: 120, peak: 0.6, floor: 0.2, seconds: 12 });
  const lively = notePlan(steady.pulse);
  assert.equal(lively.wild, false);
  assert.ok(lively.interval <= 60000 / 120 + 1, "a note every beat");

  const drop = new PulseTracker();
  play(drop, { bpm: 120, peak: 0.03, floor: 0.012, seconds: 8 });
  play(drop, { bpm: 120, peak: 0.6, floor: 0.2, seconds: 3, start: 8000 });
  assert.equal(notePlan(drop.pulse).wild, true);
});

test("a gap in the readings starts over", () => {
  const tracker = new PulseTracker();
  play(tracker, { bpm: 120, peak: 0.5, floor: 0.12, seconds: 6 });
  tracker.feed(0.1, 60_000);
  assert.equal(tracker.pulse.heard, false);
});

test("paused music plans nothing", () => {
  assert.equal(notePlan({ playing: false }), null);
});

test("Spotify and Music use the track's tempo or a gentle default", () => {
  assert.deepEqual(trackPulse(null), { bpm: DEFAULT_BPM, energy: 0.35, heard: false });
  assert.equal(notePlan(trackPulse(null)).wild, false);
  assert.equal(trackPulse(170).bpm, 170);
  assert.equal(notePlan(trackPulse(172)).wild, true);
  assert.equal(notePlan(trackPulse(80)).wild, false);
});

test("readings every 25 ms hear the same tempo, on the beat", () => {
  const tracker = new PulseTracker();
  const beats = play(tracker, { bpm: 120, peak: 0.5, floor: 0.12, seconds: 8, step: 25 });
  assert.ok(Math.abs(beats - 16) <= 2, `beats ${beats}`);
  assert.ok(Math.abs(tracker.pulse.bpm - 120) <= 6, `bpm ${tracker.pulse.bpm}`);
});

test("louder beats make bigger notes, and notes stay close: up to about 40 px", () => {
  const plan = notePlan({ bpm: 120, energy: 0.5 });
  assert.ok(noteScale(0.9, plan) > noteScale(0.2, plan));
  assert.ok(notePlan({ energy: 1 }).rise <= 40 && notePlan({ energy: 1 }).rise >= 32);
  assert.ok(notePlan({ energy: 0 }).rise >= 16, "just clear of the icon");
  const soft = new PulseTracker();
  play(soft, { bpm: 120, peak: 0.08, floor: 0.03, seconds: 2 });
  const hard = new PulseTracker();
  play(hard, { bpm: 120, peak: 0.7, floor: 0.03, seconds: 2 });
  assert.ok(hard.strength > soft.strength, `${hard.strength} > ${soft.strength}`);
});

// A decoded song: kicks at `bpm` for `seconds`, as mono samples at `rate`.
function render({ bpm, gain, seconds, rate = 8000 }) {
  const samples = new Float32Array(Math.round(seconds * rate));
  const beat = 60 / bpm;
  for (let index = 0; index < samples.length; index++) {
    const t = index / rate;
    const since = t % beat;
    samples[index] = gain * (Math.sin(2 * Math.PI * 70 * since) * Math.exp(-since * 28) + 0.05 * Math.sin(2 * Math.PI * 220 * t));
  }
  return samples;
}

test("a song's beat map lands on its kicks, with their tempo", () => {
  const beats = beatMap(render({ bpm: 120, gain: 0.8, seconds: 10 }), 8000);
  assert.ok(Math.abs(beats.length - 20) <= 2, `beats ${beats.length}`);
  // Every beat within 50 ms of a kick (one reading is 25 ms).
  for (const { time } of beats) {
    const off = Math.min(time % 0.5, 0.5 - (time % 0.5));
    assert.ok(off <= 0.05, `beat at ${time}`);
  }
  assert.ok(Math.abs(beats.at(-1).bpm - 120) <= 6, `bpm ${beats.at(-1).bpm}`);
  assert.ok(beats.at(-1).heard);
});

test("a loud fast section maps wilder than a quiet slow one", () => {
  const quiet = render({ bpm: 90, gain: 0.05, seconds: 6 });
  const loud = render({ bpm: 150, gain: 0.85, seconds: 6 });
  const song = new Float32Array(quiet.length + loud.length);
  song.set(quiet);
  song.set(loud, quiet.length);
  const beats = beatMap(song, 8000);
  const late = beats.filter(beat => beat.time > 8);
  assert.ok(late.length >= 6, `${late.length} beats in the loud part`);
  assert.equal(notePlan(late.at(-1)).wild, true);
  assert.ok(Math.abs(late.at(-1).bpm - 150) <= 8, `bpm ${late.at(-1).bpm}`);
});

test("the beats a playing song's clock passes, in order", () => {
  const beats = [0.5, 1, 1.5, 2].map(time => ({ time }));
  assert.deepEqual(beatsBetween(beats, 0.9, 1.6).map(beat => beat.time), [1, 1.5]);
  assert.deepEqual(beatsBetween(beats, 1, 1.4), []);
  assert.deepEqual(beatsBetween(beats, 1.6, 1.2), [], "a seek back passes nothing");
  assert.equal(beatBefore(beats, 1.7).time, 1.5);
  assert.equal(beatBefore(beats, 0.2), null);
});

test("the tempo grid stays in step with the song through pauses and seeks", () => {
  assert.equal(gridDelay(0, 500), 0);
  assert.equal(gridDelay(1200, 500), 300);
  assert.equal(gridDelay(1505, 500), 0, "just past a tick plays it");
  assert.equal(gridDelay(1200, 500, 2), 150, "faster playback, sooner tick");
  assert.equal(gridDelay(NaN, 500), 500);
});

test("a song that turns loud gets notes on its kicks, not a burst while it settles", () => {
  // Six quiet seconds of 90 BPM kicks, then six loud ones at 150 BPM (the
  // packaged-browser check's song).
  const rate = 8000;
  const samples = new Float32Array(rate * 12);
  for (let index = 0; index < samples.length; index++) {
    const t = index / rate;
    const loud = t >= 6;
    const beat = 60 / (loud ? 150 : 90);
    const since = (loud ? t - 6 : t) % beat;
    const kick = Math.sin(2 * Math.PI * 70 * since) * Math.exp(-since * 28);
    const pad = 0.18 * Math.sin(2 * Math.PI * 220 * t) * (loud ? 0.4 : 0.15);
    samples[index] = Math.max(-1, Math.min(1, (loud ? 0.85 : 0.08) * (kick + pad)));
  }
  const beats = beatMap(samples, rate);
  const off = beats.filter(({ time }) => {
    const loud = time >= 6;
    const beat = 60 / (loud ? 150 : 90);
    const phase = ((loud ? time - 6 : time) % beat + beat) % beat;
    return Math.min(phase, beat - phase) > 0.06;
  });
  assert.deepEqual(off.map(beat => beat.time), []);
  assert.ok(beats.filter(beat => beat.time >= 6).length >= 13, "most loud kicks are heard");
});
