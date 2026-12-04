#!/usr/bin/env python3
"""Crash recovery: Lima killed mid-work loses nothing it said was done.

  1. Note editing: words typed in the Notebook, then Lima and its runtime are
     killed (SIGKILL, no chance to save). After relaunch the note has every
     word that was typed before the autosave moment.
  2. Bulk tab operations: Clear All of 200 tabs, then a kill right after it
     reports. After relaunch every one of the 200 pages is either open or in
     Browsing Rewind, and Undo-from-Rewind (restore) brings the batch back.
  3. Runtime termination: only the runtime is killed while you type. The
     editor says it couldn't save, retries on its own, and the words reach
     disk once the runtime is back; Lima keeps working.

  python3 browser/tests/crash_recovery.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import threading
import time

from lima_fixture import Lima


class Pages(BaseHTTPRequestHandler):
    def do_GET(self):
        body = f"<title>Page {self.path}</title><p>{self.path}</p>".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


CHROME = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
(async () => {
  for (let i = 0; i < 160 && !(window.limaAttached && document.querySelector(".lima-tabs-bar-clear")); i++) await wait(100);
  await gZenWorkspaces.promiseInitialized;
  BODY
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

CONTENT = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const page = window.wrappedJSObject ?? window;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => { BODY })().then(done, error => done({ error: String(error), stack: error.stack }));
"""


def descendants(pid):
    rows = subprocess.check_output(["ps", "-axo", "pid=,ppid=,comm="], text=True).splitlines()
    table = [(int(a), int(b), c) for a, b, c in (row.split(None, 2) for row in rows if len(row.split(None, 2)) == 3)]
    own = {pid}
    while True:
        grown = own | {child for child, parent, _ in table if parent in own}
        if grown == own:
            return [(p, name) for p, _, name in table if p in own]
        own = grown


def kill_all(lima):
    for pid, _ in descendants(lima.process.pid):
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    lima.process.wait(timeout=30)
    lima.connection.close()
    time.sleep(1)


def runtime_pids(lima):
    return [pid for pid, name in descendants(lima.process.pid) if "lima-host" in name]


