#!/usr/bin/env python3
"""Report Issue in packaged Lima, sent to a stand-in for the report service.

  1. Lima does some work: opens and switches between pages with private
     addresses and titles, runs a command, clears tabs, and logs an error in
     a Lima module. A private window opens a page too.
  2. Report Issue opens (as Lima Search and the Help menu open it) and the
     preview shows the last operations, with pages named by site only: no
     address, path, query or title, and nothing from the private window.
  3. Single lines are deleted (with ×, with the Delete key on a selected
     line, and one line of a two-line description), a whole part is deleted
     and brought back with ⌘Z and deleted again; then Send uploads the report
     to a local copy of services/report-intake (gzip, proof of work,
     schema): what arrives is exactly what the preview showed, line for
     line, and the reference is shown.

    python3 browser/tests/report_issue.py build/Lima.app [screenshot-folder]
"""
import base64
import gzip
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services" / "report-intake"))
import app as intake  # noqa: E402


class Pages(BaseHTTPRequestHandler):
    def do_GET(self):
        body = f"<title>Private plan for Ana {self.path}</title><p>Ana's secret notes</p>".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


class Received:
    """The stand-in bucket: keeps what the service stored."""

    def __init__(self):
        self.objects = {}

    def create(self, name, data):
        self.objects[name] = data
        return True


WORK = r"""
const [pages, done] = [arguments[0], arguments[arguments.length - 1]];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  for (let i = 0; i < 300 && !window.limaAttached; i++) await wait(100);
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const { LimaOps } = ChromeUtils.importESModule("resource://lima/LimaOps.sys.mjs");
  const { LimaHangWatch } = ChromeUtils.importESModule("resource://lima/LimaHangWatch.sys.mjs");
  for (let i = 0; i < 150 && !(await LimaBridge.request("host.hello").catch(() => null)); i++) await wait(100);
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const opened = [];
  for (const url of pages.normal) {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: principal });
    opened.push(tab);
    gBrowser.selectedTab = tab;
    // Loaded (however slow the machine), so the tab has a site to name.
    for (let i = 0; i < 150 && !tab.linkedBrowser.currentURI.spec.startsWith("http"); i++) await wait(100);
    await wait(300);
  }
  gBrowser.selectedTab = opened[0];
  await wait(300);
  gBrowser.removeTab(opened[1], { animate: false });
  await LimaHangWatch.track("test-command", async () => wait(20), { win: window });
  // An error in a Lima module (and one in a page, which must not appear).
  const error = (message, source) => {
    const item = Cc["@mozilla.org/scripterror;1"].createInstance(Ci.nsIScriptError);
    try { item.init(message, source, 41, 7, Ci.nsIScriptError.errorFlag, "chrome javascript"); }
    catch { item.init(message, source, null, 41, 7, Ci.nsIScriptError.errorFlag, "chrome javascript"); }
    Services.console.logMessage(item);
  };
  error("TypeError: row is undefined", "resource://lima/LimaTestModule.sys.mjs");
  error("ReferenceError: pageOnly is not defined", pages.normal[0]);
  // A private window's page.
  const privateWin = OpenBrowserWindow({ private: true });
  await new Promise(resolve => privateWin.addEventListener("load", resolve, { once: true }));
  for (let i = 0; i < 100 && !privateWin.gBrowser; i++) await wait(100);
  await wait(1500);
  const privateTab = privateWin.gBrowser.addTab(pages.private, { triggeringPrincipal: principal });
  privateWin.gBrowser.selectedTab = privateTab;
  await wait(1500);
  privateWin.close();
  await wait(500);
  // Clear All closes the temporary pages (with Undo).
  await window.limaClearTemporaryTabs?.();
  await wait(800);
  LimaOps.flushForTests();
  await wait(1500);
  LimaOps.openReportIssue(window);
  await wait(3500);
  return { tabs: gBrowser.tabs.length };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

THEME = r"""
const [theme, done] = [arguments[0], arguments[arguments.length - 1]];
Services.prefs.setStringPref("lima.theme", theme);
setTimeout(() => done(true), 700);
"""

# In the Settings page.
SHEET = r"""
const [action, value, done] = [arguments[0], arguments[1], arguments[arguments.length - 1]];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const sheet = () => document.querySelector("dialog.report-sheet");
const lines = () => [...document.querySelectorAll(".report-part")].map(part => ({
  id: part.dataset.part, title: part.querySelector("h3").textContent,
  lines: [...part.querySelectorAll("li code")].map(code => code.textContent === " " ? "" : code.textContent) }));
