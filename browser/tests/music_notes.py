#!/usr/bin/env python3
"""The music player's notes follow a tab's song.

A local page loops a generated song: six quiet seconds of kicks at 90 BPM,
then six loud ones at 150 BPM. Lima reads the song ahead of time (it never
taps the playing element, which silenced YouTube) and sends a note as the
song's clock passes each kick: every note from the song carries the song
time of its beat, and those must sit on the kicks, not on a timer. The loud
part goes wild (the icon jumps). The page's own sound keeps playing; notes go
still when paused (and come back at once on play), when the sidebar is tucked
away in compact mode and under Reduce Motion.

The notes fly in a layer over the sidebar and stay close to the player: they
rise just clear of the 26 px button, at most about 40 px (a third of the old
120 px), stay inside the sidebar so they never cover the page, and a click
pops one with a small burst.

A streaming player (YouTube's kind) feeds the same song to its element
through Media Source Extensions, a WebM of Opus appended in uneven chunks cut
mid-cluster, as YouTube does. Lima cuts the chunks back into clusters,
decodes each apart from playback and follows the song's own kicks, with no
timer, while the page keeps playing.

Songs Lima can't read follow the tempo, kept in step with the song's position,
and the sound popover says "Following the tempo":
- another site's file without CORS;
- a Spotify-like player: an element that's never in the page (Spotify's web
  player plays through a detached element, with DRM in real life), with Media
  Session metadata, playback state and position. Its notes must start when it
  plays, stop when it pauses and land on the tempo's grid from the song's
  start, whatever the position.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import math
from pathlib import Path
import struct
import sys
import tempfile
import threading
import wave

from lima_fixture import Lima, run_script

RATE = 22050
QUIET_BPM, LOUD_BPM, SECTION_S = 90, 150, 6


def song():
    """Quiet 90 BPM kicks for six seconds, then loud 150 BPM kicks for six."""
    frames = bytearray()
    for section, (bpm, gain) in enumerate(((QUIET_BPM, 0.08), (LOUD_BPM, 0.85))):
        beat = 60 / bpm
        for index in range(RATE * SECTION_S):
            t = index / RATE
            since = t % beat
            kick = math.sin(2 * math.pi * 70 * since) * math.exp(-since * 28)
            pad = 0.18 * math.sin(2 * math.pi * 220 * t) * (0.4 if section else 0.15)
            value = max(-1, min(1, gain * (kick + pad)))
            frames += struct.pack("<h", int(value * 32000))
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(bytes(frames))
    return buffer.getvalue()


SONG = song()
PAGE = b"""<!doctype html><meta charset="utf-8"><title>Loud and quiet</title>
<audio id="song" src="/song.wav" loop></audio>
<button id="play" onclick="document.getElementById('song').play()">Play</button>"""
# The same song from another origin (another port) with no CORS: Lima can't read it.
FOREIGN = """<!doctype html><meta charset="utf-8"><title>Somebody else's song</title>
<audio id="song" src="http://127.0.0.1:{port}/song.wav" loop></audio>"""
# Like YouTube: the song streamed through Media Source Extensions, in chunks
# that don't line up with its clusters.
STREAM = b"""<!doctype html><meta charset="utf-8"><title>Streaming player</title>
<audio id="song" loop></audio>
<script>
  const song = document.getElementById("song");
  window.songElement = song;
  const source = new MediaSource();
  song.src = URL.createObjectURL(source);
  source.addEventListener("sourceopen", async () => {
    // ?mp4: AAC in fragmented MP4, as SoundCloud and other HLS players feed it.
    const mp4 = location.search === "?mp4";
    const buffer = source.addSourceBuffer(mp4 ? 'audio/mp4; codecs="mp4a.40.2"' : 'audio/webm; codecs="opus"');
    const bytes = new Uint8Array(await (await fetch(mp4 ? "/kicks.mp4" : "/kicks.webm")).arrayBuffer());
    const sizes = [259, 7000, 1234, 16384];
    for (let at = 0, index = 0; at < bytes.length; index++) {
      const size = sizes[index % sizes.length];
      buffer.appendBuffer(bytes.subarray(at, at + size));
      at += size;
      await new Promise(resolve => buffer.addEventListener("updateend", resolve, { once: true }));
    }
    source.endOfStream();
  }, { once: true });