class Session:
    def __init__(self, lima):
        self.lima = lima

    def chrome(self, body, **args):
        result = self.lima.run_args(CHROME.replace("BODY", body), args)
        if isinstance(result, dict) and result.get("error"):
            raise RuntimeError(result)
        return result

    def content(self, body, **args):
        self.lima.send("Marionette:SetContext", {"value": "content"})
        result = self.lima.send("WebDriver:ExecuteAsyncScript", {"script": CONTENT.replace("BODY", body), "args": [args], "newSandbox": True})["value"]
        if isinstance(result, dict) and result.get("error"):
            raise RuntimeError(result)
        return result

    def open_note(self, note_id):
        self.lima.send("Marionette:SetContext", {"value": "content"})
        handles = self.lima.send("WebDriver:GetWindowHandles", {})
        handles = handles.get("value", handles) if isinstance(handles, dict) else handles
        self.lima.send("WebDriver:SwitchToWindow", {"handle": handles[-1]})
        self.lima.send("WebDriver:Navigate", {"url": f"about:lima?note={note_id}"})
        ready = self.content("""
          for (let i = 0; i < 150; i++) { if (document.querySelector(".ProseMirror") && page.limaNoteEditor) return true; await wait(100); }
          return false;""")
        if not ready:
            raise RuntimeError("the note didn't open")
        self.content("""
          const editor = page.limaNoteEditor, PM = page.LimaProseMirror;
          editor.focus();
          editor.view.dispatch(editor.view.state.tr.setSelection(PM.Selection.atEnd(editor.view.state.doc)));
          return true;""")

    def type(self, text):
        actions = []
        for char in text:
            actions += [{"type": "keyDown", "value": char}, {"type": "keyUp", "value": char}]
        self.lima.send("Marionette:SetContext", {"value": "content"})
        self.lima.send("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "keyboard", "actions": actions}]})
        self.lima.send("WebDriver:ReleaseActions", {})

    def note(self, note_id):
        return self.chrome('return await LimaBridge.request("notes.get", { id: args.id });', id=note_id)


def main(app):
    server = ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    failures, results = [], {}
    with tempfile.TemporaryDirectory(prefix="lima-crash-", dir="/tmp") as folder:
        root = Path(folder)
        lima = Lima(app, root)
        try:
            # 1. Killed while editing a note.
            lima.start()
            session = Session(lima)
            session.chrome('await LimaBridge.request("pages.setPref", { key: "notesEditor", value: "structured" }); return true;')
            note = session.chrome('return await LimaBridge.request("notes.create", { title: "Crash draft", markdown: "Before the crash.\\n" });')
            session.open_note(note["id"])
            session.type(" typed words survive")
            time.sleep(1.5)  # past the 300 ms autosave and its idle wait
            kill_all(lima)
            lima.start()
            session = Session(lima)
            saved = session.note(note["id"])["markdown"]
            results["noteAfterKill"] = saved
            if "typed words survive" not in saved:
                failures.append(f"note editing: typed words were lost ({saved!r})")

            # 2. Killed right after Clear All of 200 tabs.
            cleared = session.chrome(r"""
              const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
              const principal = Services.scriptSecurityManager.getSystemPrincipal();
              const urls = [];
              for (let i = 0; i < 200; i++) {
                const url = `${args.base}/crash/${i}`;
                const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, createLazyBrowser: true, inBackground: true, skipAnimation: true });
                tab.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
                urls.push(url);
              }
              await wait(500);
              const result = await LimaTabCleanup.clear(window);
              return { id: result.id, closed: result.closed, urls };
            """, base=base)
            kill_all(lima)
            lima.start()
            session = Session(lima)
            after = session.chrome(r"""
              const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
              await wait(1500);
              const open = new Set([...gBrowser.tabs].map(tab => tabURL(tab)));
              const records = await LimaBridge.request("browsing.list", { limit: 2000 });
              const rewound = new Set(records.filter(entry => entry.groupId === args.id).map(entry => entry.url));
              const missing = args.urls.filter(url => !open.has(url) && !rewound.has(url));
              const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
              const restored = await LimaTabCleanup.restoreCleared(window, args.id);
              return { closed: args.closed, reopenedBySession: args.urls.filter(url => open.has(url)).length, inRewind: rewound.size,
                missing: missing.length, restored: restored?.restored ?? 0 };
            """, id=cleared["id"], closed=cleared["closed"], urls=cleared["urls"])
            results["clearAllAfterKill"] = after
            if after["closed"] != 200 or after["missing"]:
                failures.append(f"Clear All: {after['missing']} of 200 pages are neither open nor in Browsing Rewind ({after})")
            if after["inRewind"] == 200 and after["restored"] < 200 - after["reopenedBySession"]:
                failures.append(f"Clear All: restoring the batch after the crash brought back {after['restored']}")
            if after["reopenedBySession"]:
                failures.append(f"Clear All: {after['reopenedBySession']} cleared tabs came back as open tabs after the crash")

            # 3. Only the runtime dies while you type.
            session.chrome("for (const tab of [...gBrowser.tabs].slice(1)) gBrowser.removeTab(tab); return true;")
            session.open_note(note["id"])
            for pid in runtime_pids(lima):
                os.kill(pid, signal.SIGKILL)
            time.sleep(0.5)
            session.type(" and after the runtime")
            deadline, saved = time.monotonic() + 20, ""
            while time.monotonic() < deadline:
                time.sleep(0.5)
                try:
                    saved = session.note(note["id"])["markdown"]
                except RuntimeError:
                    continue
                if "after the runtime" in saved:
                    break
            results["noteAfterRuntimeKill"] = saved
            results["runtimeBack"] = bool(runtime_pids(lima))
            if "after the runtime" not in saved:
                failures.append(f"runtime termination: the words typed meanwhile never saved ({saved!r})")
            listing = session.chrome('return (await LimaBridge.request("notes.list")).length;')
            if not listing:
                failures.append("runtime termination: the Notebook didn't answer afterwards")
        except Exception:
            if (root / "browser.log").exists():
                sys.stderr.write((root / "browser.log").read_text(errors="replace")[-6000:])
            raise
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None and lima.process.poll() is None:
                lima.shut_down()
    print(json.dumps(results, indent=2))
    if failures:
        raise SystemExit("Crash recovery failed:\n  " + "\n  ".join(failures))
    print("Crash recovery: nothing was lost.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
