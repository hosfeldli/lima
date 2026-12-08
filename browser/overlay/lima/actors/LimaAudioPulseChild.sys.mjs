/* A tab's beats, for the sidebar's notes (ui/music-pulse.sys.mjs).
 *
 * Runs only while the sidebar asks (Start/Stop from LimaAudioPulseParent):
 * the music player is visible, this tab is the one it shows and it's playing.
 *
 * It never touches the page's sound while it plays: capturing a media
 * element (mozCaptureStream, captureStream, a MediaElementAudioSourceNode)
 * takes over its audio in Gecko, and YouTube went silent a moment after it
 * started (Dec 4). Instead it reads the song apart from playback, then
 * watches the element's own clock: when the clock passes a beat, the note
 * leaves, and a seek, a pause or a faster playback rate follows by itself.
 *
 * - A song file (an <audio> or <video> with an http address): fetched as
 *   the page would (so another site's file needs CORS) and decoded at a low
 *   rate into a beat map, once.
 * - A streaming player (YouTube, SoundCloud: Media Source Extensions): as
 *   the page appends its audio, a copy of each audio-only chunk goes to a
 *   SegmentStream (ui/media-stream.sys.mjs), which cuts it into whole WebM
 *   clusters or MP4 fragments. While the sidebar watches, each is decoded on
 *   its own and its beats placed where it sits in the song. The page's
 *   addSourceBuffer, appendBuffer and abort are wrapped once, when its window
 *   is made; each calls the page's own first and only then copies, so
 *   playback is never changed or delayed. Video, encrypted (DRM) streams and
 *   codecs without a container are left alone.
 *
 * Anything it can't read (DRM, as Spotify's web player; a file too large;
 * another site without CORS) says so, and the sidebar follows the tempo in
 * step with the song's position instead. Decoded sound is used for the beats
 * and dropped; the stream's chunks wait in memory (a few minutes of audio at
 * most) until read. Nothing is recorded or sent anywhere but the sidebar.
 */

import { PulseTracker, beatBefore, beatMap, beatsBetween, beatsFrom, mergeBeats } from "resource://lima/ui/music-pulse.sys.mjs";
import { SegmentStream, streamKind } from "resource://lima/ui/media-stream.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  clearInterval: "resource://gre/modules/Timer.sys.mjs",
  setInterval: "resource://gre/modules/Timer.sys.mjs",
});

const SAMPLE_MS = 25;
const STATUS_MS = 250;
// Stops by itself if the sidebar goes quiet (a lost Stop, a closed window).
const LEASE_MS = 8000;
// Songs read ahead of time: at most this big, decoded at this rate.
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_SECONDS = 15 * 60;
const RATE = 8000;
// The clock moving further than this in one reading is a seek, not playback.
const SEEK_S = 0.5;
// Beat maps of the last few songs, by address (shared by the tab's frames).
const maps = new Map();
const MAPS_KEPT = 6;

// A streaming player's audio waiting to be read: at most this much (a few
// minutes of a music stream), the oldest dropped first.
const QUEUED_BYTES = 6 * 1024 * 1024;
// Streams kept a window: a player makes a new one for each video.
const STREAMS_KEPT = 4;
// Beats kept a stream: about an hour of a busy song.
const BEATS_KEPT = 8000;
// Pieces of a stream closer than this follow one another (s).
const FOLLOWS_S = 0.3;
// Pieces that fail to decode in a row before the stream counts as unreadable.
const FAILURES = 3;

function remember(key, value) {
  maps.delete(key);
  maps.set(key, value);
  while (maps.size > MAPS_KEPT) maps.delete(maps.keys().next().value);
}

export class LimaAudioPulseChild extends JSWindowActorChild {
  handleEvent(event) {
    if (event.type === "DOMWindowCreated") this.tapStreams();
  }

