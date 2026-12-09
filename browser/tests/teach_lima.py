#!/usr/bin/env python3
"""Teach Lima: do something once, and it becomes an automation that runs.

A loopback page stands in for a site's report: a search field, a password
field and an Export button. The check proves:

- Teach Lima shows its bar, and while it's on, the typing and clicks on the
  page and the ⌘K commands you run are recorded, never the password;
- Done writes the steps (a "Do on a Page" step for the page, a command
  step for the command) and opens the editor with them;
- saved as an automation with a schedule, running it opens the page in a
  fresh tab and does the same typing and click there, by itself;
- a page that changed (the button is gone) stops the run and says what it
  couldn't find;
- Cancel records nothing, and teaching is off afterwards (pages stop
  sending anything).

    python3 browser/tests/teach_lima.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script

STATE = {"button": True}


class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        button = '<button id="export-7731" type="button" onclick="document.title = \'exported:\' + document.querySelector(\'input[name=q]\').value">Export CSV</button>' if STATE["button"] else ""
        body = f"""<!doctype html><meta charset=utf-8><title>Reports</title>
<label>Search <input name=q aria-label="Search reports"></label>
<label>Password <input type=password name=pw></label>
{button}""".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


COMMON = r"""
const done = arguments[arguments.length - 1];
const win = Services.wm.getMostRecentWindow("navigator:browser");
const { LimaAutomations } = ChromeUtils.importESModule("resource://lima/LimaAutomations.sys.mjs");
const wait = async (test, ms = 15000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await new Promise(r => setTimeout(r, 100)); } return null; };
"""

START = COMMON + r"""
const [url] = arguments;
(async () => {
  LimaAutomations.startTeaching(win);
  const bar = win.document.getElementById("lima-teach-bar");
  const tab = win.gBrowser.addTrustedTab(url);
  win.gBrowser.selectedTab = tab;
  await wait(() => tab.linkedBrowser.currentURI.spec === url && !tab.linkedBrowser.webProgress.isLoadingDocument);
  done({ bar: !!bar, text: bar?.textContent ?? "", flag: Services.ppmm.sharedData.get("lima.teach") });
})().catch(error => done({ error: String(error) }));
"""

FINISH = COMMON + r"""
(async () => {
  // A ⌘K command you ran while teaching (as Lima Search announces it).
  Services.obs.notifyObservers(win, "lima-command-ran", "note");
  await new Promise(r => setTimeout(r, 300));
  const seen = LimaAutomations.teaching;
  const draft = LimaAutomations.stopTeaching(true);
  const editor = await wait(() => [...win.gBrowser.tabs].find(tab => /view=automations.*taught=1/.test(tab.linkedBrowser.currentURI.spec)), 5000);
  done({ seen, draft, editor: !!editor, flag: Services.ppmm.sharedData.get("lima.teach"), bar: !!win.document.getElementById("lima-teach-bar") });
})().catch(error => done({ error: String(error) }));
"""

RUN = COMMON + r"""
const [draft] = arguments;
(async () => {
  const automation = { id: "taught-test", title: draft.title || "Taught", trigger: { kind: "time", time: 9 * 60, days: [2, 3, 4, 5, 6] },
    steps: draft.steps.filter(step => step.type === "pageActions"), enabled: true, createdAt: Date.now(), updatedAt: Date.now() };
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  await LimaBridge.request("automation.save", { automation });
  // Close the page so the run has to open it.
  for (const tab of [...win.gBrowser.tabs]) if (/^http:\/\/127/.test(tab.linkedBrowser.currentURI.spec)) win.gBrowser.removeTab(tab);
  const outcome = await LimaAutomations.run(win, automation, { trigger: "command" }).catch(error => ({ error: String(error) }));
  const tab = win.gBrowser.selectedTab;
  await wait(() => /^exported:/.test(tab.linkedBrowser.contentTitle), 3000);
  done({ outcome, title: tab.linkedBrowser.contentTitle });
})().catch(error => done({ error: String(error) }));
"""

CANCEL = COMMON + r"""
(async () => {
  LimaAutomations.startTeaching(win);
  Services.obs.notifyObservers(win, "lima-command-ran", "note");
  const draft = LimaAutomations.stopTeaching(false);
  done({ draft, flag: Services.ppmm.sharedData.get("lima.teach"), teaching: LimaAutomations.teaching });
})().catch(error => done({ error: String(error) }));
"""


def find(send, using, value):
    return send("WebDriver:FindElement", {"using": using, "value": value})["value"]


def element_id(found):
    return next(iter(found.values()))


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-teach-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/report"
        lima = Lima(app, Path(folder))
        problems = []
        try:
            lima.start()
            send = lima.send
            started = run_script(send, "chrome", START, [url])
            print(json.dumps(started))
            if not started.get("bar") or started.get("flag") is not True:
                raise RuntimeError(f"Teach Lima should show its bar and turn teaching on: {started}")
            # Type and click in the page with WebDriver's real input.
            send("Marionette:SetContext", {"value": "content"})
            handles = send("WebDriver:GetWindowHandles", {})
            for handle in handles.get("value", handles) if isinstance(handles, dict) else handles:
                send("WebDriver:SwitchToWindow", {"handle": handle})
                if send("WebDriver:GetCurrentURL", {})["value"] == url:
                    break
            field = element_id(find(send, "css selector", "input[name=q]"))
            send("WebDriver:ElementSendKeys", {"id": field, "text": "weekly"})
            secret = element_id(find(send, "css selector", "input[name=pw]"))
            send("WebDriver:ElementSendKeys", {"id": secret, "text": "hunter2"})
            send("WebDriver:ElementClick", {"id": element_id(find(send, "css selector", "button"))})
            send("Marionette:SetContext", {"value": "chrome"})
            finished = run_script(send, "chrome", FINISH)
            print(json.dumps(finished))
            if "error" in finished:
                raise RuntimeError(finished)
            draft = finished["draft"] or {}
            text = json.dumps(draft)
            if "hunter2" in text or "password" in json.dumps(finished["seen"]).lower() and "hunter2" in json.dumps(finished["seen"]):
                problems.append("The password was recorded")
            page = [step for step in draft.get("steps", []) if step["type"] == "pageActions"]
            commands = [step for step in draft.get("steps", []) if step["type"] == "command"]
            if not page or [action["kind"] for action in page[0]["actions"]] != ["type", "click"] or page[0]["actions"][0].get("value") != "weekly":
                problems.append(f"The page step should type “weekly” and click Export: {draft}")
            if not commands or commands[0]["command"] != "note":
                problems.append(f"The command you ran should be a step: {draft}")
            if not finished["editor"] or finished["flag"] or finished["bar"]:
                problems.append(f"Done should open the editor, hide the bar and stop teaching: {finished}")
            if page:
                ran = run_script(send, "chrome", RUN, [draft])
                print(json.dumps(ran))
                if not (ran.get("outcome") or {}).get("ok") or ran.get("title") != "exported:weekly":
                    problems.append(f"Running it should type and click on the page by itself: {ran}")
                STATE["button"] = False
                broken = run_script(send, "chrome", RUN, [draft])
                print(json.dumps(broken))
                error = json.dumps(broken.get("outcome"))
                if (broken.get("outcome") or {}).get("ok") or "Export CSV" not in error:
                    problems.append(f"A page without the button should stop and say what it couldn't find: {broken}")
            cancelled = run_script(send, "chrome", CANCEL)
            if cancelled.get("draft") or cancelled.get("flag") or cancelled.get("teaching"):
                problems.append(f"Cancel should keep nothing and stop teaching: {cancelled}")
        finally:
            lima.shut_down()
        if problems:
            print("\n".join(problems))
            sys.exit(1)
        print("Teach Lima recorded the typing, the click and the command (never the password), and the automation did them by itself.")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
