#!/usr/bin/env python3
"""Document viewers: every kind opens in a tab under one viewer bar.

Real files are made on this Mac (Word and RTF with textutil, a HEIC with
sips, an XLSX, EPUB and ZIP by hand) and opened the ways people open
them: a file: address in a new tab (File → Open, the address field, a file
dropped on the window), Finder's Open With (browserDOMWindow.openURI from
outside) and Downloads. Each must land on about:lima?view=document with the
bar (name, Open in…, Save…, Save to Notebook) and its kind's view:
converted text, a sortable table with sheet tabs, Markdown with Source,
EPUB chapters with progress, a picture, highlighted code with line numbers,
a ZIP's files, a PDF, and "Lima can't show this kind of file". The
packaged Info.plist registers the kinds for Open With.

Then editing: Markdown, plain text, code and CSV are edited in the tab and
saved over the file with ⌘S (atomically, keeping its line endings); a save
undoes from its toast; a file another app changed asks before it's
overwritten; closing a tab with unsaved changes asks in Lima's own card;
code completes words from the file; and a page can't save any file but its
own.

    python3 browser/tests/documents.py build/Lima.app [--screenshots DIR]
"""
import base64
import json
from pathlib import Path
import plistlib
import struct
import subprocess
import sys
import tempfile
import time
import zipfile
import zlib

from lima_fixture import Lima, run_script


def png(width=64, height=40):
    rows = b"".join(b"\x00" + b"".join(bytes([(x * 4) % 256, 120, 200, 255]) for x in range(width)) for _ in range(height))
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def pdf():
    objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
               "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
               None, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    stream = b"BT /F1 18 Tf 40 100 Td (Lima PDF page) Tj ET"
    out, offsets = bytearray(b"%PDF-1.4\n"), []
    for index, body in enumerate(objects, 1):
        offsets.append(len(out))
        if body is None:
            out += f"{index} 0 obj\n<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"\nendstream\nendobj\n"
        else:
            out += f"{index} 0 obj\n{body}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode() + b"".join(f"{o:010d} 00000 n \n".encode() for o in offsets)
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


