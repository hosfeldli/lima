#!/usr/bin/env python3
"""Notes pop out of Spotify's icon while the real Spotify app plays.

Needs the Spotify app open with something in its queue; the check plays it
(AppleScript, from this terminal), reads nothing of the account, and leaves
Spotify playing or paused as it found it. It doesn't set Lima's power
setting, so on a laptop running on battery it proves the notes keep going.

Before listening (macOS not asked yet):
- the player shows Spotify as the source the moment Spotify plays;
- notes rise from Spotify's own icon, about one a beat, on the tempo's grid
  counted from the song's start (each note's song time sits on the grid);
- the player itself offers "Follow the real beat?" with Allow.

Allow (one click on the row): TCC is the only thing stood in for
(LIMA_AUDIO_ACCESS=prompt-allows answers macOS's prompt "Allow"); the Core
Audio tap is real and runs in Lima's relay. When this terminal can record
system audio (it is the process macOS holds responsible for a Lima started
from it), the tap hears Spotify itself, and the check proves:
- the notes switch to the beats heard ("heard", with a softer "fill" note
  where the tempo heard expects a beat the mix hides), from Spotify's icon, and
  the offer goes away;
- the next track keeps them coming;
- pausing Spotify stops them.
A second run stands in for "Don't Allow" (prompt-denies): the row then
offers Settings.

    python3 browser/tests/spotify_notes.py build/Lima.app
"""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from lima_fixture import Lima, run_script

SETUP = """
const done = arguments[arguments.length - 1];
Services.prefs.setStringPref("lima.personality", "full");
// Spotify's player shows with the Sound shortcut in the bar.
Services.prefs.setStringPref("lima.sidebar.shortcuts", JSON.stringify({ order: ["notes", "downloads", "history", "more", "spotify"], hidden: [] }));
done(true);
"""

# Waits for the bar to show Spotify playing.
WAIT_SPOTIFY = """
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaPower } = ChromeUtils.importESModule("resource://lima/LimaPower.sys.mjs");
  // On battery, saving energy (the default setting), whatever this Mac is
  // plugged into: the notes keep going.
  await LimaPower.refresh(window, { force: true });
  LimaPower.apply({ onBattery: true, lowPower: false, saving: true });
  const started = Date.now();
  const music = document.getElementById("lima-music");
  while (Date.now() - started < 15000) {
    const button = music.querySelector(".lima-music-sources")?.firstElementChild;
    if (!music.hidden && button?.dataset.player === "Spotify" && button.hasAttribute("data-playing")) {
      return done({ after: Date.now() - started, power: LimaPower.state() });
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const button = music.querySelector(".lima-music-sources")?.firstElementChild;
  done({ error: "Spotify never showed as playing", hidden: music.hidden, player: button?.dataset.player ?? null, playing: button?.hasAttribute("data-playing") });
})();
"""

# Watches `ms`: every note, where it left from (the Spotify icon?), its kind
# and song time; the offer row; what the notes follow.
WATCH = """
const [ms, done] = arguments;
(async () => {
  const music = document.getElementById("lima-music");
  const notes = [];
  const started = Date.now();
  const observer = new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (!node.classList?.contains("lima-music-note")) continue;
      const button = music.querySelector(".lima-music-sources")?.firstElementChild;
      const icon = button?.getBoundingClientRect();
      const layer = node.parentNode.getBoundingClientRect();
      const x = layer.left + parseFloat(node.style.left), y = layer.top + parseFloat(node.style.top);
      notes.push({ t: Date.now() - started, kind: node.dataset.kind, at: node.dataset.at ? Number(node.dataset.at) : null,
        player: button?.dataset.player ?? null,
        fromIcon: !!icon && x >= icon.left - 1 && x <= icon.right + 1 && y >= icon.top - 1 && y <= icon.bottom + 1 });
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  let offerSeen = null;
  while (Date.now() - started < ms) {
    const offer = music.querySelector(".lima-music-offer");
    if (offer && !offer.hidden && offer.checkVisibility()) offerSeen = { kind: offer.dataset.kind, text: offer.textContent };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  observer.disconnect();
  const offer = music.querySelector(".lima-music-offer");
  done({ notes, following: music.dataset.following ?? null, part: music.dataset.part ?? null, offerSeen,
    offerNow: offer && !offer.hidden && !offer.limaLeaving ? { kind: offer.dataset.kind, text: offer.textContent } : null,
    listen: Services.prefs.getStringPref("lima.music.listen", "ask") });
})().catch(error => done({ error: String(error) }));
"""

