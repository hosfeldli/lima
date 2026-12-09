import test from "node:test";
import assert from "node:assert/strict";
import { LiveBeat, WILD, notePlan, partPlan } from "../overlay/lima/ui/music-pulse.sys.mjs";

// Readings every 25 ms like LimaRuntime's AudioPulse sends: a kick every
// `beat` ms (bass jumps for 60 ms), over a bed of sound at `bed` loudness.
function song(sections, { scale = 1 } = {}) {
  const out = [];
  let time = 0;
  for (const { seconds, bed, kick = 0, beat = 500, rise = 0, treble = 0.02 } of sections) {
    const start = time;
    for (; time < start + seconds * 1000; time += 25) {
      const into = (time - start) / (seconds * 1000);
      const level = bed * (1 + rise * into);
      const hit = kick && (time - start) % beat < 60;
      const low = (hit ? kick : level * 0.3) * scale;
      out.push({ time, rms: (level + (hit ? kick * 0.7 : 0)) * scale, low, high: treble * (1 + rise * into) * scale });
    }
  }
  return out;
}

function listen(readings) {
  const live = new LiveBeat();
  return readings.map(reading => ({ time: reading.time, ...live.feed(reading, reading.time) }));
}

test("kicks become beats, on time, with the tempo heard", () => {
  const heard = listen(song([{ seconds: 8, bed: 0.02, kick: 0.2, beat: 500 }]));
  const beats = heard.filter(item => item.beat);
  assert.ok(beats.length >= 13 && beats.length <= 17, `${beats.length} beats in 8 s at 120 bpm`);
  for (const item of beats.slice(2)) assert.ok(item.time % 500 < 60, `beat at ${item.time}`);
  assert.equal(heard.at(-1).bpm, 120);
  assert.ok(heard.at(-1).heard);
});

test("the same song played quietly moves the notes the same (automatic gain)", () => {
  const loud = listen(song([{ seconds: 6, bed: 0.02, kick: 0.2 }])).filter(item => item.beat).length;
  const quiet = listen(song([{ seconds: 6, bed: 0.02, kick: 0.2 }], { scale: 0.02 })).filter(item => item.beat).length;
  assert.ok(Math.abs(loud - quiet) <= 1, `${loud} vs ${quiet}`);
});

test("a song's parts: quiet intro, build, drop, break", () => {
  const heard = listen(song([
    // The end of a loud song, then the next one's quiet intro.
    { seconds: 4, bed: 0.08, kick: 0.2 },
    { seconds: 8, bed: 0.004, kick: 0 },
    { seconds: 6, bed: 0.004, kick: 0.01, rise: 5, treble: 0.01 },
    { seconds: 6, bed: 0.1, kick: 0.3, treble: 0.05 },
    { seconds: 6, bed: 0.006, kick: 0 },
  ])).map(item => ({ ...item, time: item.time - 4000 }));
  const at = seconds => heard.find(item => item.time >= seconds * 1000).part;
  assert.equal(at(6), "quiet");
  assert.ok(heard.filter(item => item.time > 8000 && item.time < 14000).some(item => item.part === "build"), "the build is heard");
  assert.equal(at(15), "drop");
  const drop = heard.find(item => item.time >= 15000);
  assert.ok(drop.energy > WILD, "a drop goes wild");
  assert.ok(["break", "quiet"].includes(at(23)), at(23));
});

test("silence (no access, or nothing playing) sends no beats", () => {
  const heard = listen(song([{ seconds: 3, bed: 0, kick: 0, treble: 0 }]));
  assert.ok(heard.every(item => !item.beat && item.silent));
});

test("each part changes how the notes move", () => {
  const plan = notePlan({ bpm: 120, energy: 0.5 });
  assert.ok(partPlan(plan, "build").rise > plan.rise);
  assert.equal(partPlan(plan, "drop").wild, true);
  assert.ok(partPlan(plan, "break").scale < plan.scale);
  assert.equal(partPlan(null, "drop"), null);
});