def make_files(folder):
    files = {}
    html = folder / "letter.html"
    html.write_text("<h1>Quarterly letter</h1><p>Hello from <b>Lima</b>.</p><table><tr><td>One</td><td>Two</td></tr></table>")
    for ext in ("docx", "rtf"):
        target = folder / f"letter.{ext}"
        subprocess.run(["/usr/bin/textutil", "-convert", ext, str(html), "-output", str(target)], check=True)
        files[ext] = target
    html.unlink()
    files["download"] = folder / "downloaded letter.docx"
    files["download"].write_bytes(files["docx"].read_bytes())
    (folder / "amounts.csv").write_text('Name,Amount\nbanana,10\napple,2\n"cherry, red",33\n')
    files["csv"] = folder / "amounts.csv"
    xlsx = folder / "budget.xlsx"
    with zipfile.ZipFile(xlsx, "w") as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
        z.writestr("xl/workbook.xml", '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
                   '<sheet name="Spending" sheetId="1" r:id="rId1"/><sheet name="Notes &amp; more" sheetId="2" r:id="rId2"/></sheets></workbook>')
        z.writestr("xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/>'
                   '<Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>')
        z.writestr("xl/sharedStrings.xml", "<sst><si><t>Item</t></si><si><t>Cost</t></si><si><t>Rent</t></si><si><t>Food</t></si><si><t>Bike</t></si></sst>")
        z.writestr("xl/worksheets/sheet1.xml", '<worksheet><sheetData>'
                   '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
                   '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>1200</v></c></row>'
                   '<row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><v>300</v></c></row>'
                   '<row r="4"><c r="A4" t="s"><v>4</v></c><c r="B4"><v>45</v></c></row></sheetData></worksheet>')
        z.writestr("xl/worksheets/sheet2.xml", '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Second sheet</t></is></c></row></sheetData></worksheet>')
    files["xlsx"] = xlsx
    (folder / "README.md").write_text("# Read me\n\nSome **bold** words and a list:\n\n- one\n- two\n")
    files["md"] = folder / "README.md"
    book = folder / "story.epub"
    with zipfile.ZipFile(book, "w") as z:
        z.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", '<container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        z.writestr("OEBPS/content.opf", '<package><metadata><dc:title>A Small Story</dc:title><dc:creator>Pip</dc:creator></metadata><manifest>'
                   '<item id="c1" href="text/one.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="text/two.xhtml" media-type="application/xhtml+xml"/>'
                   '<item id="i" href="images/pic.png" media-type="image/png"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>')
        z.writestr("OEBPS/text/one.xhtml", '<html><head><title>One</title></head><body><h1>The beginning</h1><p>Once upon a time.</p>'
                   '<img src="../images/pic.png" alt="pic"/>' + "<p>More words.</p>" * 200 + '</body></html>')
        z.writestr("OEBPS/text/two.xhtml", '<html><body><h1>The end</h1><p>They lived happily.</p></body></html>')
        z.writestr("OEBPS/images/pic.png", png())
    files["epub"] = book
    source = folder / "source.png"
    source.write_bytes(png(120, 80))
    heic = folder / "photo.heic"
    subprocess.run(["/usr/bin/sips", "-s", "format", "heic", str(source), "--out", str(heic)], check=True, capture_output=True)
    source.unlink()
    files["heic"] = heic
    (folder / "script.py").write_text("# A comment\ndef greet(name):\n    return f\"Hello {name}\"\n\nprint(greet('Lima'))\n")
    files["code"] = folder / "script.py"
    archive = folder / "bundle.zip"
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr("a.txt", "alpha")
        z.writestr("notes/b.md", "# B")
        z.writestr("__MACOSX/._a.txt", "junk")
        # A Terminal settings file runs a command when opened: Lima must
        # never launch it, and what it extracts carries the quarantine.
        z.writestr("Invoice.terminal", "<?xml version=\"1.0\"?><plist version=\"1.0\"><dict/></plist>")
    subprocess.run(["/usr/bin/xattr", "-w", "com.apple.quarantine", "0081;5f000000;LimaTestAgent;", str(archive)], check=True)
    files["zip"] = archive
    (folder / "data.xyz").write_bytes(bytes(range(256)))
    files["unknown"] = folder / "data.xyz"
    (folder / "report.pdf").write_bytes(pdf())
    files["pdf"] = folder / "report.pdf"
    (folder / "plain.txt").write_text("Plain text stays Gecko's.")
    files["txt"] = folder / "plain.txt"
    return files


# Opens `url` the way `how` says and returns the tab's Marionette handle once it settles.
OPEN = """
const [url, how, done] = arguments;
(async () => {
  const system = Services.scriptSecurityManager.getSystemPrincipal();
  const before = new Set(gBrowser.tabs);
  if (how === "tab") gBrowser.selectedTab = gBrowser.addTab(url, { triggeringPrincipal: system });
  else if (how === "drop") openTrustedLinkIn(url, "tab");
  else if (how === "finder") window.browserDOMWindow.openURI(Services.io.newURI(url), null, Ci.nsIBrowserDOMWindow.OPEN_NEWTAB, Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL, system);
  else if (how === "download") ChromeUtils.importESModule("resource://lima/LimaDocuments.sys.mjs").LimaDocuments.openDownload(window, url);
  let tab;
  for (let i = 0; i < 100 && !tab; i++) { tab = gBrowser.tabs.find(t => !before.has(t)); if (!tab) await new Promise(r => setTimeout(r, 100)); }
  if (!tab) return { error: "no new tab" };
  gBrowser.selectedTab = tab;
  const browser = tab.linkedBrowser;
  for (let i = 0; i < 100 && (browser.currentURI.spec === "about:blank" || browser.webProgress?.isLoadingDocument); i++) await new Promise(r => setTimeout(r, 100));
  const { NavigableManager } = ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs");
  return { url: browser.currentURI.spec, handle: NavigableManager.getIdForBrowser(browser) };
})().then(done, error => done({ error: String(error) }));
"""

