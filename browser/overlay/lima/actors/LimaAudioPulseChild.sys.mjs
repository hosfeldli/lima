/* How loud a tab's music is, for the sidebar's notes (ui/music-pulse.sys.mjs).
 *
 * Runs only while the sidebar asks (Start/Stop from LimaAudioPulseParent):
 * the music player is visible, this tab is the one it shows and it's playing.
 * It reads a copy of the playing element's sound (mozCaptureStream, which
 * leaves the page's own playback and Web Audio untouched) through an
 * AnalyserNode that isn't connected to any output, and sends only loudness
 * numbers, a few times a second. Nothing is recorded or kept. Media from
 * another site without CORS reads as silence; the notes then keep a gentle
 * default time. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  clearInterval: "resource://gre/modules/Timer.sys.mjs",
  setInterval: "resource://gre/modules/Timer.sys.mjs",
});

const SAMPLE_MS = 50;
const SEND_EVERY = 5;
// Stops by itself if the sidebar goes quiet (a lost Stop, a closed window).
const LEASE_MS = 8000;

export class LimaAudioPulseChild extends JSWindowActorChild {
  receiveMessage({ name }) {
    if (name === "LimaAudioPulse:Start") this.start();
    else if (name === "LimaAudioPulse:Stop") this.stop();
  }

  didDestroy() { this.stop(); }

  start() {
    this.leaseUntil = Date.now() + LEASE_MS;
    if (this.timer) return;
    this.readings = [];
    this.timer = lazy.setInterval(() => this.sample(), SAMPLE_MS);
  }

  stop() {
    if (this.timer) lazy.clearInterval(this.timer);
    this.timer = null;
    this.release();
    try { this.context?.close(); } catch {}
    this.context = null;
  }

  release() {
    try { this.source?.disconnect(); } catch {}
    try { for (const track of this.stream?.getTracks() ?? []) track.stop(); } catch {}
    this.source = this.stream = this.analyser = this.element = null;
  }

  playing() {
    const doc = this.document;
    if (!doc) return null;
    for (const media of doc.querySelectorAll("video, audio")) {
      if (!media.paused && !media.muted && media.volume > 0 && media.readyState > 2) return media;
    }
    return null;
  }

  connect(media) {
    this.release();
    const win = this.contentWindow;
    if (!win || typeof media.mozCaptureStream !== "function") return;
    try {
      this.context ??= new win.AudioContext();
      if (this.context.state === "suspended") this.context.resume().catch(() => {});
      const stream = media.mozCaptureStream();
      if (!stream.getAudioTracks().length) { for (const track of stream.getTracks()) track.stop(); return; }
      this.stream = stream;
      this.source = this.context.createMediaStreamSource(stream);
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 1024;
      this.source.connect(this.analyser);
      this.buffer = new win.Float32Array(this.analyser.fftSize);
      this.element = media;
    } catch (error) {
      this.release();
    }
  }

  sample() {
    if (Date.now() > this.leaseUntil) { this.stop(); return; }
    let media = this.element;
    if (!media || media.paused || media.ended) media = this.playing();
    if (!media) { this.release(); return; }
    if (media !== this.element) this.connect(media);
    if (!this.analyser) return;
    this.analyser.getFloatTimeDomainData(this.buffer);
    const data = Cu.waiveXrays(this.buffer);
    let sum = 0;
    for (let index = 0; index < data.length; index++) sum += data[index] * data[index];
    this.readings.push(Math.round(Math.sqrt(sum / data.length) * 10000) / 10000);
    if (this.readings.length >= SEND_EVERY) {
      this.sendAsyncMessage("LimaAudioPulse:Levels", { rms: this.readings, interval: SAMPLE_MS });
      this.readings = [];
    }
  }
}
