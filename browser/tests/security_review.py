#!/usr/bin/env python3
"""The Dec 9 security review's fixes, in packaged Lima.

The check proves:

- I-1: a website can't load Lima's page assets (resource://lima-ui: its
  scripts, icons and styles), so it can't tell Lima or its version apart,
  while about:lima loads the same assets;
- L-7: an about:lima page that tries to rewrite its address to Settings with
  history.replaceState (Gecko refuses that for about: addresses today) is
  still the page it loaded as: Settings-only methods, the Notebook sync code,
  opening an app by path and the sync files are refused, while the real
  Settings page keeps its own (and still can't name an app or a file);
- L-6: with release hardening on and Marionette driving the browser, the
  bridge runs only an isolated runtime (the test's own data and key, which
  is how every packaged check gets one) and, checked on every request, stops
  the runtime once the runtime isn't isolated any more.

    python3 browser/tests/security_review.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script

PAGE = b"""<!doctype html><meta charset="utf-8"><title>Probe</title><body><p>A website</p></body>"""


class Pages(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(PAGE)))
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *_):
        pass


# Run in the page: each lima-ui asset as an image, a stylesheet and a script.
PROBE = """
const done = arguments[arguments.length - 1];
const load = (tag, attrs) => new Promise(resolve => {
  const node = document.createElement(tag);
  node.onload = () => resolve("load");
  node.onerror = () => resolve("error");
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  setTimeout(() => resolve("timeout"), 8000);
  (document.head ?? document.documentElement).append(node);
});
(async () => {
  done({
    icon: await load("img", { src: "resource://lima-ui/icons/close.svg" }),
    mark: await load("img", { src: "resource://lima-ui/marks/lima-mark.svg" }),
    style: await load("link", { rel: "stylesheet", href: "resource://lima-ui/theme.css" }),
    script: document.location.protocol.startsWith("http") ? await load("script", { src: "resource://lima-ui/bundle.js" }) : "skipped",
  });
})();
"""

# Run in an about:lima page: what it may ask the runtime and the browser for.
ASK = """
const [replaceTo] = arguments; const done = arguments[arguments.length - 1];
const page = window.wrappedJSObject;
const wait = async (test, ms = 15000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = test(); if (value) return value; await new Promise(r => setTimeout(r, 100)); } return null; };
const outcome = promise => promise.then(() => "ok", error => `${error?.code ?? "error"}: ${error?.message ?? error}`);
(async () => {
  if (!await wait(() => page.lima)) return done({ error: "no window.lima" });
  let replaced = null;
  if (replaceTo) { try { page.history.replaceState(null, "", replaceTo); replaced = "replaced"; } catch (error) { replaced = String(error); } }
  const copy = value => page.JSON.parse(JSON.stringify(value ?? null));
  const request = (method, params) => outcome(page.lima.request(method, copy(params)));
  const browser = (kind, payload) => outcome(page.lima.browser(kind, copy(payload)));
  done({
    address: page.location.href, replaced,
    snapshots: await request("storage.snapshots"),
    connections: await request("mcp.access.connections"),
    openApp: await request("system.openApp", { path: "/Applications/Not Installed Here.app" }),
    syncCode: await request("notes.sync.code"),
    syncExport: await request("notes.sync.export", { path: "/tmp/lima-security-review.limanotebook", records: [] }),
    historyCode: await browser("noteHistory", { action: "code" }),
    notes: await request("notes.list"),
  });
})().catch(error => done({ error: String(error) }));
"""

BRIDGE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const { LimaRemoteControl } = ChromeUtils.importESModule("resource://lima/LimaRemoteControl.sys.mjs");
  const outcome = promise => promise.then(() => "ok", error => String(error?.message ?? error));
  Services.prefs.setBoolPref("lima.release.hardened", true);
  const result = { active: LimaRemoteControl.active(), isolated: LimaRemoteControl.isolated(), refusal: LimaRemoteControl.refusal() };
  result.isolatedHello = await outcome(LimaBridge.request("host.hello"));
  // The runtime stops being isolated (as if Lima had been started with
  // Marionette against your own data): the next request is refused and the
  // running runtime is stopped.
  const key = Services.env.get("LIMA_KEY_FILE");
  Services.env.set("LIMA_KEY_FILE", "");
  result.refusalAfter = LimaRemoteControl.refusal();
  result.afterHello = await outcome(LimaBridge.request("host.hello"));
  result.status = LimaBridge.status;
  Services.env.set("LIMA_KEY_FILE", key);
  Services.prefs.clearUserPref("lima.release.hardened");
  done(result);
})().catch(error => done({ error: String(error) }));
"""


def main(app):
    server = ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    site = f"http://127.0.0.1:{server.server_address[1]}/probe"
    failures = []
    with tempfile.TemporaryDirectory() as root:
        lima = Lima(app, Path(root))
        lima.start()
        try:
            # I-1: the same assets, from a website and from about:lima.
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": site})
            web = run_script(lima.send, "content", PROBE)
            print("website:", web)
            if any(value != "error" for value in web.values()):
                failures.append(f"I-1: a website loaded Lima's assets: {web}")
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=notes"})
            own = run_script(lima.send, "content", PROBE)
            print("about:lima:", own)
            if any(value not in ("load", "skipped") for value in own.values()):
                failures.append(f"I-1: about:lima couldn't load its own assets: {own}")

            # L-7: a Notes page that rewrote its address to Settings.
            disguised = run_script(lima.send, "content", ASK, ["about:lima?view=integrations"])
            print("notes page posing as Settings:", disguised)
            if "error" in disguised:
                failures.append(f"L-7: {disguised}")
            for name in ("snapshots", "connections", "openApp", "syncCode", "syncExport", "historyCode"):
                if not str(disguised.get(name, "")).startswith(("not_authorized", "browser:")) or disguised.get(name) == "ok":
                    failures.append(f"L-7: {name} from a disguised page: {disguised.get(name)}")
            if disguised.get("notes") != "ok":
                failures.append(f"L-7: ordinary Notes calls broke: {disguised.get('notes')}")

            # The real Settings page keeps its own methods, and still can't
            # name an app or a sync file.
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations"})
            settings = run_script(lima.send, "content", ASK, [None])
            print("Settings:", settings)
            if settings.get("snapshots") != "ok" or settings.get("connections") != "ok" or settings.get("historyCode") != "ok":
                failures.append(f"L-7: Settings lost its methods: {settings}")
            for name in ("openApp", "syncCode", "syncExport"):
                if not str(settings.get(name, "")).startswith("not_authorized"):
                    failures.append(f"L-7: {name} from Settings: {settings.get(name)}")

            # L-6, last: it stops this session's runtime.
            bridge = lima.run(BRIDGE)
            print("bridge under remote control:", bridge)
            if not bridge.get("active") or not bridge.get("isolated") or bridge.get("refusal") or bridge.get("isolatedHello") != "ok":
                failures.append(f"L-6: the isolated test runtime didn't run: {bridge}")
            if "remote control" not in str(bridge.get("refusalAfter")) or "remote control" not in str(bridge.get("afterHello")) \
                    or bridge.get("status") != "failed":
                failures.append(f"L-6: a runtime that isn't isolated kept running: {bridge}")
            lima.quit()
        finally:
            lima.shut_down()
            server.shutdown()
    if failures:
        print("\n".join(failures))
        return 1
    print("security review fixes: ok")
    return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app")))
