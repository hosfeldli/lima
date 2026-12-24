#!/usr/bin/env python3
"""The Notebook and the Cookbook between a real packaged Lima and the phone, end
to end, in the visible Simulator.

Starts services/sync-relay/relay.py on a free local port and Lima from
build/Lima.app (`make browser`) with its own profile, as browser/tests/
sync_live.py does. Lima pairs, turns the Notebook's sync on, writes two notes
and saves a recipe. The phone app is installed fresh in the Simulator with a
recipe of its own already saved, and LimaPhoneUITests/NotebookSyncFlowTests
pairs it through the Sync screen. Step by step (files in a shared folder):

  1. The Mac's notes and recipe arrive on the phone; the phone's recipe reaches
     Lima's Cookbook.
  2. An edit made on the phone reaches the Mac's note.
  3. A note the Mac moves to Recently Deleted leaves the phone's list, and a
     timer the Mac starts on its recipe shows on that step on the phone.
  4. The phone deletes its recipe: it leaves the Mac's Cookbook.
  5. Concurrent edits: the phone turns its Notebook switch off and edits the
     note while the Mac edits another paragraph of it; switched on again, both
     devices end with both edits.
  6. The phone deletes the note: it goes to the Mac's Recently Deleted.

The relay is checked to hold nothing readable. Run with LIMA_TEST_VISIBLE=1 to
watch Lima too.

Usage: notebook_sync_e2e.py [simulator name] [Lima.app]
       (defaults: $PHONE_SIM or "iPhone 18 Pro", build/Lima.app)
"""
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import threading
import time

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "browser" / "tests"))
sys.path.insert(0, str(ROOT / "browser" / "scripts"))
import sync_everything as harness  # noqa: E402

SIM = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("PHONE_SIM", "iPhone 18 Pro")
APP = pathlib.Path(sys.argv[2] if len(sys.argv) > 2 else ROOT / "build" / "Lima.app").resolve()
DERIVED = ROOT / "build" / "phone"
PHONE_APP = DERIVED / "Build/Products/Debug-iphonesimulator/Lima.app"
BUNDLE = "dev.lima.phone"

MAC_SETUP = r"""
const { LimaNotebookSync } = ChromeUtils.importESModule("resource://lima/LimaNotebookSync.sys.mjs");
const { LimaCookbook } = ChromeUtils.importESModule("resource://lima/LimaCookbook.sys.mjs");
const { code } = await call("sync.pair", {});
await LimaNotebookSync.enable(code);
const make = async markdown => (await call("notes.create", { markdown })).id;
const keep = await make("# Mac Note\n\nWritten on the Mac.\n\nSecond paragraph.");
const doomed = await make("# Mac Doomed\n\nThis one goes.");
const { record } = await LimaCookbook.save({ title: "Mac Soup", servings: 2, source: { url: "https://recipes.example/mac-soup", site: "recipes.example" },
  ingredients: [{ quantity: 1, unit: "l", name: "stock" }],
  steps: [{ text: "Simmer the stock for 20 minutes." }, { text: "Rest for 5 minutes." }] });
await LimaSync.syncNow(win);
await wait(1500);
return { code, keep, doomed, soup: record.id, mac: (await call("sync.status")).mac };
"""

MAC_NOTE = r"""
// The note as the Mac has it once pushes settle: `wanted` all in it, and in
// Recently Deleted when `trashed`.
const ok = note => note && args.wanted.every(text => (note.markdown ?? "").includes(text)) && (args.trashed === undefined || !!note.trashedAt === args.trashed);
const note = await until(async () => { const found = await call("notes.get", { id: args.id }).catch(() => null); return ok(found) ? found : null; }, args.ms ?? 30000);
const last = note ?? await call("notes.get", { id: args.id }).catch(() => null);
return { ok: !!note, markdown: last?.markdown ?? null, trashed: !!last?.trashedAt };
"""

MAC_RECIPES = r"""
const has = async () => (await call("cookbook.list")).some(recipe => recipe.title === args.title);
const found = await until(async () => { await LimaSync.syncNow(win); return (await has()) === args.present; }, 30000);
const macs = (await call("sync.records", { kind: "macs" })).records.map(record => record.v);
return { ok: !!found, macs };
"""