  /** Wraps the page's Media Source Extensions so a copy of its audio-only
   * chunks reaches a SegmentStream. Each wrapper calls the page's own
   * function first, with what the page gave it, and returns its result. */
  tapStreams() {
    let page;
    try { page = Cu.waiveXrays(this.contentWindow); } catch { return; }
    const source = page?.MediaSource?.prototype;
    const buffer = page?.SourceBuffer?.prototype;
    if (!source?.addSourceBuffer || !buffer?.appendBuffer || this.streams) return;
    const streams = new WeakMap();
    this.streams = streams;
    this.feeds = [];
    const actor = this;
    const add = source.addSourceBuffer;
    const append = buffer.appendBuffer;
    const reset = buffer.abort;
    const make = length => new page.Uint8Array(length);
    const quietly = work => { try { work(); } catch (error) { actor.feedFailed(error); } };
    source.addSourceBuffer = Cu.exportFunction(function addSourceBuffer(type) {
      const added = add.call(Cu.waiveXrays(this), type);
      quietly(() => {
        const kind = streamKind(type);
        if (!kind) return;
        const feed = { source: Cu.waiveXrays(this), buffer: Cu.waiveXrays(added), stream: new SegmentStream(kind, make),
          queue: [], queued: 0, beats: [], ranges: [], tracker: null, lastEnd: null, busy: false, failures: 0, appended: 0 };
        streams.set(feed.buffer, feed);
        actor.feeds.push(feed);
        while (actor.feeds.length > STREAMS_KEPT) streams.delete(actor.feeds.shift().buffer);
      });
      return added;
    }, page);
    buffer.appendBuffer = Cu.exportFunction(function appendBuffer(data) {
      const self = Cu.waiveXrays(this);
      const offset = self?.timestampOffset;
      const result = append.call(self, data);
      quietly(() => {
        const feed = streams.get(self);
        if (feed) actor.take(feed, page, Cu.waiveXrays(data), offset);
      });
      return result;
    }, page);
    buffer.abort = Cu.exportFunction(function abort() {
      const self = Cu.waiveXrays(this);
      const result = reset.call(self);
      quietly(() => streams.get(self)?.stream.reset());
      return result;
    }, page);
  }

  feedFailed(error) {
    if (!this.reported) console.warn("Lima's music notes couldn't read a stream:", error);
    this.reported = true;
  }

  /** A chunk the page appended: cut into pieces, queued to read. */
  take(feed, page, data, offset) {
    if (feed.stream.failed) return;
    const view = page.ArrayBuffer.isView(data) ? new page.Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new page.Uint8Array(data);
    feed.appended = Date.now();
    for (const piece of feed.stream.push(view)) {
      const time = piece.time == null ? null : piece.time + (Number.isFinite(offset) ? offset : 0);
      feed.queue.push({ bytes: piece.bytes, time });
      feed.queued += piece.bytes.length;
      while (feed.queued > QUEUED_BYTES && feed.queue.length > 1) feed.queued -= feed.queue.shift().bytes.length;
    }
    if (this.timer) this.read(feed);
  }

  /** The stream feeding a streaming player's element: the open one the page
   * appended to last. */
  feedFor(media) {
    if (!this.feeds?.length || media.mediaKeys) return null;
    const src = media.currentSrc || media.src || "";
    if (!src.startsWith("blob:") && !media.srcObject) return null;
    let best = null;
    for (const feed of this.feeds) {
      let open = false;
      try { open = feed.source.readyState !== "closed"; } catch {}
      if (open && (!best || feed.appended > best.appended)) best = feed;
    }
    return best;
  }

  /** Decodes the next queued piece of a stream (one at a time), nearest the
   * element's clock first, and places its beats in the song. */
  read(feed, now = this.element?.currentTime) {
    if (feed.busy || !feed.queue.length || !this.timer) return;
    const clock = Number.isFinite(now) ? now : 0;
    // What plays now or next first; then what follows.
    let pick = 0, best = Infinity;
    feed.queue.forEach((piece, index) => {
      const ahead = piece.time == null ? 1e6 : piece.time - clock;
      const score = ahead < -15 ? 1e7 - ahead : ahead < 0 ? 0 : ahead;
      if (score < best) { best = score; pick = index; }
    });
    const [piece] = feed.queue.splice(pick, 1);
    feed.queued -= piece.bytes.length;
    feed.busy = true;
    const win = this.contentWindow;
    let context;
    try { context = new win.OfflineAudioContext(1, 1, RATE); } catch { feed.busy = false; return; }
    context.decodeAudioData(piece.bytes.buffer).then(decoded => {
      const channels = [];
      for (let index = 0; index < Math.min(2, decoded.numberOfChannels); index++) channels.push(Cu.waiveXrays(decoded.getChannelData(index)));
      const mono = new Float32Array(decoded.length);
      for (const data of channels) for (let index = 0; index < mono.length; index++) mono[index] += data[index] / channels.length;
      const start = piece.time ?? feed.lastEnd;
      if (start == null) return;
      const end = start + decoded.duration;
      // A piece right after the last one read keeps its loudness and tempo.
      if (!feed.tracker || feed.lastEnd == null || Math.abs(start - feed.lastEnd) > FOLLOWS_S) feed.tracker = new PulseTracker();
      const beats = beatsFrom(mono, decoded.sampleRate, { start, tracker: feed.tracker, step: SAMPLE_MS });
      feed.lastEnd = end;
      feed.beats = mergeBeats(feed.beats, beats, start, end);
      if (feed.beats.length > BEATS_KEPT) {
        // Keep the beats nearest where the song is.
        const around = Number.isFinite(this.element?.currentTime) ? this.element.currentTime : start;
        feed.beats = feed.beats.filter(beat => Math.abs(beat.time - around) < 1800).slice(-BEATS_KEPT);
      }
      feed.ranges = [...feed.ranges.filter(([from, to]) => to <= start || from >= end), [start, end]].sort((a, b) => a[0] - b[0]).slice(-400);
      feed.failures = 0;
    }, () => {
      feed.failures++;
    }).finally(() => {
      feed.busy = false;
      if (feed.failures < FAILURES) this.read(feed);
    });
  }

