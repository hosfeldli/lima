#!/usr/bin/env python3
"""The music player's notes keep time with a tab's song.

A local page loops a generated song: six quiet seconds at 90 BPM, then six
loud ones at 150 BPM. Lima should send calm notes through the quiet part and
wild ones (with the icon jumping) through the loud part, leave the page's own
sound playing, go still when paused, when the sidebar is tucked away in
compact mode and under Reduce Motion.

The notes fly in a layer over the sidebar: they rise well clear of the 26 px
button (up to about 120 px), stay inside the sidebar so they never cover the
page, and a click pops one with a small burst. A song from another site
without CORS can't be heard: the notes follow the tempo instead and the sound
popover says "Following the tempo".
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


def song():
    """Quiet 90 BPM kicks for six seconds, then loud 150 BPM kicks for six."""
    frames = bytearray()
    for section, (bpm, gain) in enumerate(((90, 0.025), (150, 0.85))):
        beat = 60 / bpm
        for index in range(RATE * 6):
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
# The same song from another origin (another port) with no CORS: Lima can't hear it.
FOREIGN = """<!doctype html><meta charset="utf-8"><title>Somebody else's song</title>
<audio id="song" src="http://127.0.0.1:{port}/song.wav" loop></audio>"""


class Server(BaseHTTPRequestHandler):
    other_port = 0

    def do_GET(self):
        if self.path == "/song.wav":
            body, kind = SONG, "audio/wav"
        elif self.path == "/foreign":
            body, kind = FOREIGN.format(port=Server.other_port).encode(), "text/html; charset=utf-8"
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
done(true);
"""

# Watches the notes layer for `ms` and reports notes, jumps, whether it went
# wild, how far notes rose above the button and whether any left the sidebar.
WATCH = """
const [ms, done] = arguments;
(async () => {
  const music = document.getElementById("lima-music");
  const sources = music.querySelector(".lima-music-sources");
  const toolbox = document.getElementById("navigator-toolbox").getBoundingClientRect();
  let notes = 0, wild = 0, jumps = 0, rise = 0, outside = 0;
  const seen = new WeakSet();
  const flying = new Set();
  const observer = new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.classList?.contains("lima-music-note")) { notes++; flying.add(node); }
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  const started = Date.now();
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
  done({ notes, wild: wild > 0, jumps, rise: Math.round(rise), outside, hidden: music.hidden, soundplaying: tab.hasAttribute("soundplaying"),
         source: music.dataset.source, following: music.dataset.following ?? null });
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

CONTENT = """
const [action, done] = arguments;
const song = document.getElementById("song");
if (action === "play") { song.currentTime = 0; song.play().then(() => done(true), error => done(String(error))); }
else if (action === "seek-loud") { song.currentTime = 6.2; done(true); }
else if (action === "seek-quiet") { song.currentTime = 0.2; done(true); }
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


def watch(lima, ms):
    result = run_script(lima.send, "chrome", WATCH, [ms])
    if "error" in result:
        raise RuntimeError(result)
    return result


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-music-notes-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        with ThreadingHTTPServer(("127.0.0.1", 0), Server) as server, ThreadingHTTPServer(("127.0.0.1", 0), Server) as other:
            Server.other_port = other.server_address[1]
            serving = threading.Thread(target=server.serve_forever, daemon=True)
            serving.start()
            threading.Thread(target=other.serve_forever, daemon=True).start()
            try:
                lima.start()
                lima.run(SETUP)
                send = lima.send
                send("Marionette:SetContext", {"value": "content"})
                send("WebDriver:Navigate", {"url": f"http://127.0.0.1:{server.server_address[1]}/"})
                assert run_script(send, "content", CONTENT, ["play"]) is True
                ready = run_script(send, "chrome", WAIT_PLAYING)
                if "error" in ready:
                    raise RuntimeError(ready)
                results = {}
                # Each section loops back to its start so it's heard long enough.
                run_script(send, "content", CONTENT, ["seek-quiet"])
                results["quiet"] = watch(lima, 4500)
                run_script(send, "content", CONTENT, ["seek-loud"])
                results["loud"] = watch(lima, 5000)
                quiet, loud = results["quiet"], results["loud"]
                if not (loud["soundplaying"] and quiet["soundplaying"]):
                    raise RuntimeError(f"Listening silenced the page: {results}")
                if quiet["wild"] or quiet["jumps"]:
                    raise RuntimeError(f"The quiet part went wild: {results}")
                if not loud["wild"] or not loud["jumps"]:
                    raise RuntimeError(f"The loud part stayed calm: {results}")
                if loud["notes"] < quiet["notes"] * 2 or quiet["notes"] < 1:
                    raise RuntimeError(f"Notes didn't follow the song: {results}")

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
                # A note or two may already be on its way when the pause lands.
                if results["paused"]["notes"] > 1:
                    raise RuntimeError(f"Notes kept coming after the pause: {results}")
                # They fly clear of the 26 px button, up to about 120 px, and
                # never leave the sidebar.
                if loud["rise"] < 40 or loud["rise"] > 140:
                    raise RuntimeError(f"Notes didn't rise out of the button into the layer: {results}")
                if loud["outside"] or quiet["outside"]:
                    raise RuntimeError(f"Notes left the sidebar: {results}")
                if loud["following"] != "beat":
                    raise RuntimeError(f"A readable tab should be followed by its beats: {results}")

                # A click pops a note.
                run_script(send, "content", CONTENT, ["play"])
                popped = run_script(send, "chrome", POP)
                results["pop"] = popped
                if not popped.get("popped") or popped.get("sparks", 0) < 3 or not popped.get("gone"):
                    raise RuntimeError(f"Clicking a note didn't pop it: {results}")

                # Another site's song without CORS can't be heard: the notes
                # follow the tempo and the popover says so.
                run_script(send, "content", CONTENT, ["pause"])
                send("WebDriver:Navigate", {"url": f"http://127.0.0.1:{server.server_address[1]}/foreign"})
                assert run_script(send, "content", CONTENT, ["play"]) is True
                ready = run_script(send, "chrome", WAIT_PLAYING)
                if "error" in ready:
                    raise RuntimeError(ready)
                results["foreign"] = watch(lima, 4000)
                results["popover"] = run_script(send, "chrome", POPOVER)
                if results["foreign"]["following"] != "tempo" or results["foreign"]["notes"] < 2:
                    raise RuntimeError(f"Unreadable audio didn't follow the tempo: {results}")
                if results["popover"]["text"] != "Following the tempo" or results["popover"]["hidden"]:
                    raise RuntimeError(f"The sound popover doesn't say it follows the tempo: {results}")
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
