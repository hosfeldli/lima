#!/usr/bin/env python3
"""The hardware checks a Mac can run on its own, with a window server.

Runs on the self-hosted Mac runner (.github/workflows/hardware.yml), against a
signed Lima in a disposable profile, with a real (not headless) window:

  ax          The sidebar's accessibility tree, as VoiceOver reads it: every
              tab row has a name, one is selected, and the rows and roles
              match browser/tests/hardware/golden/sidebar-ax.json.
  voiceover   VoiceOver itself steps through the sidebar and speaks each tab's
              title (needs "Allow VoiceOver to be controlled with AppleScript").
  menus       The tab menu, drawn natively by macOS, screenshotted in light
              and dark and compared with golden/menu-tab-<theme>.png.
  focus       With TextEdit in front for a minute while Lima finishes a
              download, shows a toast and opens Today in the background,
              Lima never comes to the front.
  shortcut    ⌘Space from Finder brings Lima forward with Search open (the
              runner has Spotlight moved off ⌘Space).
  perf        perf_budgets.py on this Mac.

  python3 browser/tests/hardware_auto.py <Lima.app> [--out auto.json] [--only ax,menus] [--update]

Needs: Accessibility and Screen Recording for the process running it, and
`swiftc` (Xcode Command Line Tools). Camera, microphone and Touch ID prompts
can't be answered by software (macOS ignores synthetic clicks on them), so
those stay in hardware_session.py for a person. Exits 1 if any check fails.
"""
import argparse
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import plistlib
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
GOLDEN = HERE / "hardware" / "golden"
sys.path.insert(0, str(ROOT / "browser" / "scripts"))
sys.path.insert(0, str(HERE / "visual"))
from source_smoke import marionette, run_script  # noqa: E402

CHECKS = ["ax", "voiceover", "menus", "focus", "shortcut", "perf"]
TITLES = ["Lima hardware row one", "Lima hardware row two", "Lima hardware row three", "Lima hardware download"]


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/file"):
            body = b"x" * 200_000
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Disposition", 'attachment; filename="lima-hardware.bin"')
        else:
            index = int(self.path.strip("/") or 0) % len(TITLES)
            body = f"<!doctype html><title>{TITLES[index]}</title><p>{TITLES[index]}</p>".encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def ax_tool(build: Path) -> Path:
    """Compiles lima-ax once per run."""
    tool = build / "lima-ax"
    subprocess.run(["swiftc", "-O", "-o", str(tool), str(HERE / "hardware" / "lima-ax.swift")], check=True)
    if subprocess.run([str(tool), "trust"], capture_output=True).returncode != 0:
        raise SystemExit("This process doesn't have Accessibility. Grant it to the runner (docs/architecture/hardware-runner.md).")
    return tool


class Windowed:
    """Signed Lima with a real window, a disposable profile and Marionette."""
    def __init__(self, app: Path, root: Path):
        self.app, self.root = app, root
        self.profile = root / "profile"
        self.profile.mkdir()
        key = root / "key"
        key.write_bytes(os.urandom(32))
        key.chmod(0o600)
        self.environment = dict(os.environ, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS="1", LIMA_DATA_DIR=str(root / "runtime"), LIMA_KEY_FILE=str(key))
        self.environment.pop("MOZ_HEADLESS", None)

    def start(self):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        (self.profile / "user.js").write_text("\n".join([f'user_pref("marionette.port", {port});', 'user_pref("lima.onboarding.done", true);',
                                                         'user_pref("lima.welcome.finished", true);',
                                                         f'user_pref("browser.download.dir", "{self.root / "downloads"}");',
                                                         'user_pref("browser.download.folderList", 2);']) + "\n")
        self.log = (self.root / "browser.log").open("ab")
        self.process = subprocess.Popen([self.app / "Contents/MacOS/lima", "-profile", self.profile, "-no-remote", "--marionette"],
                                        env=self.environment, stdout=self.log, stderr=self.log)
        for _ in range(160):
            try:
                self.connection = socket.create_connection(("127.0.0.1", port), timeout=1)
                break
            except OSError:
                time.sleep(.25)
        else:
            raise RuntimeError("Marionette did not start")
        self.connection.settimeout(150)
        self.send = marionette(self.connection)
        self.send("WebDriver:NewSession", {"capabilities": {"alwaysMatch": {}}})
        self.send("WebDriver:SetTimeouts", {"script": 120000})

    def chrome(self, body: str):
        return run_script(self.send, "chrome", "const done = arguments[arguments.length - 1]; (async () => {" + body + "})()"
                          ".then(value => done(value ?? null), error => done({ error: String(error) }));", [])

    def stop(self):
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=30)
            except subprocess.TimeoutExpired:
                self.process.kill()


