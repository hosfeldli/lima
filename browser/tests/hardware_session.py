#!/usr/bin/env python3
"""A guided hardware session for the checks only a person on a real Mac can do.

Opens the given (signed) Lima with a disposable profile on the loopback media
test page, then walks through the hardware acceptance checklist in
docs/architecture/lima-6-validation.md one item at a time. Each answer
(pass, fail or skip, with a note) goes into a JSON record with the macOS
version, the app's version and signer. Nothing is uploaded, and no
recording, credential or Console log is kept.

  python3 browser/tests/hardware_session.py /Applications/Lima.app [--out hardware-2026-12-03.json]
  python3 browser/tests/hardware_session.py build/Lima.app --only calls
  python3 browser/tests/hardware_session.py /Applications/Lima.app --unattended   # on the Mac runner

--unattended answers what a Mac can check on its own (hardware_auto.py: the
accessibility tree, VoiceOver, native menus in dark mode, focus, ⌘Space,
performance), records every other item as "needs a person" without asking,
and fails only if an automatic check fails.
"""
import argparse
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import platform
import plistlib
import subprocess
import tempfile
import sys
import threading

PAGE = Path(__file__).with_name("media_hardware.html").read_bytes()

CHECKS = {
    "calls": [
        "Camera and microphone: Test Camera and Microphone on the page. macOS asks once, naming Lima; the preview shows you and the level meter moves.",
        "Screen sharing: Share a window, then the entire screen. macOS asks for Screen Recording once, naming Lima; the preview shows what you shared.",
        "Real calls: join a Meet, Zoom web, Teams web, Discord and Slack huddle call. Camera, microphone and screen sharing work on the first try.",
        "Denied, then allowed: turn Lima off in System Settings → Privacy & Security → Camera, retry, follow Lima's Open System Settings bar, turn it back on and choose Try Again. The call resumes without reloading.",
        "Devices: unplug and replug a USB camera, and switch to and from AirPods during a call. The call keeps going.",
        "Sleep: keep a background call for 30 minutes including a sleep and wake. It reconnects and the tab is never unloaded.",
        "Protection: during a live call press Clear All, run Cleanup and unload tabs. The call's tab stays and shows a lock for a moment.",
    ],
    "location": [
        "Location: Test Location on the page. macOS asks once, naming Lima; after Allow the page shows your position's accuracy. The site panel lists Location.",
        "Denied, then allowed: turn Lima off in System Settings → Privacy & Security → Location Services, Test Location again and Allow. Lima's bar says macOS is blocking Lima's location; follow Open System Settings, turn Lima on, come back and choose Try Again. The position arrives.",
        "Today: Use My Location shows the weather for where you are; with Location Services off, Choose a City… keeps the weather working.",
    ],
    "upgrade": [
        "Upgrade from 5.0.24 and from the previous 6.x: camera and microphone keep working; the Dock icon is the new one.",
    ],
    "system": [
        "⌘Space from another app (after moving Spotlight off it) brings Lima forward with Search open.",
        "Lima never takes focus while you work in another app for 10 minutes with Today, reminders and downloads finishing.",
        "Scan Text on Screen (⇧⌘2) asks for Screen Recording once and reads the text.",
        "The optional PIN with Touch ID locks and unlocks Lima; MCP waits while locked.",
        "The Dock animation plays once after the update; Reduce Motion keeps it still.",
        "Music: Spotify and Apple Music show their tempo; the sidebar notes follow it.",
    ],
    "performance": [
        "On the reference M1 MacBook Air: python3 browser/tests/perf_budgets.py <app> --json m1-air.json passes. Attach the file.",
    ],
}


# Checklist items hardware_auto.py answers: (group, index) → its check.
AUTOMATIC = {("system", 0): "shortcut", ("system", 1): "focus", ("performance", 0): "perf"}


