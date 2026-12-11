#!/usr/bin/env python3
"""The December 9 security review's fixes, in a packaged Lima.

- The runtime starts its global-shortcut helper (`lima-helper.app …
  clipboard-shortcut`) with a one-time token on standard input, and the
  helper redeems it (`host.launch`, logged in the operations journal): the
  token path works end to end.
- From a shell, the subcommands only the runtime may start are refused even
  though they're the real, signed lima-host: `apply-update` (exit 77, the
  installed app untouched), `clipboard-shortcut` (64), and
  `lima-host shortcut` (64, release builds have no such command), so no
  program on the Mac can install an older build or run Lima's Shortcuts
  actions (read notes, Clear All) without Lima.

Token reuse, purposes, the stdio MCP server case and the version order are
covered by SecurityReviewTests.swift.

    python3 browser/tests/security_review.py build/Lima.app
"""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

from lima_fixture import Lima



def main(app):
    host = app / "Contents/MacOS/lima-host"
    helper = app / "Contents/MacOS/lima-helper.app/Contents/MacOS/lima-host"
    problems = []
    with tempfile.TemporaryDirectory(prefix="lima-security-", dir="/tmp") as folder:
        root = Path(folder)
        lima = Lima(app, root)
        try:
            lima.start()
            lima.run('const done = arguments[arguments.length - 1]; ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs")'
                     '.LimaBridge.request("host.ping").then(() => done(true), e => done(String(e)));')
            # The runtime started its global-shortcut helper with a token, and
            # the helper redeemed it (the operations journal, as Report Issue
            # shows it). The helper may then exit at once: only one runs per
            # Mac user, and another Lima may own it.
            compose = ('const done = arguments[arguments.length - 1]; ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs")'
                       '.LimaBridge.request("support.compose", { includeOperations: true }).then(done, e => done({ error: String(e) }));')
            lines = []
            for _ in range(40):
                report = lima.run(compose)
                lines = [line for section in report.get("sections", []) for line in section.get("lines", []) if "lima-host" in line]
                if any("hotkeys" in line for line in lines):
                    break
                time.sleep(0.25)
            hotkeys = [line for line in lines if "hotkeys" in line]
            if not hotkeys or not all("started" in line for line in hotkeys):
                problems.append(f"the runtime's global-shortcut helper didn't redeem its launch token: {lines}")

            # A copy of the app to target, so nothing real is touched.
            target = root / "Applications/Lima.app"
            target.mkdir(parents=True)
            (target / "Contents").mkdir()
            info = app / "Contents/Info.plist"
            shutil.copy(info, target / "Contents/Info.plist")
            older = root / "older/Lima.app"
            (older / "Contents").mkdir(parents=True)
            shutil.copy(info, older / "Contents/Info.plist")
            state, profile = root / "state", root / "install-profile"
            state.mkdir()
            profile.mkdir()
            before = (target / "Contents/Info.plist").read_bytes()
            runs = {
                "apply-update": [host, "apply-update", "--source", older, "--target", target, "--wait-pid", "1",
                                 "--state", state, "--profile", profile],
                "rollback": [host, "apply-update", "--source", older, "--target", target, "--wait-pid", "1",
                             "--state", state, "--profile", profile, "--kind", "auto-rollback"],
                "clipboard-shortcut": [helper, "clipboard-shortcut", "--search", "cmd+space"],
                "shortcut": [helper, "shortcut", "searchNotes", json.dumps({"query": "password"})],
            }
            results = {}
            for name, command in runs.items():
                done = subprocess.run([str(part) for part in command], env=lima.environment, input="0" * 64 + "\n",
                                      capture_output=True, text=True, timeout=30)
                results[name] = (done.returncode, (done.stdout + done.stderr).strip())
            print(json.dumps({"launches": lines, "results": results}, indent=1))
            for name, expected in (("apply-update", 77), ("rollback", 77), ("clipboard-shortcut", 64), ("shortcut", 64)):
                if results[name][0] != expected:
                    problems.append(f"`{name}` from a shell: {results[name]} (expected exit {expected})")
            if (target / "Contents/Info.plist").read_bytes() != before or not older.exists():
                problems.append("apply-update from a shell touched the apps")
            if (state / "last-install.json").exists():
                problems.append("apply-update from a shell recorded an install")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    if problems:
        raise RuntimeError("\n".join(problems))
    print("Security review: the runtime's helper redeemed its launch token; apply-update, clipboard-shortcut and "
          "shortcut were refused from a shell.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
