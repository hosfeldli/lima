import test from "node:test";
import assert from "node:assert/strict";
import { BeatClock, FluxOnsets, LiveBeat, MelodyHeight, SongSections, SoundKind, glyphsFor, melodyRise, noteTime } from "../overlay/lima/ui/music-pulse.sys.mjs";

test("spectral flux finds onsets the loudness misses, and not the steady sound", () => {
  const onsets = new FluxOnsets();
  const found = [];
  for (let time = 0; time < 4000; time += 25) {
    // A strum every 375 ms: the flux spikes for one reading over a noisy bed.
    const flux = time % 375 < 25 ? 0.05 : 0.008 + 0.002 * Math.sin(time / 40);
    if (onsets.feed(flux, time)) found.push(time);
  }
  assert.ok(found.length >= 9 && found.length <= 11, `${found.length} onsets`);
  for (const time of found) assert.ok(time % 375 < 25, `onset at ${time}`);
  const steady = new FluxOnsets();
  let any = 0;
  for (let time = 0; time < 3000; time += 25) any += steady.feed(0.01, time) ? 1 : 0;
  assert.equal(any, 0);
});

test("the beat clock locks on, predicts the next beat, and shrugs off a syncopated hit", () => {
  const clock = new BeatClock();
  clock.tempo(120);
  for (let beat = 0; beat < 8; beat++) clock.beat(1000 + beat * 500 + (beat % 2 ? 12 : -10));
  assert.ok(clock.locked, `confidence ${clock.confidence}`);
  assert.ok(Math.abs(clock.next(4600) - 5000) < 25, `next ${clock.next(4600)}`);
  const before = clock.next(4600);
  clock.beat(4750); // half a beat off: not a beat
  assert.ok(Math.abs(clock.next(4600) - before) < 1);
  // A missed beat (silence for one) doesn't lose the time.
  assert.ok(Math.abs(clock.next(5100) - 5500) < 25);
});

test("a note waits for the output's latency, snapped to the clock", () => {
  const clock = new BeatClock();
  clock.tempo(120);
  for (let beat = 0; beat < 8; beat++) clock.beat(beat * 500);
  // The tap heard the kick at 4000 (reported at 4030, the analysis 20 ms late); AirPods play it 180 ms later.
  assert.equal(noteTime({ now: 4035, at: 4030, latency: 180, clock }), 4180);
  // No latency: at once, never in the past.
  assert.equal(noteTime({ now: 4035, at: 4030, latency: 0, clock }), 4035);
  // Without a clock, from the reading's time.
  assert.equal(noteTime({ now: 4035, at: 4030, latency: 200 }), 4210);
});

test("notes fly higher as the melody climbs", () => {
  const melody = new MelodyHeight();
  let time = 0;
  for (const pitch of [60, 62, 64, 65, 67, 69, 71, 72, 60, 64, 72, 72]) melody.feed(pitch, 0.8, time += 250);
  const low = new MelodyHeight();
  time = 0;
  for (const pitch of [60, 62, 64, 65, 67, 69, 71, 72]) low.feed(pitch, 0.8, time += 250);
  for (let index = 0; index < 3; index++) low.feed(60, 0.8, time += 250);
  assert.ok(melody.height > 0.8, `high ${melody.height}`);
  assert.ok(low.height < 0.2, `low ${low.height}`);
  // Unclear pitches don't move it.
  const before = low.height;
  low.feed(72, 0.05, time += 250);
  assert.equal(low.height, before);
  assert.ok(melodyRise(30, 1) > melodyRise(30, 0));
  assert.equal(melodyRise(30, Number.NaN), 30);
});

// A song's colour: `bands` (six) and `rms` per section, a reading every 25 ms.
function colours(sections) {
  const out = [];
  let time = 0;
  for (const { seconds, bands, rms } of sections) {
    const end = time + seconds * 1000;
    for (; time < end; time += 25) out.push({ time, bands: bands.map(value => value * (1 + 0.05 * Math.sin(time / 90))), rms });
  }
  return out;
}

test("sections: a new part gets a new letter, and a chorus coming back gets its letter again", () => {
  const verse = { bands: [0.002, 0.01, 0.004, 0.003, 0.001, 0.0002], rms: 0.02 };
  const chorus = { bands: [0.02, 0.08, 0.05, 0.04, 0.03, 0.01], rms: 0.15 };
  const sections = new SongSections();
  const letters = [];
  for (const reading of colours([{ seconds: 20, ...verse }, { seconds: 20, ...chorus }, { seconds: 20, ...verse }, { seconds: 20, ...chorus }])) {
    const now = sections.feed(reading, reading.time);
    if (now.changed) letters.push({ letter: now.letter, returning: now.returning, at: reading.time });
  }
  assert.deepEqual(letters.map(item => item.letter), ["B", "A", "B"], JSON.stringify(letters));
  assert.deepEqual(letters.map(item => item.returning), [false, true, true]);
  assert.ok(Math.abs(letters[0].at - 20000) <= 6000, `found at ${letters[0].at}`);
  // A steady song stays one section.
  const steady = new SongSections();
  for (const reading of colours([{ seconds: 40, ...verse }])) steady.feed(reading, reading.time);
  assert.equal(steady.current.letter, "A");
  assert.equal(steady.current.index, 0);
  assert.notDeepEqual(glyphsFor("A"), glyphsFor("B"));
});

test("someone talking rests the notes; singing and instruments don't", () => {
  const talk = new SoundKind();
  talk.feed({ kind: "talking", confidence: 0.8 });
  assert.equal(talk.resting, false, "one answer isn't enough");
  talk.feed({ kind: "talking", confidence: 0.7 });
  assert.ok(talk.resting);
  const band = new SoundKind();
  band.feed({ kind: "instrument", label: "guitar", confidence: 0.6 });
  band.feed({ kind: "singing", confidence: 0.4 });
  band.feed({ kind: "instrument", label: "guitar", confidence: 0.7 });
  assert.equal(band.kind, "instrument");
  assert.equal(band.label, "guitar");
  assert.equal(band.resting, false);

  // In LiveBeat: kicks under talking send no beats.
  const live = new LiveBeat();
  let beats = 0;
  for (let time = 0; time < 4000; time += 25) {
    const hit = time % 500 < 60;
    const result = live.feed({ rms: 0.02 + (hit ? 0.14 : 0), low: hit ? 0.2 : 0.006, high: 0.02, sound: time % 500 === 0 ? { kind: "talking", confidence: 0.9 } : undefined }, time);
    if (result.beat) beats++;
    assert.equal(result.sound, "talking");
  }
  assert.equal(beats, 0);
});

test("with the spectrum, LiveBeat hears a guitar's strums without a kick, and keeps the clock", () => {
  const live = new LiveBeat();
  const beats = [];
  let last;
  for (let time = 0; time < 6000; time += 25) {
    const strum = time % 500 < 25;
    last = live.feed({ rms: 0.05, low: 0.004, high: 0.01, flux: strum ? 0.06 : 0.008, pitch: 64, clarity: 0.6,
                       bands: [0.001, 0.004, 0.02, 0.02, 0.005, 0.001], latency: 150 }, time);
    if (last.beat) beats.push(time);
  }
  assert.ok(beats.length >= 9, `${beats.length} strums heard`);
  for (const time of beats) assert.ok(time % 500 < 25, `beat at ${time}`);
  assert.equal(last.latency, 150);
  assert.ok(last.locked, "the clock locks onto the strums");
  assert.equal(last.section.letter, "A");
});