def unattended(app, out):
    """Runs hardware_auto.py and folds its results into the checklist."""
    auto_out = out.with_name(out.stem + "-auto.json")
    done = subprocess.run([sys.executable, str(Path(__file__).with_name("hardware_auto.py")), str(app), "--out", str(auto_out)])
    auto = json.loads(auto_out.read_text()) if auto_out.exists() else {"results": {}}
    results = [{"group": "automatic", "check": name, "result": result["result"], "note": json.dumps({k: v for k, v in result.items() if k != "result"})[:400]}
               for name, result in auto["results"].items()]
    for group, items in CHECKS.items():
        for index, item in enumerate(items):
            name = AUTOMATIC.get((group, index))
            answer = auto["results"].get(name, {}).get("result") if name else None
            results.append({"group": group, "check": item, "result": answer or "needs a person",
                            "note": f"answered by hardware_auto.py ({name})" if answer else ""})
    return results, done.returncode


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(PAGE)))
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *_):
        pass


def describe(app):
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    signature = subprocess.run(["codesign", "-dv", str(app)], capture_output=True, text=True).stderr
    authority = next((line.split("=", 1)[1] for line in signature.splitlines() if line.startswith("Authority=")), "ad-hoc or unsigned")
    return {"app": str(app), "version": info.get("CFBundleShortVersionString"), "build": info.get("CFBundleVersion"),
            "bundleID": info.get("CFBundleIdentifier"), "signer": authority, "macOS": platform.mac_ver()[0], "machine": platform.machine()}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("app", type=Path)
    parser.add_argument("--out", type=Path, default=Path(f"hardware-{datetime.now():%Y-%m-%d}.json"))
    parser.add_argument("--only", choices=sorted(CHECKS))
    parser.add_argument("--unattended", action="store_true", help="run the automatic checks; record the rest as needing a person")
    options = parser.parse_args()
    app = options.app.resolve()
    if options.unattended:
        record = {"started": datetime.now(timezone.utc).isoformat(timespec="seconds"), **describe(app), "unattended": True}
        record["results"], code = unattended(app, options.out)
        record["finished"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        options.out.write_text(json.dumps(record, indent=2))
        waiting = sum(1 for entry in record["results"] if entry["result"] == "needs a person")
        failed = [entry["check"] for entry in record["results"] if entry["result"] == "fail"]
        print(f"Saved {options.out}. {len(record['results'])} checks, {len(failed)} failed, {waiting} need a person.")
        raise SystemExit(1 if failed or code else 0)
    server = ThreadingHTTPServer(("127.0.0.1", 0), Page)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_address[1]}/"
    record = {"started": datetime.now(timezone.utc).isoformat(timespec="seconds"), **describe(app), "page": url, "results": []}
    print(json.dumps({key: record[key] for key in ("version", "signer", "macOS", "machine")}, indent=2))
    with tempfile.TemporaryDirectory(prefix="lima-hardware-") as profile:
        browser = subprocess.Popen([app / "Contents/MacOS/lima", "-profile", profile, "-no-remote"],
                                   env=dict(os.environ, LIMA_DEV_OPEN_URL=url), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        print(f"\nLima is opening {url} in a disposable profile. Answer p (pass), f (fail) or s (skip), then an optional note.\n")
        try:
            for group, items in CHECKS.items():
                if options.only and group != options.only:
                    continue
                print(f"— {group} —")
                for item in items:
                    print(f"\n{item}")
                    answer = ""
                    while answer not in ("p", "f", "s"):
                        answer = input("  p / f / s: ").strip().lower()[:1]
                    note = input("  note (optional): ").strip()
                    record["results"].append({"group": group, "check": item, "result": {"p": "pass", "f": "fail", "s": "skipped"}[answer], "note": note})
        finally:
            browser.terminate()
            server.shutdown()
    record["finished"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    options.out.write_text(json.dumps(record, indent=2))
    failed = [entry for entry in record["results"] if entry["result"] == "fail"]
    print(f"\nSaved {options.out}. {len(record['results'])} checks, {len(failed)} failed.")
    raise SystemExit(1 if failed else 0)


if __name__ == "__main__":
    main()