def compare_png(actual: Path, golden: Path, update: bool) -> dict:
    if update or not golden.exists():
        golden.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(actual, golden)
        return {"result": "saved", "golden": str(golden.relative_to(ROOT))}
    import visual  # noqa: E402  (browser/tests/visual/visual.py)
    share = visual.compare(actual, golden, ROOT / "build" / "hardware-diff" / golden.name)
    return {"result": "pass" if share <= visual.TOLERANCE else "fail", "changed": round(share, 4)}


def osascript(script: str) -> str:
    done = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=30)
    if done.returncode:
        raise RuntimeError(done.stderr.strip())
    return done.stdout.strip()


def check_ax(tool, pid, update):
    tree = json.loads(subprocess.run([str(tool), "tree", str(pid)], capture_output=True, text=True, check=True).stdout)
    rows = tree["tabRows"]
    problems = []
    if len(rows) < len(TITLES) - 1:
        problems.append(f"only {len(rows)} tab rows in the tree")
    unnamed = [index for index, row in enumerate(rows) if not row["name"].strip()]
    if unnamed:
        problems.append(f"tab rows without a name: {unnamed}")
    if sum(1 for row in rows if row.get("selected")) != 1:
        problems.append("not exactly one selected tab row")
    summary = {"tabRows": [{"name": row["name"], "roleDescription": row.get("roleDescription")} for row in rows if row["name"] in TITLES]}
    golden = GOLDEN / "sidebar-ax.json"
    if update or not golden.exists():
        golden.parent.mkdir(parents=True, exist_ok=True)
        golden.write_text(json.dumps(summary, indent=2) + "\n")
    elif json.loads(golden.read_text()) != summary:
        problems.append(f"the sidebar reads differently from {golden.name}: {summary}")
    return {"result": "fail" if problems else "pass", "rows": len(rows), "problems": problems}


def check_voiceover(lima, pid):
    """VoiceOver from the selected tab, one row at a time."""
    try:
        osascript('tell application "VoiceOver" to get bounds of vo cursor')
    except RuntimeError:
        subprocess.run(["open", "/System/Library/CoreServices/VoiceOver.app"])
        time.sleep(4)
    try:
        osascript(f'tell application "System Events" to set frontmost of (first process whose unix id is {pid}) to true')
        lima.chrome("gBrowser.selectedTab = gBrowser.visibleTabs.find(tab => tab.label === %s); gBrowser.selectedTab.focus(); return true;" % json.dumps(TITLES[0]))
        spoken = []
        for _ in range(len(TITLES)):
            spoken.append(osascript('tell application "VoiceOver" to return content of vo cursor'))
            osascript('tell application "VoiceOver" to tell vo cursor to move down')
            time.sleep(.4)
    except RuntimeError as error:
        return {"result": "skipped", "why": f"VoiceOver can't be scripted here ({error}); see hardware-runner.md"}
    finally:
        subprocess.run(["osascript", "-e", 'tell application "VoiceOver" to quit'], capture_output=True)
    heard = [title for title in TITLES[:3] if any(title in text for text in spoken)]
    return {"result": "pass" if len(heard) >= 2 else "fail", "spoken": spoken}


def check_menus(tool, pid, build, update):
    results = {}
    before = osascript('tell application "System Events" to tell appearance preferences to get dark mode')
    try:
        for theme in ("light", "dark"):
            shot = build / f"menu-tab-{theme}.png"
            subprocess.run([str(tool), "menu", str(pid), str(shot), "--row", "0", f"--{theme}"], check=True, capture_output=True, text=True)
            results[theme] = compare_png(shot, GOLDEN / f"menu-tab-{theme}.png", update)
    finally:
        osascript(f'tell application "System Events" to tell appearance preferences to set dark mode to {before}')
    failed = [theme for theme, result in results.items() if result["result"] == "fail"]
    return {"result": "fail" if failed else "pass", **results}


def check_focus(tool, lima, bundle_id, base):
    subprocess.run(["open", "-a", "TextEdit", "--new", "--fresh"], check=True)
    time.sleep(2)
    watcher = subprocess.Popen([str(tool), "frontmost", "60", bundle_id], stdout=subprocess.PIPE, text=True)
    time.sleep(1)
    # What could pull Lima forward: a finished download, a toast, Today
    # opening, a new tab from elsewhere.
    lima.chrome("""
      const win = Services.wm.getMostRecentWindow("navigator:browser");
      const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
      const download = await Downloads.createDownload({ source: %s, target: PathUtils.join(PathUtils.tempDir, "lima-hardware.bin") });
      (await Downloads.getList(Downloads.ALL)).add(download); download.start();
      const { showToast } = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
      showToast(win, { title: "Hardware check", detail: "toast while away" });
      const { LimaTabs } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
      LimaTabs.openOrFocus(win, "about:lima?view=today");
      win.gBrowser.addTrustedTab(%s, { inBackground: true });
      return true;""" % (json.dumps(base + "file"), json.dumps(base + "2")))
    out, _ = watcher.communicate(timeout=90)
    subprocess.run(["osascript", "-e", 'tell application "TextEdit" to quit saving no'], capture_output=True)
    detail = json.loads(out or "{}")
    return {"result": "pass" if watcher.returncode == 0 else "fail", **detail}


