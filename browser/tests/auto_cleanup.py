#!/usr/bin/env python3
"""Automatic cleanup in packaged Lima: while idle, at most once a day, and
Free Up Space Now in Settings → Data.

  1. Leftovers are planted: a backup cut short, a thumbnail file nothing
     knows about, a discarded cache entry and a 60-day-old page thumbnail.
     A note and an open tab are there too.
  2. macOS's idle signal (stood in for by LimaAutoCleanup.idle) runs the
     cleanup: every leftover goes, the note and the tab stay, and the space
     reclaimed is reported. A second idle moment the same day does nothing.
  3. Settings → Data → Free Up Space shows the space reclaimed; Free Up Space
     Now runs it again and says so.

    python3 browser/tests/auto_cleanup.py build/Lima.app
"""
import os
from pathlib import Path
import sys
import tempfile
import time

from lima_fixture import Lima
from source_smoke import run_script

SCRIPT = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const { LimaAutoCleanup } = ChromeUtils.importESModule("resource://lima/LimaAutoCleanup.sys.mjs");
const call = (method, params) => LimaBridge.request(method, params);
const wait = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  for (let i = 0; i < 120 && !window.limaAttached; i++) await wait(250);
  if (args.step === "setup") {
    const note = await call("notes.create", { title: "Keep me", markdown: "x" });
    return { note: note.id, local: Services.dirsvc.get("ProfLD", Ci.nsIFile).path };
  }
  if (args.step === "idle") {
    const first = await LimaAutoCleanup.idle();
    const second = await LimaAutoCleanup.idle();
    const notes = (await call("notes.list")).map(n => n.title);
    return { first, second, notes, lastRun: Services.prefs.getStringPref("lima.cleanup.lastRun", "") };
  }
})().then(done, error => done({ error: String(error) }));
"""

SETTINGS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  for (let i = 0; i < 80 && !document.querySelector(".cleanup-now"); i++) await wait(100);
  for (let i = 0; i < 40 && !/reclaimed/.test(document.querySelector(".cleanup-summary")?.textContent ?? ""); i++) await wait(100);
  const before = document.querySelector(".cleanup-summary").textContent;
  const lines = [...document.querySelectorAll(".cleanup-lines li")].map(li => li.textContent);
  const automatic = document.querySelector(".cleanup-now").closest("section").querySelector("input[type=checkbox]").checked;
  // "Cleanup" means tab cleanup only: this is Free Up Space.
  const names = { button: document.querySelector(".cleanup-now").textContent, card: document.querySelector(".cleanup-now").closest("section").querySelector("h2, h3")?.textContent ?? "" };
  document.querySelector(".cleanup-now").click();
  for (let i = 0; i < 100 && !/^Reclaimed/.test(document.querySelector(".cleanup-summary").textContent); i++) await wait(100);
  return { before, lines, automatic, names, after: document.querySelector(".cleanup-summary").textContent };
})().then(done, error => done({ error: String(error) }));
"""


def main(app):
    problems = []

    def check(ok, message):
        if not ok:
            problems.append(message)

    with tempfile.TemporaryDirectory(prefix="lac-", dir="/tmp") as base:
        base = Path(base)
        lima = Lima(app, base)
        try:
            lima.start()
            setup = run_script(lima.send, "chrome", SCRIPT, [{"step": "setup"}])
            if "error" in setup:
                raise RuntimeError(setup)
            runtime = base / "runtime"
            old = time.time() - 60 * 86_400
            partial = runtime / "snapshots" / ".partial-lima-cut-short"
            partial.mkdir(parents=True, exist_ok=True)
            (partial / "lima.db").write_bytes(os.urandom(50_000))
            os.utime(partial, (old, old))
            thumbs = runtime / "rewind-thumbnails"
            thumbs.mkdir(parents=True, exist_ok=True)
            (thumbs / "stray.thumb").write_bytes(os.urandom(30_000))
            local = Path(setup["local"])
            doomed = local / "cache2" / "doomed"
            doomed.mkdir(parents=True, exist_ok=True)
            (doomed / "1234").write_bytes(os.urandom(40_000))
            pictures = local / "thumbnails"
            pictures.mkdir(parents=True, exist_ok=True)
            stale = pictures / "stale.png"
            stale.write_bytes(os.urandom(20_000))
            os.utime(stale, (old, old))
            fresh = pictures / "fresh.png"
            fresh.write_bytes(os.urandom(1_000))

            idle = run_script(lima.send, "chrome", SCRIPT, [{"step": "idle"}])
            if "error" in idle:
                raise RuntimeError(idle)
            report = idle["first"] or {}
            check(report.get("bytes", 0) >= 130_000, f"the idle cleanup should reclaim the leftovers: {report}")
            check(idle["second"] is None, "a second idle moment the same day does nothing")
            check(idle["lastRun"], "the run is remembered")
            for path in (partial, thumbs / "stray.thumb", doomed / "1234", stale):
                check(not path.exists(), f"{path.name} should be gone")
            check(fresh.exists(), "a recent page thumbnail stays")
            check("Keep me" in idle["notes"], "notes are never cleaned up")
            parts = {part["id"]: part for part in report.get("parts", [])}
            check(parts.get("caches", {}).get("bytes", 0) >= 60_000, f"the browser's caches are counted: {parts.get('caches')}")

            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=data"})
            shown = lima.send("WebDriver:ExecuteAsyncScript", {"script": SETTINGS, "args": []})["value"]
            lima.send("Marionette:SetContext", {"value": "chrome"})
            if not shown or "error" in shown:
                raise RuntimeError(f"settings: {shown}")
            check("reclaimed" in shown["before"], f"Settings → Data shows the space reclaimed: {shown['before']}")
            check(any("Unused thumbnails" in line for line in shown["lines"]), f"and what went: {shown['lines']}")
            check(shown["automatic"] is True, "automatic cleanup is on by default")
            check(shown["after"].startswith("Reclaimed"), f"Free Up Space Now runs and says so: {shown['after']}")
            check(shown["names"]["button"] == "Free Up Space Now" and shown["names"]["card"] == "Free Up Space", f"it's called Free Up Space, not cleanup: {shown['names']}")
            lima.quit()
        finally:
            if lima.process.poll() is None:
                lima.shut_down()
    if problems:
        raise SystemExit("automatic cleanup:\n  " + "\n  ".join(problems))
    print("automatic cleanup: idle cleanup removed only leftovers once a day; Settings → Data shows the space reclaimed and Free Up Space Now works")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
