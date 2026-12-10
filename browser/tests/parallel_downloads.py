#!/usr/bin/env python3
"""Parallel, resumable downloads in packaged Lima (roadmap G3).

A local server sends a 24 MB file at 3 MB/s per connection (a held-back
link) and honours byte ranges with an ETag. Downloads start the way you
start one, from a page, and Lima's Downloads list must end with the right
file (SHA-256) each time:

  1. ranges: the file arrives as 4 range requests, in parallel, and is
     measurably faster than the same file over one connection (Lima's
     parallel downloads turned off);
  2. resume: every range's first connection drops after 1 MB, and the Mac
     "wakes" (wake_notification) while they wait: each range resumes from
     where it stopped (If-Range with the ETag) instead of starting over;
  3. fallback: a server without ranges, and one whose file changes between
     requests (it answers If-Range with the whole file), download normally
     over one connection;
  4. private windows are never fetched in ranges.

  python3 browser/tests/parallel_downloads.py build/Lima.app
"""
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import sys
import tempfile
import threading
import time

from lima_fixture import Lima

SIZE = 24 * 1024 * 1024
RATE = 3 * 1024 * 1024  # bytes per second per connection
DATA = bytes((i * 7919 + (i >> 11)) & 0xFF for i in range(SIZE))
DIGEST = hashlib.sha256(DATA).hexdigest()
LOG = []
DROPPED = set()
LOCK = threading.Lock()


