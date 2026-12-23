#!/usr/bin/env python3
"""The Notebook's CRDT and sync between Macs, in packaged Lima.

  1. Typing in a note journals its edits (notes.crdt.*); the save commits them.
  2. A save that crossed a change made elsewhere (an AI app saving the same
     note) merges both instead of asking you to save a copy.
  3. Edits a crash left in the journal are offered back when the note opens.
  4. Two Macs (two profiles and runtimes,
     through Lima's relay run locally): the first turns sync on and gets a
     code; the second joins with it (a wrong code is refused), receives the
     note under the same id, edits it; the first, opening its Notebook, has
     the edit. The relay holds no readable text, and nothing goes to the old
     iCloud Drive folder.

  python3 browser/tests/notebook_sync.py build/Lima.app
"""
import atexit
import json
from pathlib import Path
import sys
import tempfile
import time

from lima_fixture import Lima
from source_smoke import run_script
from sync_everything import start_relay

ROOT = Path(__file__).resolve().parents[2]

PREAMBLE = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0] ?? {};
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const { LimaNotebookSync } = ChromeUtils.importESModule("resource://lima/LimaNotebookSync.sys.mjs");
const call = (method, params) => LimaBridge.request(method, params);
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(test, ms = 15000) { const end = Date.now() + ms; for (;;) { const value = await test(); if (value) return value; if (Date.now() > end) return value; await wait(150); } }
(async () => {
  for (let i = 0; i < 120 && !window.limaAttached; i++) await wait(250);
"""
END = r"""
})().then(value => done(value ?? null), error => done({ error: String(error), stack: error?.stack }));
"""


def chrome(lima, body, args=None):
    return run_script(lima.send, "chrome", PREAMBLE + body + END, [args or {}])


def content(lima, script, args=None):
    lima.send("Marionette:SetContext", {"value": "content"})
    try:
        return lima.send("WebDriver:ExecuteAsyncScript", {"script": "const done = arguments[arguments.length - 1]; const args = arguments[0];"
                         "(async () => {" + script + "})().then(v => done(v ?? null), e => done({ error: String(e) }));", "args": [args or {}]})["value"]
    finally:
        lima.send("Marionette:SetContext", {"value": "chrome"})


def open_note(lima, note_id):
    lima.send("Marionette:SetContext", {"value": "content"})
    lima.send("WebDriver:Navigate", {"url": f"about:lima?note={note_id}"})
    lima.send("Marionette:SetContext", {"value": "chrome"})
    return content(lima, "for (let i = 0; i < 80 && !window.limaNoteEditor; i++) await new Promise(r => setTimeout(r, 100));"
                         "await new Promise(r => setTimeout(r, 1200)); return !!window.limaNoteEditor;")


TYPE = r"""
const view = window.limaNoteEditor.view;
let pos = null;
view.state.doc.descendants((node, at) => { if (pos === null && node.isText && node.text.includes(args.after)) pos = at + node.text.indexOf(args.after) + args.after.length; });
view.dispatch(view.state.tr.insertText(args.text, pos));
if (args.flush) { await new Promise(r => setTimeout(r, 400)); await window.limaNoteEditor.flush(); }
return pos;
"""


def start(root, sync_dir, same_mac_as=None):
    """A Lima in `root`; `same_mac_as` reopens an earlier one's runtime data."""
    root.mkdir()
    lima = Lima(APP, root)
    lima.environment["LIMA_SYNC_DIR"] = str(sync_dir)
    lima.environment["LIMA_RELAY_URL"] = RELAY_URL
    if same_mac_as:
        lima.environment["LIMA_DATA_DIR"] = str(same_mac_as / "runtime")
        lima.environment["LIMA_KEY_FILE"] = str(same_mac_as / "key")
    lima.start()
    return lima


APP = None
RELAY_URL = None


