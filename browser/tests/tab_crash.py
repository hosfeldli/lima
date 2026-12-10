#!/usr/bin/env python3
"""A crashed tab reloads by itself, once a minute at most (roadmap E15).

Kills the content process of the tab in front (SIGKILL, as a crash), and
checks that:
  - that tab reloads its page by itself, with the note "This page crashed
    and was reloaded";
  - a tab on another site (another process) is untouched;
  - Settings → Help's Diagnostics names the site, never the address;
  - a second crash within a minute leaves Zen's crashed page (Try Again)
    instead of reloading again.

  python3 browser/tests/tab_crash.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import signal
import sys
import tempfile
import threading
import time

from lima_fixture import Lima


class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        body = f"<title>Page {self.path}</title><p>{self.path}</p>".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


COMMON = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
const principal = Services.scriptSecurityManager.getSystemPrincipal();
(async () => { for (let i = 0; i < 200 && !window.limaAttached; i++) await wait(50); BODY })()
  .then(done, error => done({ error: String(error), stack: error.stack }));
"""

OPEN = r"""
const open = async (url, background) => {
  const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: background });
  if (!background) gBrowser.selectedTab = tab;
  for (let i = 0; i < 100 && (tab.linkedBrowser.currentURI.spec !== url || tab.hasAttribute("busy")); i++) await wait(50);
  await wait(300);
  return tab;
};
const other = await open(args.other, true);
const tab = await open(args.url, false);
window.limaCrashTab = tab;
window.limaOtherTab = other;
return { pid: tab.linkedBrowser.frameLoader?.remoteTab?.osPid, otherPid: other.linkedBrowser.frameLoader?.remoteTab?.osPid };
"""

AFTER = r"""
const tab = window.limaCrashTab;
const started = Date.now();
const { LimaTabCrash } = ChromeUtils.importESModule("resource://lima/LimaTabCrash.sys.mjs");
// Lima has noticed the crash.
for (let i = 0; i < 200 && LimaTabCrash.recent().length < args.crashes; i++) await wait(25);
let state = "";
for (let i = 0; i < 200; i++) {
  const uri = tab.linkedBrowser.documentURI?.spec ?? "";
  if (uri === args.url && !tab.hasAttribute("busy") && !tab.hasAttribute("crashed")) { state = "reloaded"; break; }
  if (uri.startsWith("about:tabcrashed") && i > 40) { state = "crashed page"; break; }
  await wait(50);
}
const toast = [...document.querySelectorAll("*")].some(node => node.childElementCount === 0 && /This page crashed and was reloaded/.test(node.textContent ?? ""));
const { LimaSpeed } = ChromeUtils.importESModule("resource://lima/LimaSpeed.sys.mjs");
const line = LimaSpeed.diagnostics().find(entry => entry.id === "tab-crashes");
const other = window.limaOtherTab;
return { state, ms: Date.now() - started, toast, line, documentURI: (tab.linkedBrowser.documentURI?.spec ?? "").slice(0, 40),
  pid: tab.linkedBrowser.frameLoader?.remoteTab?.osPid, otherAlive: other.linkedBrowser.currentURI.spec === args.other && !other.hasAttribute("crashed") };
"""


def chrome(lima, body, **args):
    value = lima.run_args(COMMON.replace("BODY", body), args)
    if isinstance(value, dict) and "error" in value:
        raise SystemExit(f"script failed: {value}")
    return value


def main():
    app = Path(sys.argv[1]).resolve()
    server = ThreadingHTTPServer(("127.0.0.1", 0), Site)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    url, other = f"http://127.0.0.1:{port}/private/path?q=secret", f"http://localhost:{port}/other"
    failures, report = [], {}
    with tempfile.TemporaryDirectory(prefix="lima-crash-", dir="/tmp") as temp:
        lima = Lima(app, Path(temp))
        lima.start()
        try:
            opened = chrome(lima, OPEN, url=url, other=other)
            if not opened["pid"] or opened["pid"] == opened["otherPid"]:
                raise SystemExit(f"expected two content processes: {opened}")
            os.kill(opened["pid"], signal.SIGKILL)
            first = chrome(lima, AFTER, url=url, other=other, crashes=1)
            report["first"] = first
            if first["state"] != "reloaded" or not first["toast"]:
                failures.append(f"the crashed tab didn't reload with its note: {first}")
            if not first["otherAlive"]:
                failures.append("a tab on another site was disturbed")
            if "127.0.0.1" not in first["line"]["detail"] or "/private" in first["line"]["detail"] or "secret" in first["line"]["detail"]:
                failures.append(f"Diagnostics should name the site only: {first['line']}")
            if not first["pid"]:
                raise SystemExit(f"no process after the reload: {first}")
            pid = chrome(lima, 'await wait(500); return window.limaCrashTab.linkedBrowser.frameLoader?.remoteTab?.osPid;')
            os.kill(pid, signal.SIGKILL)
            second = chrome(lima, AFTER, url=url, other=other, crashes=2)
            report["second"] = second
            if second["state"] != "crashed page":
                failures.append(f"a second crash within a minute should show the crashed page: {second}")
        finally:
            server.shutdown()
            lima.shut_down()
    print(json.dumps(report, indent=2))
    if failures:
        raise SystemExit("Tab crash:\n  " + "\n  ".join(failures))
    print("Tab crash: reloaded once with a note, site recorded, no loop.")


if __name__ == "__main__":
    main()
