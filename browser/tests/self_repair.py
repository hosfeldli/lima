#!/usr/bin/env python3
"""Self-repair at launch, in packaged Lima, with corrupted fixtures.

  1. Lima opens two tabs, writes its session, takes Lima's session snapshot
     and a backup of the store with a note in it, then quits.
  2. Every session file (sessionstore.jsonlz4, recovery, its backup,
     previous) is overwritten with garbage, and the store's database is
     damaged.
  3. Lima starts again: the store comes back from its backup (the note is
     there), the damaged session files are kept aside as .damaged, the two
     tabs come back from Lima's snapshot, and Diagnostics says what was
     repaired ("Self-repair" and "Saved tabs").

    python3 browser/tests/self_repair.py build/Lima.app
"""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from lima_fixture import Lima
from source_smoke import run_script

PREAMBLE = r"""
const done = arguments[arguments.length - 1];
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const { LimaSessionRepair } = ChromeUtils.importESModule("resource://lima/LimaSessionRepair.sys.mjs");
const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
const call = (method, params) => LimaBridge.request(method, params);
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(test, ms = 15000) { const end = Date.now() + ms; for (;;) { const value = await test(); if (value) return value; if (Date.now() > end) return value; await wait(200); } }
const win = Services.wm.getMostRecentWindow("navigator:browser");
(async () => {
  for (let i = 0; i < 120 && !window.limaAttached; i++) await wait(250);
"""
END = r"""
})().then(value => done(value ?? null), error => done({ error: String(error), stack: error?.stack }));
"""

FIRST = r"""
Services.prefs.setIntPref("browser.startup.page", 3);
for (const n of [1, 2]) win.gBrowser.addTrustedTab(`https://example.com/repair-${n}`, { createLazyBrowser: true, lazyTabTitle: `Repair ${n}` });
const { SessionSaver } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs");
await SessionSaver.run();
const snapshot = await LimaSessionRepair.snapshot({ force: true });
const note = await call("notes.create", { title: "Survives repair", markdown: "kept in the backup" });
const backup = await call("storage.snapshotNow");
const { LimaDiagnostics } = ChromeUtils.importESModule("resource://lima/LimaDiagnostics.sys.mjs");
const session = (await LimaDiagnostics.collect(win)).find(row => row.id === "session");
return { snapshot, note: note.id, backup: backup.name, session };
"""

AGAIN = r"""
await until(() => LimaSessionRepair.last, 20000);
await until(() => [...win.gBrowser.tabs].some(tab => tabURL(tab).includes("repair-2")), 15000);
const urls = [...win.gBrowser.tabs].map(tabURL);
const notes = (await call("notes.list")).map(n => n.title);
const repairs = await call("support.repairs");
const runtimeRows = await call("support.diagnostics");
const { LimaDiagnostics } = ChromeUtils.importESModule("resource://lima/LimaDiagnostics.sys.mjs");
const session = (await LimaDiagnostics.collect(win)).find(row => row.id === "session");
return { urls, notes, repairs, last: LimaSessionRepair.last, selfRepair: runtimeRows.find(row => row.id === "selfRepair"), session };
"""


def main(app):
    problems = []

    def check(ok, message):
        if not ok:
            problems.append(message)

    with tempfile.TemporaryDirectory(prefix="lsr-", dir="/tmp") as base:
        base = Path(base)
        first = base / "first"
        first.mkdir()
        lima = Lima(app, first)
        try:
            lima.start()
            made = run_script(lima.send, "chrome", PREAMBLE + FIRST + END, [])
            if not made or "error" in made:
                raise RuntimeError(f"first run: {made}")
            check(made["snapshot"] is True, "Lima's session snapshot should be written")
            check(made["backup"], "a store backup should be taken")
            check(made["session"]["state"] == "ok", f"before damage, Diagnostics says the saved tabs read back: {made['session']}")
            lima.quit()
        finally:
            if lima.process.poll() is None:
                lima.shut_down()

        # Damage every session file and the store.
        profile = first / "profile"
        backups = profile / "sessionstore-backups"
        garbage = b"mozLz40\0" + bytes(range(256)) * 8
        damaged = []
        # The runtime stays a little after the last window; stop it before damaging its store.
        subprocess.run([app / "Contents/MacOS/lima-host", "call", "host.shutdown"], env=dict(lima.environment), capture_output=True, timeout=30)
        for _ in range(100):
            if not (first / "runtime" / "run" / "runtime.sock").exists():
                break
            time.sleep(0.2)
        time.sleep(1)
        upgrades = list(backups.glob("upgrade.jsonlz4-*")) + [profile / "zen-sessions.jsonlz4"] + list((profile / "zen-sessions-backup").glob("*lz4"))
        for path in [profile / "sessionstore.jsonlz4", backups / "recovery.jsonlz4", backups / "recovery.baklz4", backups / "previous.jsonlz4", *upgrades]:
            if path.exists() or path.name in ("sessionstore.jsonlz4", "zen-sessions.jsonlz4"):
                path.write_bytes(garbage)
                damaged.append(path)
        check((backups / "lima-last-good.jsonlz4").exists(), "the snapshot should be on disk")
        database = first / "runtime" / "store" / "lima.db"
        with database.open("r+b") as handle:
            handle.write(b"\x5a" * 4096)
        for suffix in ("-wal", "-shm"):
            Path(str(database) + suffix).unlink(missing_ok=True)

        again = base / "again"
        again.mkdir()
        lima = Lima(app, again)
        lima.profile = profile
        lima.environment["LIMA_DATA_DIR"] = str(first / "runtime")
        lima.environment["LIMA_KEY_FILE"] = str(first / "key")
        try:
            lima.start()
            result = run_script(lima.send, "chrome", PREAMBLE + AGAIN + END, [])
            if not result or "error" in result:
                raise RuntimeError(f"second run: {result}")
            check(any("repair-1" in url for url in result["urls"]) and any("repair-2" in url for url in result["urls"]),
                  f"the tabs should come back from Lima's snapshot: {result['urls']}")
            check("Survives repair" in result["notes"], f"the store should come back from its backup: {result['notes']}")
            parts = {note["part"] for note in result["repairs"]}
            check({"store", "session"} <= parts, f"both repairs should be noted: {result['repairs']}")
            check(result["selfRepair"] and result["selfRepair"]["state"] == "warn", f"Diagnostics shows Self-repair: {result['selfRepair']}")
            check(result["session"]["state"] == "warn" and "Lima restored 2 tabs from lima-last-good" in result["session"]["detail"],
                  f"Saved tabs says Lima put them back: {result['session']}")
            for path in damaged:
                check(Path(str(path) + ".damaged").exists(), f"{path.name} should be kept aside as .damaged")
            check((first / "runtime" / "damaged").exists() and any((first / "runtime" / "damaged").iterdir()), "the damaged store should be kept")
            print(json.dumps({"repairs": result["repairs"], "session": result["session"]}, indent=1))
            lima.quit()
        finally:
            if lima.process.poll() is None:
                lima.shut_down()
    if problems:
        raise SystemExit("self-repair:\n  " + "\n  ".join(problems))
    print("self-repair: a damaged store came back from its backup and a damaged session from Lima's snapshot, noted in Diagnostics")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