class Files(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        path, _, query = self.path.partition("?")
        name = path.strip("/")
        ranged = name in ("ranges", "flaky", "changing", "private")
        etag = '"v1"' if name != "changing" else f'"v{len(LOG)}"'
        header = self.headers.get("Range")
        if_range = self.headers.get("If-Range")
        with LOCK:
            LOG.append({"name": name, "query": query, "range": header, "ifRange": if_range})
        start, end, status = 0, SIZE - 1, 200
        match = re.match(r"bytes=(\d+)-(\d*)$", header or "")
        if ranged and match and (if_range is None or if_range == etag):
            start = int(match.group(1))
            end = int(match.group(2)) if match.group(2) else SIZE - 1
            status = 206
        self.send_response(status)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Disposition", f'attachment; filename="{name}-{query or "0"}.bin"')
        self.send_header("Content-Length", str(end - start + 1))
        if ranged:
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("ETag", etag)
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{SIZE}")
        self.end_headers()
        # A dropped connection: the flaky file's first try of each range stops after 1 MB.
        drop_at = None
        if name == "flaky" and status == 206:
            with LOCK:
                if start % (SIZE // 4) == 0 and start not in DROPPED:
                    DROPPED.add(start)
                    drop_at = start + 1024 * 1024
        sent, began = start, time.monotonic()
        chunk = 64 * 1024
        try:
            while sent <= end:
                if drop_at is not None and sent >= drop_at:
                    self.connection.shutdown(2)
                    self.close_connection = True
                    return
                piece = DATA[sent:min(end + 1, sent + chunk)]
                self.wfile.write(piece)
                sent += len(piece)
                ahead = (sent - start) / RATE - (time.monotonic() - began)
                if ahead > 0:
                    time.sleep(ahead)
        except (BrokenPipeError, ConnectionResetError, OSError):
            self.close_connection = True

    def log_message(self, *_):
        pass


DOWNLOAD = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
(async () => {
  for (let i = 0; i < 200 && !window.limaAttached; i++) await new Promise(r => window.setTimeout(r, 50));
  const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
  const { LimaParallelDownloads } = ChromeUtils.importESModule("resource://lima/LimaParallelDownloads.sys.mjs");
  Services.prefs.setBoolPref("browser.download.useDownloadDir", true);
  Services.prefs.setIntPref("browser.download.folderList", 2);
  Services.prefs.setStringPref("browser.download.dir", args.folder);
  Services.prefs.setBoolPref("browser.download.always_ask_before_handling_new_types", false);
  Services.prefs.setBoolPref("browser.download.start_downloads_in_tmp_dir", false);
  Services.prefs.setBoolPref("lima.downloads.parallel.enabled", args.parallel);
  await LimaParallelDownloads.start();
  const list = await Downloads.getList(Downloads.ALL);
  const before = new Set(await list.getAll());
  const started = Date.now();
  let win = window;
  if (args.private) {
    win = OpenBrowserWindow({ private: true });
    await new Promise(r => win.addEventListener("load", r, { once: true }));
    for (let i = 0; i < 100 && !win.gBrowser; i++) await new Promise(r => window.setTimeout(r, 50));
  }
  win.gBrowser.addTab(args.url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: false });
  let woke = false;
  for (let i = 0; i < 1200; i++) {
    const added = (await list.getAll()).filter(d => !before.has(d) && d.target.path.includes(args.leaf));
    const finished = added.find(d => d.succeeded);
    if (finished) {
      const status = LimaParallelDownloads.status();
      if (args.private) win.close();
      return { ms: Date.now() - started, path: finished.target.path,
        recent: status.recent.slice(-1)[0] ?? null, inList: added.length,
        failed: added.filter(d => d.error).length };
    }
    if (added.length && added.every(d => d.stopped && !d.succeeded && d.error)) return { error: `download failed: ${added[0].error.message}` };
    // Stand in for the Mac waking while ranges wait to retry.
    if (args.wakeAfterMs && !woke && Date.now() - started > args.wakeAfterMs) {
      woke = true;
      Services.obs.notifyObservers(null, "wake_notification");
    }
    await new Promise(r => window.setTimeout(r, 100));
  }
  return { error: "timed out", status: LimaParallelDownloads.status() };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""


def download(lima, base, folder, name, query, parallel=True, private=False, wake_after_ms=0):
    with LOCK:
        LOG.clear()
    result = lima.run_args(DOWNLOAD, {"url": f"{base}/{name}?{query}", "leaf": f"{name}-{query}", "folder": str(folder),
                                      "parallel": parallel, "private": private, "wakeAfterMs": wake_after_ms})
    if not isinstance(result, dict) or "error" in result:
        raise SystemExit(f"{name}: {result}")
    data = Path(result["path"]).read_bytes()
    result["sha256ok"] = hashlib.sha256(data).hexdigest() == DIGEST
    with LOCK:
        result["requests"] = [dict(entry) for entry in LOG if entry["name"] == name]
    return result


def main():
    app = Path(sys.argv[1]).resolve()
    server = ThreadingHTTPServer(("127.0.0.1", 0), Files)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    report, failures = {}, []
    with tempfile.TemporaryDirectory(prefix="lima-downloads-", dir="/tmp") as temp:
        root = Path(temp)
        folder = root / "downloads"
        folder.mkdir()
        (root / "lima").mkdir()
        lima = Lima(app, root / "lima")
        lima.start()
        try:
            single = download(lima, base, folder, "ranges", "single", parallel=False)
            parallel = download(lima, base, folder, "ranges", "parallel")
            ranges = [entry for entry in parallel["requests"] if entry["range"]]
            report["oneConnectionMs"], report["parallelMs"] = single["ms"], parallel["ms"]
            report["speedup"] = round(single["ms"] / parallel["ms"], 2)
            report["parallelRanges"] = len(ranges)
            if not (single["sha256ok"] and parallel["sha256ok"]):
                failures.append("a downloaded file doesn't match")
            if len(ranges) < 4 or any(entry["ifRange"] != '"v1"' for entry in ranges):
                failures.append(f"expected 4 range requests with If-Range: {parallel['requests']}")
            if report["speedup"] < 1.8:
                failures.append(f"parallel isn't faster: {single['ms']} ms vs {parallel['ms']} ms")
            if parallel["inList"] != 1 or parallel["failed"]:
                failures.append(f"the Downloads list should show one finished download: {parallel}")

            flaky = download(lima, base, folder, "flaky", "resume", wake_after_ms=600)
            starts = sorted(int(re.match(r"bytes=(\d+)", entry["range"]).group(1)) for entry in flaky["requests"] if entry["range"])
            segment = SIZE // 4
            resumed = [start for start in starts if start % segment != 0]
            report["flakyRequests"], report["resumedRanges"], report["flakyMs"] = len(flaky["requests"]), len(resumed), flaky["ms"]
            if not flaky["sha256ok"]:
                failures.append("the resumed file doesn't match")
            # Resumed from what reached the disk (up to 1 MB), not from the range's start.
            if len(resumed) < 4 or any(start % segment < 256 * 1024 for start in resumed):
                failures.append(f"ranges didn't resume where they stopped: {starts}")
            if flaky["ms"] > 9000:
                failures.append(f"resuming waited for its back-off instead of the wake ({flaky['ms']} ms)")

            plain = download(lima, base, folder, "plain", "fallback")
            changing = download(lima, base, folder, "changing", "fallback")
            report["plainRequests"], report["changingOutcome"] = len(plain["requests"]), (changing["recent"] or {}).get("outcome")
            if not (plain["sha256ok"] and changing["sha256ok"]):
                failures.append("a fallback download doesn't match")
            if any(entry["range"] for entry in plain["requests"]) or len(plain["requests"]) != 1:
                failures.append(f"a server without ranges got range requests: {plain['requests']}")
            if report["changingOutcome"] != "fallback":
                failures.append(f"a file that changed should fall back to one connection: {changing}")

            private = download(lima, base, folder, "private", "window", private=True)
            report["privateRanges"] = sum(1 for entry in private["requests"] if entry["range"])
            if not private["sha256ok"] or report["privateRanges"]:
                failures.append(f"a private window's download used ranges: {private['requests']}")
        finally:
            server.shutdown()
            lima.shut_down()
    print(json.dumps(report, indent=2))
    if failures:
        raise SystemExit("Parallel downloads:\n  " + "\n  ".join(failures))
    print("Parallel downloads: ranges, resume, fallback and private windows all right.")


if __name__ == "__main__":
    main()
