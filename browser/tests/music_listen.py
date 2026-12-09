#!/usr/bin/env python3
"""The music player's notes follow what you hear, live, from any source.

With listening on (lima.music.listen), Lima's runtime taps the Mac's sound
(AudioPulse) and sends a reading every 25 ms: the loudness of the whole
sound, of the bass and of the treble. This check stands in for the runtime
(the tap needs macOS's System Audio permission and real speakers), sending
the readings a song would make while a tab plays, and proves:

- the runtime is asked to listen only once listening is on, and told to
  stop when it's turned off;
- every kick heard sends a note at once (within a frame or two), marked
  "heard" (a softer "fill" only where the tempo heard expects a beat the
  sound hides), and the tab's own beats and the tempo timer stand aside;
- the sound popover says "Following the beat you hear";
- the parts of the song change the notes: a loud drop after a quiet build
  goes wild (the icon jumps), and the player knows the part (data-part);
- when the sound stops, the notes fall back to the tab's own beats or the
  tempo by themselves.

    python3 browser/tests/music_listen.py build/Lima.app
"""
import json
from pathlib import Path
import sys
import tempfile
import threading
from http.server import ThreadingHTTPServer

from lima_fixture import Lima, run_script
from music_notes import CONTENT, POPOVER, SETUP, WAIT_PLAYING, Server

# Stands in for the runtime: media.pulse.* answer as if macOS allowed it, and
# readings reach the notes the way the runtime's events do.
FAKE = """
const done = arguments[arguments.length - 1];
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const fake = window.limaFakePulse = { requests: [], listeners: new Set() };
const request = LimaBridge.request.bind(LimaBridge);
const onEvent = LimaBridge.onEvent.bind(LimaBridge);
LimaBridge.request = (method, params) => {
  if (!method.startsWith("media.pulse")) return request(method, params);
  fake.requests.push(method);
  return Promise.resolve({ access: "granted", listening: true });
};
LimaBridge.onEvent = listener => {
  fake.listeners.add(listener);
  const off = onEvent(listener);
  return () => { fake.listeners.delete(listener); off(); };
};
done(true);
"""

LISTEN = """
const [value, done] = arguments;
Services.prefs.setStringPref("lima.music.listen", value);
setTimeout(() => done({ requests: [...window.limaFakePulse.requests], listeners: window.limaFakePulse.listeners.size }), 600);
"""

# Plays a song's readings into the notes for `sections` ([{ ms, bed, kick,
# beat }]) and watches: notes (and when), their kind, the part and wildness.
PLAY = """
const [sections, done] = arguments;
(async () => {
  const fake = window.limaFakePulse;
  const music = document.getElementById("lima-music");
  const sources = music.querySelector(".lima-music-sources");
  const notes = [], kicks = [], parts = new Set();
  const began = performance.now();
  let wild = false, jumps = 0;
  const seen = new WeakSet();
  const observer = new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.classList?.contains("lima-music-note")) notes.push({ at: performance.now(), kind: node.dataset.kind });
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  const send = data => { for (const listener of fake.listeners) listener({ event: "media.pulse", data }); };
  for (const { ms, bed, kick, beat } of sections) {
    const start = performance.now();
    let next = start;
    while (performance.now() - start < ms) {
      const into = performance.now() - start;
      const hit = kick > 0 && into % beat < 50;
      if (hit && (!kicks.length || performance.now() - kicks.at(-1) > beat / 2)) kicks.push(performance.now());
      send({ rms: bed + (hit ? kick * 0.7 : 0), low: hit ? kick : bed * 0.3, high: bed * 0.4, at: Date.now() });
      if (music.dataset.part) parts.add(music.dataset.part);
      if (music.hasAttribute("data-wild")) wild = true;
      for (const animation of sources.getAnimations({ subtree: true })) {
        if (animation.animationName || animation.transitionProperty || seen.has(animation)) continue;
        seen.add(animation);
        jumps++;
      }
      next += 25;
      await new Promise(resolve => setTimeout(resolve, Math.max(0, next - performance.now())));
    }
  }
  await new Promise(resolve => setTimeout(resolve, 100));
  observer.disconnect();
  const heard = notes.filter(note => note.kind === "heard");
  // A note within 90 ms after a kick counts as on it.
  const onKick = heard.filter(note => kicks.some(kick => note.at - kick >= -5 && note.at - kick <= 90)).length;
  done({ notes: notes.length, heard: heard.length, kinds: [...new Set(notes.map(note => note.kind))], kicks: kicks.length,
         onKick, parts: [...parts], wild, jumps, following: music.dataset.following ?? null,
         // After the first reading: what follows the sound heard, and the soft notes for beats it expected.
         laterKinds: [...new Set(notes.filter(note => note.at - began > 150).map(note => note.kind))], fills: notes.filter(note => note.kind === "fill").length });
})().catch(error => done({ error: String(error) }));
"""