# In the viewer page: waits for the bar and the kind's view, then reports.
INSPECT = """
const [kind, done] = arguments;
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  for (let i = 0; i < 200 && !document.querySelector(".doc-bar .doc-actions button[data-action=open]") && !document.querySelector(".doc-cannot"); i++) await sleep(100);
  await sleep(300);
  const bar = document.querySelector(".doc-bar");
  const out = {
    title: document.title,
    name: bar?.querySelector(".doc-name strong")?.textContent,
    actions: [...(bar?.querySelectorAll(".doc-actions button") ?? [])].map(b => b.textContent.trim()),
    kind: document.documentElement.dataset.kind,
    cannot: document.querySelector(".doc-cannot h1")?.textContent ?? null,
    error: document.querySelector(".doc-body .error")?.textContent ?? null,
  };
  const frame = document.querySelector(".doc-frame");
  const frameText = async () => { for (let i = 0; i < 50; i++) { const text = frame?.contentDocument?.body?.textContent; if (text && text.trim()) return text; await sleep(100); } return ""; };
  if (kind === "word") out.text = (await frameText()).replace(/\\s+/g, " ").trim();
  if (kind === "sheet") {
    const head = () => [...document.querySelectorAll(".doc-table thead th")].map(th => th.textContent.replace(/[↑↓]/g, "").trim());
    const column = n => [...document.querySelectorAll(".doc-table tbody tr")].map(tr => tr.children[n]?.textContent);
    out.head = head();
    out.tabs = [...document.querySelectorAll(".doc-sheet-tabs:not([hidden]) button")].map(b => b.textContent);
    out.before = column(1);
    document.querySelectorAll(".doc-table thead th button")[1]?.click();
    await sleep(50);
    out.ascending = column(1);
    document.querySelectorAll(".doc-table thead th button")[1]?.click();
    await sleep(50);
    out.descending = column(1);
    if (out.tabs.length > 1) { document.querySelectorAll(".doc-sheet-tabs button")[1].click(); await sleep(50); out.second = document.querySelector(".doc-table thead th")?.textContent.trim(); }
  }
  if (kind === "markdown") {
    out.heading = document.querySelector(".doc-markdown h1")?.textContent;
    document.querySelector(".doc-actions button[data-action=edit]")?.click();
    await sleep(50);
    const input = document.querySelector(".te-input");
    out.source = !!input && !input.closest(".te").hidden && input.value.startsWith("# Read me") && document.activeElement === input;
  }
  if (kind === "epub") {
    out.chapters = [...document.querySelectorAll(".doc-chapters option")].map(o => o.textContent);
    out.text = (await frameText()).slice(0, 60);
    const img = document.querySelector(".doc-frame")?.contentDocument?.querySelector("img");
    out.picture = !!img && img.src.startsWith("data:image/png");
    out.progress = document.querySelector(".doc-progress")?.textContent;
    [...document.querySelectorAll(".doc-book-nav button")].pop().click();
    for (let i = 0; i < 50 && !/happily/.test(document.querySelector(".doc-frame")?.contentDocument?.body?.textContent ?? ""); i++) await sleep(100);
    out.next = /happily/.test(document.querySelector(".doc-frame")?.contentDocument?.body?.textContent ?? "");
    out.progress2 = document.querySelector(".doc-progress")?.textContent;
  }
  if (kind === "image") {
    const img = document.querySelector(".doc-picture img");
    for (let i = 0; i < 50 && !(img?.naturalWidth > 0); i++) await sleep(100);
    out.width = img?.naturalWidth ?? 0;
  }
  if (kind === "text") {
    out.editor = document.querySelector(".te-input")?.value ?? null;
    out.prose = document.querySelector(".te")?.classList.contains("prose");
  }
  if (kind === "code") {
    out.language = document.querySelector(".doc-language")?.value;
    out.keywords = [...document.querySelectorAll(".doc-code .tok-keyword")].map(n => n.textContent);
    out.comment = document.querySelector(".doc-code .tok-comment")?.textContent;
    out.lines = document.querySelector(".doc-gutter")?.textContent.split("\\n").length;
  }
  if (kind === "zip") {
    out.entries = [...document.querySelectorAll(".doc-zip li")].map(li => li.dataset.entry);
    out.buttons = Object.fromEntries([...document.querySelectorAll(".doc-zip li")].map(li => [li.dataset.entry, [...li.querySelectorAll("button")].map(b => b.textContent)]));
  }
  if (kind === "pdf") out.pdf = !!document.querySelector("iframe.doc-pdf")?.src?.startsWith("blob:");
  return out;
})().then(done, error => done({ error: String(error) }));
"""