# Clicks the offer row's button, as you would.
CLICK_OFFER = """
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 100; i++) {
    const button = document.querySelector("#lima-music .lima-music-offer .lima-music-offer-act");
    if (button && !button.hidden && button.checkVisibility()) {
      const label = button.textContent;
      button.click();
      return done({ clicked: label });
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  done({ error: "no offer button" });
})();
"""

WAIT_OFFER = """
const [kind, done] = arguments;
(async () => {
  for (let i = 0; i < 100; i++) {
    const offer = document.querySelector("#lima-music .lima-music-offer");
    if (offer && !offer.hidden && offer.dataset.kind === kind) return done({ kind, text: offer.textContent });
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const offer = document.querySelector("#lima-music .lima-music-offer");
  done({ error: `the row never said ${kind}`, kind: offer?.dataset.kind ?? null, hidden: offer?.hidden ?? null });
})();
"""


# The Mac's outputs, and switching the default one (as AirPods connecting does).
OUTPUTS = """
const done = arguments[arguments.length - 1];
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
LimaBridge.request("audio.outputs").then(done, error => done({ error: String(error) }));
"""
SET_OUTPUT = """
const [id, done] = arguments;
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
LimaBridge.request("audio.setOutput", { id }).then(() => done(true), error => done({ error: String(error) }));
"""


def spotify(command):
    result = subprocess.run(["osascript", "-e", f'tell application "Spotify" to {command}'], capture_output=True, text=True, timeout=10)
    return result.stdout.strip()


def tempo_grid_offsets(notes, interval_ms):
    """How far (ms) each tempo note's song time is from the grid."""
    offsets = []
    for note in notes:
        if note["kind"] != "tempo" or note["at"] is None:
            continue
        into = (note["at"] * 1000) % interval_ms
        offsets.append(min(into, interval_ms - into))
    return offsets


def launch(folder, access):
    lima = Lima(APP, Path(folder))
    lima.environment["LIMA_AUDIO_ACCESS"] = access
    lima.start()
    lima.run(SETUP)
    return lima


def restart_playback():
    # Spotify posts its state when it changes; the runtime learns it from that.
    spotify("pause")
    time.sleep(0.8)
    spotify("play")