</script>"""
KICKS = (Path(__file__).parent / "fixtures" / "music" / "kicks.webm").read_bytes()
KICKS_MP4 = (Path(__file__).parent / "fixtures" / "music" / "kicks.mp4").read_bytes()
# Like Spotify's web player: the element is never in the page, and the page
# tells the browser what plays through Media Session.
SPOTIFY = b"""<!doctype html><meta charset="utf-8"><title>Spotify-like player</title>
<div id="app">Now playing</div>
<script>
  const song = new Audio();
  song.loop = true;
  song.src = "/song.wav";
  window.songElement = song;
  navigator.mediaSession.metadata = new MediaMetadata({ title: "Fixture Song", artist: "Lima Tests", album: "Round 7" });
  const report = () => {
    if (!Number.isFinite(song.duration)) return;
    navigator.mediaSession.setPositionState({ duration: song.duration, position: Math.min(song.currentTime, song.duration), playbackRate: song.playbackRate });
  };
  for (const name of ["play", "playing", "pause", "seeked", "loadedmetadata", "ratechange"]) song.addEventListener(name, () => {
    navigator.mediaSession.playbackState = song.paused ? "paused" : "playing";
    report();
  });
  navigator.mediaSession.setActionHandler("play", () => song.play());
  navigator.mediaSession.setActionHandler("pause", () => song.pause());
