#!/usr/bin/env python3
"""Every way of sharing a note finishes, or says why not, within 5 seconds.

Round 8 (A4): Share on a note sat on "Opening…" for ever. The shared-note
page (lima.liamhosfeld.com/n) imports Lima's rich-content.js, which imports
four more modules the site never had, so the page's script never ran and
"Opening the note…" stayed. Inside Lima, the share sheet waited on each
image and on the PDF with no limit, and errors after the sheet closed went
nowhere.

In a packaged Lima, with a note that has a table and an image:
- Link: the sheet makes the link and Copy Link copies it, within 5 s;
  with the image read stalled (a stand-in runtime), the link is still made,
  without the image, within 5 s.
- PDF, Markdown, HTML and Copy finish within 5 s (files go to a test folder,
  never your Downloads); a stalled PDF says so on the note's status line
  within 5 s.
- macOS Share hands the PDF to the system picker (a stand-in for macOS's
  sharing service, so no picker opens) within 5 s; a stalled one says so.
- The shared link opens: the site's page, served here as the site serves it
  (its security headers, the modules shared_modules.py copies), shows the
  note within 5 s; with the app's modules missing, as on the site before,
  it still shows the note; with its script missing altogether it says it
  couldn't open the note instead of "Opening the note…".

    python3 browser/tests/notes_share.py build/Lima.app
"""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from functools import partial
import json
from pathlib import Path
import shutil
import sys
import tempfile
import threading
import time

from lima_fixture import Lima
from notes_editor import Session, check

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "site"))
import shared_modules  # noqa: E402

LIMIT_MS = 5000
CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self'; "
       "connect-src https://storage.googleapis.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")


class Site(SimpleHTTPRequestHandler):
    """The site as nginx serves it: /n is n.html, modules are JavaScript, the same CSP."""
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript", ".js": "text/javascript"}

    def do_GET(self):
        if self.path.split("#")[0].split("?")[0] == "/n":
            self.path = "/n.html"
        return super().do_GET()

    def end_headers(self):
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *_):
        pass


def site_copy(folder, modules=True, viewer=True):
    """site/public with (or without) the app's modules and the viewer script."""
    target = Path(folder)
    shutil.copytree(ROOT / "site/public", target, dirs_exist_ok=True)
    if modules:
        shared_modules.copy(target)
    if not viewer:
        (target / "note-view.js").unlink()
    return target


OPEN_SHEET = """
  for (const sheet of document.querySelectorAll(".share-sheet")) sheet.close();
  const more = document.querySelector(".fmt-menu-button[aria-label='More']");
  more.click();
  await wait(200);
  [...document.querySelectorAll(".fmt-menu-item")].find(item => item.textContent.includes("Share…")).click();
  let sheet = null;
  for (let i = 0; i < 50 && !(sheet = document.querySelector(".share-sheet[open]")); i++) await wait(50);
  return !!sheet;
"""

# Choose a way, press its button, and time until it finishes (the sheet
# closes and the status line settles) or says why not.
RUN_KIND = """
  const sheet = document.querySelector(".share-sheet[open]");
  const status = () => (document.querySelector(".page-status")?.textContent ?? "").trim();
  const started = performance.now();
  // The link has to be made first; that counts too.
  if (args.kind === "link") {
    for (let i = 0; i < 200 && /Making the link/.test(sheet.querySelector(".share-line").textContent); i++) await wait(25);
  }
  const line = sheet.querySelector(".share-line").textContent;
  sheet.querySelector(`.share-kind[data-kind='${args.kind}']`).click();
  document.documentElement.dataset.limaShareRun = JSON.stringify({ started, line, before: status() });
  return true;
"""

# After a real click on the button (Copy needs one, as from a person).
WAIT_KIND = """
  const sheet = document.querySelector(".share-sheet") ?? { isConnected: false };
  const status = () => (document.querySelector(".page-status")?.textContent ?? "").trim();
  const { started, line, before } = JSON.parse(document.documentElement.dataset.limaShareRun);
  const settled = () => {
    const message = sheet.isConnected ? sheet.querySelector(".share-message")?.textContent ?? "" : "";
    const now = status();
    if (message) return { message };
    if (!sheet.isConnected || !sheet.open) {
      if (now && !/…$/.test(now) && now !== before) return { status: now };
    }
    return null;
  };
  let result = null;
  for (let i = 0; i < 300 && !(result = settled()); i++) await wait(25);
  return { kind: args.kind, line, ms: Math.round(performance.now() - started), ...(result ?? { hung: true, status: status() }) };
"""

