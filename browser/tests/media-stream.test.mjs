import test from "node:test";
import assert from "node:assert/strict";
import { SegmentStream, readVint, streamKind } from "../overlay/lima/ui/media-stream.sys.mjs";
import { PulseTracker, addRange, beatsFrom, mergeBeats } from "../overlay/lima/ui/music-pulse.sys.mjs";

// EBML: an element is its ID's bytes, a size (a variable-length integer) and its data.
const size = length => length < 0x7f ? [0x80 | length] : length < 0x3fff ? [0x40 | (length >> 8), length & 0xff]
  : [0x10, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff].slice(0, 4).map((byte, index) => index ? byte : 0x10 | (length >>> 24));
const element = (id, data) => [...id, ...size(data.length), ...data];
const uint = (value, length) => Array.from({ length }, (_, index) => (value / 256 ** (length - 1 - index)) & 0xff);

function webm({ clusters, scale = 1e6, segmentSize = null }) {
  const header = element([0x1a, 0x45, 0xdf, 0xa3], element([0x42, 0x82], [...Buffer.from("webm")]));
  const info = element([0x15, 0x49, 0xa9, 0x66], element([0x2a, 0xd7, 0xb1], uint(scale, 4)));
  const tracks = element([0x16, 0x54, 0xae, 0x6b], element([0xae], element([0xd7], [1])));
  const seek = element([0x11, 0x4d, 0x9b, 0x74], [0, 0, 0, 0]);
  const body = [...seek, ...info, ...tracks];
  const parts = clusters.map(({ at, block }) => element([0x1f, 0x43, 0xb6, 0x75], [...element([0xe7], uint(at, 2)), ...element([0xa3], block)]));
  const segment = segmentSize ? [0x18, 0x53, 0x80, 0x67, 0x01, 0, 0, 0, 0, 0, 0x10, 0] : [0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
  return { file: Uint8Array.from([...header, ...segment, ...body, ...parts.flat()]), header, info, tracks };
}

function chunks(bytes, sizes) {
  const out = [];
  for (let at = 0, index = 0; at < bytes.length; index++) {
    const length = sizes[index % sizes.length];
    out.push(bytes.subarray(at, at + length));
    at += length;
  }
  return out;
}

test("only audio-only streams in a container are read", () => {
  assert.equal(streamKind('audio/webm; codecs="opus"'), "webm");
  assert.equal(streamKind('audio/mp4; codecs="mp4a.40.2"'), "mp4");
  assert.equal(streamKind('video/mp4; codecs="avc1.4d401f"'), null);
  assert.equal(streamKind('video/webm; codecs="vp9, opus"'), null);
  assert.equal(streamKind("audio/mpeg"), null);
  assert.equal(streamKind(undefined), null);
});

test("EBML integers read their length from the first byte, and all ones is unknown", () => {
  assert.deepEqual(readVint(Uint8Array.from([0x81]), 0), { length: 1, value: 1 });
  assert.deepEqual(readVint(Uint8Array.from([0x40, 0x02]), 0), { length: 2, value: 2 });
  assert.deepEqual(readVint(Uint8Array.from([0x1f, 0x43, 0xb6, 0x75]), 0, true), { length: 4, value: 0x1f43b675 });
  assert.equal(readVint(Uint8Array.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), 0).value, -1);
  assert.equal(readVint(Uint8Array.from([0x40]), 0), null, "half an integer waits for more");
});

test("a WebM stream cut anywhere gives each cluster whole, after a clean init, at its time", () => {
  const { file, header, info, tracks } = webm({ clusters: [
    { at: 0, block: Array(300).fill(7) }, { at: 2000, block: Array(5000).fill(8) }, { at: 4000, block: Array(20).fill(9) },
  ] });
  for (const sizes of [[1], [7, 300, 2], [file.length], [4096, 13]]) {
    const stream = new SegmentStream("webm");
    const pieces = chunks(file, sizes).flatMap(chunk => stream.push(chunk));
    assert.deepEqual(pieces.map(piece => piece.time), [0, 2, 4], `chunks of ${sizes}`);
    assert.equal(stream.failed, false);
    // The init is the header, a segment of unknown size, Info and Tracks:
    // no SeekHead pointing at places that aren't there.
    const init = [...header, 0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, ...info, ...tracks];
    assert.deepEqual([...pieces[1].bytes.subarray(0, init.length)], init);
    assert.equal(pieces[1].bytes[init.length], 0x1f, "the cluster follows the init");
    assert.equal(pieces[1].bytes.length, init.length + 4 + 2 + 3 + 4 + 5000);
  }
});

test("a WebM timecode scale other than a millisecond is followed", () => {
  const { file } = webm({ scale: 1e5, clusters: [{ at: 30000, block: [1, 2, 3] }] });
  const stream = new SegmentStream("webm");
  assert.deepEqual(stream.push(file).map(piece => piece.time), [3]);
});

test("a stream started over (the page's abort) drops what's half read and keeps the init", () => {
  const { file } = webm({ clusters: [{ at: 0, block: Array(100).fill(1) }, { at: 1000, block: Array(100).fill(2) }] });
  const stream = new SegmentStream("webm");
  const firstCluster = file.length - 2 * (4 + 2 + 3 + 2 + 100);
  assert.equal(stream.push(file.subarray(0, firstCluster + 50)).length, 0);
  stream.reset();
  const pieces = stream.push(file.subarray(firstCluster + 4 + 2 + 3 + 2 + 100));
  assert.deepEqual(pieces.map(piece => piece.time), [1]);
});

