#!/usr/bin/env python3
"""Censor Mode scrambles what's on screen and changes nothing else.

Serves a page with text, form fields, editable text, a shadow root and text
added later. Turns Censor Mode on and checks the page's text is scrambled
(same length) while every value and the editable text are untouched, new
text is scrambled as it arrives, a new tab opens censored, sidebar names
show a scrambled copy over their real text, the indicator shows, and ⌘C
copies the real text. Turns it off and checks the text comes back exactly.

    python3 browser/tests/censor_mode.py build/Lima.app [screenshot-folder]
"""
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from source_smoke import run_script  # noqa: E402

PAGE = """<!doctype html><meta charset="utf-8"><title>Quarterly plan for Ana</title>
<style>body { font: 16px -apple-system, sans-serif; margin: 40px; }</style>
<h1 id="title">Quarterly plan for Ana</h1>
<p id="body">Meet at 4:30 in room 12B. Budget is $48,000 — keep it quiet.</p>
<input id="field" value="secret value">
<textarea id="area">draft reply</textarea>
<select id="choice"><option>Option one</option><option selected>Option two</option></select>
<div id="editor" contenteditable="true">Editable words</div>
<div id="host"></div>
<script>
  document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = "<span id='inner'>Shadow words here</span>";
</script>""".encode()


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *_):
        pass


