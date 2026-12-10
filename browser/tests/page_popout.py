#!/usr/bin/env python3
"""Pop Out This Part (J6) on local pages: the picker (hover outlines, Esc
cancels, a click chooses), then a popout window with a second, live view of
the page in the same container, clipped to the part. A counter in the part
keeps counting in the popout, signed-in state carries over, the part stays
in place when the page relays out above it, the window zooms to fit, and a
page that can't load twice falls back to pictures of the tab.

  python3 browser/tests/page_popout.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima

COUNTER = b"""<!doctype html><title>Counter</title>
<body style="margin:0;font:16px system-ui">
<header id="intro" style="height:300px;background:#eee">Intro</header>
<div class="card" style="margin:40px;width:260px;padding:12px;border:1px solid #ccc">
  <h2>Live count</h2><span id="count">0</span> <span id="who">?</span>
</div>
<div style="height:3000px"></div>
<script>
  let n = 0;
  setInterval(() => { document.getElementById("count").textContent = String(++n); }, 200);
  document.getElementById("who").textContent = (document.cookie.match(/who=(\\w+)/) || [, "guest"])[1];
  setTimeout(() => { const banner = document.createElement("div"); banner.id = "banner"; banner.style.height = "120px";
    banner.textContent = "Banner"; document.body.prepend(banner); }, 6000);
</script>"""


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        cookies = self.headers.get("Cookie", "")
        headers = []
        if self.path.startswith("/login"):
            body = b"<!doctype html><title>Signed in</title><p>Signed in"
            headers.append(("Set-Cookie", "who=Ada; Path=/"))
        elif self.path.startswith("/counter"):
            body = COUNTER
        elif self.path.startswith("/once"):
            # A result page: the part is there only the first time.
            seen = "seen=1" in cookies
            body = (b"<!doctype html><title>Once</title><body style='margin:0'><div style='height:200px'>Top</div>"
                    + (b"" if seen else b"<div id='secret' style='width:200px;height:80px;background:#9c6'>Result 4521</div>")
                    + b"<div style='height:2000px'></div>")
            headers.append(("Set-Cookie", "seen=1; Path=/"))
        else:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


SCRIPT = r"""
const [base] = arguments;
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (test, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(100)) { const value = await test(); if (value) return value; } return test(); };
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const { LimaPageParts, actorOf } = ChromeUtils.importESModule("resource://lima/LimaPageParts.sys.mjs");
  const { LimaPagePopout } = ChromeUtils.importESModule("resource://lima/LimaPagePopout.sys.mjs");
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  const { ContextualIdentityService } = ChromeUtils.importESModule("moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs");
  const result = {};
  globalThis.limaPopouts = () => LimaPagePopout.list().map(item => ({ ...item.describe(), at: item.browser?.currentURI?.spec, doc: item.browser?.browsingContext?.currentWindowGlobal?.documentURI?.spec }));
  setTimeout(() => done({ error: "timed out", partial: result, opening: LimaPagePopout.lastOpening ? { ready: LimaPagePopout.lastOpening.win?.document?.readyState, uri: LimaPagePopout.lastOpening.win?.document?.documentURI, mode: LimaPagePopout.lastOpening.mode } : null, popouts: (globalThis.limaPopouts?.() ?? []) }), 110000);
  await until(() => document.getElementById("lima-page-popout"));
  result.menu = document.getElementById("lima-page-popout")?.parentNode?.id === "lima-page-send-list";
  result.command = !!LimaCommands.get("page-popout");
  const work = ContextualIdentityService.create("Popout Work", "briefcase", "blue").userContextId;
  const open = async url => {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), userContextId: work });
    gBrowser.selectedTab = tab;
    await until(() => tab.linkedBrowser.currentURI.spec === url && !tab.linkedBrowser.webProgress?.isLoadingDocument && actorOf(tab.linkedBrowser));
    await wait(400);
    return tab;
  };
  const login = await open(`${base}/login`);
  gBrowser.removeTab(login);
  const tab = await open(`${base}/counter`);
  const browser = tab.linkedBrowser;
  const at = async selector => (await actorOf(browser).sendQuery("part:locate", { part: { selector } })).rect;
  const mouse = (type, x, y) => actorOf(browser).sendQuery("test:mouse", { type, x, y });

  // Esc cancels the picker.
  const cancelled = LimaPageParts.pick(browser);
  await wait(300);
  await actorOf(browser).sendQuery("test:key", { key: "Escape" });
  result.escCancels = (await cancelled) === null;

  // Hover outlines, a click chooses: the counter.
  const popping = LimaPageParts.popOut(window, browser);
  await wait(300);
  const rect = await at("#count");
  const [x, y] = [rect.x + rect.width / 2, rect.y + rect.height / 2];
  await mouse("mousemove", x, y);
  await wait(150);
  result.outline = await actorOf(browser).sendQuery("part:read", { part: { selector: "[data-lima-picker][style*='display: block']", tag: "div" }, wait: 0 }).then(answer => answer.found);
  await mouse("mousedown", x, y);
  await mouse("mouseup", x, y);
  result.step = "picking";
  const popout = await popping;
  result.step = "popped";
  result.picked = popout?.part?.selector;
  result.pickerGone = !(await actorOf(browser).sendQuery("part:read", { part: { selector: "[data-lima-picker]", tag: "div" }, wait: 0 })).found;
  await until(() => popout.mode === "live", 20000);
  const read = async selector => (await actorOf(popout.browser).sendQuery("part:read", { part: { selector }, wait: 2000 })).text;
  result.step = "live";
  const first = Number(await read("#count"));
  await wait(1200);
  const second = Number(await read("#count"));
  result.counting = { first, second };
  result.signedIn = await read("#who");
  // The page relays out above the part (a banner at 6 s): the view follows.
  const before = { ...popout.rect };
  await until(() => Math.abs(popout.rect.y - before.y) > 50, 12000);
  result.relayout = { before: before.y, after: popout.rect.y, updates: popout.updates };
  result.state = popout.describe();
  // Zoom to fit, and actual size.
  popout.win.resizeTo(520, 260);
  await wait(500);
  result.fitZoom = popout.zoom;
  popout.setFit(false);
  result.actualZoom = popout.zoom;
  popout.setFit(true);
  result.windowType = popout.win.document.documentElement.getAttribute("windowtype");
  const flags = popout.win.docShell.treeOwner.QueryInterface(Ci.nsIInterfaceRequestor).getInterface(Ci.nsIAppWindow).chromeFlags;
  result.alwaysOnTop = !!(flags & Ci.nsIWebBrowserChrome.CHROME_ALWAYS_ON_TOP);

  // A page that can't load twice: pictures of the tab instead.
  const once = await open(`${base}/once`);
  const onceBrowser = once.linkedBrowser;
  const secret = (await actorOf(onceBrowser).sendQuery("part:locate", { part: { selector: "#secret" } })).rect;
  const snapping = LimaPageParts.popOut(window, onceBrowser);
  await wait(300);
  const sx = secret.x + 20, sy = secret.y + 20;
  await actorOf(onceBrowser).sendQuery("test:mouse", { type: "mousemove", x: sx, y: sy });
  await actorOf(onceBrowser).sendQuery("test:mouse", { type: "mousedown", x: sx, y: sy });
  await actorOf(onceBrowser).sendQuery("test:mouse", { type: "mouseup", x: sx, y: sy });
  result.step = "snap-picking";
  const snap = await snapping;
  result.step = "snapping";
  await until(() => snap.mode === "snapshot" && snap.updates > 0, 30000);
  result.snapshot = { mode: snap.mode, updates: snap.updates, canvas: !!snap.canvas && snap.canvas.width > 0 };
  result.open = LimaPagePopout.list().length;
  LimaPagePopout.closeAll();
  await wait(500);
  result.closed = LimaPagePopout.list().length;
  return result;
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""


