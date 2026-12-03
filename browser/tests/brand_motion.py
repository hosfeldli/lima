#!/usr/bin/env python3
"""Lima's animated mark: the Dock flourish and the pages that show the mark.

The Dock's lime spins once and leaves the tile as it was (no badge left
behind, any badge text restored), and does nothing under Reduce Motion.
Welcome, What's New and Settings → About show the animated mark.
"""
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima, run_script

DOCK = """
const [reduce, done] = arguments;
(async () => {
  // Set both ways, so the Mac's own Reduce Motion setting doesn't decide.
  Services.prefs.setIntPref("ui.prefersReducedMotion", reduce ? 1 : 0);
  await new Promise(resolve => setTimeout(resolve, 300));
  const dock = Cc["@mozilla.org/widget/macdocksupport;1"].getService(Ci.nsIMacDockSupport);
  const { LimaDockMotion, dockFrame } = ChromeUtils.importESModule("resource://lima/LimaDockMotion.sys.mjs");
  // A fresh profile is a first launch, which plays the flourish by itself.
  for (let attempt = 0; LimaDockMotion.playing && attempt < 100; attempt++) await new Promise(resolve => setTimeout(resolve, 100));
  dock.badgeText = "3";
  const started = Date.now();
  const played = await LimaDockMotion.play(window);
  const result = { played, ms: Date.now() - started, badgeText: dock.badgeText,
                   reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
                   first: dockFrame(0), middle: dockFrame(11), last: dockFrame(21) };
  dock.badgeText = "";
  Services.prefs.clearUserPref("ui.prefersReducedMotion");
  return result;
})().then(done, error => done({ error: String(error) }));
"""

MARK = """
const done = arguments[arguments.length - 1];
(async () => {
  for (let attempt = 0; attempt < 100; attempt++) {
    const mark = document.querySelector("img.lima-mark");
    if (mark?.complete && mark.naturalWidth > 0) return { src: mark.getAttribute("src").split("?")[0], width: mark.width };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return { error: "no animated mark", html: document.body.innerHTML.slice(0, 400) };
})().then(done);
"""


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-brand-motion-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            results = {"dock": run_script(lima.send, "chrome", DOCK, [False]),
                       "dockReduced": run_script(lima.send, "chrome", DOCK, [True])}
            dock, reduced = results["dock"], results["dockReduced"]
            if dock.get("played") is not True or dock.get("badgeText") != "3" or not 600 < dock["ms"] < 4000:
                raise RuntimeError(f"Dock flourish: {dock}")
            if dock["first"] != {"rotation": 0, "scale": 1} or dock["last"]["rotation"] != 135 or dock["middle"]["scale"] <= 1:
                raise RuntimeError(f"Dock frames: {dock}")
            if reduced.get("played") is not False or reduced.get("badgeText") != "3":
                raise RuntimeError(f"Dock flourish under Reduce Motion: {reduced}")
            for name, url in (("welcome", "about:lima?view=welcome"), ("about", "about:lima?view=integrations&section=about"),
                              ("whatsNew", "about:lima?view=whats-new")):
                lima.send("Marionette:SetContext", {"value": "content"})
                lima.send("WebDriver:Navigate", {"url": url})
                mark = run_script(lima.send, "content", MARK)
                if mark.get("src") != "resource://lima-ui/marks/lima-mark-animated.svg":
                    raise RuntimeError(f"{name}: {mark}")
                results[name] = mark
            print(json.dumps(results, indent=2))
        except Exception:
            if (Path(folder) / "browser.log").exists():
                print((Path(folder) / "browser.log").read_text(errors="replace")[-6000:], file=sys.stderr)
            raise
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