# In an editor tab: replace its text, as typing would.
TYPE = """
const [text, done] = arguments;
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  for (let i = 0; i < 100 && !document.querySelector(".te-input"); i++) await sleep(100);
  const edit = document.querySelector(".doc-actions button[data-action=edit]");
  if (edit && edit.getAttribute("aria-pressed") !== "true") { edit.click(); await sleep(50); }
  const input = document.querySelector(".te-input");
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(50);
  return { dirty: !document.querySelector(".doc-edited").hidden, saveEnabled: !document.querySelector("button[data-action=write]").disabled };
})().then(done, error => done({ error: String(error) }));
"""

# ⌘S, then what the page shows: a card's heading, or that it saved. The
# toast is the window's (LimaToast), read with TOAST.
SAVE = """
const [answer, done] = arguments;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const saved = () => document.querySelector(".doc-edited").hidden;
(async () => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true }));
  let card = null;
  for (let i = 0; i < 50 && !card && !saved(); i++) { await sleep(100); card = document.querySelector("dialog.doc-ask[open]"); }
  const heading = card?.querySelector("h2")?.textContent ?? null;
  if (card && answer) { card.querySelector(`[data-choice=${answer}]`).click(); for (let i = 0; i < 50 && !saved(); i++) await sleep(100); }
  await sleep(400);
  return { card: heading, dirty: !saved() };
})().then(done, error => done({ error: String(error) }));
"""

# The window's newest toast (a Lima page's toast is LimaToast's): its title,
# and with `undo`, clicks its Undo.
TOAST = """
const [undo, done] = arguments;
const card = document.getElementById("lima-action-notice");
const title = card?.querySelector(".lima-toast-copy strong")?.textContent ?? null;
if (undo) card?.querySelector(".lima-toast-undo")?.click();
done(title);
"""