MAC_TRASH_AND_TIMER = r"""
const { LimaRecipeTimers } = ChromeUtils.importESModule("resource://lima/LimaRecipeTimers.sys.mjs");
await call("notes.trash", { id: args.doomed });
LimaRecipeTimers.start({ id: `cookbook:${args.soup}:0:0`, recipe: `cookbook:${args.soup}`, title: "Mac Soup", label: "20 min",
  step: 0, minutes: 20, cookbook: args.soup });
await wait(1500);
return LimaRecipeTimers.list().timers.map(timer => timer.sid);
"""

MAC_EDIT = r"""
const note = await call("notes.get", { id: args.id });
const markdown = note.markdown.replace("Written on the Mac.", "Written on the Mac, then changed there.");
await call("notes.apply", { id: args.id, edits: [{ setMarkdown: { _0: markdown } }], baseRevision: note.revision, author: "user" });
await wait(1500);
return markdown;
"""


def run(*args, **kwargs):
    print("+", " ".join(str(a) for a in args), flush=True)
    return subprocess.run([str(a) for a in args], check=True, **kwargs)


def phone_recipe():
    at = int(time.time() * 1000)
    return {"id": "phone-bread", "title": "Phone Bread", "chapter": "", "note": "", "savedAt": at, "updatedAt": at, "state": {},
            "recipe": {"title": "Phone Bread", "servings": 1, "ingredients": [{"text": "500 g flour", "name": "flour"}],
                       "steps": [{"text": "Bake for 30 minutes."}]}}