(async () => {
  for (let i = 0; i < 100 && !sheet()?.open; i++) await wait(100);
  if (!sheet()?.open) return { error: "Report Issue didn't open" };
  if (action === "fill") {
    const set = (node, text) => { node.value = text; node.dispatchEvent(new Event("input", { bubbles: true })); };
    set(sheet().querySelector(".report-description"), value.description);
    set(sheet().querySelector(".report-email"), value.email);
    const checks = [...sheet().querySelectorAll(".report-includes input")].map(input => [input.name, input.checked]);
    // The screenshot is off to start; this report includes one.
    sheet().querySelector('.report-includes input[name="screenshot"]').click();
    return { step: sheet().dataset.step, checks };
  }
  if (action === "preview") {
    sheet().querySelector(".report-next").click();
    for (let i = 0; i < 300 && sheet().dataset.step !== "preview"; i++) await wait(100);
    return { step: sheet().dataset.step, status: sheet().querySelector(".report-status").textContent, sections: lines(),
             picture: !!sheet().querySelector(".report-shot:not([hidden]) img") };
  }
  if (action === "back") {
    [...sheet().querySelectorAll(".report-foot button")].find(button => button.textContent === "Back").click();
    await wait(200);
    return { step: sheet().dataset.step };
  }
  if (action === "delete") {
    const part = document.querySelector(`.report-part[data-part="${value.part}"]`);
    const item = [...part.querySelectorAll("li")].find(li => li.querySelector("code").textContent.includes(value.containing));
    if (!item) return { error: `no line with ${value.containing}` };
    const text = item.querySelector("code").textContent;
    item.querySelector(".report-delete").click();
    await wait(100);
    return { deleted: text, sections: lines(), counts: sheet().querySelector(".report-counts").textContent };
  }
  if (action === "key") {
    // Select a line and press a key, as you would.
    const part = document.querySelector(`.report-part[data-part="${value.part}"]`);
    const item = [...part.querySelectorAll("li")].find(li => li.querySelector("code").textContent.includes(value.containing));
    if (!item) return { error: `no line with ${value.containing}` };
    const text = item.querySelector("code").textContent;
    item.click();
    if (document.activeElement !== item) return { error: "clicking a line should select it" };
    item.dispatchEvent(new KeyboardEvent("keydown", { key: value.key, bubbles: true, cancelable: true }));
    await wait(100);
    return { deleted: text, focused: document.activeElement?.localName, sections: lines(), counts: sheet().querySelector(".report-counts").textContent };
  }
  if (action === "deletePart") {
    const part = document.querySelector(`.report-part[data-part="${value.part}"]`);
    if (!part) return { error: `no part ${value.part}` };
    part.querySelector(".report-delete-part").click();
    await wait(100);
    return { sections: lines(), undo: !sheet().querySelector(".report-undo").hidden };
  }
  if (action === "undo") {
    document.querySelector(".report-lines").dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true }));
    await wait(100);
    return { sections: lines() };
  }
  if (action === "send") {
    sheet().querySelector(".report-send").click();
    for (let i = 0; i < 600 && sheet().dataset.step !== "done"; i++) await wait(100);
    return { step: sheet().dataset.step, text: sheet().querySelector(".report-done")?.textContent ?? "",
             reference: sheet().querySelector(".report-reference")?.textContent ?? null };
  }
  return { error: `unknown ${action}` };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


def shot(lima, folder, name):
    if not folder:
        return
    lima.send("Marionette:SetContext", {"value": "chrome"})
    data = lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
    (Path(folder) / f"{name}.png").write_bytes(base64.b64decode(data))


def settings_tab(lima):
    handles = lima.send("WebDriver:GetWindowHandles", {})
    handles = handles["value"] if isinstance(handles, dict) else handles
    lima.send("Marionette:SetContext", {"value": "content"})
    for handle in handles:
        lima.send("WebDriver:SwitchToWindow", {"handle": handle})
        url = lima.send("WebDriver:GetCurrentURL", {})
        url = url["value"] if isinstance(url, dict) else url
        if url.startswith("about:lima?view=integrations") and "report=1" in url:
            return handle
    raise RuntimeError("Settings with Report Issue didn't open")