def editing(send, folder):
    """Edits and saves Markdown, code and CSV; Undo, conflicts, closing, and the page's reach."""
    note = folder / "edit.md"
    note.write_bytes(b"# Edit me\r\n\r\nfirst line\r\n")
    # A downloaded, tagged file: saving must keep both (Gatekeeper's check, Finder's tag).
    quarantine = "0081;675a1f00;Safari;"
    subprocess.run(["xattr", "-w", "com.apple.quarantine", quarantine, str(note)], check=True)
    subprocess.run(["xattr", "-wx", "com.apple.metadata:_kMDItemUserTags",
                    "62706C6973743030A101564F72616E67650A3608080A0000000000000101000000000000000200000000000000000000000000000011", str(note)], check=True)
    opened = run_script(send, "chrome", OPEN, [note.as_uri(), "tab"])
    handle = opened["handle"]
    def content(script, args):
        send("Marionette:SetContext", {"value": "content"})
        send("WebDriver:SwitchToWindow", {"handle": handle})
        out = run_script(send, "content", script, args)
        send("Marionette:SetContext", {"value": "chrome"})
        return out
    typed = content(TYPE, ["# Edit me\n\nchanged line\n"])
    check(typed == {"dirty": True, "saveEnabled": True}, "An edit marks the file as changed", typed)
    saved = content(SAVE, [None])
    saved["toast"] = run_script(send, "chrome", TOAST, [False])
    check(saved["toast"] == "Saved edit.md" and not saved["dirty"], "⌘S saves", saved)
    check(note.read_bytes() == b"# Edit me\r\n\r\nchanged line\r\n", "The file holds the edit, with its own line endings", note.read_bytes().decode())
    check(not [p for p in folder.iterdir() if ".lima-saving-" in p.name], "No temporary file is left behind", [p.name for p in folder.iterdir()])
    attributes = subprocess.run(["xattr", str(note)], capture_output=True, text=True).stdout.split()
    kept = subprocess.run(["xattr", "-p", "com.apple.quarantine", str(note)], capture_output=True, text=True).stdout.strip()
    check(kept == quarantine and "com.apple.metadata:_kMDItemUserTags" in attributes,
          "Saving keeps the file's quarantine and Finder tags", [kept, attributes])
    # Undo in the window's toast (it's in ⌘K's undo history too) reaches the page.
    run_script(send, "chrome", TOAST, [True])
    undone = content("""const done = arguments[0];
      setTimeout(() => done({ dirty: !document.querySelector(".doc-edited").hidden }), 900);""", [])
    check(note.read_bytes() == b"# Edit me\r\n\r\nfirst line\r\n" and undone["dirty"], "Undo puts the file back, and the edit stays unsaved", [note.read_bytes().decode(), undone])
    content(SAVE, [None])
    # Another app changes the file: saving asks, and Save Mine keeps yours.
    time.sleep(1.1)
    note.write_text("# Theirs\n")
    content(TYPE, ["# Mine\n"])
    conflict = content(SAVE, ["mine"])
    check(conflict["card"] == "edit.md changed on disk" and note.read_bytes() == b"# Mine\r\n", "A file changed elsewhere asks before it's overwritten", [conflict, note.read_text()])
    # Closing with unsaved changes asks in Lima's card; Don't Save closes.
    content(TYPE, ["# Unsaved\n"])
    closing = run_script(send, "chrome", """
const [done] = arguments;
(async () => {
  const tab = gBrowser.selectedTab;
  gBrowser.removeTab(tab);
  await new Promise(r => setTimeout(r, 300));
  return { open: !tab.closing && gBrowser.tabs.includes(tab) };
})().then(done, error => done({ error: String(error) }));
""", [])
    check(closing.get("open"), "A tab with unsaved changes stays open to ask", closing)
    asked = content("""const done = arguments[0];
      (async () => {
        const card = document.querySelector("dialog.doc-ask[open]");
        const heading = card?.querySelector("h2")?.textContent;
        card?.querySelector("[data-choice=discard]").click();
        done({ heading });
      })();""", [])
    check(asked.get("heading") == "Save changes to edit.md?", "The close card asks", asked)
    gone = run_script(send, "chrome", """const [url, done] = arguments;
      setTimeout(() => done(!gBrowser.tabs.some(t => t.linkedBrowser.currentURI.spec === url)), 800);""", [opened["url"]])
    check(gone and note.read_bytes() == b"# Mine\r\n", "Don't Save closes the tab and leaves the file", [gone, note.read_text()])
    # Code: completion from the file's own words, Tab accepts; saved as typed.
    code = folder / "edit.py"
    code.write_text("total_price = 1\n")
    opened = run_script(send, "chrome", OPEN, [code.as_uri(), "tab"])
    handle = opened["handle"]
    completed = content("""const done = arguments[0];
      (async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        for (let i = 0; i < 100 && !document.querySelector(".te-input"); i++) await sleep(100);
        const input = document.querySelector(".te-input");
        input.focus();
        input.value = "total_price = 1\\nprint(tot";
        input.setSelectionRange(input.value.length, input.value.length);
        input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "t" }));
        await sleep(50);
        const offered = [...document.querySelectorAll(".te-complete:not([hidden]) .te-choice")].map(n => n.textContent);
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
        await sleep(50);
        done({ offered, value: input.value });
      })();""", [])
    check(completed["offered"][:1] == ["total_price"] and completed["value"] == "total_price = 1\nprint(total_price", "Code completes from the file", completed)
    content(SAVE, [None])
    check(code.read_text() == "total_price = 1\nprint(total_price", "Code saves", code.read_text())
    # CSV: type in a cell, delete a row from its menu, save.
    table = folder / "edit.csv"
    table.write_text('Name,Amount\nbanana,10\napple,2\n"cherry, red",33\n')
    opened = run_script(send, "chrome", OPEN, [table.as_uri(), "tab"])
    handle = opened["handle"]
    edited = content("""const done = arguments[0];
      (async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        for (let i = 0; i < 100 && !document.querySelector(".doc-table.editing"); i++) await sleep(100);
        const cell = document.querySelector(".doc-table tbody tr td");
        cell.textContent = "kiwi";
        cell.dispatchEvent(new Event("input", { bubbles: true }));
        const second = document.querySelectorAll(".doc-table tbody tr")[1].children[0];
        second.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
        await sleep(50);
        [...document.querySelectorAll(".doc-cell-menu button")].find(b => b.textContent === "Delete Row").click();
        await sleep(50);
        await sleep(400);
        done({ rows: document.querySelectorAll(".doc-table tbody tr").length });
      })();""", [])
    edited["toast"] = run_script(send, "chrome", TOAST, [False])
    check(edited == {"rows": 2, "toast": "Deleted a row"}, "CSV cells and rows edit", edited)
    content(SAVE, [None])
    check(table.read_text() == 'Name,Amount\nkiwi,10\n"cherry, red",33\n', "CSV saves with its quoting", table.read_text())
    # The page saves only its own file, whatever path it names.
    other = folder / "other.md"
    other.write_text("untouched")
    refused = content("""const [path, done] = arguments;
      const lima = (window.wrappedJSObject ?? window).lima;
      lima.browser("document", { path, action: "write", text: "overwritten" }).then(() => done({ wrote: true }), error => done({ error: String(error?.message ?? error) }));""",
                      [str(other)])
    check("own file" in refused.get("error", "") and other.read_text() == "untouched", "A page can't save another file", refused)