def main():
    if not APP.exists():
        sys.exit(f"{APP} isn't there: run make browser first")
    if subprocess.run(["open", "-a", "Simulator"], capture_output=True).returncode:
        subprocess.run(["open", "-a", "DeviceHub"], check=False)
    subprocess.run(["xcrun", "simctl", "boot", SIM], check=False, capture_output=True)
    run("xcrun", "simctl", "bootstatus", SIM, "-b", stdout=subprocess.DEVNULL)

    xcode = ["xcodebuild", "-project", ROOT / "phone/LimaPhone.xcodeproj", "-scheme", "LimaPhone", "-sdk", "iphonesimulator",
             "-destination", f"platform=iOS Simulator,name={SIM}", "-derivedDataPath", DERIVED, "CODE_SIGNING_ALLOWED=NO"]
    DERIVED.mkdir(parents=True, exist_ok=True)
    with open(DERIVED / "notebook-sync-build.log", "w") as log:
        built = subprocess.run([str(a) for a in xcode] + ["build-for-testing"], stdout=log, stderr=subprocess.STDOUT)
    if built.returncode:
        sys.exit(f"build failed: see {DERIVED / 'notebook-sync-build.log'}")

    problems = []

    def check(ok, message):
        print(("ok   " if ok else "FAIL ") + message, flush=True)
        if not ok:
            problems.append(message)

    harness.APP = APP
    with tempfile.TemporaryDirectory(prefix="lnse-", dir="/tmp") as base:
        base = pathlib.Path(base)
        relay, harness.RELAY_URL = harness.start_relay(base)
        steps = base / "steps"
        steps.mkdir()
        lima = None
        test = None
        try:
            # ---- The Mac
            lima = harness.start(base / "mac", base / "CloudDocs" / "Lima Notebook Sync")
            mac = harness.chrome(lima, MAC_SETUP)
            if "error" in mac:
                raise RuntimeError(f"Mac: {mac}")
            print(f"mac: paired with {mac['code']}", flush=True)

            # ---- The phone, fresh, with a recipe of its own
            subprocess.run(["xcrun", "simctl", "terminate", SIM, BUNDLE], capture_output=True)
            subprocess.run(["xcrun", "simctl", "uninstall", SIM, BUNDLE], capture_output=True)
            run("xcrun", "simctl", "install", SIM, PHONE_APP)
            data = pathlib.Path(subprocess.run(["xcrun", "simctl", "get_app_container", SIM, BUNDLE, "data"],
                                               check=True, capture_output=True, text=True).stdout.strip())
            recipes = data / "Library/Application Support/Lima/Cookbook/recipes"
            recipes.mkdir(parents=True, exist_ok=True)
            (recipes / "phone-bread.json").write_text(json.dumps(phone_recipe()))

            environment = dict(os.environ, TEST_RUNNER_LIMA_RELAY_URL=harness.RELAY_URL, TEST_RUNNER_LIMA_SYNC_CODE=mac["code"],
                               TEST_RUNNER_LIMA_SYNC_STEPS=str(steps))
            if os.environ.get("LIMA_SHOTS"):
                environment["TEST_RUNNER_LIMA_SHOTS"] = os.environ["LIMA_SHOTS"]
            test = subprocess.Popen([str(a) for a in xcode] + ["test-without-building", "-only-testing:LimaPhoneUITests/NotebookSyncFlowTests"],
                                    env=environment)

            def step(name, timeout=180):
                end = time.time() + timeout
                while not (steps / f"{name}.phone").exists():
                    if test.poll() is not None:
                        raise RuntimeError(f"the phone's test ended before {name}")
                    if time.time() > end:
                        raise RuntimeError(f"the phone never got to {name}")
                    time.sleep(0.25)

            def answer(name):
                (steps / f"{name}.mac").write_text("")

            # 1–2. The phone paired and edited the Mac's note.
            step("edited")
            seen = harness.chrome(lima, MAC_NOTE, {"id": mac["keep"], "wanted": ["Written on the Mac.", "Edited on the phone."]})
            check(seen["ok"], f"the phone's edit reaches the Mac: {seen['markdown']!r}")
            recipe = harness.chrome(lima, MAC_RECIPES, {"title": "Phone Bread", "present": True})
            check(recipe["ok"], "the recipe saved on the phone is in the Mac's Cookbook")
            phone = [value for value in recipe["macs"] if value.get("device") == "iPhone"]
            check(len(phone) == 1 and phone[0]["name"] == "iPhone" and sorted(phone[0].get("kinds", [])) == ["cookbook", "notebook"],
                  f"the Mac lists the phone as iPhone with what it syncs: {recipe['macs']}")
            timers = harness.chrome(lima, MAC_TRASH_AND_TIMER, {"doomed": mac["doomed"], "soup": mac["soup"]})
            check(isinstance(timers, list) and f"{mac['soup']}/0/0" in timers, f"the Mac started its timer: {timers}")
            answer("trashed-and-timer")

            # 4. The phone deleted its recipe.
            step("recipe-deleted")
            gone = harness.chrome(lima, MAC_RECIPES, {"title": "Phone Bread", "present": False})
            check(gone["ok"], "the recipe deleted on the phone leaves the Mac's Cookbook")

            # 5. Concurrent edits.
            step("offline-edit")
            harness.chrome(lima, MAC_EDIT, {"id": mac["keep"]})
            answer("concurrent")
            step("note-deleted")
            both = ["Written on the Mac, then changed there.", "Edited on the phone.", "Phone offline line.", "Second paragraph."]
            merged = harness.chrome(lima, MAC_NOTE, {"id": mac["keep"], "wanted": both, "trashed": True})
            check(merged["ok"], f"the concurrent edits merge on the Mac and the phone's delete reaches it: {merged}")
            answer("checked")

            result = test.wait(timeout=300)
            check(result == 0, f"the phone's side passed (xcodebuild {result})")
            raw = b"".join(path.read_bytes() for path in base.glob("relay.db*"))
            for secret in (b"Mac Note", b"Phone Bread", b"Edited on the phone", b"Phone offline", b"Mac Soup", b"iPhone"):
                check(secret not in raw, f"the relay holds no readable {secret.decode()!r}")
        except Exception as error:  # noqa: BLE001 — report it, and stop the phone's side
            (steps / "failed.mac").write_text(str(error))
            problems.append(str(error))
            print(f"FAIL {error}", flush=True)
        finally:
            if test and test.poll() is None:
                try:
                    test.wait(timeout=120)
                except subprocess.TimeoutExpired:
                    test.terminate()
            if lima:
                lima.quit()
            relay.terminate()
            subprocess.run(["xcrun", "simctl", "terminate", SIM, BUNDLE], capture_output=True)
            # Leave the phone unpaired, without the test's notes and recipes.
            try:
                data = pathlib.Path(subprocess.run(["xcrun", "simctl", "get_app_container", SIM, BUNDLE, "data"],
                                                   check=True, capture_output=True, text=True).stdout.strip())
                if problems:
                    # What the phone had, for the failure.
                    for path in sorted((data / "Library/Application Support/Lima").rglob("*.json")):
                        print(f"phone: {time.strftime('%H:%M:%S', time.localtime(path.stat().st_mtime))} {path.name}", flush=True)
                for folder in ("Sync", "Notebook", "Cookbook"):
                    shutil.rmtree(data / "Library/Application Support/Lima" / folder, ignore_errors=True)
            except subprocess.CalledProcessError:
                pass
    if problems:
        sys.exit("notebook and cookbook sync end to end failed:\n  " + "\n  ".join(problems))
    print("notebook and cookbook sync end to end: passed", flush=True)


if __name__ == "__main__":
    main()
