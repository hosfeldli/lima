#!/usr/bin/env python3
"""Mini Lima appears over an app in full screen, on that app's Space.

Needs a Mac with a window server (not headless) and `swiftc`; no
Accessibility or Screen Recording. Compiles browser/tests/hardware/
mini-fullscreen.swift, which opens a window and puts it in full screen (its
own Space), then starts Lima with a real window and sends it a link the way
a click in another app does (OPEN_EXTERNAL). Checks, from the window list
macOS reports for the Space you're looking at:

  - the full-screen app is still on screen (Lima didn't switch Spaces away);
  - Mini Lima is on screen there too, at the floating level, in front;
  - Lima is the active app with Mini Lima as its key window;
  - a second link joins it as a card on top, still on that Space.

Then the helper leaves full screen and quits.

    python3 browser/tests/mini_fullscreen.py build/Lima.app [--manual]

--manual prints the steps for a person to check the same thing with real
apps (Safari or TextEdit in full screen, a link clicked in Notes or Mail).
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from lima_fixture import Lima

HERE = Path(__file__).resolve().parent

MANUAL = """With Lima as your default browser and Settings → Browsing → "Open links from other apps in Mini Lima" on:
1. Put Safari (or TextEdit) in full screen (⌃⌘F).
2. Swipe to another full-screen app or desktop, then back.
3. From an app on that Space (Notes, Mail, Messages, Slack), click a web link.
Expected: Mini Lima appears over the full-screen app on the same Space, with the keyboard,
beside or over its right-hand side. The screen never slides to Lima's desktop. If macOS
ever keeps it away, the Dock icon bounces once and a notification "Opened in Mini Lima"
appears; clicking it brings Mini Lima forward.
4. Press Esc: the page goes away and waits in Browsing Rewind → From other apps."""


class WindowedLima(Lima):
    """Lima with a real window (the fixture's Lima is headless)."""

    def __init__(self, app, root):
        super().__init__(app, root)
        self.environment.pop("MOZ_HEADLESS", None)

    def start(self):
        original = subprocess.Popen

        def windowed(args, **kwargs):
            return original([arg for arg in args if arg != "-headless"], **kwargs)
        subprocess.Popen = windowed
        try:
            super().start()
        finally:
            subprocess.Popen = original


READY = r"""
const done = arguments[arguments.length - 1];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  await new Promise(resolve => setTimeout(resolve, 1500));
  Services.prefs.setBoolPref("lima.mini.externalLinks", true);
  Services.prefs.setBoolPref("lima.mini.hints", false);
  return true;
})().then(done, error => done({ error: String(error) }));
"""

LINK = r"""
const [url, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const windows = () => [...Services.wm.getEnumerator("navigator:browser")].filter(win => !win.closed);
  const main = windows().find(win => !win.limaMini);
  const before = windows().find(win => win.limaMini);
  // A link clicked in another app arrives as OPEN_EXTERNAL.
  main.browserDOMWindow.openURI(Services.io.newURI(url), null, Ci.nsIBrowserDOMWindow.OPEN_NEWTAB,
    Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL, Services.scriptSecurityManager.getSystemPrincipal());
  let mini;
  for (let i = 0; i < 80 && !(mini = windows().find(win => win.limaMini && win.limaMiniState && win.gBrowserInit?.delayedStartupFinished)); i++) await wait(100);
  if (!mini) return { opened: false };
  for (let i = 0; i < 60 && !mini.gBrowser.tabs.some(tab => tab.linkedBrowser?.currentURI?.spec === url); i++) await wait(100);
  await wait(2200);
  const { LimaMiniPanel } = ChromeUtils.importESModule("resource://lima/LimaMiniPanel.sys.mjs");
  return { opened: true, reused: !!before && before === mini, panel: mini.limaMiniPanel, state: LimaMiniPanel.state(mini), cue: mini.limaMiniState.lastCue,
    cards: mini.gBrowser.tabs.length, pid: Services.appinfo.processID, active: Services.focus.activeWindow === mini };
})().then(done, error => done({ error: String(error) }));
"""


def windows(tool, pid):
    return json.loads(subprocess.run([str(tool), "windows", str(pid)], capture_output=True, text=True, check=True).stdout)


def main(app, manual=False):
    if manual:
        print(MANUAL)
        return
    with tempfile.TemporaryDirectory(prefix="lima-mini-fs-", dir="/tmp") as folder:
        folder = Path(folder)
        tool = folder / "mini-fullscreen"
        subprocess.run(["swiftc", "-O", "-o", str(tool), str(HERE / "hardware" / "mini-fullscreen.swift")], check=True)
        lima = WindowedLima(app, folder)
        helper = None
        try:
            lima.start()
            ready = lima.run(READY)
            if ready is not True:
                raise RuntimeError(f"Lima didn't start: {ready}")
            helper = subprocess.Popen([str(tool), "app"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
            line = helper.stdout.readline().strip()
            if not line.startswith("ready"):
                raise RuntimeError(f"the full-screen app didn't start: {line!r}")
            time.sleep(1.5)
            before = windows(tool, lima.process.pid)
            first = lima.run_args(LINK, "https://example.com/from-a-full-screen-app")
            seen_first = windows(tool, first.get("pid", lima.process.pid))
            second = lima.run_args(LINK, "https://example.org/second")
            seen_second = windows(tool, second.get("pid", lima.process.pid))
            result = {"before": before, "first": first, "seenFirst": seen_first, "second": second, "seenSecond": seen_second}
            print(json.dumps(result, indent=1))
            problems = []
            if not before["helper"] or before["lima"]:
                problems.append(f"the full-screen app should be the only thing on its Space to start with: {before}")
            for name, link, seen in (("first", first, seen_first), ("second", second, seen_second)):
                if not link.get("opened"):
                    problems.append(f"the {name} link didn't open Mini Lima: {link}")
                    continue
                if not seen["helper"]:
                    problems.append(f"{name}: Lima switched Spaces away from the full-screen app: {seen}")
                floating = [w for w in seen["lima"] if w["layer"] == 3]
                if not floating:
                    problems.append(f"{name}: Mini Lima isn't on screen over the full-screen app: {seen}")
                # In front of the app's own full-screen window (not its invisible title strip).
                app_window = [w for w in seen["helper"] if w["layer"] == 0 and w["height"] > 400]
                if floating and app_window and floating[0]["index"] > app_window[0]["index"]:
                    problems.append(f"{name}: Mini Lima should be in front of the full-screen app: {seen}")
                state = link.get("state") or {}
                if not (state.get("visible") and state.get("onActiveSpace") and state.get("level") == 3):
                    problems.append(f"{name}: AppKit should report Mini Lima visible on this Space at the floating level: {state}")
                if link.get("cue") not in ("front", "shown"):
                    problems.append(f"{name}: Mini Lima should need no fallback cue here: {link.get('cue')}")
            if second.get("opened") and not (second.get("reused") and second.get("cards", 0) >= 2):
                problems.append(f"the second link should join the open Mini Lima as a card: {second}")
            if not (first.get("panel") or {}).get("panel"):
                problems.append(f"Mini Lima's window should have been made a panel before it was shown: {first.get('panel')}")
            if problems:
                raise RuntimeError("\n".join(problems))
            print("Mini Lima opened over the full-screen app on its Space, in front, with the keyboard, and a second link joined it there.")
        finally:
            if helper is not None:
                try:
                    helper.stdin.close()
                    helper.wait(timeout=15)
                except Exception:
                    helper.kill()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), "--manual" in sys.argv[2:])