def check_shortcut(tool, lima, bundle_id):
    subprocess.run(["open", "-a", "Finder"], check=True)
    time.sleep(1.5)
    subprocess.run([str(tool), "key", "49", "cmd"], check=True)  # ⌘Space
    time.sleep(1.5)
    front = osascript("tell application \"System Events\" to get bundle identifier of first process whose frontmost is true")
    open_ = lima.chrome("""const input = Services.wm.getMostRecentWindow("navigator:browser").document.getElementById("lima-search-input");
      return !!input && input.checkVisibility?.() !== false;""")
    ok = front == bundle_id and open_ is True
    return {"result": "pass" if ok else "fail", "front": front, "searchOpen": open_}


def check_perf(app, build):
    out = build / "perf.json"
    done = subprocess.run([sys.executable, str(HERE / "perf_budgets.py"), str(app), "--json", str(out)], capture_output=True, text=True, timeout=1800)
    return {"result": "pass" if done.returncode == 0 else "fail", "file": str(out), "tail": done.stdout[-600:]}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("app", type=Path)
    parser.add_argument("--out", type=Path, default=Path(f"hardware-auto-{datetime.now():%Y-%m-%d}.json"))
    parser.add_argument("--only", default=",".join(CHECKS))
    parser.add_argument("--update", action="store_true", help="save new golden files after a deliberate change")
    options = parser.parse_args()
    app = options.app.resolve()
    wanted = [name for name in options.only.split(",") if name]
    unknown = set(wanted) - set(CHECKS)
    if unknown:
        parser.error(f"unknown checks: {sorted(unknown)}")
    bundle_id = plistlib.loads((app / "Contents/Info.plist").read_bytes())["CFBundleIdentifier"]
    build = ROOT / "build" / "hardware"
    build.mkdir(parents=True, exist_ok=True)
    tool = ax_tool(build)
    record = {"started": datetime.now(timezone.utc).isoformat(timespec="seconds"), "app": str(app), "bundleID": bundle_id, "results": {}}
    server = ThreadingHTTPServer(("127.0.0.1", 0), Page)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}/"
    with tempfile.TemporaryDirectory(prefix="lima-hardware-auto-") as folder:
        lima = Windowed(app, Path(folder))
        try:
            lima.start()
            lima.chrome("""for (let i = 0; i < 120 && !window.limaAttached; i++) await new Promise(r => setTimeout(r, 250));
              const win = Services.wm.getMostRecentWindow("navigator:browser");
              for (const index of [0, 1, 2]) win.gBrowser.addTrustedTab(%s + index);
              win.gBrowser.selectedTab = win.gBrowser.visibleTabs.at(-3);
              await new Promise(r => setTimeout(r, 2500));
              return true;""" % json.dumps(base))
            pid = lima.process.pid
            steps = {
                "ax": lambda: check_ax(tool, pid, options.update),
                "voiceover": lambda: check_voiceover(lima, pid),
                "menus": lambda: check_menus(tool, pid, build, options.update),
                "focus": lambda: check_focus(tool, lima, bundle_id, base),
                "shortcut": lambda: check_shortcut(tool, lima, bundle_id),
            }
            for name in wanted:
                if name in steps:
                    try:
                        record["results"][name] = steps[name]()
                    except Exception as error:  # one broken check mustn't hide the others
                        record["results"][name] = {"result": "fail", "error": str(error)}
                    print(f"{name:10} {record['results'][name]['result']}", flush=True)
        finally:
            lima.stop()
            server.shutdown()
    if "perf" in wanted:
        record["results"]["perf"] = check_perf(app, build)
        print(f"{'perf':10} {record['results']['perf']['result']}")
    record["finished"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    options.out.write_text(json.dumps(record, indent=2))
    failed = [name for name, result in record["results"].items() if result["result"] == "fail"]
    print(f"Saved {options.out}. {len(record['results'])} checks, {len(failed)} failed{': ' + ', '.join(failed) if failed else ''}.")
    raise SystemExit(1 if failed else 0)


if __name__ == "__main__":
    main()