def main(app):
    global APP, RELAY_URL
    APP = app
    failures, results = [], {}
    def check(ok, message):
        if not ok:
            failures.append(message)

    with tempfile.TemporaryDirectory(prefix="lima-notebook-sync-", dir="/tmp") as folder:
        base = Path(folder)
        drive = base / "CloudDocs"
        drive.mkdir()
        sync_dir = drive / "Lima Notebook Sync"
        relay, RELAY_URL = start_relay(base)
        atexit.register(relay.terminate)

        # ---- Mac A: journal, merge, recovery, then sync on.
        lima = start(base / "mac-a", sync_dir)
        try:
            note = chrome(lima, 'return call("notes.create", { title: "Trip", markdown: "# Trip\\n\\nFirst day: the castle.\\n\\nPacking list.\\n" });')
            note_id = note["id"]
            check(open_note(lima, note_id), "the note didn't open in the editor")
            content(lima, TYPE, {"after": "the castle", "text": " and the river", "flush": True})
            journal = chrome(lima, """
              return until(async () => { const j = await call("notes.crdt.get", { id: args.id }); const n = await call("notes.get", { id: args.id });
                return j && !j.pending.length && j.revision === n.revision && n.markdown.includes("the river") ? { j, markdown: n.markdown } : null; });""",
                             {"id": note_id})
            results["journal"] = journal and {"updates": len(journal["j"]["updates"]), "revision": journal["j"]["revision"]}
            check(bool(journal), "typing didn't reach the journal, or the save didn't commit it")

            # A save that crosses an AI app's save of the same note merges.
            content(lima, TYPE, {"after": "Packing list", "text": " for two"})
            chrome(lima, """const n = await call("notes.get", { id: args.id });
              return call("notes.apply", { id: args.id, baseRevision: n.revision, author: "user",
                edits: [{ setMarkdown: { _0: n.markdown.replace("# Trip", "# Trip to Lisbon") } }] });""", {"id": note_id})
            content(lima, "await new Promise(r => setTimeout(r, 300)); await window.limaNoteEditor.flush(); await new Promise(r => setTimeout(r, 800)); await window.limaNoteEditor.flush();")
            merged = chrome(lima, """return until(async () => { const n = await call("notes.get", { id: args.id });
              return n.markdown.includes("Lisbon") && n.markdown.includes("for two") ? n.markdown : null; }, 8000) ||
              (await call("notes.get", { id: args.id })).markdown;""", {"id": note_id})
            results["merged"] = merged
            check("# Trip to Lisbon" in merged and "Packing list for two" in merged and "the river" in merged,
                  f"the crossing saves didn't merge: {merged!r}")
            status = content(lima, "return document.querySelector('.page-status')?.textContent ?? '';")
            check("Save a copy" not in str(status), f"the editor still asked to save a copy: {status}")

            # Edits a crash left pending are offered back.
            chrome(lima, """
              const scope = { crypto, console };
              Services.scriptloader.loadSubScript("resource://lima/ui/vendor/prosemirror.js", scope);
              const PM = scope.LimaProseMirror;
              const { SCHEMA_SPEC, parseNote } = ChromeUtils.importESModule("resource://lima/ui/note-format.sys.mjs");
              const { NoteCRDT, toBase64 } = ChromeUtils.importESModule("resource://lima/ui/note-crdt.sys.mjs");
              const schema = new PM.Schema(SCHEMA_SPEC);
              await LimaNotebookSync.adopt(args.id);
              const journal = await call("notes.crdt.get", { id: args.id });
              const crdt = new NoteCRDT(PM, schema);
              crdt.apply(journal.updates);
              const doc = crdt.toDoc();
              const edited = doc.type.create(null, [...Array.from({ length: doc.childCount }, (_, i) => doc.child(i)),
                schema.nodes.paragraph.create(null, schema.text("Written just before the crash."))]);
              await call("notes.crdt.append", { id: args.id, update: toBase64(crdt.record(edited)), pending: true });
              return true;""", {"id": note_id})
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:blank"})
            lima.send("Marionette:SetContext", {"value": "chrome"})
            open_note(lima, note_id)
            offered = content(lima, """for (let i = 0; i < 40; i++) { const n = document.querySelector('.notice.warn:not([hidden])');
              if (n && n.textContent.includes("weren't saved before Lima closed")) { [...n.querySelectorAll('button')].find(b => b.textContent === 'Keep Them').click();
              await new Promise(r => setTimeout(r, 400)); await window.limaNoteEditor.flush(); return n.textContent; } await new Promise(r => setTimeout(r, 150)); } return null;""")
            check(bool(offered), "unsaved edits in the journal weren't offered back")
            recovered = chrome(lima, """return until(async () => (await call("notes.get", { id: args.id })).markdown.includes("before the crash"), 6000);""", {"id": note_id})
            check(bool(recovered), "Keep Them didn't save the recovered edits")

            sent_markdown = chrome(lima, 'return (await call("notes.get", { id: args.id })).markdown;', {"id": note_id})
            # Sync on: a code for the other Mac.
            enabled = chrome(lima, "return LimaNotebookSync.enable();")
            results["enableA"] = {key: enabled.get(key) for key in ("changed", "records")} if isinstance(enabled, dict) else enabled
            code = enabled.get("code") if isinstance(enabled, dict) else None
            check(bool(code) and len(code.replace("-", "")) == 26, f"turning sync on gave no code: {enabled}")
            check(chrome(lima, "return (await LimaNotebookSync.status()).enabled;") is True, "sync didn't stay on")
            # The Notebook's switch is in Settings → Sync, once: on, and it can be turned off.
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=settings&section=sync"})
            lima.send("Marionette:SetContext", {"value": "chrome"})
            time.sleep(2)
            shown = content(lima, """const box = document.querySelector('input[data-kind=notebook]');
              return { on: box?.checked, enabled: !!box && !box.disabled };""")
            results["settings"] = shown
            check(shown and shown.get("on") is True and shown.get("enabled") is True, f"Settings → Sync doesn't show the Notebook syncing: {shown}")
            # Data & Backup keeps Move a Notebook by hand and points to Sync, with no second switch.
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=data"})
            lima.send("Marionette:SetContext", {"value": "chrome"})
            time.sleep(2)
            data = content(lima, """return { twice: [...document.querySelectorAll('label')].some(l => l.textContent.includes('Sync the Notebook between your Macs')),
              link: document.querySelector('.notebook-sync-link')?.getAttribute('href') ?? null,
              move: [...document.querySelectorAll('button')].some(b => b.textContent === 'Export Notebook…') };""")
            results["data"] = data
            check(data and not data.get("twice") and data.get("move") and data.get("link") == "about:lima?view=settings&section=sync",
                  f"Settings → Data still has its own Notebook sync, or lost Move a Notebook: {data}")
        finally:
            lima.shut_down()

        check(not sync_dir.exists(), "nothing goes to iCloud Drive any more")
        sealed = b"".join(path.read_bytes() for path in base.glob("relay.db*"))
        check(len(sealed) > 1024, "the relay holds the note's history")
        check(b"castle" not in sealed and b"Lisbon" not in sealed and b"Trip" not in sealed, "the relay holds readable note text")

        # ---- Mac B: joins with the code, gets the note, edits it.
        lima = start(base / "mac-b", sync_dir)
        try:
            wrong = chrome(lima, "try { await LimaNotebookSync.enable('0000000000000000000000000Z'); return 'accepted'; } catch (error) { return String(error); }")
            check("doesn't match" in str(wrong), f"a wrong code wasn't refused: {wrong}")
            joined = chrome(lima, "return LimaNotebookSync.enable(args.code);", {"code": code})
            results["joinB"] = joined
            received = chrome(lima, 'return call("notes.get", { id: args.id }).catch(() => null);', {"id": note_id})
            check(bool(received) and received.get("markdown") == sent_markdown,
                  f"the second Mac didn't receive the note as written: {received and received.get('markdown')!r} vs {sent_markdown!r}")
            chrome(lima, """const n = await call("notes.get", { id: args.id });
              await call("notes.apply", { id: args.id, baseRevision: n.revision, author: "user", edits: [{ setMarkdown: { _0: n.markdown + "\\nAdded on the second Mac.\\n" } }] });
              await wait(2500); return true;""", {"id": note_id})
        finally:
            lima.shut_down()

        # ---- Mac A again: opening the Notebook brings the edit.
        lima = start(base / "mac-a-again", sync_dir, same_mac_as=base / "mac-a")
        try:
            pulled = chrome(lima, "return LimaNotebookSync.pull();")
            results["pullA"] = pulled
            final = chrome(lima, 'return (await call("notes.get", { id: args.id })).markdown;', {"id": note_id})
            results["final"] = final
            check("Added on the second Mac." in final and "the river" in final and final.count("the river") == 1,
                  f"the first Mac didn't get the second Mac's edit exactly once: {final!r}")
        finally:
            lima.shut_down()

    print(json.dumps(results, indent=2, ensure_ascii=False))
    if failures:
        print("\nFailed:\n" + "\n".join(failures))
        sys.exit(1)
    print("notebook sync: journal, merge, recovery and two-Mac sync passed")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "build/Lima.app").resolve())