STALL = """
  // A stand-in for a runtime or a page that never answers.
  const { LimaNotebook } = ChromeUtils.importESModule("resource://lima/LimaNotebook.sys.mjs");
  globalThis.limaShareOriginals ??= { request: LimaBridge.request, fromPage: LimaNotebook.fromPage };
  const originals = globalThis.limaShareOriginals;
  LimaBridge.request = (method, params) => (args.stall.includes(method) ? new Promise(() => {}) : originals.request.call(LimaBridge, method, params));
  LimaNotebook.fromPage = function (win, browser, details) {
    return args.stall.includes(`notebook.${details?.action}`) ? new Promise(() => {}) : originals.fromPage.call(this, win, browser, details);
  };
  return true;
"""

# Files go to a test folder; macOS's sharing service is a stand-in, so no picker opens.
SETUP = """
  Services.prefs.setIntPref("browser.download.folderList", 2);
  Services.prefs.setStringPref("browser.download.dir", args.downloads);
  Services.prefs.setBoolPref("browser.download.useDownloadDir", true);
  Services.prefs.setBoolPref("browser.download.always_ask_before_handling_new_types", false);
  window.limaShared = [];
  const fake = {
    QueryInterface: ChromeUtils.generateQI(["nsIMacSharingService"]),
    getSharingProviders() { return []; },
    shareUrl() {},
    openSharingPreferences() {},
    shareUrlWithPicker(anchor, urls, names, title) { window.limaShared.push({ urls, names, title }); },
  };
  const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
  registrar.registerFactory(Components.ID("{4b0e3f9e-6a51-4f7e-9d0b-2f1d6c1a7e31}"), "Lima test sharing service",
    "@mozilla.org/widget/macsharingservice;1", { createInstance: iid => fake.QueryInterface(iid) });
  return true;
"""