test("bytes that aren't a stream give up instead of growing forever", () => {
  const stream = new SegmentStream("webm");
  assert.deepEqual(stream.push(Uint8Array.from([0, 0, 0, 0])), []);
  assert.equal(stream.failed, true);
  assert.deepEqual(stream.push(Uint8Array.from([0x1a])), []);
});

// MP4 boxes: a size, a type and the box's data.
const box = (type, data) => [...uint(8 + data.length, 4), ...Buffer.from(type), ...data];
function mp4(timescale, fragments) {
  const mdhd = box("mdhd", [0, 0, 0, 0, ...uint(0, 4), ...uint(0, 4), ...uint(timescale, 4), ...uint(0, 4), 0, 0, 0, 0]);
  const init = [...box("ftyp", [...Buffer.from("iso6"), 0, 0, 0, 0]), ...box("moov", box("trak", box("mdia", mdhd)))];
  const media = fragments.flatMap(({ at, payload, version = 0 }) => [
    ...box("styp", [...Buffer.from("msdh")]),
    ...box("moof", box("traf", box("tfdt", version ? [1, 0, 0, 0, ...uint(at, 8)] : [0, 0, 0, 0, ...uint(at, 4)]))),
    ...box("mdat", payload),
  ]);
  return { file: Uint8Array.from([...init, ...media]), init };
}

test("an MP4 stream gives each fragment with its mdat, after ftyp and moov, at its tfdt", () => {
  const { file, init } = mp4(44100, [{ at: 0, payload: Array(900).fill(1) }, { at: 88200, payload: Array(40).fill(2), version: 1 }]);
  for (const sizes of [[1], [33, 500], [file.length]]) {
    const stream = new SegmentStream("mp4");
    const pieces = chunks(file, sizes).flatMap(chunk => stream.push(chunk));
    assert.deepEqual(pieces.map(piece => piece.time), [0, 2], `chunks of ${sizes}`);
    assert.deepEqual([...pieces[0].bytes.subarray(0, init.length)], init);
    assert.equal(String.fromCharCode(...pieces[0].bytes.subarray(init.length + 4, init.length + 8)), "moof");
  }
});

test("a piece's beats land at its place in the song, and a following piece keeps the tracker", () => {
  const rate = 8000;
  const kicks = (seconds, bpm) => {
    const samples = new Float32Array(rate * seconds);
    const beat = 60 / bpm;
    for (let index = 0; index < samples.length; index++) {
      const since = (index / rate) % beat;
      samples[index] = 0.05 * Math.sin(index / 9) + (since < 0.05 ? 0.8 * Math.sin(index / 3) : 0);
    }
    return samples;
  };
  const tracker = new PulseTracker();
  const first = beatsFrom(kicks(4, 120), rate, { start: 60, tracker });
  const second = beatsFrom(kicks(4, 120), rate, { start: 64, tracker });
  assert.ok(first.length >= 6 && second.length >= 7, `${first.length} then ${second.length}`);
  assert.ok(first.every(beat => beat.time >= 60 && beat.time < 64));
  for (const beat of [...first.slice(1), ...second]) assert.ok(Math.abs(((beat.time - 60) % 0.5 + 0.5) % 0.5) < 0.06 || Math.abs(((beat.time - 60) % 0.5) - 0.5) < 0.06, `${beat.time}`);
  assert.ok(second[0].heard, "the tempo carries over from the piece before");
  // Going back (a seek) starts the tracker over.
  const back = beatsFrom(kicks(2, 120), rate, { start: 10, tracker });
  assert.ok(back.every(beat => beat.time >= 10 && beat.time < 12));
});

test("a piece appended again replaces its own beats and keeps the rest in order", () => {
  const beats = [1, 2, 3, 7, 8].map(time => ({ time }));
  const merged = mergeBeats(beats, [{ time: 2.5 }, { time: 4 }], 2, 5);
  assert.deepEqual(merged.map(beat => beat.time), [1, 2.5, 4, 7, 8]);
  assert.deepEqual(mergeBeats([], [{ time: 1 }], 0, 2).map(beat => beat.time), [1]);
});

test("pieces read so far join up, even when one decodes a hair past where the next starts", () => {
  let ranges = [];
  // AAC pieces of 2.02025 s that start every 2.020136 s (SoundCloud-like).
  for (let index = 0; index < 5; index++) ranges = addRange(ranges, index * 2.020136, index * 2.020136 + 2.02025);
  assert.equal(ranges.length, 1);
  assert.ok(ranges[0][0] === 0 && ranges[0][1] > 10.1);
  // A piece far ahead (after a seek) stays apart, and filling the gap joins them.
  ranges = addRange(ranges, 60, 62);
  assert.equal(ranges.length, 2);
  ranges = addRange(addRange(ranges, 10, 40), 40, 60);
  assert.deepEqual(ranges.map(([from, to]) => [from, Math.round(to)]), [[0, 62]]);
});