def check(condition, message, detail):
    if not condition:
        raise RuntimeError(f"{message}: {json.dumps(detail)[:800]}")


def main(app, screenshots=None):
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    viewer_types = [row for row in info.get("CFBundleDocumentTypes", []) if str(row.get("CFBundleTypeName", "")).startswith("Lima document viewer")]
    utis = {uti for row in viewer_types for uti in row.get("LSItemContentTypes", [])}
    # Viewer only: an Editor kind makes AppKit try an untitled document at
    # launch, and its error alert stalls startup (document_types.py).
    check(all(row.get("CFBundleTypeRole") == "Viewer" for row in info.get("CFBundleDocumentTypes", [])),
          "Info.plist has an Editor document type, which stalls Lima's first launch", info.get("CFBundleDocumentTypes", []))
    check(len(viewer_types) >= 9 and all(row.get("LSHandlerRank") == "Alternate" for row in viewer_types)
          and {"org.openxmlformats.wordprocessingml.document", "org.openxmlformats.spreadsheetml.sheet", "net.daringfireball.markdown",
               "org.idpf.epub-container", "public.heic", "public.zip-archive", "com.apple.iwork.keynote.sffkey"} <= utis,
          "Info.plist doesn't register the viewers for Open With", viewer_types)
    with tempfile.TemporaryDirectory(prefix="lima-docs-", dir="/tmp") as directory:
        root = Path(directory)
        folder = root / "files"
        folder.mkdir()
        files = make_files(folder)
        lima = Lima(app, root)
        try:
            lima.start()
            send = lima.send
            results = {}
            plan = [("docx", "word", "tab"), ("rtf", "word", "drop"), ("csv", "sheet", "finder"), ("xlsx", "sheet", "tab"), ("md", "markdown", "tab"),
                    ("epub", "epub", "finder"), ("heic", "image", "tab"), ("code", "code", "tab"), ("zip", "zip", "tab"),
                    ("unknown", "unknown", "tab"), ("pdf", "pdf", "tab"), ("download", "word", "download")]
            for key, kind, how in plan:
                target = str(files[key]) if how == "download" else files[key].as_uri()
                opened = run_script(send, "chrome", OPEN, [target, how])
                check(isinstance(opened, dict) and opened.get("url", "").startswith("about:lima?view=document&path="),
                      f"{files[key].name} opened by {how} didn't reach the viewer", opened)
                send("Marionette:SetContext", {"value": "content"})
                send("WebDriver:SwitchToWindow", {"handle": opened["handle"]})
                seen = run_script(send, "content", INSPECT, [kind])
                send("Marionette:SetContext", {"value": "chrome"})
                check(seen.get("name") == files[key].name and not seen.get("error"), f"{files[key].name}: bar or view missing", seen)
                if kind != "unknown":
                    check(any(a.startswith("Open in ") for a in seen["actions"]) and "Save…" in seen["actions"] and "Save to Notebook" in seen["actions"],
                          f"{files[key].name}: the viewer bar lacks its actions", seen)
                results[f"{key}/{how}"] = seen
                if screenshots and how != "download":
                    send("Marionette:SetContext", {"value": "content"})
                    for theme in ("light", "dark"):
                        run_script(send, "chrome", 'const [t, done] = arguments; Services.prefs.setStringPref("lima.theme", t); setTimeout(() => done(true), 400);', [theme])
                        send("Marionette:SetContext", {"value": "content"})
                        shot = send("WebDriver:TakeScreenshot", {"full": False, "hash": False})["value"]
                        (Path(screenshots) / f"viewer-{key}-{theme}.png").write_bytes(base64.b64decode(shot))
                    send("Marionette:SetContext", {"value": "chrome"})
                    run_script(send, "chrome", 'const done = arguments[0]; Services.prefs.clearUserPref("lima.theme"); done(true);', [])
            r = results
            check("Quarterly letter" in r["docx/tab"]["text"] and "Hello from Lima" in r["docx/tab"]["text"], "Word text", r["docx/tab"])
            check("Hello from Lima" in r["rtf/drop"]["text"], "RTF text", r["rtf/drop"])
            check(r["csv/finder"]["head"] == ["Name", "Amount"] and r["csv/finder"]["ascending"] == ["2", "10", "33"]
                  and r["csv/finder"]["descending"] == ["33", "10", "2"], "CSV table sorting", r["csv/finder"])
            check(r["xlsx/tab"]["tabs"] == ["Spending", "Notes & more"] and r["xlsx/tab"]["head"] == ["Item", "Cost"]
                  and r["xlsx/tab"]["ascending"] == ["45", "300", "1200"] and r["xlsx/tab"]["second"] == "Second sheet", "Excel sheets", r["xlsx/tab"])
            check(r["md/tab"]["heading"] == "Read me" and r["md/tab"]["source"], "Markdown and Edit", r["md/tab"])
            check(r["code/tab"]["language"] == "py", "The code editor detects Python", r["code/tab"])
            check(r["epub/finder"]["chapters"] == ["The beginning", "The end"] and "Once upon a time" in r["epub/finder"]["text"]
                  and r["epub/finder"]["picture"] and r["epub/finder"]["next"] and "Chapter 2 of 2" in r["epub/finder"]["progress2"], "EPUB reader", r["epub/finder"])
            check(r["heic/tab"]["width"] == 120, "HEIC picture", r["heic/tab"])
            check({"def", "return"} <= set(r["code/tab"]["keywords"]) and r["code/tab"]["comment"] == "# A comment" and r["code/tab"]["lines"] == 6,
                  "Code highlighting and line numbers", r["code/tab"])
            check(r["zip/tab"]["entries"] == ["a.txt", "Invoice.terminal", "notes/b.md"], "ZIP listing", r["zip/tab"])
            check(r["zip/tab"]["buttons"]["a.txt"] == ["Open", "Save…"] and r["zip/tab"]["buttons"]["Invoice.terminal"] == ["Show in Finder", "Save…"],
                  "A file Lima can't show is only saved or shown in Finder", r["zip/tab"])
            guarded = run_script(send, "chrome", """
const [path, done] = arguments;
(async () => {
  const { LimaDocuments, extractEntry } = ChromeUtils.importESModule("resource://lima/LimaDocuments.sys.mjs");
  let refused = null;
  try { await LimaDocuments.handle(window, gBrowser.selectedBrowser, path, { action: "entryOpen", entry: "Invoice.terminal" }); }
  catch (error) { refused = String(error.message ?? error); }
  const extracted = await extractEntry(path, "Invoice.terminal");
  const flag = new TextDecoder().decode(await IOUtils.getMacXAttr(extracted, "com.apple.quarantine"));
  return { refused, flag };
})().then(done, error => done({ error: String(error) }));
""", [str(files["zip"])])
            check(guarded.get("refused") and "LimaTestAgent" in (guarded.get("flag") or ""),
                  "Opening an unknown file from a ZIP is refused, and extracted files keep the archive's quarantine", guarded)
            check(r["unknown/tab"]["cannot"] == "Lima can't show this kind of file", "Unknown file page", r["unknown/tab"])
            check(r["pdf/tab"]["pdf"], "PDF under the bar", r["pdf/tab"])
            # Save to Notebook from the viewer: the Markdown becomes a note.
            saved = run_script(send, "chrome", """
const [path, done] = arguments;
(async () => {
  const { LimaDocuments } = ChromeUtils.importESModule("resource://lima/LimaDocuments.sys.mjs");
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const note = await LimaDocuments.handle(window, gBrowser.selectedBrowser, path, { action: "saveToNotebook" });
  const full = await LimaBridge.request("notes.get", { id: note.id });
  return { title: full.title, hasText: full.markdown.includes("Some **bold** words") && full.markdown.includes("From README.md on this Mac") };
})().then(done, error => done({ error: String(error) }));
""", [str(files["md"])])
            check(saved.get("hasText") and saved.get("title") == "README", "Save to Notebook", saved)
            # Plain text opens in Lima's editor, as prose.
            plain = run_script(send, "chrome", OPEN, [files["txt"].as_uri(), "tab"])
            check(plain.get("url", "").startswith("about:lima?view=document&path="), "Plain text didn't reach the editor", plain)
            send("Marionette:SetContext", {"value": "content"})
            send("WebDriver:SwitchToWindow", {"handle": plain["handle"]})
            seen = run_script(send, "content", INSPECT, ["text"])
            send("Marionette:SetContext", {"value": "chrome"})
            check(seen.get("editor") == "Plain text stays Gecko's." and seen.get("prose") and "Save" in seen["actions"], "Plain text in the editor", seen)
            editing(send, folder)
            print(f"Document viewers: {len(plan)} files by address, drop, Finder and Downloads reach one viewer bar with their views; "
                  f"Markdown, text, code and CSV edit and save safely; {len(viewer_types)} kinds registered for Open With.")
        except Exception:
            if (root / "browser.log").exists():
                sys.stderr.write((root / "browser.log").read_text(errors="replace")[-5000:])
            raise
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    shots = None
    if "--screenshots" in sys.argv:
        shots = sys.argv[sys.argv.index("--screenshots") + 1]
        Path(shots).mkdir(parents=True, exist_ok=True)
    main(Path(sys.argv[1]).resolve(), shots)
