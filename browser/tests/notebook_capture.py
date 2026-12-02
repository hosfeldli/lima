#!/usr/bin/env python3
"""Verify sidebar and page-menu captures reach the global Notebook."""
import base64
import http.server
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima


CAPTURE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const noteMenu = document.getElementById("lima-page-save");
  const selected = gBrowser.selectedTab;
  const command = id => document.getElementById(id).dispatchEvent(new Event("command", { bubbles: true }));
  const find = async markdown => {
    for (let i = 0; i < 60; i++) {
      const notes = await LimaBridge.request("notes.list");
      if (notes.some(note => note.excerpt === markdown)) return true;
      await wait(100);
    }
    return false;
  };
  const url = "https://example.com/captured?part=2#reference";
  const title = "Source example";
  const originalMenu = window.gContextMenu;
  try {
    window.gContextMenu = { browser: { currentURI: Services.io.newURI(url), contentTitle: title },
      isTextSelected: true, selectionInfo: { fullText: "An excerpt\nA second line" } };
    command(noteMenu.id);
    const selection = await find("> An excerpt\n> A second line\n\n<" + url + ">");
    window.gContextMenu.selectionInfo = { fullText: "let x = 42;" };
    command("lima-page-save-code");
    const code = await find("\u0060\u0060\u0060\nlet x = 42;\n\u0060\u0060\u0060\n\n<" + url + ">");
    window.gContextMenu.selectionInfo = { fullText: "" };
    command(noteMenu.id);
    const page = await find(title + "\n\n<" + url + ">");
    const target = await LimaBridge.request("notes.create", { title: "Append target", markdown: "Existing text" });
    window.gContextMenu.selectionInfo = { fullText: "Appended selection" };
    command("lima-page-append-note");
    const menu = () => document.querySelector("#lima-action-notice select[aria-label='Choose a note']");
    for (let i = 0; i < 40 && !menu(); i++) await wait(100);
    const picker = menu();
    let chose = false;
    if (picker) {
      picker.value = target.id;
      const append = [...document.querySelectorAll("#lima-action-notice button")].find(button => button.textContent === "Append");
      chose = picker.value === target.id && !!append;
      if (chose) append.click();
    }
    const saved = await find("Existing text\n\n> Appended selection\n\n<" + url + ">");
    const updated = await LimaBridge.request("notes.get", { id: target.id });
    const appended = saved && chose && updated.title === "Append target";
    const appendDiagnostics = appended ? null : {
      chose, body: updated.markdown, notice: document.getElementById("lima-action-notice")?.textContent,
    };
    const principal = Services.scriptSecurityManager.getSystemPrincipal();
    const tabs = ["one", "two"].map(name => {
      const row = gBrowser.addTab("https://example.com/" + name, { triggeringPrincipal: principal, inBackground: true, createLazyBrowser: true });
      row.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
      return row;
    });
    gBrowser.addTabGroup(tabs, { label: "Research links", insertBefore: tabs[0] });
    const previous = window.TabContextMenu.contextTab;
    window.TabContextMenu.contextTab = tabs[0];
    command("lima-tabctx-save-tabs");
    let grouped = false;
    for (let i = 0; i < 70; i++) {
      const note = (await LimaBridge.request("notes.list")).find(row => row.title === "Research links");
      if (note) {
        const content = await LimaBridge.request("notes.get", { id: note.id });
        grouped = content.markdown.includes("<https://example.com/one>") && content.markdown.includes("<https://example.com/two>");
        break;
      }
      await wait(100);
    }
    window.TabContextMenu.contextTab = previous;
    const sameTab = gBrowser.selectedTab === selected;
    const noteOpen = () => gBrowser.selectedBrowser.currentURI.spec.startsWith("about:lima?note=");
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyN", key: "n", metaKey: true, altKey: true, shiftKey: true }));
    for (let i = 0; i < 40 && !noteOpen(); i++) await wait(100);
    return { selection, code, page, appended, grouped, sameTab, quickNote: noteOpen(),
      ...(appendDiagnostics ? { appendDiagnostics } : {}) };
  } finally {
    window.gContextMenu = originalMenu;
  }
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""