FOLLOWING = """
const done = arguments[arguments.length - 1];
setTimeout(() => done({ following: document.getElementById("lima-music").dataset.following ?? null,
  part: document.getElementById("lima-music").dataset.part ?? null }), 2000);
"""


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-music-listen-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        with ThreadingHTTPServer(("127.0.0.1", 0), Server) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            base = f"http://127.0.0.1:{server.server_address[1]}"
            problems = []
            try:
                lima.start()
                lima.run(SETUP)
                send = lima.send
                assert run_script(send, "chrome", FAKE) is True
                send("Marionette:SetContext", {"value": "content"})
                send("WebDriver:Navigate", {"url": f"{base}/"})
                assert run_script(send, "content", CONTENT, ["play"]) is True
                ready = run_script(send, "chrome", WAIT_PLAYING)
                if "error" in ready:
                    raise RuntimeError(ready)
                # Not chosen yet: nothing listens.
                before = run_script(send, "chrome", LISTEN, ["ask"])
                if before["requests"]:
                    problems.append(f"Lima listened before it was allowed: {before}")
                on = run_script(send, "chrome", LISTEN, ["on"])
                if "media.pulse.start" not in on["requests"] or not on["listeners"]:
                    raise RuntimeError(f"Turning listening on should start it: {on}")
                # 150 BPM, a steady groove: notes on every kick, marked heard.
                groove = run_script(send, "chrome", PLAY, [[{"ms": 5000, "bed": 0.02, "kick": 0.15, "beat": 400}]])
                print(json.dumps(groove))
                if "error" in groove:
                    raise RuntimeError(groove)
                if groove["following"] != "heard" or not set(groove["laterKinds"]) <= {"heard", "fill"} or groove["fills"] > 2:
                    problems.append(f"Notes should follow the sound heard, nothing else: {groove}")
                if groove["heard"] < 9:
                    problems.append(f"Twelve kicks should send about as many notes: {groove}")
                if groove["onKick"] < 0.85 * groove["heard"]:
                    problems.append(f"Heard notes should land on the kicks: {groove}")
                popover = run_script(send, "chrome", POPOVER)
                if not (popover.get("text") or "").startswith("Following the beat you hear"):
                    problems.append(f"The sound popover should say it follows the beat heard: {popover}")
                # A quiet build, then a loud drop: the drop goes wild and the icon jumps.
                drop = run_script(send, "chrome", PLAY, [[
                    {"ms": 4000, "bed": 0.003, "kick": 0.006, "beat": 400},
                    {"ms": 4000, "bed": 0.08, "kick": 0.35, "beat": 400},
                ]])
                print(json.dumps(drop))
                if "drop" not in drop["parts"] or not drop["wild"] or not drop["jumps"]:
                    problems.append(f"A drop should go wild and make the icon jump: {drop}")
                # The sound stops: back to the tab's beats or the tempo.
                after = run_script(send, "chrome", FOLLOWING)
                if after["following"] == "heard":
                    problems.append(f"Silence should hand back to the tab's beats or the tempo: {after}")
                off = run_script(send, "chrome", LISTEN, ["off"])
                if "media.pulse.stop" not in off["requests"] or off["listeners"]:
                    problems.append(f"Turning listening off should stop it: {off}")
            finally:
                lima.shut_down()
            if problems:
                print("\n".join(problems))
                sys.exit(1)
            print("Notes followed the sound heard, on its kicks; the drop went wild; silence fell back; off stopped listening.")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
