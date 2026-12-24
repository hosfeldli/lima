"""Packaged Lima running against an isolated Marionette and runtime profile."""
import os
from pathlib import Path
import socket
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from source_smoke import bring_forward, headless_args, headless_env, marionette, run_script, test_prefs  # noqa: E402

class Lima:
    def __init__(self, app, root):
        self.app, self.root = app, root
        self.profile = root / "profile"
        self.profile.mkdir()
        key = root / "key"
        key.write_bytes(os.urandom(32))
        key.chmod(0o600)
        self.environment = dict(os.environ, MOZ_HEADLESS="1", MOZ_REMOTE_ALLOW_SYSTEM_ACCESS="1", LIMA_DATA_DIR=str(root / "runtime"),
                                LIMA_KEY_FILE=str(key), LIMA_WORKSPACES_ROOT=str(root / "workspaces"),
                                # Logs and freeze reports stay with the test, not in your ~/Library/Logs/Lima.
                                LIMA_LOG_DIR=str(root / "logs"),
                                # Google's gws reads and signs in only in the test's own folder, never your account.
                                GOOGLE_WORKSPACE_CLI_CONFIG_DIR=str(root / "gws-config"), GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND="file")
        headless_env(self.environment)

    def start(self):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        (self.profile / "user.js").write_text(test_prefs(port))
        self.log = (self.root / "browser.log").open("ab")
        self.process = subprocess.Popen([self.app / "Contents/MacOS/lima", "-profile", self.profile, "-no-remote", *headless_args(), "--marionette"],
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
        self.send("WebDriver:SetTimeouts", {"script": 120000})
        bring_forward(self.send)

    def run(self, script):
        return run_script(self.send, "chrome", script)

    def run_args(self, script, args):
        """A chrome script that reads its arguments as `arguments[0]`."""
        return run_script(self.send, "chrome", script, [args])

    def quit(self):
        self.run("const done = arguments[arguments.length - 1]; window.setTimeout(() => Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit), 300); done(true);")
        # A fresh profile's ad blocker compiles its filter lists for the first minute or
        # two; on a busy CI runner quitting waits for it (seconds on a Mac, over 60 s there).
        self.process.wait(timeout=180)
        self.connection.close()

    def shut_down(self):
        if self.process.poll() is None:
            try:
                self.run('const done = arguments[arguments.length - 1]; ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs")'
                         '.LimaBridge.request("host.shutdown").then(() => done(true), () => done(false));')
            finally:
                self.process.terminate()
                self.process.wait(timeout=30)
