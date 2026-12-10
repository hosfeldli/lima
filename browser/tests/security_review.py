#!/usr/bin/env python3
"""The December 9 security review's fixes, in a packaged Lima.

- The runtime starts its global-shortcut helper (`lima-helper.app …
  clipboard-shortcut`) with a one-time token on standard input, and the
  helper stays running: the token path works end to end.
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


def processes():
    out = subprocess.run(["ps", "-axo", "pid=,ppid=,command="], capture_output=True, text=True).stdout
    rows = []
    for line in out.splitlines():
        parts = line.split(None, 2)
        if len(parts) == 3:
            rows.append((int(parts[0]), int(parts[1]), parts[2]))
    return rows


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
            # The runtime of this Lima (other copies may be running on this Mac).
            hotkeys = None
            for _ in range(60):
                rows = processes()
                daemons = {pid for pid, _, command in rows if command.startswith(str(host) + " daemon")}
                hotkeys = next(((pid, ppid) for pid, ppid, command in rows
                                if command.startswith(str(helper) + " clipboard-shortcut") and ppid in daemons), None)
                if hotkeys:
                    break
                time.sleep(0.25)
            if not hotkeys:
                problems.append("the runtime's global-shortcut helper isn't running (its launch token was refused?)")
            else:
                time.sleep(1.5)
                if not any(pid == hotkeys[0] for pid, _, _ in processes()):
                    problems.append("the global-shortcut helper exited after starting")

            # A copy of the app to target, so nothing real is touched.
            target = root / "Applications/Lima.app"
            target.mkdir(parents=True)
            (target / "Contents").mkdir()
            info = app / "Contents/Info.plist"
            shutil.copy(info, target / "Contents/Info.plist")
            older = root / "older/Lima.app"
            (older / "Contents").mkdir(parents=True)
            shutil.copy(info, older / "Contents/Info.plist")
            state, profile = root / "state", root / "profile"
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
            print(json.dumps({"hotkeys": hotkeys, "results": results}, indent=1))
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
    print("Security review: the runtime's helper started with its token; apply-update, clipboard-shortcut and "
          "shortcut were refused from a shell.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