def main(app, shots=None):
    if shots:
        Path(shots).mkdir(parents=True, exist_ok=True)
    pages = ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    received = Received()
    service = ThreadingHTTPServer(("127.0.0.1", 0), intake.handler_for(intake.Intake(received, bits=18)))
    for server in (pages, service):
        threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{pages.server_address[1]}"
    urls = {"normal": [f"{base}/secret-path/plan?token=abc123#part", f"{base}/another/private/page"],
            "private": f"http://localhost:{pages.server_address[1]}/incognito-only/page"}
    problems = []
    with tempfile.TemporaryDirectory(prefix="lima-report-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        lima.environment["LIMA_REPORT_ENDPOINT"] = f"http://127.0.0.1:{service.server_address[1]}/v1/reports"
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1200, "height": 860})
            work = lima.run_args(WORK, urls)
            if "error" in work:
                raise RuntimeError(work["error"])
            settings_tab(lima)
            filled = run_script(lima.send, "content", SHEET, ["fill", {"description": "Clear All closed a tab I needed\nI was on a call with Ana", "email": "me@example.com"}])
            if "error" in filled:
                raise RuntimeError(filled["error"])
            # ("page", "trace" and "bundle" are there, hidden, unless the sheet was opened from a website, a slow-down was traced or Inspect Page sent a bundle.)
            if {key: value for key, value in dict(filled["checks"]).items() if key not in ("page", "trace", "bundle")} != {"activity": True, "logs": True, "diagnostics": True, "screenshot": False}:
                problems.append(f"the defaults should include activity, logs and diagnostics, not a screenshot: {filled['checks']}")
            run_script(lima.send, "chrome", THEME, ["light"])
            shot(lima, shots, "report-issue-light")
            run_script(lima.send, "chrome", THEME, ["dark"])
            shot(lima, shots, "report-issue-dark")
            settings_tab(lima)
            preview = run_script(lima.send, "content", SHEET, ["preview", None])
            if preview.get("step") != "preview":
                raise RuntimeError(f"no preview: {preview}")
            shot(lima, shots, "report-preview-dark")
            run_script(lima.send, "chrome", THEME, ["light"])
            shot(lima, shots, "report-preview-light")
            settings_tab(lima)

            sections = {section["id"]: section for section in preview["sections"]}
            operations = sections.get("operations", {}).get("lines", [])
            everything = json.dumps(preview["sections"])
            for expected in ("switched to a tab on 127.0.0.1", "closed a tab on 127.0.0.1", "test-command (ok,", "Clear All",
                             "TypeError: row is undefined (LimaTestModule.sys.mjs:41)"):
                if not any(expected in line for line in operations):
                    problems.append(f"the activity should show “{expected}”")
            for secret in ("secret-path", "token=abc123", "/another/private", "Private plan", "for Ana", "pageOnly", "localhost", "incognito-only"):
                if secret in everything:
                    problems.append(f"the preview must not contain “{secret}”")
            if "http://" in everything or "https://" in everything:
                problems.append("the preview must not contain a full web address")
            if sections.get("summary", {}).get("lines") != ["Clear All closed a tab I needed", "I was on a call with Ana", "Reply to: me@example.com"]:
                problems.append(f"the summary should be what you wrote: {sections.get('summary')}")
            for part in ("system", "diagnostics", "runtime.log", "crashes", "freezes"):
                if part not in sections and part != "runtime.log":
                    problems.append(f"the preview should have the {part} part")

            deleted = run_script(lima.send, "content", SHEET, ["delete", {"part": "operations", "containing": "test-command"}])
            if "error" in deleted:
                raise RuntimeError(deleted["error"])
            if any(deleted["deleted"] == line for section in deleted["sections"] for line in section["lines"]):
                problems.append("the deleted line should leave the preview")
            if "1 deleted" not in deleted["counts"]:
                problems.append(f"the counts should say a line was deleted: {deleted['counts']}")
            removed_lines = [deleted["deleted"]]
            # One line of a two-line description, with the Delete key.
            keyed = run_script(lima.send, "content", SHEET, ["key", {"part": "summary", "containing": "on a call with Ana", "key": "Delete"}])
            if "error" in keyed:
                raise RuntimeError(keyed["error"])
            summary_now = next((s["lines"] for s in keyed["sections"] if s["id"] == "summary"), [])
            if summary_now != ["Clear All closed a tab I needed", "Reply to: me@example.com"]:
                problems.append(f"Delete should remove just that line of the description: {summary_now}")
            if keyed.get("focused") != "li":
                problems.append("after Delete the next line should be selected, to keep going")
            removed_lines.append(keyed["deleted"])
            # A line about this Mac, with Backspace.
            keyed = run_script(lima.send, "content", SHEET, ["key", {"part": "system", "containing": "cores", "key": "Backspace"}])
            if "error" in keyed:
                raise RuntimeError(keyed["error"])
            removed_lines.append(keyed["deleted"])
            if "3 deleted" not in keyed["counts"]:
                problems.append(f"three lines should be deleted now: {keyed['counts']}")
            # A whole part, Undo, and again.
            gone = run_script(lima.send, "content", SHEET, ["deletePart", {"part": "freezes"}])
            if "error" in gone:
                raise RuntimeError(gone["error"])
            if any(s["id"] == "freezes" for s in gone["sections"]) or not gone.get("undo"):
                problems.append("Delete All should remove the part and offer Undo")
            back = run_script(lima.send, "content", SHEET, ["undo", None])
            if not any(s["id"] == "freezes" for s in back["sections"]):
                problems.append("⌘Z should bring the part back")
            gone = run_script(lima.send, "content", SHEET, ["deletePart", {"part": "freezes"}])
            shown = gone["sections"]

            sent = run_script(lima.send, "content", SHEET, ["send", None])
            shot(lima, shots, "report-sent-light")
            if sent.get("step") != "done" or not sent.get("reference"):
                raise RuntimeError(f"not sent: {sent}")
            if len(received.objects) != 1:
                raise RuntimeError(f"the service should have one report, has {len(received.objects)}")
            [(name, body)] = received.objects.items()
            report = json.loads(gzip.decompress(body))
            if not name.endswith(f"/{sent['reference']}.json.gz") or "Sent. Reference" not in sent["text"]:
                problems.append(f"the reference shown should be the one stored: {sent['reference']} {name}")
            if [(s["id"], s["title"], s["lines"]) for s in report["sections"]] != [(s["id"], s["title"], s["lines"]) for s in shown]:
                problems.append("what was sent should be exactly what the preview showed: " + json.dumps([[s["id"], s["lines"][:3], len(s["lines"])] for s in report["sections"]]) + " vs " + json.dumps([[s["id"], s["lines"][:3], len(s["lines"])] for s in shown]))
            if report.get("replyTo") != "me@example.com" or set(report) != {"schema", "sections", "replyTo", "screenshot"}:
                problems.append(f"the payload should hold only the schema, the sections, the reply address and the screenshot: {sorted(report)}")
            picture = base64.b64decode((report.get("screenshot") or {}).get("data", ""))
            if (report.get("screenshot") or {}).get("type") != "image/jpeg" or not picture.startswith(b"\xff\xd8") or len(picture) < 5000:
                problems.append("the screenshot you ticked should arrive as a JPEG of the window")
            if not preview.get("picture"):
                problems.append("the preview should show the screenshot before it's sent")
            sent_lines = [line for section in report["sections"] for line in section["lines"]]
            for line in removed_lines:
                if line in sent_lines:
                    problems.append(f"the deleted line must not be sent: {line}")
            if any(section["id"] == "freezes" for section in report["sections"]):
                problems.append("a part you deleted must not be sent")
            print(json.dumps({"reference": sent["reference"], "operations": operations[-12:], "parts": list(sections)}, indent=1))
            if problems:
                raise RuntimeError("\n".join(problems))
            print("Report Issue showed the last operations by site only, let single lines (×, Delete, Backspace) and a whole part go "
                  "with Undo, sent exactly what was left and showed its reference.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
            pages.shutdown()
            service.shutdown()


if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2] if len(sys.argv) > 2 else None)
