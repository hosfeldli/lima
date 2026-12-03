#!/usr/bin/env python3
"""A page's pop-ups open in Glance (LimaGlanceLinks): window.open, a sized
sign-in pop-up and a pop-up opened without a click each open in Glance over
the page, never as a new window or an Essential, and the pop-up can still
post back to window.opener and close itself. ⌘-click still opens a
background tab.

  python3 browser/tests/glance_popups.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import sys
import tempfile
import threading
import time

from lima_fixture import Lima, run_script

OPENER = """<!doctype html><meta charset="utf-8"><title>Opener</title>
<style>body{margin:0} .b{position:absolute;left:0;width:300px;height:60px;display:block}</style>
<a class="b" style="top:0" id="blank" href="/child?via=blank" target="_blank">blank</a>
<button class="b" style="top:80px" id="open" onclick="window.open('/child?via=open')">open</button>
<button class="b" style="top:160px" id="popup" onclick="window.open('/child?via=popup&close', 'signin', 'width=500,height=600')">popup</button>
<script>
addEventListener("message", event => { document.title = "Opener got " + event.data; });
if (location.search.includes("auto")) setTimeout(() => window.open('/child?via=auto'), 300);
</script>"""

CHILD = """<!doctype html><meta charset="utf-8"><title>Child</title><p>Child page</p>
<script>
document.title = "Child " + (window.opener ? "with opener" : "alone");
if (window.opener) window.opener.postMessage(location.search, "*");
if (location.search.includes("close")) setTimeout(() => window.close(), 600);
</script>"""


class Pages(BaseHTTPRequestHandler):
    def do_GET(self):
        body = (CHILD if self.path.startswith("/child") else OPENER).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


SETUP = """
const [kind, url] = arguments; const done = arguments[arguments.length - 1];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (const tab of [...gBrowser.tabs]) if (tab.hasAttribute("zen-glance-tab")) gBrowser.removeTab(tab, { animate: false });
  await wait(300);
  const keep = gBrowser.selectedTab;
  const tab = gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  if (kind === "essential") gZenPinnedTabManager.addToEssentials(tab);
  gBrowser.selectedTab = tab;
  for (const other of [...gBrowser.tabs]) {
    if (other !== tab && !other.hasAttribute("zen-empty-tab") && (other.hasAttribute("zen-essential") || !other.pinned)) {
      gBrowser.removeTab(other, { animate: false });
    }
  }
  await wait(1200);
  window.limaProbeEssentials = document.querySelectorAll(".tabbrowser-tab[zen-essential]").length;
  done(String(tab.linkedBrowser.browserId));
})();
"""

DESCRIBE = """
const done = arguments[arguments.length - 1];
// The page the test opened last.
const opener = gBrowser.tabs.filter(tab => tab.linkedBrowser.currentURI.spec.includes("/opener")).sort((a, b) => b.linkedBrowser.browserId - a.linkedBrowser.browserId)[0];
done({
  tabs: [...gBrowser.tabs].filter(tab => !tab.hasAttribute("zen-empty-tab")).map(tab => ({ url: tab.linkedBrowser.currentURI.spec.replace(/^http:\\/\\/[^/]+/, ""),
    title: tab.label, glance: tab.hasAttribute("zen-glance-tab"), essential: tab.hasAttribute("zen-essential"), selected: tab.selected })),
  essentials: document.querySelectorAll(".tabbrowser-tab[zen-essential]").length,
  essentialsBefore: window.limaProbeEssentials,
  windows: [...Services.wm.getEnumerator("navigator:browser")].length,
  openerTitle: opener?.label ?? null,
});
"""


def handles(send):
    value = send("WebDriver:GetWindowHandles", {})
    return set(value if isinstance(value, list) else value.get("value", []))


def open_page(lima, kind, url, switch=True):
    send = lima.send
    send("Marionette:SetContext", {"value": "content"})
    known = handles(send)
    browser_id = run_script(send, "chrome", SETUP, [kind, url])
    if not switch:
        return
    send("Marionette:SetContext", {"value": "content"})
    current = handles(send)
    handle = browser_id if browser_id in current else (current - known).pop()
    send("WebDriver:SwitchToWindow", {"handle": handle})


def click(lima, selector, meta=False):
    send = lima.send
    element = send("WebDriver:FindElement", {"using": "css selector", "value": selector})["value"]
    if not meta:
        send("WebDriver:ElementClick", {"id": next(iter(element.values()))})
        return
    reference = {"element-6066-11e4-a52e-4f735466cecf": next(iter(element.values()))}
    send("WebDriver:PerformActions", {"actions": [
        {"type": "key", "id": "keys", "actions": [{"type": "keyDown", "value": ""}, {"type": "pause", "duration": 0},
                                                  {"type": "pause", "duration": 0}, {"type": "keyUp", "value": ""}]},
        {"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": [
            {"type": "pointerMove", "origin": reference, "x": 0, "y": 0},
            {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
    send("WebDriver:ReleaseActions", {})


def describe(lima, wait=2.5):
    time.sleep(wait)
    return run_script(lima.send, "chrome", DESCRIBE)


def main(app):
    problems = []
    with tempfile.TemporaryDirectory(prefix="lima-glance-popups-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}"
        lima = Lima(app, Path(folder))
        results = {}
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1200, "height": 800})
            for kind in ("essential", "normal"):
                # window.open: Glance over the page, with window.opener working.
                open_page(lima, kind, f"{base}/opener")
                click(lima, "#open")
                state = results[f"{kind}-open"] = describe(lima)
                glances = [tab for tab in state["tabs"] if tab["glance"]]
                if len(glances) != 1 or "via=open" not in glances[0]["url"] or glances[0]["essential"]:
                    problems.append(f"{kind}: window.open didn't open in Glance: {state}")
                if state["openerTitle"] != "Opener got ?via=open":
                    problems.append(f"{kind}: the pop-up couldn't reach window.opener: {state['openerTitle']}")
                if state["essentials"] != state["essentialsBefore"] or state["windows"] != 1:
                    problems.append(f"{kind}: a pop-up made an Essential or a window: {state}")
                # A sized sign-in pop-up: Glance too, and it closes itself when done.
                open_page(lima, kind, f"{base}/opener")
                click(lima, "#popup")
                state = results[f"{kind}-popup"] = describe(lima, 0.4)
                if state["windows"] != 1 or not any(tab["glance"] and "via=popup" in tab["url"] for tab in state["tabs"]):
                    problems.append(f"{kind}: the sign-in pop-up didn't open in Glance: {state}")
                state = results[f"{kind}-popup-closed"] = describe(lima, 2)
                if any(tab["glance"] for tab in state["tabs"]) or state["openerTitle"] != "Opener got ?via=popup&close":
                    problems.append(f"{kind}: the sign-in pop-up didn't post back and close: {state}")
                if state["essentials"] != state["essentialsBefore"]:
                    problems.append(f"{kind}: the sign-in pop-up made an Essential: {state}")
            # A link with target=_blank from a normal page: Glance.
            open_page(lima, "normal", f"{base}/opener")
            click(lima, "#blank")
            state = results["blank"] = describe(lima)
            if not any(tab["glance"] and "via=blank" in tab["url"] for tab in state["tabs"]):
                problems.append(f"target=_blank didn't open in Glance: {state}")
            # ⌘-click: an ordinary background tab.
            open_page(lima, "normal", f"{base}/opener")
            click(lima, "#blank", meta=True)
            state = results["meta"] = describe(lima)
            background = [tab for tab in state["tabs"] if "via=blank" in tab["url"]]
            if len(background) != 1 or background[0]["glance"] or background[0]["selected"]:
                problems.append(f"⌘-click didn't open a background tab: {state}")
            # A pop-up with no click isn't blocked: it opens in Glance.
            # (Nothing to click, so the test stays in the browser's chrome.)
            open_page(lima, "normal", f"{base}/opener?auto", switch=False)
            state = results["auto"] = describe(lima)
            if not any(tab["glance"] and "via=auto" in tab["url"] for tab in state["tabs"]):
                problems.append(f"a pop-up without a click was blocked or opened elsewhere: {state}")
            if problems:
                raise RuntimeError("\n".join(problems))
            print("Pop-ups open in Glance, reach their opener and close themselves; ⌘-click opens a background tab.")
        except Exception:
            print(json.dumps(results, indent=1), file=sys.stderr)
            raise
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
