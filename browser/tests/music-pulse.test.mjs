import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_BPM, PulseTracker, foldTempo, loudness, notePlan, trackPulse } from "../overlay/lima/ui/music-pulse.sys.mjs";

// A synthetic song: `bpm` kicks of `peak` RMS over a `floor`, read at 20 Hz.
function play(tracker, { bpm, peak, floor, seconds, start = 0 }) {
  const beat = 60000 / bpm;
  let beats = 0;
  for (let time = start; time < start + seconds * 1000; time += 50) {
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