OPEN = r"""
const [origin, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const tab = gBrowser.addTab(origin + "/", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = tab;
  for (let i = 0; i < 100 && (tab.linkedBrowser.webProgress?.isLoadingDocument || tab.label !== "Quarterly plan for Ana"); i++) await wait(100);
  await wait(300);
  return { label: tab.label };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

READ = r"""
const done = arguments[arguments.length - 1];
const inner = document.getElementById("host").shadowRoot.getElementById("inner");
done({
  title: document.getElementById("title").textContent,
  body: document.getElementById("body").textContent,
  field: document.getElementById("field").value,
  area: document.getElementById("area").value,
  areaDefault: document.getElementById("area").defaultValue,
  choice: document.getElementById("choice").value,
  options: [...document.getElementById("choice").options].map(option => option.text),
  editor: document.getElementById("editor").textContent,
  shadow: inner.textContent,
  later: document.getElementById("later")?.textContent ?? null,
  fill: getComputedStyle(document.getElementById("field")).filter + " " + getComputedStyle(document.getElementById("editor")).filter,
});
"""

ADD_LATER = r"""
const done = arguments[arguments.length - 1];
const node = document.createElement("p");
node.id = "later";
node.textContent = "Arrived after Censor Mode";
document.body.append(node);
setTimeout(() => done(node.textContent), 200);
"""

SELECT_BODY = r"""
const done = arguments[arguments.length - 1];
const range = document.createRange();
range.selectNodeContents(document.getElementById("body"));
getSelection().removeAllRanges();
getSelection().addRange(range);
done(getSelection().toString());
"""

TOGGLE = r"""
const [on, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  const { LimaCensor } = ChromeUtils.importESModule("resource://lima/LimaCensor.sys.mjs");
  // Off without the unlock: censor_locked.py checks the unlock itself.
  if (on) await LimaCensor.set(true); else LimaCensor.setUnchecked(false);
  await new Promise(resolve => setTimeout(resolve, 600));
  const tab = gBrowser.selectedTab;
  const label = tab.querySelector(".tab-label");
  return {
    on: LimaCensor.on,
    rootAttribute: document.documentElement.getAttribute("lima-censor"),
    labelText: label?.textContent ?? null,
    labelCopy: label?.getAttribute("lima-censor-text") ?? null,
    tabLabel: tab.label,
    indicator: !!document.getElementById("lima-censor-indicator"),
    title: document.title,
    shared: Services.cpmm.sharedData.get("lima.censor") ?? null,
    key: document.getElementById("lima-key-censor")?.getAttribute("modifiers") ?? null,
    command: !!ChromeUtils.importESModule("resource://lima/ui/commands.sys.mjs").getCommand?.("censor-mode"),
  };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

COPY = r"""
const done = arguments[arguments.length - 1];
(async () => {
  gBrowser.selectedBrowser.focus();
  goDoCommand("cmd_copy");
  await new Promise(resolve => setTimeout(resolve, 400));
  const transfer = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  transfer.init(null);
  transfer.addDataFlavor("text/plain");
  Services.clipboard.getData(transfer, Ci.nsIClipboard.kGlobalClipboard, null);
  const data = {};
  transfer.getTransferData("text/plain", data);
  return data.value?.QueryInterface(Ci.nsISupportsString).data ?? null;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

NEW_TAB = r"""
const [origin, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const tab = gBrowser.addTab(origin + "/?second", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  for (let i = 0; i < 100 && (tab.linkedBrowser.webProgress?.isLoadingDocument || tab.label !== "Quarterly plan for Ana"); i++) await wait(100);
  await wait(400);
  const reply = await tab.linkedBrowser.browsingContext.currentWindowGlobal.getActor("LimaCensor").sendQuery("set", { on: true });
  gBrowser.removeTab(tab);
  // An about:lima page is censored too.
  const page = gBrowser.addTab("about:lima?view=integrations", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  for (let i = 0; i < 100 && page.linkedBrowser.webProgress?.isLoadingDocument !== false; i++) await wait(100);
  await wait(1500);
  const lima = await page.linkedBrowser.browsingContext.currentWindowGlobal.getActor("LimaCensor").sendQuery("set", { on: true });
  gBrowser.removeTab(page);
  return { newTab: reply, limaPage: lima };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


THEME = r"""
const [value, done] = [arguments[0], arguments[arguments.length - 1]];
Services.prefs.setStringPref("lima.theme", value);
setTimeout(() => done(document.documentElement.getAttribute("lima-theme")), 500);
"""


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-censor-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            send = lima.send
            send("WebDriver:SetWindowRect", {"width": 1100, "height": 760})
            send("Marionette:SetContext", {"value": "content"})

            def handles():
                found = send("WebDriver:GetWindowHandles", {})
                return set(found if isinstance(found, list) else found["value"])
            known = handles()
            opened = run_script(send, "chrome", OPEN, [origin])
            send("Marionette:SetContext", {"value": "content"})
            send("WebDriver:SwitchToWindow", {"handle": (handles() - known).pop()})
            before = run_script(send, "content", READ)
            on = run_script(send, "chrome", TOGGLE, [True])
            during = run_script(send, "content", READ)
            later = run_script(send, "content", ADD_LATER)
            selected = run_script(send, "content", SELECT_BODY)
            copied = run_script(send, "chrome", COPY)
            if shots:
                for theme in ("light", "dark"):
                    run_script(send, "chrome", THEME, [theme])
                    (Path(shots) / f"censor-mode-{theme}.png").write_bytes(base64.b64decode(send("WebDriver:TakeScreenshot", {"full": False})["value"]))
                run_script(send, "chrome", THEME, ["system"])
                send("Marionette:SetContext", {"value": "content"})
            others = run_script(send, "chrome", NEW_TAB, [origin])
            off = run_script(send, "chrome", TOGGLE, [False])
            send("Marionette:SetContext", {"value": "content"})
            after = run_script(send, "content", READ)

            problems = []
            same_shape = lambda a, b: len(a) == len(b) and a != b and all(x == y for x, y in zip(a, b) if not x.isalnum())
            if opened.get("label") != "Quarterly plan for Ana":
                problems.append(f"page didn't open: {opened}")
            if not (on.get("on") and on.get("rootAttribute") == "true" and on.get("indicator") and on.get("title") == "Lima" and on.get("shared") is True):
                problems.append(f"chrome while on: {on}")
            if on.get("key") != "accel,control" or not on.get("command"):
                problems.append(f"⌃⌘H or ⌘K command missing: {on}")
            if not (on.get("labelText") == "Quarterly plan for Ana" and on.get("tabLabel") == "Quarterly plan for Ana"
                    and on.get("labelCopy") and len(on["labelCopy"]) == len(on["labelText"]) and on["labelCopy"] != on["labelText"]):
                problems.append(f"tab name: real text should stay, with a scrambled copy over it: {on}")
            for key in ["title", "body", "shadow"]:
                if not same_shape(before[key], during[key]):
                    problems.append(f"{key} should be scrambled in the same shape: {before[key]!r} → {during[key]!r}")
            for key in ["field", "area", "areaDefault", "choice", "options", "editor"]:
                if during[key] != before[key]:
                    problems.append(f"{key} must not change: {before[key]!r} → {during[key]!r}")
            if during.get("fill", "").count("blur") != 2:
                problems.append(f"form fields should be blurred: {during.get('fill')}")
            if later == "Arrived after Censor Mode" or len(later) != len("Arrived after Censor Mode"):
                problems.append(f"new text should be scrambled: {later!r}")
            if selected == before["body"]:
                problems.append("the selection should show scrambled text")
            if copied != before["body"]:
                problems.append(f"⌘C should copy the real text: {copied!r}")
            if not (others.get("newTab", {}).get("scrambled", 0) > 0 and others.get("limaPage", {}).get("scrambled", 0) > 0):
                problems.append(f"new tabs and Lima pages should open censored: {others}")
            if off.get("on") or off.get("rootAttribute") or off.get("indicator") or off.get("labelCopy") or off.get("title") == "Lima":
                problems.append(f"chrome after turning off: {off}")
            restored = {key: value for key, value in after.items() if key not in ("later", "fill")}
            original = {key: value for key, value in before.items() if key not in ("later", "fill")}
            if restored != original or after.get("later") != "Arrived after Censor Mode":
                problems.append(f"text should come back exactly: {before} → {after}")
            result = {"before": before, "during": during, "after": after, "on": on, "off": off, "later": later, "copied": copied, "others": others}
            if problems:
                print(json.dumps(result, indent=1, ensure_ascii=False))
                raise RuntimeError("\n".join(problems))
            print(json.dumps({"during": during, "label": on.get("labelCopy")}, indent=1, ensure_ascii=False))
            print("Censor Mode scrambled the page, Lima pages and tab names, left values and editable text alone, copied the real text, and restored everything exactly.")
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