  receiveMessage({ name }) {
    if (name === "LimaAudioPulse:Start") this.start();
    else if (name === "LimaAudioPulse:Stop") this.stop();
  }

  didDestroy() { this.stop(); }

  start() {
    this.leaseUntil = Date.now() + LEASE_MS;
    if (this.timer) return;
    this.lastStatus = 0;
    this.element = null;
    this.timer = lazy.setInterval(() => this.sample(), SAMPLE_MS);
  }

  stop() {
    if (this.timer) lazy.clearInterval(this.timer);
    this.timer = null;
    this.element = null;
  }

  /** The element playing sound in this frame, if one is in the page. */
  playing() {
    const doc = this.document;
    if (!doc) return null;
    for (const media of doc.querySelectorAll("video, audio")) {
      if (!media.paused && !media.muted && media.volume > 0 && media.readyState > 2) return media;
    }
    return null;
  }

  /** The address to read ahead of time, or null when the stream can't be
   * fetched: a player feeding the element itself (blob: or MediaSource),
   * DRM, or something other than http(s). */
  address(media) {
    const src = media.currentSrc || media.src;
    if (!src || media.mediaKeys || media.srcObject) return null;
    try {
      const url = new URL(src);
      return /^https?:$/.test(url.protocol) ? url.href : null;
    } catch { return null; }
  }

  /** The song's beat map: from memory, or fetched and decoded once. */
  load(key) {
    const known = maps.get(key);
    if (known) return known;
    const entry = { beats: null, failed: false };
    remember(key, entry);
    this.analyse(key).then(beats => { entry.beats = beats; }, () => { entry.failed = true; });
    return entry;
  }

  async analyse(key) {
    const win = this.contentWindow;
    // The page's own fetch: the same rules the page has (CORS for another site).
    const response = await win.fetch(key, { credentials: "same-origin", cache: "force-cache" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const size = Number(response.headers.get("content-length"));
    if (size > MAX_BYTES) throw new Error("too large");
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > MAX_BYTES) throw new Error("too large");
    // Decoded apart from the page's playback, mixed to mono at a low rate.
    const context = new win.OfflineAudioContext(1, 1, RATE);
    const decoded = await context.decodeAudioData(bytes);
    if (decoded.duration > MAX_SECONDS) throw new Error("too long");
    const channels = [];
    for (let index = 0; index < Math.min(2, decoded.numberOfChannels); index++) channels.push(Cu.waiveXrays(decoded.getChannelData(index)));
    const length = decoded.length;
    const mono = new Float32Array(length);
    for (const data of channels) for (let index = 0; index < length; index++) mono[index] += data[index] / channels.length;
    return beatMap(mono, decoded.sampleRate);
  }

  sample() {
    const now = Date.now();
    if (now > this.leaseUntil) { this.stop(); return; }
    let media = this.element;
    if (!media || media.paused || media.ended || !media.isConnected) media = this.playing();
    if (!media) { this.element = null; this.status(now, null, null); return; }
    const time = media.currentTime;
    if (media !== this.element) {
      this.element = media;
      this.clock = time;
      this.key = this.address(media);
    }
    const feed = this.key ? null : this.feedFor(media);
    const entry = this.key ? this.load(this.key) : null;
    if (feed) this.read(feed, time);
    // A stream's beats count once the piece playing now has been read.
    const covered = feed?.ranges.some(([from, to]) => time >= from - 0.05 && time < to);
    const beats = feed ? (covered ? feed.beats : null) : entry?.beats;
    const previous = this.clock;
    this.clock = time;
    if (beats && time > previous && time - previous <= SEEK_S * Math.max(1, media.playbackRate)) {
      for (const beat of beatsBetween(beats, previous, time)) {
        const { strength, bpm, energy, heard } = beat;
        this.sendAsyncMessage("LimaAudioPulse:Beat", { strength, at: beat.time, pulse: { bpm, energy, heard } });
      }
    }
    // true: its beats are known; false: they can't be (the sidebar follows
    // the tempo); null: still reading.
    const unreadable = feed ? feed.stream.failed || feed.failures >= FAILURES : !entry || entry.failed;
    const readable = beats ? true : unreadable ? false : null;
    this.status(now, readable, beats ? beatBefore(beats, time) : null);
  }

  status(now, readable, beat) {
    if (now - this.lastStatus < STATUS_MS) return;
    this.lastStatus = now;
    const pulse = beat ? { bpm: beat.bpm, energy: beat.energy, heard: beat.heard } : { bpm: 0, energy: 0, heard: false };
    this.sendAsyncMessage("LimaAudioPulse:Status", { readable, pulse, intensity: pulse.energy });
  }
}