def main(app):
    failures, results = [], {}
    with tempfile.TemporaryDirectory(prefix="lima-share-", dir="/tmp") as folder:
        downloads = Path(folder) / "downloads"
        downloads.mkdir()
        sites = {name: site_copy(Path(folder) / name, **options)
                 for name, options in {"site": {}, "before": {"modules": False}, "broken": {"modules": False, "viewer": False}}.items()}
        servers = {}
        for name, path in sites.items():
            server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Site, directory=str(path)))
            threading.Thread(target=server.serve_forever, daemon=True).start()
            servers[name] = server
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1200, "height": 800})
            session = Session(lima)
            session.chrome(SETUP, downloads=str(downloads))
            session.editor("structured")
            image = session.chrome("""
              const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
              canvas.width = 240; canvas.height = 160;
              const context = canvas.getContext("2d");
              context.fillStyle = "#2e7d32"; context.fillRect(0, 0, 240, 160);
              return await LimaBridge.request("notes.attachment.put", { data: canvas.toDataURL("image/png").split(",")[1] });
            """)
            note = session.create("Packing list", "Leave at 9.\n\n| Item | Count |\n| --- | --- |\n| Socks | 4 |\n| Shirts | 3 |\n\n"
                                  f"![Map](lima-attachment:{image['id']})\n\nSee you there.")
            session.open(note["id"], structured=True)

            def share(kind, stall=()):
                session.chrome(STALL, stall=list(stall))
                check(session.content(OPEN_SHEET) is True, f"{kind}: the share sheet opened", failures)
                session.content(RUN_KIND, kind=kind)
                button = session.send("WebDriver:FindElement", {"using": "css selector", "value": ".share-sheet[open] .share-go"})["value"]
                session.send("WebDriver:ElementClick", {"id": next(iter(button.values()))})
                outcome = session.content(WAIT_KIND, kind=kind)
                session.chrome(STALL, stall=[])
                session.content('for (const sheet of document.querySelectorAll(".share-sheet")) sheet.close(); await wait(100); return true;')
                print(f"  {kind}{' (stalled)' if stall else ''}: {outcome}")
                return outcome

            for kind in ("link", "pdf", "markdown", "html", "copy", "system"):
                outcome = share(kind)
                results[kind] = outcome
                check(not outcome.get("hung") and outcome["ms"] < LIMIT_MS, f"{kind} finishes within 5 s: {outcome}", failures)
                check("message" not in outcome, f"{kind} works: {outcome}", failures)
            link = session.chrome("return await navigator.clipboard.readText();")
            # (Copy ran after Link; read the link again from a fresh sheet.)
            stalled_link = share("link", stall=["notes.attachment.get"])
            link = session.chrome("return await navigator.clipboard.readText();")
            results["linkStalledImage"] = stalled_link
            check(not stalled_link.get("hung") and stalled_link["ms"] < LIMIT_MS and "message" not in stalled_link,
                  f"a link is still made, without the image, when reading it stalls: {stalled_link}", failures)
            check(link.startswith("https://lima.liamhosfeld.com/n#"), f"Copy Link copies a share link: {link[:60]}", failures)
            for kind, method in (("pdf", "notebook.pdf"), ("system", "notebook.share")):
                outcome = share(kind, stall=[method])
                results[f"{kind}Stalled"] = outcome
                check(not outcome.get("hung") and outcome["ms"] <= LIMIT_MS + 1000 and "in time" in (outcome.get("status") or outcome.get("message") or ""),
                      f"a stalled {kind} says so within 5 s: {outcome}", failures)
            files = sorted(path.name for path in downloads.iterdir())
            results["files"] = files
            check(any(name.endswith(".pdf") for name in files) and any(name.endswith(".md") for name in files)
                  and any(name.endswith(".html") for name in files), f"PDF, Markdown and HTML were saved: {files}", failures)
            shared = session.chrome("return window.limaShared;")
            results["macShare"] = shared
            check(len(shared) >= 1 and shared[0]["urls"][0].endswith(".pdf"), f"macOS Share got the note as a PDF: {shared}", failures)

            # The link opens, as the site serves it.
            fragment = link.split("#", 1)[1]
            for name, want in (("site", "note"), ("before", "note"), ("broken", "failed")):
                url = f"http://127.0.0.1:{servers[name].server_address[1]}/n#{fragment}"
                session.send("Marionette:SetContext", {"value": "content"})
                session.send("WebDriver:Navigate", {"url": "about:blank"})
                started = time.time()
                session.send("WebDriver:Navigate", {"url": url})
                page = session.content("""
                  const started = performance.now();
                  const opened = () => document.querySelector(".shared-title") || document.querySelector("[data-note-failed]");
                  for (let i = 0; i < 160 && !opened(); i++) await wait(50);
                  return { title: document.querySelector(".shared-title")?.textContent ?? null,
                    cells: [...document.querySelectorAll(".shared-sheet td")].map(cell => cell.textContent),
                    failed: document.querySelector("[data-note-failed]")?.textContent ?? null,
                    opening: /Opening the note/.test(document.body.textContent), ms: Math.round(performance.now() - started), url: location.href.split("#")[0],
                    socks: /Socks/.test(document.querySelector(".shared-sheet")?.textContent ?? "") };
                """)
                page["sinceNavigate"] = round((time.time() - started) * 1000)
                results[f"viewer_{name}"] = page
                print(f"  viewer ({name}): {page}")
                if want == "note":
                    # Without the app's modules the table shows as text; the note still opens.
                    tabled = "Socks" in page["cells"] if name == "site" else page["socks"]
                    check(page["title"] == "Packing list" and tabled and not page["opening"],
                          f"the shared link shows the note ({name}): {page}", failures)
                else:
                    check(page["failed"] and not page["opening"] and page["sinceNavigate"] < LIMIT_MS + 3000,
                          f"a viewer that can't run says so instead of 'Opening the note…': {page}", failures)
            print(json.dumps(results, indent=1))
            if failures:
                raise RuntimeError("\n".join(failures))
            print("Every way of sharing a note finished or said why within 5 s, and the shared link opens.")
        finally:
            for server in servers.values():
                server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