def main():
    if subprocess.run(["pgrep", "-x", "Spotify"], capture_output=True).returncode != 0:
        print("Skipped: open the Spotify app (with something in its queue) to run this check.")
        sys.exit(0)
    was = spotify("player state as text")
    problems = []
    try:
        with tempfile.TemporaryDirectory(prefix="lima-spotify-notes-", dir="/tmp") as folder:
            lima = launch(folder, "prompt-allows")
            try:
                restart_playback()
                shown = run_script(lima.send, "chrome", WAIT_SPOTIFY)
                print("shown:", json.dumps(shown))
                if "error" in shown:
                    raise RuntimeError(shown)
                tempo = run_script(lima.send, "chrome", WATCH, [10000])
                notes = tempo["notes"]
                summary = {key: tempo[key] for key in ("following", "offerSeen", "listen")}
                summary.update(count=len(notes), kinds=sorted({n["kind"] for n in notes}), first=notes[0]["t"] if notes else None,
                               fromIcon=sum(n["fromIcon"] for n in notes), spotify=sum(n["player"] == "Spotify" for n in notes))
                print("before listening:", json.dumps(summary))
                if len(notes) < 8:
                    problems.append(f"Ten seconds of Spotify should send notes about once a beat: {summary}")
                if summary["spotify"] != len(notes) or summary["fromIcon"] != len(notes):
                    problems.append(f"Every note should leave Spotify's own icon: {summary}")
                if tempo["following"] != "tempo" or summary["kinds"] != ["tempo"]:
                    problems.append(f"Before listening the notes follow the tempo: {summary}")
                offsets = tempo_grid_offsets(notes, 60000 / 96)
                if not offsets or max(offsets) > 120:
                    problems.append(f"Tempo notes should sit on the grid from the song's start (ms off): {offsets}")
                if (tempo["offerSeen"] or {}).get("kind") != "ask" or "Allow" not in (tempo["offerSeen"] or {}).get("text", ""):
                    problems.append(f"The player should offer to follow the beat, with Allow: {tempo['offerSeen']}")

                clicked = run_script(lima.send, "chrome", CLICK_OFFER)
                print("clicked:", json.dumps(clicked))
                if clicked.get("clicked") != "Allow":
                    problems.append(f"The offer's one button should be Allow: {clicked}")
                heard = run_script(lima.send, "chrome", WATCH, [10000])
                hnotes = heard["notes"]
                hsummary = {key: heard[key] for key in ("following", "part", "offerNow", "listen")}
                hsummary.update(count=len(hnotes), heard=sum(n["kind"] == "heard" for n in hnotes), fill=sum(n["kind"] == "fill" for n in hnotes),
                                fromIcon=sum(n["fromIcon"] for n in hnotes))
                print("after Allow:", json.dumps(hsummary))
                if heard["listen"] != "on":
                    problems.append(f"Allow should turn listening on: {hsummary}")
                if hsummary["heard"] < 3 or hsummary["heard"] + hsummary["fill"] < 10 or heard["following"] != "heard":
                    problems.append("Lima should hear Spotify itself and put the notes on its beats. If this terminal "
                                    f"can't record system audio (Privacy & Security), the tap hears silence: {hsummary}")
                if heard["offerNow"]:
                    problems.append(f"The offer should go once Lima hears the music: {hsummary}")
                if hsummary["fromIcon"] != len(hnotes):
                    problems.append(f"Heard notes should leave Spotify's icon too: {hsummary}")

                spotify("next track")
                switched = run_script(lima.send, "chrome", WATCH, [8000])
                late = [n for n in switched["notes"] if n["t"] > 3000]
                print("next track:", json.dumps({"count": len(switched["notes"]), "late": len(late),
                      "heard": sum(n["kind"] in ("heard", "fill") for n in late), "following": switched["following"]}))
                if len(late) < 4:
                    problems.append(f"A new track should keep the notes coming: {len(late)} after 3 s")

                # Another output (as AirPods connecting): the tap follows the
                # sound there. Uses a second output when the Mac has one (a
                # virtual one keeps the room quiet), and always switches back.
                outputs = run_script(lima.send, "chrome", OUTPUTS)
                current = next((o for o in outputs if o.get("isDefault")), None) if isinstance(outputs, list) else None
                other = next((o for o in outputs if not o.get("isDefault") and o.get("transport") == "virtual"), None) \
                    if isinstance(outputs, list) else None
                if current and other:
                    try:
                        run_script(lima.send, "chrome", SET_OUTPUT, [other["id"]])
                        moved = run_script(lima.send, "chrome", WATCH, [6000])
                    finally:
                        run_script(lima.send, "chrome", SET_OUTPUT, [current["id"]])
                    late = [n for n in moved["notes"] if n["t"] > 2500 and n["kind"] in ("heard", "fill")]
                    print("other output:", json.dumps({"to": other["transport"], "count": len(moved["notes"]), "heardLate": len(late),
                          "following": moved["following"]}))
                    if len(late) < 3:
                        problems.append(f"After the output changed, the notes should still follow the beat heard: {len(late)}")
                    log = (lima.root / "browser.log").read_text(errors="replace")
                    if "music notes listen on the current output again" not in log:
                        problems.append("The tap should open again on the new output (no line in the relay's log)")
                else:
                    print("other output: skipped (no second, virtual output on this Mac)")

                spotify("pause")
                time.sleep(1.5)
                paused = run_script(lima.send, "chrome", WATCH, [3000])
                print("paused:", len(paused["notes"]))
                if paused["notes"]:
                    problems.append(f"Paused, no notes: {len(paused['notes'])}")
            finally:
                lima.shut_down()

        # "Don't Allow": the row says where to allow Lima instead.
        with tempfile.TemporaryDirectory(prefix="lima-spotify-notes-", dir="/tmp") as folder:
            lima = launch(folder, "prompt-denies")
            try:
                restart_playback()
                shown = run_script(lima.send, "chrome", WAIT_SPOTIFY)
                if "error" in shown:
                    raise RuntimeError(shown)
                clicked = run_script(lima.send, "chrome", CLICK_OFFER)
                denied = run_script(lima.send, "chrome", WAIT_OFFER, ["settings"])
                print("denied:", json.dumps(denied))
                if "error" in denied or "Settings" not in denied.get("text", ""):
                    problems.append(f"Refused, the row should offer Settings: {denied}")
                still = run_script(lima.send, "chrome", WATCH, [4000])
                kinds = sorted({n["kind"] for n in still["notes"]})
                if len(still["notes"]) < 3 or kinds != ["tempo"]:
                    problems.append(f"Refused, the notes keep following the tempo (and Lima doesn't listen): {len(still['notes'])} {kinds}")
            finally:
                lima.shut_down()
    finally:
        spotify("play" if was == "playing" else "pause")
    if problems:
        print("\n".join(problems))
        sys.exit(1)
    print("Spotify's icon let out notes on the tempo at once, the player offered to listen, Allow put them on the beats "
          "heard (through a new track), pause stopped them, and Don't Allow offered Settings.")


if __name__ == "__main__":
    APP = Path(sys.argv[1])
    main()
