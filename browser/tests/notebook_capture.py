#!/usr/bin/env python3
"""Verify sidebar, page-menu and ⌥⌘S captures reach the global Notebook:
selections with their formatting and source, articles, pages with their
description, images and PDFs as attachments, appending to a note picked
from a searchable list, and the capture motion and toast."""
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
      // The source line (site · saved date) follows the link.
      if (notes.some(note => note.excerpt === markdown || note.excerpt.startsWith(markdown + "\n\n*"))) return true;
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
    window.gContextMenu.selectionInfo = { fullText: "" };
    command(noteMenu.id);
    const page = await find(title + "\n\n<" + url + ">");
    const target = await LimaBridge.request("notes.create", { title: "Append target", markdown: "Existing text" });
    window.gContextMenu.selectionInfo = { fullText: "Appended selection" };
    // Send To ▸ Append to Note… (the page menu's submenu).
    ChromeUtils.importESModule("resource://lima/LimaSendTo.sys.mjs").sendTo(window, "append", { text: "Appended selection", url, title, browser: window.gContextMenu.browser }).catch(() => {});
    // A small searchable list: type part of the name, then Return.
    const field = () => document.querySelector("#lima-toasts input[aria-label='Find a note']");
    for (let i = 0; i < 40 && !field(); i++) await wait(100);
    const picker = field();
    let chose = false;
    if (picker) {
      picker.value = "append targ";
      picker.dispatchEvent(new Event("input", { bubbles: true }));
      const options = [...document.querySelectorAll("#lima-toasts [role='option']")].map(option => option.textContent);
      chose = options[0] === "Append target";
      picker.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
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
    // ⌥⌘N is a <key> (LimaShortcuts) bound to this command.
    const quickKey = document.getElementById("lima-key-quick-note");
    const bound = quickKey?.getAttribute("key") === "N" && quickKey.getAttribute("modifiers") === "accel,alt";
    document.getElementById(quickKey?.getAttribute("command") ?? "cmd_limaQuickNote").doCommand();
    for (let i = 0; i < 40 && !noteOpen(); i++) await wait(100);
    return { selection, page, appended, grouped, sameTab, quickNote: bound && noteOpen(),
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
    command("lima-page-save");
    const image = await noteWith("Garden notes", body => body.includes("![Garden notes](lima-attachment:") &&
      body.includes(imageURL) && body.includes(articleURL));
    const imageID = image?.markdown.match(/lima-attachment:([a-f0-9-]+)/i)?.[1];
    const imageData = imageID && (await LimaBridge.request("notes.attachment.get", { id: imageID })).data;
    window.gContextMenu = { browser: { contentTitle: "Garden PDF", currentURI: Services.io.newURI(pdfURL), documentContentType: "application/pdf" } };
    command("lima-page-save");
    const pdf = await noteWith("Garden PDF", body => body.includes("lima-attachment:") && body.includes(".pdf)") && body.includes(pdfURL));
    const pdfID = pdf?.markdown.match(/lima-attachment:([a-f0-9-]+)[.]pdf/i)?.[1];
    const pdfData = pdfID && (await LimaBridge.request("notes.attachment.get", { id: pdfID })).data;
    // ⌥⌘S on the page in front: a formatted selection keeps its structure
    // and source; a short page keeps its title, description and link; an
    // article keeps its text; an image tab becomes an attachment.
    const { LimaNotebook } = ChromeUtils.importESModule("resource://lima/LimaNotebook.sys.mjs");
    const show = async (path, title) => {
      const tab = gBrowser.addTab(root + path, { triggeringPrincipal: principal });
      gBrowser.selectedTab = tab;
      for (let i = 0; i < 80 && tab.linkedBrowser.contentTitle !== title; i++) await wait(100);
      await wait(200);
      return tab;
    };
    const button = document.getElementById("lima-notes-shortcut");
    let pulsed = 0, travelled = 0;
    const animate = button?.animate;
    if (button) button.animate = function (...rest) { pulsed++; return animate.apply(this, rest); };
    const watcher = new MutationObserver(records => { for (const record of records) for (const node of record.addedNodes) if (node.classList?.contains("lima-capture-thumb")) travelled++; });
    watcher.observe(document.documentElement, { childList: true });
    await show("/formatted", "Formatted");
    await LimaNotebook.capturePage(window);
    const formattedNote = await noteWith("Formatted", body => body.includes("Soil care"));
    const openNote = [...document.querySelectorAll("#lima-toasts button")].some(node => node.textContent === "Open Note");
    await show("/plain", "Plain page");
    await LimaNotebook.capturePage(window);
    const plainNote = await noteWith("Plain page", body => body.includes("short description"));
    await show("/article", "Garden notes");
    // The readable article was saved from the menu already: Lima says so and
    // offers Save Again, which saves it once more.
    const capturing = LimaNotebook.capturePage(window);
    let asked = false;
    for (let i = 0; i < 50 && !asked; i++) {
      const again = [...document.querySelectorAll("#lima-toasts button")].find(node => node.textContent === "Save Again");
      if (again) { asked = true; again.click(); } else await wait(100);
    }
    await capturing;
    const articleNote = await noteWith("Garden notes", body => body.includes("Week 9.") && body.includes(root + "/article") && !body.includes("lima-attachment"));
    const imageTab = gBrowser.addTab(imageURL, { triggeringPrincipal: principal });
    gBrowser.selectedTab = imageTab;
    for (let i = 0; i < 80 && !imageTab.linkedBrowser.documentContentType?.startsWith("image/"); i++) await wait(100);
    const before = (await LimaBridge.request("notes.list")).length;
    await LimaNotebook.capturePage(window);
    const images = (await LimaBridge.request("notes.list")).length === before + 1;
    watcher.disconnect();
    if (button) button.animate = animate;
    const guide = root + "/guide";
    const formatted = formattedNote?.markdown ?? "";
    return { article: !!readable, image: !!imageData?.startsWith("iVBORw0K"), pdf: pdfData === expectedPDF,
      formatted: formatted.startsWith("## Soil care\n\nAdd **compost** and read [the guide](" + guide + ").\n\n- Water `daily`\n- Mulch\n\n<" + root + "/formatted>"),
      plain: /^Plain page\n\nJust a short description\.\n\n<[^>]+\/plain>\n\n\*127\.0\.0\.1 · saved [^*]+\*$/.test(plainNote?.markdown ?? ""),
      plainMarkdown: plainNote?.markdown, dedupAsked: asked,
      readerArticle: !!articleNote, imageTab: images, openNote, pulsed: pulsed >= 4, travelled,
      ...(formatted ? { formattedMarkdown: formatted } : {}),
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
        formatted = (b'<html><head><title>Formatted</title><meta name="description" content="About soil."></head><body>'
                     b'<div id="pick"><h2>Soil care</h2><p>Add <strong style="color:red">compost</strong> and read <a href="/guide">the guide</a>.</p>'
                     b'<ul><li>Water <code>daily</code></li><li>Mulch</li></ul></div><p>Not selected.</p>'
                     b'<script>addEventListener("load", () => getSelection().selectAllChildren(document.getElementById("pick")));</script></body></html>')
        plain = (b'<html><head><title>Plain page</title><meta name="description" content="Just a short description."></head>'
                 b'<body><p>Hi.</p></body></html>')
        media, body = {
            "/formatted": ("text/html", formatted),
            "/plain": ("text/html", plain),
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
            expected = {"selection", "page", "appended", "grouped", "sameTab", "quickNote"}
            if result.keys() != expected or not all(result.values()):
                raise RuntimeError(result)
            with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Captures) as server:
                threading.Thread(target=server.serve_forever, daemon=True).start()
                root = json.dumps(f"http://127.0.0.1:{server.server_port}")
                pdf = json.dumps(base64.b64encode(PDF).decode())
                rich = lima.run(f"const root = {root}; const expectedPDF = {pdf};\n" + RICH_CAPTURE)
                if not all(rich.get(key) is True for key in ("article", "image", "pdf", "formatted", "plain", "readerArticle", "imageTab", "openNote", "pulsed", "dedupAsked")):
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
            print(f"Page, selection (with formatting), article, description, image, PDF and tab group capture, append to a picked note, "
                  f"the capture motion (thumbnails: {rich['travelled']}) and Quick Note passed.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