RICH_CAPTURE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const command = id => document.getElementById(id).dispatchEvent(new Event("command", { bubbles: true }));
  const noteWith = async (title, predicate) => {
    for (let i = 0; i < 80; i++) {
      const notes = (await LimaBridge.request("notes.list")).filter(note => note.title === title);
      for (const note of notes) {
        const saved = await LimaBridge.request("notes.get", { id: note.id });
        if (predicate(saved.markdown)) return saved;
      }
      await wait(100);
    }
    return null;
  };
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const articleURL = root + "/article";
  const imageURL = root + "/image.png";
  const pdfURL = root + "/document.pdf";
  const articleTab = gBrowser.addTab(articleURL, { triggeringPrincipal: principal, inBackground: true });
  const browser = articleTab.linkedBrowser;
  const originalMenu = window.gContextMenu;
  try {
    gBrowser.selectedTab = articleTab;
    for (let i = 0; i < 80 && browser.contentTitle !== "Garden notes"; i++) await wait(100);
    if (browser.contentTitle !== "Garden notes") throw new Error("Could not load the test article.");
    window.gContextMenu = { browser, isTextSelected: false };
    command("lima-page-save-article");
    const readable = await noteWith("Garden notes", body => body.includes("save the seed") && body.includes(articleURL));
    window.gContextMenu = { browser, onImage: true, imageURL };
    command("lima-page-save-image");
    const image = await noteWith("Garden notes", body => body.includes("![Garden notes](lima-attachment:") &&
      body.includes(imageURL) && body.includes(articleURL));
    const imageID = image?.markdown.match(/lima-attachment:([a-f0-9-]+)/i)?.[1];
    const imageData = imageID && (await LimaBridge.request("notes.attachment.get", { id: imageID })).data;
    window.gContextMenu = { browser: { contentTitle: "Garden PDF", currentURI: Services.io.newURI(pdfURL), documentContentType: "application/pdf" } };
    command("lima-page-save-pdf");
    const pdf = await noteWith("Garden PDF", body => body.includes("lima-attachment:") && body.includes(".pdf)") && body.includes(pdfURL));
    const pdfID = pdf?.markdown.match(/lima-attachment:([a-f0-9-]+)[.]pdf/i)?.[1];
    const pdfData = pdfID && (await LimaBridge.request("notes.attachment.get", { id: pdfID })).data;
    return { article: !!readable, image: !!imageData?.startsWith("iVBORw0K"), pdf: pdfData === expectedPDF,
      ...(pdf ? { noteId: pdf.id } : {}), notice: document.getElementById("lima-action-notice")?.textContent };
  } finally {
    window.gContextMenu = originalMenu;
  }
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

PDF = b"""%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Count 0 /Kids [] >>
endobj
%%EOF
"""
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC")


class Captures(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        paragraph = "Gardeners save the seed from healthy plants in late summer. The seed is dried in a shaded place, kept in a labeled envelope, and checked before planting in spring. Some vegetables produce seeds slowly, and they benefit from extra space."
        article = ("<html><head><title>Garden notes</title></head><body><main><article><h1>Garden notes</h1>" +
                   "".join(f"<p>Week {week}. {paragraph}</p>" for week in range(10)) +
                   "</article></main></body></html>").encode()
        media, body = {
            "/article": ("text/html", article),
            "/image.png": ("image/png", PNG),
            "/document.pdf": ("application/pdf", PDF),
        }.get(self.path, ("text/plain", b""))
        self.send_response(200 if body else 404)
        self.send_header("Content-Type", media)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-capture-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            result = lima.run(CAPTURE)
            expected = {"selection", "code", "page", "appended", "grouped", "sameTab", "quickNote"}
            if result.keys() != expected or not all(result.values()):
                raise RuntimeError(result)
            with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Captures) as server:
                threading.Thread(target=server.serve_forever, daemon=True).start()
                root = json.dumps(f"http://127.0.0.1:{server.server_port}")
                pdf = json.dumps(base64.b64encode(PDF).decode())
                rich = lima.run(f"const root = {root}; const expectedPDF = {pdf};\n" + RICH_CAPTURE)
                if not all(rich.get(key) is True for key in ("article", "image", "pdf")):
                    raise RuntimeError(rich)
                send = lima.send
                send("Marionette:SetContext", {"value": "content"})
                send("WebDriver:Navigate", {"url": f"about:lima?note={rich['noteId']}"})
                anchor = "document.querySelector('a[title=\"Download PDF\"]')"
                for _ in range(60):
                    if send("WebDriver:ExecuteScript", {"script": f"return !!{anchor}", "args": [], "newSandbox": True})["value"]:
                        break
                    threading.Event().wait(0.1)
                else:
                    raise RuntimeError("The saved PDF did not render a download link.")
                server.shutdown()
            print("Page, selection, code, article, image, PDF and tab group capture, append to note, and Quick Note passed.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