def main(app):
    server = ThreadingHTTPServer(("127.0.0.1", 0), Page)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    with tempfile.TemporaryDirectory(prefix="lima-popout-", dir="/tmp") as directory:
        root = Path(directory)
        lima = Lima(app, root)
        try:
            lima.start()
            result = lima.run_args(SCRIPT, base)
            problems = []
            if result.get("error"):
                raise RuntimeError(json.dumps(result, indent=2))
            if not (result.get("menu") and result.get("command")):
                problems.append("menu item and ⌘K command")
            if not result.get("escCancels"):
                problems.append("Esc cancels the picker")
            if not result.get("outline") or not result.get("pickerGone"):
                problems.append("hover outline, removed after choosing")
            if result.get("picked") != "#count":
                problems.append("click chooses the part under the pointer")
            counting = result.get("counting", {})
            if not counting.get("second", 0) > counting.get("first", 0) >= 0:
                problems.append("the counter keeps counting in the popout")
            if result.get("signedIn") != "Ada":
                problems.append("signed-in state (the same container) carries over")
            state = result.get("state", {})
            if state.get("mode") != "live" or not state.get("userContextId") or "translate(" not in state.get("transform", ""):
                problems.append("a live, clipped view in the same container")
            relayout = result.get("relayout", {})
            if not relayout.get("after", 0) - relayout.get("before", 0) > 100:
                problems.append("the part stays in place when the page relays out")
            if not (result.get("fitZoom", 0) > 1 and result.get("actualZoom") == 1):
                problems.append("zoom to fit and actual size")
            if result.get("windowType") != "lima:popout" or result.get("alwaysOnTop") is not True:
                problems.append("an always-on-top popout window")
            snapshot = result.get("snapshot", {})
            if snapshot.get("mode") != "snapshot" or not snapshot.get("canvas"):
                problems.append("pictures of the tab when the page can't load twice")
            if result.get("open") != 2 or result.get("closed") != 0:
                problems.append("popouts close")
            if problems:
                raise RuntimeError(f"{problems}: {json.dumps(result, indent=2)}")
            print(json.dumps(result, indent=2))
        except Exception:
            if (root / "browser.log").exists():
                sys.stderr.write((root / "browser.log").read_text(errors="replace")[-6000:])
            raise
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
            server.shutdown()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
