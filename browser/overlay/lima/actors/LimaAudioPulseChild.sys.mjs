/* A tab's beats, for the sidebar's notes (ui/music-pulse.sys.mjs).
 *
 * Runs only while the sidebar asks (Start/Stop from LimaAudioPulseParent):
 * the music player is visible, this tab is the one it shows and it's playing.
 *
 * It never touches the page's sound while it plays: capturing a media
 * element (mozCaptureStream, captureStream, a MediaElementAudioSourceNode)
 * takes over its audio in Gecko, and YouTube went silent a moment after it
 * started (Dec 4). Instead it reads the song ahead of time: it fetches the
 * file the element plays, as the page would (so another site's file needs
 * CORS), decodes it at a low rate into a beat map, and then watches the
 * element's own clock. When the clock passes a beat, the note leaves; a
 * seek, a pause or a faster playback rate follows by itself.
 *
 * A stream it can't fetch (a player that feeds the element itself, as
 * YouTube and Spotify do; DRM; a file too large; another site without CORS)
 * says so, and the sidebar follows the tempo in step with the song's
 * position instead. The decoded sound is used for the map and dropped; the
 * map stays in memory for the last few songs. Nothing is recorded or sent
 * anywhere but the sidebar.
 */

import { beatBefore, beatMap, beatsBetween } from "resource://lima/ui/music-pulse.sys.mjs";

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

function remember(key, value) {
  maps.delete(key);
  maps.set(key, value);
  while (maps.size > MAPS_KEPT) maps.delete(maps.keys().next().value);
}

export class LimaAudioPulseChild extends JSWindowActorChild {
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
  read(key) {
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
    const entry = this.key ? this.read(this.key) : null;
    const beats = entry?.beats;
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
    const readable = beats ? true : !entry || entry.failed ? false : null;
    this.status(now, readable, beats ? beatBefore(beats, time) : null);
  }

  status(now, readable, beat) {
    if (now - this.lastStatus < STATUS_MS) return;
    this.lastStatus = now;
    const pulse = beat ? { bpm: beat.bpm, energy: beat.energy, heard: beat.heard } : { bpm: 0, energy: 0, heard: false };
    this.sendAsyncMessage("LimaAudioPulse:Status", { readable, pulse, intensity: pulse.energy });
  }
}
