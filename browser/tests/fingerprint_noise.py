#!/usr/bin/env python3
"""Fingerprint noise (H4) in packaged Lima.

A local page draws the same canvas and reports a hash of toDataURL() (which
Firefox's fingerprinting protection adds noise to) and of getImageData()
(which its default targets leave alone). The check proves:

- fingerprinting protection is on in regular windows by default;
- the same site reads the same canvas across reloads in one container;
- two containers read different canvases on the same site;
- ⌘K Reset Fingerprint Noise gives every site new noise;
- the site panel's Reset Fingerprint Noise changes only that site.

    python3 browser/tests/fingerprint_noise.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script

PAGE = b"""<!doctype html><title>fp</title><canvas id=c width=220 height=60></canvas><script>
const c = document.getElementById('c'); const x = c.getContext('2d');
x.fillStyle = '#f60'; x.fillRect(10, 10, 100, 30); x.fillStyle = '#069'; x.font = '18px sans-serif'; x.fillText('Lima fingerprint', 4, 40);
const hash = text => { let h = 0; for (let i = 0; i < text.length; i++) h = (h * 31 + (typeof text === 'string' ? text.charCodeAt(i) : text[i])) >>> 0; return h; };
document.title = 'fp:' + hash(c.toDataURL()) + ':' + hash(x.getImageData(0, 0, 220, 60).data);
</script>"""


class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(PAGE)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *_):
        pass


SCRIPT = r"""
const done = arguments[arguments.length - 1];
const [a, b] = arguments;
const win = Services.wm.getMostRecentWindow("navigator:browser");
const wait = async (test, ms = 15000) => { const s = Date.now(); while (Date.now() - s < ms) { const v = await test(); if (v) return v; await new Promise(r => setTimeout(r, 100)); } return null; };
const read = async (url, userContextId = 0, keep = false) => {
  const tab = win.gBrowser.addTrustedTab(url, { userContextId });
  win.gBrowser.selectedTab = tab;
  await wait(() => tab.linkedBrowser.contentTitle?.startsWith("fp:"));
  const [, data, pixels] = tab.linkedBrowser.contentTitle.split(":");
  if (!keep) win.gBrowser.removeTab(tab);
  return keep ? { data, pixels, tab } : { data, pixels };
};
const reload = async tab => {
  tab.linkedBrowser.reload();
  await new Promise(r => setTimeout(r, 300));
  await wait(() => tab.linkedBrowser.contentTitle?.startsWith("fp:") && !tab.linkedBrowser.webProgress.isLoadingDocument);
  return tab.linkedBrowser.contentTitle.split(":")[1];
};
(async () => {
  const out = { on: Services.prefs.getBoolPref("privacy.fingerprintingProtection", false) };
  const first = await read(a + "/page", 0, true);
  out.base = first.data;
  out.reload = await reload(first.tab);
  out.reloadAgain = await reload(first.tab);
  win.gBrowser.removeTab(first.tab);
  out.c1 = (await read(a + "/page", 1)).data;
  out.c2 = (await read(a + "/page", 2)).data;
  out.c1Again = (await read(a + "/page", 1)).data;
  out.pixels = [first.pixels, (await read(a + "/page", 1)).pixels];
  out.other = (await read(b + "/page")).data;
  // ⌘K Reset Fingerprint Noise: every site gets new noise.
  const { LimaSiteSecurity } = ChromeUtils.importESModule("resource://lima/LimaSiteSecurity.sys.mjs");
  const command = LimaSiteSecurity.commands().find(item => item.id === "fingerprint-reset");
  out.commandTitle = command?.title;
  out.notice = (await command.run({ win }))?.notice;
  out.afterAll = (await read(a + "/page")).data;
  out.otherAfterAll = (await read(b + "/page")).data;
  // The site panel's Reset Fingerprint Noise, on the second site only.
  const tab = (await read(b + "/page", 0, true)).tab;
  const panel = win.document.getElementById("zen-unified-site-data-panel");
  const shown = new Promise(r => panel.addEventListener("popupshown", r, { once: true }));
  win.gZenSiteDataPanel?.showPanel?.() ?? panel.openPopup(win.document.getElementById("identity-box") ?? win.document.documentElement);
  await Promise.race([shown, new Promise(r => setTimeout(r, 2000))]);
  await new Promise(r => setTimeout(r, 300));
  const button = win.document.getElementById("lima-site-fingerprint-reset");
  out.panelButton = !!button && !button.hidden;
  button?.doCommand();
  await new Promise(r => setTimeout(r, 400));
  await wait(() => tab.linkedBrowser.contentTitle?.startsWith("fp:") && !tab.linkedBrowser.webProgress.isLoadingDocument);
  out.toast = win.document.getElementById("lima-action-notice")?.textContent ?? "";
  out.otherAfterSite = tab.linkedBrowser.contentTitle.split(":")[1];
  win.gBrowser.removeTab(tab);
  out.firstAfterSite = (await read(a + "/page")).data;
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""


def check(result, problems, test, message):
    if not test:
        problems.append(f"{message}: {json.dumps(result)}")


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-fingerprint-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        a, b = f"http://127.0.0.1:{server.server_port}", f"http://localhost:{server.server_port}"
        lima = Lima(app, Path(folder))
        problems = []
        try:
            lima.start()
            r = run_script(lima.send, "chrome", SCRIPT, [a, b])
            print(json.dumps(r, indent=1))
            if "error" in r:
                raise RuntimeError(r["error"])
            check(r, problems, r["on"], "fingerprinting protection should be on by default")
            check(r, problems, r["base"] == r["reload"] == r["reloadAgain"], "the same site should read the same canvas across reloads")
            check(r, problems, r["c1"] == r["c1Again"], "a container should read the same canvas each time")
            check(r, problems, len({r["base"], r["c1"], r["c2"]}) == 3, "each container should read a different canvas")
            check(r, problems, r["pixels"][0] == r["pixels"][1], "getImageData isn't one of Firefox's default targets, so it stays the same")
            check(r, problems, r["commandTitle"] == "Reset Fingerprint Noise" and r["afterAll"] != r["base"] and r["otherAfterAll"] != r["other"],
                  "⌘K Reset Fingerprint Noise should give every site new noise")
            check(r, problems, r["panelButton"] and r["otherAfterSite"] != r["otherAfterAll"] and r["firstAfterSite"] == r["afterAll"],
                  "the site panel's reset should change only that site")
            check(r, problems, "New fingerprint noise for localhost" in r["toast"], "the reset should say so")
        finally:
            lima.shut_down()
        if problems:
            print("\n".join(problems))
            return 1
        print("fingerprint_noise: ok")
        return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app")))
