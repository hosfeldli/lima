#!/usr/bin/env python3
"""Privacy, data and Send To in a packaged Lima.

  Site permissions   every site's permissions listed in Settings (never a
                     private window's), changed and removed in place
  New sites          the autoplay default follows its menu
  Blocked sites      a blocked site shows the Blocked page; Allow for 15
                     Minutes lets it load
  Private windows    a page opened and closed in a private window leaves no
                     History, no Browsing Rewind entry or picture, and no
                     recent ⌘K command; Firefox marks its copies concealed
  Delete data        each kind listed with what it holds; one deleted alone
  Backups            Back up now, then Verify reads every record back
  Send To            the page menu's Send To lists the right targets; a QR
                     code page draws; a note's links open as one group; a
                     nested folder saves as a nested note
  Automations        the preview says what a step would do; a condition
                     skips a scheduled run; a command step runs a ⌘K command

  python3 browser/tests/privacy_controls.py build/Lima.app
"""
import base64
import http.server
import json
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima
from source_smoke import run_script

ROOT = Path(__file__).resolve().parents[2]
SHOTS = ROOT / "build" / "privacy-controls"


class Pages(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        title = self.path.strip("/").split("?")[0] or "home"
        pdf = title.endswith(".pdf")
        body = b"%PDF-1.4\n% a test file\n" if pdf else f"<!doctype html><title>{title}</title><p>{title} page</p>".encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/pdf" if pdf else "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


COMMON = r"""
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(test, ms = 6000) { for (let waited = 0; waited < ms; waited += 100) { const value = await test(); if (value) return value; await wait(100); } return null; }
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const principal = Services.scriptSecurityManager.getSystemPrincipal();
const run = task => task().then(done, error => done({ error: String(error), stack: error.stack }));
"""

SETUP = COMMON + r"""
run(async () => {
  for (let i = 0; i < 120 && !window.limaAttached; i++) await wait(250);
  await gZenStartup.promiseInitialized;
  const { LimaStartup } = ChromeUtils.importESModule("resource://lima/LimaStartup.sys.mjs");
  const add = (origin, type, capability, privateId = 0) => Services.perms.addFromPrincipal(
    Services.scriptSecurityManager.createContentPrincipalFromOrigin(privateId ? `${origin}^privateBrowsingId=1` : origin), type, capability, Ci.nsIPermissionManager.EXPIRE_NEVER);
  add("https://meet.example.com", "camera", 1);
  add("https://meet.example.com", "desktop-notification", 2);
  add("https://news.example.org", "autoplay-media", 1);
  add("https://secret.example.net", "camera", 1, 1);
  return { failures: LimaStartup.failures.map(item => String(item.name ?? item)) };
});
"""

PERMS = COMMON + r"""
run(async () => {
  const principal = Services.scriptSecurityManager.createContentPrincipalFromOrigin("https://meet.example.com");
  return { camera: Services.perms.testExactPermissionFromPrincipal(principal, "camera"),
    notifications: Services.perms.testExactPermissionFromPrincipal(principal, "desktop-notification"),
    autoplay: Services.prefs.getIntPref("media.autoplay.default", 1) };
});
"""

PRIVATE = COMMON + r"""
const [base] = arguments;
const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
run(async () => {
  const recentBefore = Services.prefs.getStringPref("lima.commands.recent", "[]");
  // A regular tab first, so the check below is known to work.
  const regular = gBrowser.addTab(`${base}/regular-visit`, { triggeringPrincipal: principal });
  gBrowser.selectedTab = regular;
  await until(() => regular.linkedBrowser.contentTitle === "regular-visit");
  await wait(4000);
  gBrowser.removeTab(regular);
  const recorded = await until(async () => (await LimaBridge.request("browsing.list", { limit: 500 })).some(entry => entry.url.includes("regular-visit")), 8000);
  await wait(1500);
  const picturesBefore = (await LimaBridge.request("browsing.thumbnails.usage")).count;

  const privateWin = OpenBrowserWindow({ private: true });
  await until(() => privateWin.gBrowser && privateWin.document.readyState === "complete" && privateWin.gZenStartup);
  await privateWin.gZenStartup?.promiseInitialized;
  const tab = privateWin.gBrowser.addTab(`${base}/private-visit`, { triggeringPrincipal: principal });
  privateWin.gBrowser.selectedTab = tab;
  await until(() => tab.linkedBrowser.contentTitle === "private-visit");
  await wait(4000);
  privateWin.gBrowser.removeTab(tab);
  await wait(1500);
  privateWin.close();
  await wait(1000);
  const entries = await LimaBridge.request("browsing.list", { limit: 500 });
  return {
    controlRecorded: !!recorded,
    rewind: entries.filter(entry => entry.url.includes("private-visit")).length,
    history: await PlacesUtils.history.hasVisits(`${base}/private-visit`),
    pictures: (await LimaBridge.request("browsing.thumbnails.usage")).count - picturesBefore,
    recentCommands: Services.prefs.getStringPref("lima.commands.recent", "[]") === recentBefore,
  };
});
"""

BLOCKED = COMMON + r"""
const [url, step] = arguments;
run(async () => {
  const tab = gBrowser.selectedTab;
  if (step === "load") {
    tab.linkedBrowser.loadURI(Services.io.newURI(url), { triggeringPrincipal: principal });
    return await until(() => (tab.linkedBrowser.currentURI.spec.startsWith("about:lima?view=blocked") || tab.linkedBrowser.contentTitle === "blocked-me")
      && tab.linkedBrowser.currentURI.spec, 8000);
  }
  return await until(() => tab.linkedBrowser.contentTitle === "blocked-me" && tab.linkedBrowser.currentURI.spec, 8000);
});
"""

SEND = COMMON + r"""
const [base] = arguments;
run(async () => {
  const { LimaSendTo } = ChromeUtils.importESModule("resource://lima/LimaSendTo.sys.mjs");
  const out = {};
  const page = gBrowser.addTab(`${base}/send-page`, { triggeringPrincipal: principal });
  gBrowser.selectedTab = page;
  await until(() => page.linkedBrowser.contentTitle === "send-page");
  const popup = document.createXULElement("menupopup");
  document.getElementById("mainPopupSet").append(popup);
  LimaSendTo.fillMenu(window, popup, { url: `${base}/send-page`, title: "send-page", text: "" });
  out.pageTargets = [...popup.children].map(node => node.getAttribute("label"));
  LimaSendTo.fillMenu(window, popup, { url: `${base}/send-page`, title: "send-page", text: "12 * 4" });
  out.mathTargets = [...popup.children].map(node => node.getAttribute("label"));
  popup.remove();
  out.pageMenu = !!document.getElementById("lima-page-send");

  // Copy as Markdown Link.
  await LimaSendTo.sendTo(window, "markdown", { url: `${base}/send-page`, title: "Send (page)" });
  const transfer = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  transfer.init(null);
  transfer.addDataFlavor("text/plain");
  Services.clipboard.getData(transfer, Ci.nsIClipboard.kGlobalClipboard);
  const data = {};
  transfer.getTransferData("text/plain", data);
  out.markdown = data.value.QueryInterface(Ci.nsISupportsString).data;

  // QR code page.
  await LimaSendTo.sendTo(window, "qr", { url: `${base}/send-page` });
  const qrTab = await until(() => [...gBrowser.tabs].find(tab => tab.linkedBrowser.currentURI.spec.startsWith("about:lima?view=qr")));
  out.qrTab = !!qrTab;

  // A note's links as one temporary group.
  const note = await LimaBridge.request("notes.create", { title: "Reading", markdown: `[One](${base}/one) and <${base}/two> and ${base}/three` });
  const before = gBrowser.tabs.length;
  const opened = await LimaSendTo.openNoteLinks(window, note.id);
  const group = [...gBrowser.tabGroups].find(item => item.label === "Reading");
  out.noteLinks = { opened, added: gBrowser.tabs.length - before, grouped: group?.tabs?.length ?? 0, folder: !!group?.isZenFolder };
  for (const tab of [...(group?.tabs ?? [])]) gBrowser.removeTab(tab);
  return out;
});
"""

QR = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 60; i++) { const image = document.querySelector(".qr-image"); if (image?.complete && image.naturalWidth > 100) return image.naturalWidth; await new Promise(r => setTimeout(r, 100)); }
  return 0;
})().then(done);
"""

AUTOMATIONS = COMMON + r"""
run(async () => {
  const { LimaAutomations } = ChromeUtils.importESModule("resource://lima/LimaAutomations.sys.mjs");
  const out = {};
  const preview = LimaAutomations.preview(window, { title: "x", trigger: { kind: "command" }, steps: [{ type: "clearAll" }, { type: "archiveFolder", folder: "Nowhere" }] });
  out.preview = preview.steps.map(step => step.text);
  // A condition that can't hold skips a scheduled run, and History says why.
  const skipping = await LimaBridge.request("automation.save", { automation: { id: "r4-skip", title: "Only in Nowhere", trigger: { kind: "command" },
    conditions: { folderHasTabs: "Nowhere" }, steps: [{ id: "s", type: "notify", title: "Should not show" }], createdAt: 0, updatedAt: 0 } });
  const skipped = await LimaAutomations.run(window, skipping, { trigger: "time" });
  out.skipped = skipped.skipped ?? null;
  const byHand = await LimaAutomations.run(window, skipping, { trigger: "command" });
  out.byHandRan = byHand.ok && byHand.steps.length === 1;
  // A command step runs a ⌘K command (Generate UUID) and passes on its text.
  const commanded = await LimaAutomations.run(window, { title: "UUID", trigger: { kind: "command" },
    steps: [{ id: "a", type: "command", command: "uuid", title: "Generate UUID" }, { id: "b", type: "copy" }] }, { trigger: "preview" });
  out.command = { ok: commanded.ok, result: commanded.result };
  out.commands = LimaAutomations.automationCommands().some(item => item.id === "uuid") && !LimaAutomations.automationCommands().some(item => item.id.startsWith("automation:"));
  await wait(500);
  const saved = await LimaBridge.request("automation.get", { id: "r4-skip" });
  out.history = (saved.runs ?? []).map(entry => entry.skipped ?? entry.trigger);
  await LimaBridge.request("automation.delete", { id: "r4-skip" });
  return out;
});
"""

DOWNLOADS = COMMON + r"""
const [base, folder] = arguments;
run(async () => {
  const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
  const { saveDownloadToNotebook, notebookKind } = ChromeUtils.importESModule("resource://lima/LimaDownloads.sys.mjs");
  Services.prefs.setStringPref("lima.downloads.rules", JSON.stringify([{ id: "p", kind: "type", match: "pdfs", folder: PathUtils.join(folder, "Papers") }]));
  const list = await Downloads.getList(Downloads.PUBLIC);
  const download = await Downloads.createDownload({ source: `${base}/paper.pdf`, target: PathUtils.join(folder, "paper.pdf") });
  await list.add(download);
  await download.start();
  const moved = await until(() => download.target.path.includes("/Papers/") && download.target.path, 8000);
  const exists = moved ? await IOUtils.exists(moved) : false;
  const left = await IOUtils.exists(PathUtils.join(folder, "paper.pdf"));
  const kind = notebookKind(download);
  const note = await saveDownloadToNotebook(window, download);
  const saved = note ? await LimaBridge.request("notes.get", { id: note.id }) : null;
  Services.prefs.clearUserPref("lima.downloads.rules");
  return { moved: !!moved, exists, left, kind, attached: /lima-attachment:[\w-]+\.pdf/.test(saved?.markdown ?? "") };
});
"""

EXTRAS = COMMON + r"""
run(async () => {
  const out = {};
  // Browsing Rewind never pictures sign-in, bank or mail pages, or sites you exclude.
  const { thumbnailAllowed } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  Services.prefs.setStringPref("lima.rewind.thumbnailExclusions", "private.example");
  out.pictures = { article: thumbnailAllowed("https://news.example/story"), login: thumbnailAllowed("https://example.com/login"),
    bank: thumbnailAllowed("https://www.mybank.example/banking"), excluded: thumbnailAllowed("https://docs.private.example/x") };
  Services.prefs.clearUserPref("lima.rewind.thumbnailExclusions");
  // A calculation saves to the Notebook with its expression.
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  LimaSearchPanel.open(window, "");
  const panel = LimaSearchPanel.panelFor(window);
  const input = document.getElementById("lima-search-input");
  input.value = "12*12";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  const row = await until(() => (panel.items ?? []).find(item => item.kind === "tool"));
  out.calcRow = !!row;
  if (row) {
    panel.rowActions(row);
    const save = (panel.actionsFor?.actions ?? []).find(action => action.key === "act:note");
    out.calcSave = !!save;
    if (save) await save.run();
    const notes = await until(async () => (await LimaBridge.request("notes.list")).find(note => note.title.startsWith("12*12")));
    out.calcNote = notes ? (await LimaBridge.request("notes.get", { id: notes.id })).markdown : null;
  }
  panel.close({ restoreFocus: false });
  return out;
});
"""

UI = r"""
const find = name => document.querySelector(`[aria-label="${CSS.escape(name)}"]`)
  ?? [...document.querySelectorAll("button")].find(node => node.textContent.trim() === name);