</script>"""


class Server(BaseHTTPRequestHandler):
    other_port = 0

    def do_GET(self):
        if self.path == "/song.wav":
            body, kind = SONG, "audio/wav"
        elif self.path == "/foreign":
            body, kind = FOREIGN.format(port=Server.other_port).encode(), "text/html; charset=utf-8"
        elif self.path == "/spotify":
            body, kind = SPOTIFY, "text/html; charset=utf-8"
        elif self.path == "/kicks.mp4":
            body, kind = KICKS_MP4, "audio/mp4"
        elif self.path.startswith("/stream"):
            body, kind = STREAM, "text/html; charset=utf-8"
        elif self.path == "/kicks.webm":
            body, kind = KICKS, "audio/webm"
        else:
            body, kind = PAGE, "text/html; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


SETUP = """
const done = arguments[arguments.length - 1];
Services.prefs.setIntPref("media.autoplay.default", 0);
Services.prefs.setStringPref("lima.personality", "full");
// Notes pause on battery (LimaPower); this check is about the notes,
// whatever the Mac running it is plugged into.
Services.prefs.setBoolPref("lima.power.saveOnBattery", false);
done(true);
"""

# Watches the notes layer for `ms` and reports notes (with what set each off
# and its song time), jumps, whether it went wild, how far notes rose above
# the button, whether any left the sidebar and when the first note came.
WATCH = """
const [ms, done] = arguments;
(async () => {
  const music = document.getElementById("lima-music");
  const sources = music.querySelector(".lima-music-sources");
  const toolbox = document.getElementById("navigator-toolbox").getBoundingClientRect();
  let notes = 0, wild = 0, jumps = 0, rise = 0, outside = 0, first = null;
  const kinds = {}, ats = [];
  const seen = new WeakSet();
  const flying = new Set();
  const started = Date.now();
  const observer = new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (!node.classList?.contains("lima-music-note")) continue;
      notes++;
      first ??= Date.now() - started;
      flying.add(node);
      kinds[node.dataset.kind] = (kinds[node.dataset.kind] ?? 0) + 1;
      if (node.dataset.at) ats.push({ kind: node.dataset.kind, at: Number(node.dataset.at) });
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  while (Date.now() - started < ms) {
    if (music.hasAttribute("data-wild")) wild++;
    const button = sources.firstElementChild?.getBoundingClientRect();
    for (const note of flying) {
      if (!note.isConnected) { flying.delete(note); continue; }
      const box = note.getBoundingClientRect();
      if (!box.width || getComputedStyle(note).opacity < 0.05) continue;
      if (button) rise = Math.max(rise, button.top - box.top);
      const layer = note.parentNode.getBoundingClientRect();
      if (layer.left < toolbox.left - 1 || layer.right > toolbox.right + 1) outside++;
    }
    for (const animation of sources.getAnimations({ subtree: true })) {
      // Script animations only (CSS ones carry a name or property).
      if (animation.animationName || animation.transitionProperty || seen.has(animation)) continue;
      seen.add(animation);
      jumps++;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  observer.disconnect();
  const tab = gBrowser.selectedTab;
  done({ notes, kinds, ats, first, wild: wild > 0, jumps, rise: Math.round(rise), outside, hidden: music.hidden,
         soundplaying: tab.hasAttribute("soundplaying"), source: music.dataset.source, following: music.dataset.following ?? null });
})().catch(error => done({ error: String(error) }));
"""

# Clicks the first note in the air: it pops with a burst of sparks.
POP = """
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 80; i++) {
    const note = [...document.querySelectorAll(".lima-music-notes-layer .lima-music-note")].find(node => !node.dataset.popped && getComputedStyle(node).opacity > 0.3);
    if (note) {
      const box = note.getBoundingClientRect();
      note.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }));
      const sparks = document.querySelectorAll(".lima-music-notes-layer .lima-music-spark").length;
      await new Promise(resolve => setTimeout(resolve, 450));
      return done({ popped: note.dataset.popped === "true", sparks, gone: !note.isConnected });
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  done({ error: "no note to click" });
})();
"""

# The sound popover's line about following the tempo.
POPOVER = """
const done = arguments[arguments.length - 1];
const line = document.querySelector(".lima-volume-pop .lima-sound-mode");
done({ text: line?.textContent ?? null, hidden: line ? line.hidden : null });
"""

WAIT_PLAYING = """
const done = arguments[arguments.length - 1];
(async () => {
  for (let attempt = 0; attempt < 200; attempt++) {
    const music = document.getElementById("lima-music");
    if (gBrowser.selectedTab.hasAttribute("soundplaying") && music && !music.hidden
        && music.querySelector(".lima-music-source[data-playing]")) return { ok: true };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return { error: "the tab never played into the music bar", playing: gBrowser.selectedTab.hasAttribute("soundplaying") };
})().then(done);
"""

# Waits until the notes follow `mode` ("beat" once the song is read).
WAIT_MODE = """
const [mode, done] = arguments;
(async () => {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (document.getElementById("lima-music")?.dataset.following === mode) return { ok: true };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return { error: `the notes never followed "${mode}"`, following: document.getElementById("lima-music")?.dataset.following ?? null };
})().then(done);
"""

CONTENT = """
const [action, done] = arguments;
const song = window.wrappedJSObject?.songElement ?? window.songElement ?? document.getElementById("song");
if (action === "play") { song.currentTime = 0; song.play().then(() => done(true), error => done(String(error))); }
else if (action === "resume") { song.play().then(() => done(true), error => done(String(error))); }
else if (action === "seek-loud") { song.currentTime = 6.2; done(true); }
else if (action === "seek-quiet") { song.currentTime = 0.2; done(true); }
else if (action === "seek-odd") { song.currentTime = 3.37; done(true); }
else if (action === "pause") { song.pause(); done(true); }
else done(song.paused);
"""

CHROME = """
const [action, done] = arguments;
if (action === "compact") document.documentElement.setAttribute("zen-compact-mode", "true");
if (action === "uncompact") document.documentElement.removeAttribute("zen-compact-mode");
if (action === "reduce") Services.prefs.setIntPref("ui.prefersReducedMotion", 1);
if (action === "motion") Services.prefs.clearUserPref("ui.prefersReducedMotion");
setTimeout(() => done(true), 400);
"""

# How far (s) a beat note may be from a kick: a 25 ms reading or two, plus slack
# (well under what anyone hears as late).
BEAT_SLACK = 0.08


def watch(lima, ms):
    result = run_script(lima.send, "chrome", WATCH, [ms])
    if "error" in result:
        raise RuntimeError(result)
    return result


def off_grid(at, start, period):
    """How far `at` (s) is from the nearest tick of a grid of `period` from `start`."""
    phase = (at - start) % period
    return min(phase, period - phase)


def on_kicks(result):
    """The share of beat notes that sit on one of the song's kicks."""
    beats = [entry["at"] for entry in result["ats"] if entry["kind"] == "beat"]
    if not beats:
        return 0, beats
    def near(at):
        if at < SECTION_S:
            return off_grid(at, 0, 60 / QUIET_BPM) <= BEAT_SLACK
        return off_grid(at, SECTION_S, 60 / LOUD_BPM) <= BEAT_SLACK
    return sum(1 for at in beats if near(at)) / len(beats), beats


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-music-notes-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        with ThreadingHTTPServer(("127.0.0.1", 0), Server) as server, ThreadingHTTPServer(("127.0.0.1", 0), Server) as other:
            Server.other_port = other.server_address[1]
            serving = threading.Thread(target=server.serve_forever, daemon=True)
            serving.start()
            threading.Thread(target=other.serve_forever, daemon=True).start()
            base = f"http://127.0.0.1:{server.server_address[1]}"
            try:
                lima.start()
                lima.run(SETUP)
                send = lima.send
                send("Marionette:SetContext", {"value": "content"})
                send("WebDriver:Navigate", {"url": f"{base}/"})
                assert run_script(send, "content", CONTENT, ["play"]) is True
                ready = run_script(send, "chrome", WAIT_PLAYING)
                if "error" in ready:
                    raise RuntimeError(ready)
                # The song is read ahead of time; then its own beats drive the notes.
                mode = run_script(send, "chrome", WAIT_MODE, ["beat"])
                if "error" in mode:
                    raise RuntimeError(f"Lima never read the song's beats: {mode}")
                results = {}
                # Each section loops back to its start so it's heard long enough.
                run_script(send, "content", CONTENT, ["seek-quiet"])
                results["quiet"] = watch(lima, 4500)
                run_script(send, "content", CONTENT, ["seek-loud"])
                results["loud"] = watch(lima, 5000)
                quiet, loud = results["quiet"], results["loud"]
                if not (loud["soundplaying"] and quiet["soundplaying"]):
                    raise RuntimeError(f"Reading the song silenced the page: {results}")
                if quiet["following"] != "beat" or loud["following"] != "beat":
                    raise RuntimeError(f"Notes should follow the song's own beats: {results}")
                if quiet["kinds"].get("tempo") or loud["kinds"].get("tempo"):
                    raise RuntimeError(f"A timer sent notes while the song's beats were known: {results}")
                # 150 BPM for five seconds is about twelve kicks; 90 BPM for 4.5 about six.
                if loud["notes"] < 8 or quiet["notes"] < 3:
                    raise RuntimeError(f"Notes didn't come on the song's beats: {results}")
                for name in ("quiet", "loud"):
                    share, beats = on_kicks(results[name])
                    results[name]["on_kicks"] = round(share, 2)
                    if share < 0.85:
                        raise RuntimeError(f"{name}: notes aren't on the song's kicks ({share:.0%}): {beats}")
                if not loud["wild"] or quiet["wild"]:
                    raise RuntimeError(f"The loud part should go wild and the quiet part stay calm: {results}")

                run_script(send, "chrome", CHROME, ["compact"])
                results["compact"] = watch(lima, 2500)
                run_script(send, "chrome", CHROME, ["uncompact"])
                run_script(send, "chrome", CHROME, ["reduce"])
                results["reduced"] = watch(lima, 2500)
                run_script(send, "chrome", CHROME, ["motion"])
                run_script(send, "content", CONTENT, ["pause"])
                results["paused"] = watch(lima, 3000)
                for still in ("compact", "reduced"):
                    if results[still]["notes"]:
                        raise RuntimeError(f"Notes moved while {still}: {results}")
                # A note may already be on its way when the pause lands.
                if results["paused"]["notes"] > 1:
                    raise RuntimeError(f"Notes kept coming after the pause: {results}")
                # Playing again brings them straight back, on the song's beats.
                run_script(send, "content", CONTENT, ["seek-loud"])
                assert run_script(send, "content", CONTENT, ["resume"]) is True
                results["resumed"] = watch(lima, 2000)
                if results["resumed"]["first"] is None or results["resumed"]["first"] > 1000:
                    raise RuntimeError(f"Notes didn't come back when the song played again: {results}")
                if results["resumed"]["kinds"].get("tempo"):
                    raise RuntimeError(f"Playing again fell back to a timer, not the song's beats: {results}")
                # They stay close to the player: clear of the button, at most
                # about 40 px, and never leave the sidebar.
                if loud["rise"] < 12 or loud["rise"] > 48:
                    raise RuntimeError(f"Notes should rise 12 to 48 px out of the button: {results}")
                if loud["outside"] or quiet["outside"]:
                    raise RuntimeError(f"Notes left the sidebar: {results}")

                # A click pops a note.
                popped = run_script(send, "chrome", POP)
                results["pop"] = popped
                if not popped.get("popped") or popped.get("sparks", 0) < 3 or not popped.get("gone"):
                    raise RuntimeError(f"Clicking a note didn't pop it: {results}")

                # Streaming players: their appended chunks are read, and the
                # notes follow the song's own kicks, not a timer. WebM (YouTube)
                # and fragmented MP4 (SoundCloud and other HLS players).
                for name, query in (("stream", ""), ("stream_mp4", "?mp4")):
                    run_script(send, "content", CONTENT, ["pause"])
                    send("WebDriver:Navigate", {"url": f"{base}/stream{query}"})
                    assert run_script(send, "content", CONTENT, ["play"]) is True
                    ready = run_script(send, "chrome", WAIT_PLAYING)
                    if "error" in ready:
                        raise RuntimeError(f"{name}: the streaming player never showed in the music bar: {ready}")
                    mode = run_script(send, "chrome", WAIT_MODE, ["beat"])
                    if "error" in mode:
                        raise RuntimeError(f"{name}: Lima never read the streaming player's beats: {mode}")
                    run_script(send, "content", CONTENT, ["seek-loud"])
                    results[name] = watch(lima, 5000)
                    stream = results[name]
                    if not stream["soundplaying"] or stream["following"] != "beat" or stream["kinds"].get("tempo"):
                        raise RuntimeError(f"{name}: the notes should follow its beats while it plays: {stream}")
                    share, beats = on_kicks(stream)
                    stream["on_kicks"] = round(share, 2)
                    if stream["notes"] < 8 or share < 0.85:
                        raise RuntimeError(f"{name}: the notes aren't on its kicks ({share:.0%}): {beats}")

                # A Spotify-like player: nothing to read, so the notes follow
                # the tempo, on a grid from the song's start.
                run_script(send, "content", CONTENT, ["pause"])
                send("WebDriver:Navigate", {"url": f"{base}/spotify"})
                assert run_script(send, "content", CONTENT, ["play"]) is True
                ready = run_script(send, "chrome", WAIT_PLAYING)
                if "error" in ready:
                    raise RuntimeError(f"The Spotify-like player never showed in the music bar: {ready}")
                run_script(send, "content", CONTENT, ["seek-odd"])
                results["spotify"] = watch(lima, 4000)
                spotify = results["spotify"]
                if spotify["following"] != "tempo" or spotify["notes"] < 3 or not spotify["soundplaying"]:
                    raise RuntimeError(f"No notes for the Spotify-like player: {results}")
                interval = 60 / 96  # The gentle default tempo, a note a beat.
                timed = [entry["at"] for entry in spotify["ats"] if entry["kind"] == "tempo"]
                late = [round(off_grid(at, 0, interval), 3) for at in timed if off_grid(at, 0, interval) > 0.09]
                if not timed or len(late) > len(timed) // 4:
                    raise RuntimeError(f"Tempo notes aren't on the song's grid: {timed} (off: {late})")
                run_script(send, "content", CONTENT, ["pause"])
                results["spotify_paused"] = watch(lima, 2500)
                if results["spotify_paused"]["notes"] > 1:
                    raise RuntimeError(f"Notes kept coming after the Spotify-like player paused: {results}")
                assert run_script(send, "content", CONTENT, ["resume"]) is True
                results["spotify_resumed"] = watch(lima, 2000)
                first = results["spotify_resumed"]["first"]
                if first is None or first > 900:
                    raise RuntimeError(f"Notes didn't start when the Spotify-like player played: {results}")

                # Another site's song without CORS can't be read: the notes
                # follow the tempo and the popover says so.
                run_script(send, "content", CONTENT, ["pause"])
                send("WebDriver:Navigate", {"url": f"{base}/foreign"})
                assert run_script(send, "content", CONTENT, ["play"]) is True
                ready = run_script(send, "chrome", WAIT_PLAYING)
                if "error" in ready:
                    raise RuntimeError(ready)
                results["foreign"] = watch(lima, 4000)
                results["popover"] = run_script(send, "chrome", POPOVER)
                if results["foreign"]["following"] != "tempo" or results["foreign"]["notes"] < 2:
                    raise RuntimeError(f"Unreadable audio didn't follow the tempo: {results}")
                if not (results["popover"]["text"] or "").startswith("Following the tempo") or results["popover"]["hidden"]:
                    raise RuntimeError(f"The sound popover doesn't say it follows the tempo: {results}")
                for result in results.values():
                    if isinstance(result, dict):
                        result.pop("ats", None)
                print(json.dumps(results, indent=2))
            except Exception:
                if (Path(folder) / "browser.log").exists():
                    print((Path(folder) / "browser.log").read_text(errors="replace")[-6000:], file=sys.stderr)
                raise
            finally:
                server.shutdown()
                other.shutdown()
                serving.join()
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
