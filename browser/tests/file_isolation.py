#!/usr/bin/env python3
"""Risky file work runs in the sandboxed helper (E13), in packaged Lima.

The browser's document viewers hand files to `lima-host isolate`. The check
proves, through the packaged app's own helper:

- the helper reads the one file it's handed, and can't open another file,
  write, start a program or reach the network (even this Mac);
- a crashing, hanging or ballooning parse is stopped and reported in plain
  words, and the browser carries on (the next job works);
- the document viewer reads a ZIP through it, and a damaged archive is an
  error, not a crash;
- the runtime parses link-preview metadata through it (links.preview
  against a local page).

    python3 browser/tests/file_isolation.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import socket
import sys
import tempfile
import threading
import zipfile

from lima_fixture import Lima, run_script

PAGE = b'<!doctype html><html><head><title>Fallback</title><meta property="og:title" content="Isolated &amp; parsed"><meta name="description" content="Read in the sandbox"></head><body>hi</body></html>'


class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(PAGE)))
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *_):
        pass


SCRIPT = r"""
const done = arguments[arguments.length - 1];
const [secret, archive, damaged, port, preview] = arguments;
const { isolate, LimaIsolate } = ChromeUtils.importESModule("resource://lima/LimaIsolate.sys.mjs");
const { render } = ChromeUtils.importESModule("resource://lima/LimaDocuments.sys.mjs");
const attempt = async run => { try { return { ok: await run() }; } catch (error) { return { error: error.message }; } };
(async () => {
  const out = {};
  out.read = await attempt(() => isolate("probe.read", secret));
  out.open = await attempt(() => isolate("probe.open", archive, { path: secret }));
  out.home = await attempt(() => isolate("probe.open", archive, { path: Services.dirsvc.get("Home", Ci.nsIFile).path + "/Library/Preferences/.GlobalPreferences.plist" }));
  out.write = await attempt(() => isolate("probe.write", archive, { path: secret + ".written" }));
  out.written = await IOUtils.exists(secret + ".written");
  out.connect = await attempt(() => isolate("probe.connect", archive, { host: "127.0.0.1", port }));
  out.spawn = await attempt(() => isolate("probe.spawn", archive));
  out.crash = await attempt(() => isolate("probe.crash", archive));
  out.hang = await attempt(() => isolate("probe.hang", archive, {}, { seconds: 2 }));
  out.memory = await attempt(() => isolate("probe.memory", archive, {}, { seconds: 20, memoryMB: 300 }));
  out.after = await attempt(() => LimaIsolate.zipList(archive));
  out.viewer = await attempt(async () => (await render(archive)).entries.map(entry => entry.name));
  out.damaged = await attempt(() => render(damaged));
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  out.preview = await attempt(() => LimaBridge.request("notes.linkPreview", { url: preview, local: true }));
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""


def check(result, problems, test, message):
    if not test:
        problems.append(f"{message}: {json.dumps(result)[:2000]}")


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-isolation-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        root = Path(folder)
        files = root / "files"
        files.mkdir()
        secret = files / "secret.txt"
        secret.write_text("private words")
        archive = files / "bundle.zip"
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("a.txt", "hello")
            z.writestr("notes/b.md", "# Notes")
        damaged = files / "damaged.zip"
        damaged.write_bytes(archive.read_bytes()[:-30] + b"\0" * 30)
        listener = socket.socket()
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        lima = Lima(app, root)
        problems = []
        try:
            lima.start()
            r = run_script(lima.send, "chrome", SCRIPT, [str(secret), str(archive), str(damaged), listener.getsockname()[1],
                                                       f"http://127.0.0.1:{server.server_port}/page"])
            print(json.dumps(r, indent=1))
            if "error" in r and isinstance(r["error"], str):
                raise RuntimeError(r["error"])
            check(r, problems, r["read"].get("ok", {}).get("bytes") == len("private words"), "the helper should read the file it's handed")
            for key in ("open", "home", "write"):
                check(r, problems, r[key].get("ok", {}).get("opened") is False, f"the helper shouldn't {key} another file")
            check(r, problems, not r["written"], "nothing should be written")
            check(r, problems, r["connect"].get("ok", {}).get("connected") is False and r["connect"]["ok"].get("resolved") is False,
                  "the helper shouldn't reach the network or DNS")
            check(r, problems, r["spawn"].get("ok", {}).get("spawned") is False, "the helper shouldn't start programs")
            check(r, problems, "crashed" in r["crash"].get("error", ""), "a crash should be reported")
            check(r, problems, "took too long" in r["hang"].get("error", ""), "a hang should be stopped")
            check(r, problems, "too much memory" in r["memory"].get("error", ""), "a ballooning parse should be stopped")
            check(r, problems, len(r["after"].get("ok", [])) == 2, "the next job should work")
            check(r, problems, r["viewer"].get("ok") == ["a.txt", "notes/b.md"], "the viewer should list a ZIP through the helper")
            check(r, problems, "error" in r["damaged"], "a damaged archive should be an error")
            preview = r["preview"].get("ok") or {}
            check(r, problems, preview.get("title") == "Isolated & parsed" and preview.get("description") == "Read in the sandbox",
                  "link previews should be parsed in the helper")
        finally:
            lima.shut_down()
            listener.close()
        if problems:
            print("\n".join(problems))
            return 1
        print("file_isolation: ok")
        return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app")))