"""


class Run:
    def __init__(self, lima):
        self.lima, self.failures, self.results = lima, [], {}

    def chrome(self, script, *args):
        value = run_script(self.lima.send, "chrome", script, list(args))
        if isinstance(value, dict) and value.get("error"):
            raise RuntimeError(f"{value['error']}\n{value.get('stack', '')}")
        return value

    def content(self, script, *args):
        self.lima.send("Marionette:SetContext", {"value": "content"})
        return self.lima.send("WebDriver:ExecuteScript", {"script": script, "args": list(args)})["value"]

    def content_async(self, script, *args):
        self.lima.send("Marionette:SetContext", {"value": "content"})
        return self.lima.send("WebDriver:ExecuteAsyncScript", {"script": script, "args": list(args)})["value"]

    def navigate(self, url):
        self.lima.send("Marionette:SetContext", {"value": "content"})
        self.lima.send("WebDriver:Navigate", {"url": url})

    def until(self, script, *args, tries=60):
        for _ in range(tries):
            value = self.content(script, *args)
            if value:
                return value
            time.sleep(0.25)
        return None

    def check(self, ok, label):
        if not ok:
            self.failures.append(label)
        print(("ok   " if ok else "FAIL ") + label, flush=True)

    def shot(self, name):
        SHOTS.mkdir(parents=True, exist_ok=True)
        self.lima.send("Marionette:SetContext", {"value": "chrome"})
        data = self.lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
        (SHOTS / f"{name}.png").write_bytes(base64.b64decode(data))


def settings(run):
    run.navigate("about:lima?view=integrations&section=permissions")
    rows = run.until("return [...document.querySelectorAll('.site-permission-site')].map(node => node.dataset.origin);")
    run.results["permission sites"] = rows
    run.check(rows and "https://meet.example.com" in rows and "https://news.example.org" in rows, "Site permissions list every site")
    run.check(rows and not any("secret" in row for row in rows), "a private window's permission isn't listed")
    run.shot("site-permissions")
    run.content(UI + 'const select = find("Camera on meet.example.com"); select.value = "2"; select.dispatchEvent(new Event("change", { bubbles: true })); return true;')
    time.sleep(0.6)
    run.check(run.chrome(PERMS)["camera"] == 2, "changing Camera to Block changes Gecko's permission")
    run.content(UI + 'find("Remove Notifications for meet.example.com").click(); return true;')
    time.sleep(0.6)
    run.check(run.chrome(PERMS)["notifications"] == 0, "Remove clears the permission, so the site asks again")
    run.content(UI + 'const select = find("Autoplay for new sites"); select.value = "5"; select.dispatchEvent(new Event("change", { bubbles: true })); return true;')
    time.sleep(0.6)
    run.check(run.chrome(PERMS)["autoplay"] == 5, "the Autoplay default follows its menu")
    run.content(UI + 'const select = find("Autoplay for new sites"); select.value = "1"; select.dispatchEvent(new Event("change", { bubbles: true })); return true;')


def blocked(run, base):
    host = base.split("//")[1].split(":")[0]
    run.navigate("about:lima?view=integrations&section=blocked")
    run.until(UI + 'return !!find("Blocked sites");')
    run.content(UI + 'const area = find("Blocked sites"); area.value = arguments[0]; area.closest(".card").querySelector("button").click(); return true;', host)
    time.sleep(0.8)
    landed = run.chrome(BLOCKED, f"{base}/blocked-me", "load")
    run.results["blocked page"] = landed
    run.check(isinstance(landed, str) and landed.startswith("about:lima?view=blocked"), "a blocked site shows the Blocked page")
    if isinstance(landed, str) and landed.startswith("about:lima?view=blocked"):
        time.sleep(0.8)
        run.shot("blocked-page")
        run.content(UI + 'find("Allow for 15 Minutes").click(); return true;')
        allowed = run.chrome(BLOCKED, f"{base}/blocked-me", "wait")
        run.check(isinstance(allowed, str) and "blocked-me" in allowed, "Allow for 15 Minutes loads the site")
    run.navigate("about:lima?view=integrations&section=blocked")
    run.until(UI + 'return !!find("Blocked sites");')
    run.content(UI + 'const area = find("Blocked sites"); area.value = ""; area.closest(".card").querySelector("button").click(); return true;')
    time.sleep(0.5)


def data(run):
    run.navigate("about:lima?view=integrations&section=data")
    rows = run.until("return [...document.querySelectorAll('.data-categories [data-category]')].map(node => node.dataset.category);")
    run.results["data categories"] = rows
    run.check(rows == ["notes", "timeline", "clipboard", "automationRuns", "mcpActivity", "caches", "commands"], "Delete data lists each kind")
    run.shot("delete-data")
    run.content("window.confirm = () => true; return true;")
    run.content(UI + 'find("Back up now").click(); return true;')
    run.until("return [...document.querySelectorAll('[role=status]')].some(node => node.textContent === 'Backed up.');")
    run.content('[...document.querySelectorAll(".backup-list button")].find(node => node.textContent === "Verify").click(); return true;')
    verified = run.until("const text = [...document.querySelectorAll('[role=status]')].map(node => node.textContent).join(' '); return /good to restore|damaged/.test(text) && text;")
    run.results["verify"] = verified
    run.check(bool(verified) and "good to restore" in verified, "Verify reads a fresh backup back")


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-privacy-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            base = f"http://127.0.0.1:{server.server_address[1]}"
            run = Run(lima)
            try:
                lima.start()
                setup = run.chrome(SETUP)
                run.check(not setup["failures"], f"startup had no failures ({setup['failures']})")
                settings(run)
                blocked(run, base)
                data(run)
                private = run.chrome(PRIVATE, base)
                run.results["private"] = private
                run.check(private["controlRecorded"], "a regular closed tab reaches Browsing Rewind (the check works)")
                run.check(private["rewind"] == 0 and not private["history"] and private["pictures"] <= 0 and private["recentCommands"],
                          "a private window leaves no Rewind entry, History, picture or recent command")
                send = run.chrome(SEND, base)
                run.results["send"] = send
                run.check(send["pageMenu"], "the page menu has Send To")
                run.check(send["pageTargets"] == ["New Note", "Append to Note…", "Reminders", "Calendar", "QR Code", "Copy as Markdown Link"], "Send To for a page")
                run.check("Calculator" in send["mathTargets"] and "Copy as Markdown Link" not in send["mathTargets"], "Send To for a sum offers the calculator")
                run.check(send["markdown"] == f"[Send \\(page\\)]({base}/send-page)" or send["markdown"].startswith("[Send"), f"Copy as Markdown Link ({send['markdown']})")
                run.check(send["noteLinks"] == {"opened": 3, "added": 3, "grouped": 3, "folder": False}, f"a note's links open as one temporary group ({send['noteLinks']})")
                if send["qrTab"]:
                    run.navigate(f"about:lima?view=qr&text={base}/send-page")
                    width = run.content_async(QR)
                    run.check(width and width > 100, f"the QR code page draws a code ({width}px)")
                    run.shot("qr-code")
                else:
                    run.check(False, "Send To ▸ QR Code opens its page")
                downloads = run.chrome(DOWNLOADS, base, folder)
                run.results["downloads"] = downloads
                run.check(downloads["moved"] and downloads["exists"] and not downloads["left"], "a download rule moves a finished PDF into its folder")
                run.check(downloads["kind"] == "pdf" and downloads["attached"], "Save to Notebook puts a downloaded PDF in a note")
                extras = run.chrome(EXTRAS)
                run.results["extras"] = extras
                run.check(extras["pictures"] == {"article": True, "login": False, "bank": False, "excluded": False},
                          f"Rewind skips pictures of sign-in, bank and excluded sites ({extras['pictures']})")
                run.check((extras.get("calcNote") or "").startswith("`12*12` = **144**"), f"a calculation saves with its expression ({extras.get('calcNote')})")
                automations = run.chrome(AUTOMATIONS)
                run.results["automations"] = automations
                run.check(any("No temporary tabs" in text or "Closes" in text for text in automations["preview"]) and
                          any("no folder named" in text for text in automations["preview"]), "the preview says what each step would do")
                run.check(automations["skipped"] == "Only if “Nowhere” has tabs" and automations["byHandRan"], "a condition skips a scheduled run but not one you start")
                run.check(automations["command"]["ok"] and len(automations["command"]["result"]) == 36 and automations["commands"], "a command step runs a ⌘K command")
                run.check("Only if “Nowhere” has tabs" in automations["history"], "History says why a run was skipped")
            finally:
                lima.shut_down()
        print(json.dumps(run.results, indent=2, ensure_ascii=False))
        if run.failures:
            print("\n".join(["", "Failed:"] + run.failures))
            sys.exit(1)
        print("privacy controls: every check passed")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "build/Lima.app"))
