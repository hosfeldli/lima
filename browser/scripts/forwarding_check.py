#!/usr/bin/env python3
"""Check where addresses opened from outside Lima end up, in real windows.

Headless Firefox doesn't pass a second launch's addresses to the first, so
source_smoke.py can't cover this. Lima's windows appear briefly. The profile,
data and web server are all temporary. Quit Lima first.

    python3 browser/scripts/forwarding_check.py build/Lima.app
"""
import http.server
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time

from source_smoke import marionette, run_script

STATE = """
const done = arguments[arguments.length - 1];
done([...Services.wm.getEnumerator("navigator:browser")].map(win => ({ mini: !!win.limaMini,
  paths: [...win.gBrowser.tabs].filter(tab => !tab.closing).map(tab => tab.linkedBrowser.currentURI.spec)
    .filter(url => url.startsWith("http://127.0.0.1")).map(url => url.replace(/^http:..[^/]+/, "")) })));
"""
QUIT = """
const done = arguments[arguments.length - 1];
ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs").LimaBridge.request("host.shutdown").then(() => done(1), () => done(0));
"""


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(b"<title>Lima forwarding check</title>")

    def log_message(self, *_):
        pass


def attach(send):
    # Opening an address can replace the tab the session started on.
    send("Marionette:SetContext", {"value": "content"})
    handles = send("WebDriver:GetWindowHandles", {})
    handles = handles if isinstance(handles, list) else handles["value"]
    send("WebDriver:SwitchToWindow", {"handle": handles[0], "focus": False})


def with_lima(app, root, arguments, work):
    profile = root / "profile"
    profile.mkdir(exist_ok=True)
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    (profile / "user.js").write_text(f'user_pref("marionette.port", {port});\n'
                                     'user_pref("browser.shell.checkDefaultBrowser", false);\n')
    environment = dict(os.environ, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS="1", LIMA_DATA_DIR=str(root / "runtime"),
                       LIMA_KEY_FILE=str(root / "key"), LIMA_WORKSPACES_ROOT=str(root / "workspaces"))
    command = [app / "Contents/MacOS/lima", "-profile", profile]
    process = subprocess.Popen([*command, "--marionette", *arguments], env=environment,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    send = None
    try:
        for _ in range(160):
            try:
                connection = socket.create_connection(("127.0.0.1", port), timeout=1)
                break
            except OSError:
                time.sleep(.25)
        else:
            raise RuntimeError("Marionette did not start")
        connection.settimeout(60)
        send = marionette(connection)
        time.sleep(9)

        def state():
            attach(send)
            return run_script(send, "chrome", STATE)

        def launch(*extra):
            subprocess.run([*command, *extra], env=environment, capture_output=True, timeout=25, check=True)
            time.sleep(5)
            return state()

        work(state, launch)
    finally:
        if send:
            for step in (lambda: attach(send), lambda: run_script(send, "chrome", QUIT),
                         lambda: send("Marionette:Quit", {"flags": ["eForceQuit"]})):
                try:
                    step()
                except Exception:  # the connection closes as Lima quits
                    pass
        try:
            process.wait(timeout=20)
        except subprocess.TimeoutExpired:
            process.terminate()
            process.wait(timeout=15)


def main(app):
    if subprocess.run(["pgrep", "-f", r"/Applications/Lima.app/Contents/MacOS/(zen|lima)( |$)"],
                      capture_output=True).returncode == 0:
        sys.exit("Quit Lima first, so these addresses can't open in it.")
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    web = f"http://127.0.0.1:{server.server_port}"
    results, seen = {}, {}

    def check(name, windows, passed):
        results[name] = passed(windows)
        seen[name] = windows

    def holding(windows, *paths):
        """The windows showing exactly these pages, among others, in this order."""
        return [win for win in windows if [path for path in win["paths"] if path in paths] == list(paths)]

    def is_mini(windows, *paths):
        return len(found := holding(windows, *paths)) == 1 and found[0]["mini"]

    def is_main(windows, *paths):
        return any(not win["mini"] for win in holding(windows, *paths))

    with tempfile.TemporaryDirectory(prefix="lima-forwarding-", dir="/tmp") as temp:
        root = Path(temp).resolve()
        (root / "key").write_bytes(os.urandom(32))
        (root / "key").chmod(0o600)

        with_lima(app, root, ["--new-tab", f"{web}/cold-tab?x=1&y=2"], lambda state, _: check(
            "coldNewTab", state(), lambda w: is_main(w, "/cold-tab?x=1&y=2") and not any(x["mini"] for x in w)))
        with_lima(app, root, [f"{web}/cold-a", f"{web}/cold-b"], lambda state, _: check(
            "coldLinks", state(), lambda w: is_mini(w, "/cold-a", "/cold-b")))

        def warm(_state, launch):
            check("newTab", launch("--new-tab", f"{web}/tab"), lambda w: is_main(w, "/tab") and not any(x["mini"] for x in w))
            before = len(launch())
            check("newWindow", launch("--new-window", f"{web}/w1", f"{web}/w2"),
                  lambda w: is_main(w, "/w1", "/w2") and not any(x["mini"] for x in w) and len(w) == before + 1)
            check("links", launch(f"{web}/1", f"{web}/2", f"{web}/3"), lambda w: is_mini(w, "/1", "/2", "/3"))

        with_lima(app, root, [], warm)
    print(json.dumps(results, indent=2))
    if not all(results.values()):
        for name, passed in results.items():
            if not passed:
                print(name, json.dumps(seen[name]), file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
