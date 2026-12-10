#!/usr/bin/env python3
"""Inspect Page (⌘I) in packaged Lima, against a local site with failing
requests, console errors, Open Graph and schema.org data, a table, images
(one without alt text), a low-contrast line, an unlabeled field and a
cookie. The check proves:

- ⌘I's command opens Lima's panel over the page, not Firefox's Page Info
  window; the menus say Inspect Page; ⌘K and the site panel's Inspect
  Page… open it too; Esc closes it; Firefox Page Info opens only from its
  link under More (N1);
- the overview answers in plain lines: security, who the page talks to,
  weight, storage and health ("3 failed requests · 2 script errors") (N1);
- Network groups requests by site with failures and the repeated 503
  marked; Reload and Capture records each request's status, protocol and
  headers. Console groups errors and warnings with plain words for the CSP
  block and Copy for Developer. Page recognises the product and lists the
  outline, Open Graph and the table. Technology finds the server, jQuery's
  version and WordPress. Storage removes one local-storage item. Media
  saves a picture (N2);
- every export is written: HAR 1.2 with the 404 and 503s and no cookie,
  Set-Cookie or token; console text and JSON; page data JSON; the table as
  CSV; link and image lists; the page as one HTML file with its picture
  inside and no scripts or typed text; a PDF; a full-page PNG taller than
  the window; the accessibility summary (N3);
- the diagnostics bundle lists each part with its size and a checkbox,
  saves a zip of the parts left ticked, and Send to Lima attaches it to
  Report Issue, whose preview lists the parts; what reaches the report
  service (a local copy of services/report-intake) carries the zip (N4).

    python3 browser/tests/page_inspector.py build/Lima.app
"""
import base64
import gzip
import io
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys
import tempfile
import threading
import zipfile

from lima_fixture import Lima, run_script

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services" / "report-intake"))
import app as intake  # noqa: E402

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
SECRET = "s3cr3tT0kenValue1234567890"

PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Inspector Test Shop</title>
<meta name="description" content="A page for the inspector.">
<meta name="generator" content="WordPress 6.4">
<link rel="canonical" href="/canonical-page">
<link rel="alternate" type="application/rss+xml" title="Shop feed" href="/feed.xml">
<meta property="og:title" content="Kettle of the Year"><meta property="og:type" content="product">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Kettle","brand":{"@type":"Brand","name":"Acme"},
"offers":{"@type":"Offer","price":"29.99","priceCurrency":"USD"}}</script>
<link rel="stylesheet" href="/style.css">
<script src="/app.js"></script>
</head><body>
<h1>Kettles</h1>
<h3>Skipped a level</h3>
<p class="faint">Low contrast text here</p>
<div class="logo"></div>
<img src="/pic.png?token=abc123secretvalue" alt="A kettle" width="20" height="20">
<img src="/pic2.png" width="20" height="20">
<img src="http://localhost:PORT/blocked.png" alt="blocked">
<table><caption>Prices</caption><tr><th>Item</th><th>Price</th></tr><tr><td>Kettle</td><td>29.99</td></tr><tr><td>Mug</td><td>5</td></tr></table>
<form><input id="note" name="note" placeholder="Note"><label>Email <input name="email" type="email"></label></form>
<p><a href="/about">About</a> <a href="https://example.com/">Example</a></p>
<p style="height:2400px">Tall page</p>
<script>
document.getElementById("note").value = "typed secret words";
localStorage.setItem("draft", "hello world");
localStorage.setItem("keep", "this stays");
console.error("Inspector test error", 42);
console.warn("Inspector test warning");
fetch("/missing.js").catch(() => {});
fetch("http://localhost:PORT/about", { mode: "no-cors" }).catch(() => {});
fetch("/flaky").catch(() => {}).then(() => fetch("/flaky")).catch(() => {});
setTimeout(() => { throw new Error("Inspector uncaught"); }, 0);
</script></body></html>"""


class Site(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def version_string(self):
        return "lima-test"

    def do_GET(self):
        path = self.path.split("?")[0]
        headers = {}
        status = 200
        if path == "/":
            body = PAGE.replace("PORT", str(self.server.server_port)).encode()
            kind = "text/html; charset=utf-8"
            headers = {"Set-Cookie": f"session_token={SECRET}; Path=/", "X-Powered-By": "Express", "Content-Security-Policy": "img-src 'self' data:"}
        elif path == "/style.css":
            body, kind = b".faint { color: #ccc; background: #fff; } .logo { width: 10px; height: 10px; background: url(/pic2.png); }", "text/css"
        elif path == "/app.js":
            body, kind = b'window.jQuery = function () {}; window.jQuery.fn = { jquery: "3.7.1" };', "text/javascript"
        elif path in ("/pic.png", "/pic2.png", "/blocked.png"):
            body, kind = PNG, "image/png"
        elif path == "/flaky":
            body, kind, status = b"no healthy upstream", "text/plain", 503
        elif path in ("/about", "/feed.xml", "/canonical-page"):
            body, kind = b"<p>ok</p>", "text/html"
        else:
            body, kind, status = b"not found", "text/plain", 404
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "max-age=60")
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


class Received:
    def __init__(self):
        self.objects = {}

    def create(self, name, data):
        self.objects[name] = data
        return True


COMMON = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const win = Services.wm.getMostRecentWindow("navigator:browser");
const doc = win.document;
const { LimaPageInspector } = ChromeUtils.importESModule("resource://lima/LimaPageInspector.sys.mjs");
const wait = async (test, ms = 20000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await new Promise(r => setTimeout(r, 100)); } return null; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const panel = () => LimaPageInspector.panelFor(win);
const ready = async () => wait(() => panel()?.facts && !panel().node.hasAttribute("aria-busy") && panel());
const section = async id => { panel().show(id); await sleep(150); return panel().body; };
const texts = (root, selector) => [...root.querySelectorAll(selector)].map(node => node.textContent.replace(/\s+/g, " ").trim());
"""

OPEN = COMMON + r"""
(async () => {
  const out = {};
  Services.prefs.setIntPref("browser.download.folderList", 2);
  Services.prefs.setStringPref("browser.download.dir", args.folder);
  Services.prefs.setBoolPref("browser.download.useDownloadDir", true);
  const tab = win.gBrowser.addTrustedTab(`${args.origin}/`);
  win.gBrowser.selectedTab = tab;
  await wait(() => tab.linkedBrowser.currentURI.spec.startsWith(args.origin) && !tab.linkedBrowser.webProgress.isLoadingDocument);
  await sleep(1500);
  const key = doc.getElementById("key_viewInfo");
  out.key = key ? { key: key.getAttribute("key"), modifiers: key.getAttribute("modifiers"), command: key.getAttribute("command") } : null;
  out.menuLabel = doc.getElementById("menu_pageInfo")?.getAttribute("label") ?? null;
  // ⌘I runs View:PageInfo.
  doc.getElementById("View:PageInfo").doCommand();
  const shown = await ready();
  out.opened = !!shown;
  out.onStack = shown?.node.parentNode === tab.linkedBrowser.parentNode;
  out.firefoxWindow = Services.wm.getEnumerator("Browser:page-info").hasMoreElements();
  out.tabs = texts(shown.tabs, "button");
  out.overview = [...shown.body.querySelectorAll(".lima-inspector-card")].map(card => ({ row: card.dataset.row, text: card.textContent.replace(/\s+/g, " ").trim() }));
  out.lines = shown.facts.lines;
  // ⌘I again closes it; ⌘K's command opens it.
  doc.getElementById("View:PageInfo").doCommand();
  await sleep(400);
  out.closedByToggle = !panel()?.node.isConnected;
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  const command = LimaCommands.get("inspect-page");
  out.command = command ? { title: command.title, available: !!command.available({ win }) } : null;
  await command.run({ win });
  out.openedByCommand = !!(await ready());
  // Esc closes it.
  panel().node.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await sleep(400);
  out.closedByEscape = !panel()?.node.isConnected;
  // The site panel's Inspect Page….
  const site = doc.getElementById("zen-unified-site-data-panel");
  if (site) {
    const opened = new Promise(r => site.addEventListener("popupshown", r, { once: true }));
    win.gZenSiteDataPanel?.showPanel?.() ?? site.openPopup(doc.getElementById("identity-box") ?? doc.documentElement);
    await Promise.race([opened, sleep(2500)]);
    await sleep(300);
    const link = doc.getElementById("lima-site-inspect");
    out.siteLink = link?.getAttribute("label") ?? null;
    if (link) { link.doCommand(); out.openedFromSitePanel = !!(await ready()); }
    site.hidePopup?.();
  }
  if (!panel()?.node.isConnected) await LimaPageInspector.open(win);
  await ready();
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

SECTIONS = COMMON + r"""
(async () => {
  const out = {};
  let body = await section("network");
  out.groups = [...body.querySelectorAll(".lima-inspector-group")].map(group => ({ site: group.dataset.site, summary: group.querySelector("summary").textContent }));
  out.failedRows = [...body.querySelectorAll('.lima-inspector-request[data-flags~="failed"]')].map(row => row.textContent);
  out.repeated = body.querySelectorAll('.lima-inspector-request[data-flags~="repeated"]').length;
  // Reload and Capture: statuses, protocol and headers from watching the tab.
  [...body.querySelectorAll("button")].find(button => button.textContent === "Reload and Capture").click();
  await sleep(500);
  await wait(() => panel().facts?.capturedCount > 0 && panel().facts.requests.some(entry => entry.url.endsWith("/flaky") && entry.responseHeaders.length));
  await sleep(1500);
  await panel().refresh();
  const facts = panel().facts;
  const find = suffix => facts.requests.find(entry => entry.url.split("?")[0].endsWith(suffix));
  out.captured = facts.capturedCount;
  out.missing = find("/missing.js") && { status: find("/missing.js").status, protocol: find("/missing.js").protocol };
  out.flaky = facts.requests.filter(entry => entry.url.endsWith("/flaky")).map(entry => ({ status: entry.status, server: entry.responseHeaders.find(h => h.name.toLowerCase() === "server")?.value }));
  out.health = facts.lines.health.text;
  body = await section("console");
  out.console = [...body.querySelectorAll(".lima-inspector-message")].map(item => ({ level: item.dataset.level, explain: item.querySelector("[data-explain]")?.dataset.explain ?? null,
    text: item.querySelector(".lima-inspector-message-text").textContent, copy: !!item.querySelector("button") }));
  body = await section("page");
  out.page = { text: body.textContent.replace(/\s+/g, " "), kinds: [...body.querySelectorAll("[data-kind]")].map(node => node.dataset.kind),
    outline: body.querySelector(".lima-inspector-outline")?.textContent ?? "", tables: facts.page.tables.length, canonical: facts.page.canonical };
  body = await section("technology");
  out.tech = { text: body.textContent.replace(/\s+/g, " "), frameworks: facts.technology.frameworks.map(item => `${item.name} ${item.version}`.trim()), server: facts.technology.server };
  body = await section("storage");
  out.storage = { cookies: facts.storage.cookies.map(cookie => cookie.name), local: facts.storage.local.map(item => item.name), text: body.textContent.replace(/\s+/g, " ") };
  const remove = body.querySelector('[data-kind="local"][data-name="draft"] [data-remove]');
  out.removeButton = !!remove;
  remove?.click();
  await wait(() => panel().facts && !panel().facts.storage.local.some(item => item.name === "draft"), 8000);
  out.localAfter = panel().facts.storage.local.map(item => item.name);
  body = await section("media");
  out.media = { images: [...body.querySelectorAll("[data-src]")].map(node => node.dataset.src), text: body.textContent.replace(/\s+/g, " ") };
  const pic = panel().facts.media.images.find(image => image.src.endsWith("/pic2.png"));
  out.savedMedia = pic ? await LimaPageInspector.saveMedia(win.gBrowser.selectedBrowser, pic.src) : null;
  if (out.savedMedia) await wait(() => IOUtils.exists(out.savedMedia), 10000);
  body = await section("more");
  out.more = { text: body.textContent.replace(/\s+/g, " "), firefox: !!body.querySelector(".lima-inspector-firefox") };
  out.a11y = panel().facts.accessibility.lines;
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

EXPORTS = COMMON + r"""
(async () => {
  const out = { files: {} };
  await section("more");
  for (const id of ["har", "console-text", "console-json", "page-data", "table-0", "links", "images", "accessibility", "offline", "pdf", "screenshot"]) {
    out.files[id] = await panel().export(id);
  }
  out.window = { width: win.gBrowser.selectedBrowser.clientWidth, height: win.gBrowser.selectedBrowser.clientHeight };
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

BUNDLE = COMMON + r"""
(async () => {
  const out = {};
  LimaPageInspector.lastSaved = null;
  panel().show("bundle");
  await wait(() => panel().bundle && panel().body.querySelector(".lima-inspector-bundle"), 60000);
  const body = panel().body;
  out.parts = [...body.querySelectorAll(".lima-inspector-bundle li")].map(row => ({ name: row.querySelector("input").dataset.part, checked: row.querySelector("input").checked,
    size: row.querySelector(".lima-inspector-num").textContent }));
  // Leave out the big ones, as you would to send it.
  for (const name of ["page.pdf", "screenshot.png", "page.html"]) body.querySelector(`input[data-part="${name}"]`)?.click();
  await sleep(100);
  out.total = body.querySelector(".lima-inspector-bundle-total").textContent;
  out.sendDisabled = body.querySelector('[data-action="send"]').disabled;
  body.querySelector('[data-action="save"]').click();
  out.zip = await wait(() => LimaPageInspector.lastSaved?.endsWith(".zip") && LimaPageInspector.lastSaved, 10000);
  body.querySelector('[data-action="send"]').click();
  await sleep(500);
  out.attachment = LimaPageInspector.attachment() ? { name: LimaPageInspector.attachment().name, size: LimaPageInspector.attachment().size } : null;
  // Firefox Page Info, only from the inspector's More.
  await LimaPageInspector.open(win, { browser: [...win.gBrowser.tabs].find(tab => tab.linkedBrowser.currentURI.spec.startsWith(args.origin)).linkedBrowser });
  await ready();
  (await section("more")).querySelector(".lima-inspector-firefox").click();
  out.firefoxWindow = !!(await wait(() => Services.wm.getEnumerator("Browser:page-info").hasMoreElements(), 8000));
  for (const page of Services.wm.getEnumerator("Browser:page-info")) page.close();
  const settings = [...win.gBrowser.tabs].find(tab => tab.linkedBrowser.currentURI.spec.includes("report=1"));
  if (settings) win.gBrowser.selectedTab = settings;
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

# In the Settings page.
SHEET = r"""
const [action, done] = [arguments[0], arguments[arguments.length - 1]];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const sheet = () => document.querySelector("dialog.report-sheet");
(async () => {
  for (let i = 0; i < 100 && !sheet()?.open; i++) await wait(100);
  if (!sheet()?.open) return { error: "Report Issue didn't open" };
  if (action === "preview") {
    const box = sheet().querySelector('.report-includes input[name="bundle"]');
    for (let i = 0; i < 50 && box.closest("label").hidden; i++) await wait(100);
    const label = box.closest("label").textContent;
    const description = sheet().querySelector(".report-description");
    description.value = "The page inspector bundle";
    description.dispatchEvent(new Event("input", { bubbles: true }));
    sheet().querySelector(".report-next").click();
    for (let i = 0; i < 300 && sheet().dataset.step !== "preview"; i++) await wait(100);
    const figure = sheet().querySelector(".report-bundle");
    return { step: sheet().dataset.step, label, checked: box.checked, shown: !figure.hidden, parts: [...figure.querySelectorAll("li code")].map(code => code.textContent),
             counts: sheet().querySelector(".report-counts").textContent };
  }
  if (action === "send") {
    sheet().querySelector(".report-send").click();
    for (let i = 0; i < 600 && sheet().dataset.step !== "done"; i++) await wait(100);
    return { step: sheet().dataset.step, reference: sheet().querySelector(".report-reference")?.textContent ?? null, text: sheet().querySelector(".report-done")?.textContent ?? "" };
  }
  return { error: action };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


def check(result, problems, test, message):
    if not test:
        problems.append(f"{message}: {json.dumps(result)[:1500]}")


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


def run(lima, script, args):
    lima.send("Marionette:SetContext", {"value": "chrome"})
    result = run_script(lima.send, "chrome", script, [args])
    if "error" in result:
        raise RuntimeError(result["error"])
    return result


def main(app):
    site = ThreadingHTTPServer(("127.0.0.1", 0), Site)
    received = Received()
    service = ThreadingHTTPServer(("127.0.0.1", 0), intake.handler_for(intake.Intake(received, bits=18)))
    for server in (site, service):
        threading.Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{site.server_port}"
    problems = []
    with tempfile.TemporaryDirectory(prefix="lima-inspector-", dir="/tmp") as folder:
        downloads = Path(folder) / "downloads"
        downloads.mkdir()
        lima = Lima(app, Path(folder))
        lima.environment["LIMA_REPORT_ENDPOINT"] = f"http://127.0.0.1:{service.server_address[1]}/v1/reports"
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1200, "height": 860})
            args = {"origin": origin, "folder": str(downloads)}

            # N1: the panel, how it opens, and the overview.
            o = run(lima, OPEN, args)
            print(json.dumps(o, indent=1))
            check(o, problems, o["key"] and o["key"]["key"].lower() == "i" and "accel" in o["key"]["modifiers"] and o["key"]["command"] == "View:PageInfo", "⌘I should run View:PageInfo")
            check(o, problems, o["opened"] and o["onStack"] and not o["firefoxWindow"], "⌘I should open Lima's panel over the page, not Firefox's window")
            check(o, problems, o["menuLabel"] == "Inspect Page", "the Tools menu should say Inspect Page")
            check(o, problems, o["tabs"] == ["Overview", "Network", "Console", "Page", "Technology", "Storage", "Media", "More"] or
                  [t.rstrip("0123456789") for t in o["tabs"]] == ["Overview", "Network", "Console", "Page", "Technology", "Storage", "Media", "More"], "every section should be there")
            rows = {row["row"]: row["text"] for row in o["overview"]}
            check(o, problems, set(rows) >= {"security", "who-this-page-talks-to", "weight", "storage", "health"}, "the overview should have its five lines")
            check(o, problems, "Not secure" in rows.get("security", ""), "an http page should say it's not secure")
            check(o, problems, "Talks to 1 other site" in rows.get("who-this-page-talks-to", "") and "example.com" not in rows.get("who-this-page-talks-to", ""),
                  "it should count the other site the page asked (localhost), not links")
            check(o, problems, "Loaded in" in rows.get("weight", "") and "requests" in rows.get("weight", ""), "weight should give load time, size and requests")
            check(o, problems, "1 cookie" in rows.get("storage", "") and "Local storage" in rows.get("storage", ""), "storage should count the cookie and local storage")
            check(o, problems, "3 failed requests" in o["lines"]["health"]["text"] and "script error" in o["lines"]["health"]["text"], "health should count failures and script errors")
            check(o, problems, o["closedByToggle"] and o["command"] and o["command"]["available"] and o["openedByCommand"], "⌘I should toggle and ⌘K should open it")
            check(o, problems, o["closedByEscape"], "Esc should close it")
            check(o, problems, o.get("siteLink") == "Inspect Page…" and o.get("openedFromSitePanel"), "the site panel should offer Inspect Page…")

            # N2: the sections.
            s = run(lima, SECTIONS, args)
            print(json.dumps(s, indent=1)[:6000])
            sites = [group["site"] for group in s["groups"]]
            check(s, problems, sites and sites[0] == "127.0.0.1", "the page's own site should come first")
            check(s, problems, any("/missing.js" in row or "missing.js" in row for row in s["failedRows"]) and s["repeated"] >= 2, "failures and the repeated 503 should be marked")
            check(s, problems, s["captured"] > 0 and s["missing"] == {"status": 404, "protocol": "http/1.1"}, "Reload and Capture should record status and protocol")
            check(s, problems, len(s["flaky"]) >= 2 and all(item["status"] == 503 and item["server"] == "lima-test" for item in s["flaky"]), "captured requests should keep their headers")
            levels = [item["level"] for item in s["console"]]
            check(s, problems, "error" in levels and "warn" in levels, "the console should list errors and warnings")
            check(s, problems, any(item["explain"] == "csp" for item in s["console"]), "the CSP block should be explained in plain words")
            check(s, problems, any("Inspector uncaught" in item["text"] for item in s["console"]) and all(item["copy"] for item in s["console"]), "uncaught errors should be there with Copy for Developer")
            check(s, problems, "product" in s["page"]["kinds"] and "Kettle" in s["page"]["text"] and "og:title" in s["page"]["text"], "the product and Open Graph should be recognised")
            check(s, problems, "H1 Kettles" in s["page"]["outline"] and s["page"]["tables"] == 1 and s["page"]["canonical"].endswith("/canonical-page"), "the outline, table and canonical should be listed")
            check(s, problems, "jQuery 3.7.1" in s["tech"]["frameworks"] and "WordPress" in s["tech"]["frameworks"] and s["tech"]["server"] == "lima-test", "technology should find the server, jQuery and WordPress")
            check(s, problems, "session_token" in s["storage"]["cookies"] and "draft" in s["storage"]["local"] and s["removeButton"], "storage should list the cookie and local storage with Remove")
            check(s, problems, "draft" not in s["localAfter"] and "keep" in s["localAfter"], "Remove should take out only that item")
            check(s, problems, any(src.endswith("/pic2.png") for src in s["media"]["images"]) and "no alt text" in s["media"]["text"], "media should list the images")
            check(s, problems, s["savedMedia"] and Path(s["savedMedia"]).read_bytes() == PNG, "Save should save the picture")
            check(s, problems, s["more"]["firefox"] and "Diagnostics Bundle" in s["more"]["text"], "More should have the bundle and Firefox Page Info")
            a11y = " | ".join(s["a11y"])
            check(s, problems, "image without alt text" in a11y and "low contrast" in a11y and "jumps from H1 to H3" in a11y and "without a label" in a11y, "the accessibility summary should find each problem")

            # N3: the exports.
            e = run(lima, EXPORTS, args)
            print(json.dumps(e, indent=1))
            files = {key: Path(value) if value else None for key, value in e["files"].items()}
            check(e, problems, all(path and path.exists() and path.parent == downloads for path in files.values()), "every export should be saved in Downloads")
            if all(path and path.exists() for path in files.values()):
                har_text = files["har"].read_text()
                har = json.loads(har_text)
                urls = {entry["request"]["url"]: entry for entry in har["log"]["entries"]}
                check(e, problems, har["log"]["version"] == "1.2" and har["log"]["pages"], "the HAR should be HAR 1.2")
                check(e, problems, any(u.endswith("/missing.js") and x["response"]["status"] == 404 for u, x in urls.items()), "the HAR should have the 404")
                check(e, problems, sum(1 for u, x in urls.items() if u.endswith("/flaky") and x["response"]["status"] == 503) >= 1, "the HAR should have the 503")
                check(e, problems, SECRET not in har_text and "abc123secretvalue" not in har_text and "set-cookie" not in har_text.lower(), "the HAR should hold no cookie or token")
                check(e, problems, "Inspector test error" in files["console-text"].read_text() and json.loads(files["console-json"].read_text())["messages"], "the console should export as text and JSON")
                page = json.loads(files["page-data"].read_text())
                check(e, problems, page["title"] == "Inspector Test Shop" and page["recognised"][0]["kind"] == "product" and page["tables"][0]["rows"][1] == ["Kettle", "29.99"], "page data should export as JSON")
                check(e, problems, files["table-0"].read_bytes().decode().startswith("Item,Price\r\nKettle,29.99"), "the table should export as CSV")
                check(e, problems, "https://example.com/" in files["links"].read_text() and "token=REMOVED" in files["images"].read_text(), "links and images should export as lists, without tokens")
                html = files["offline"].read_text()
                check(e, problems, "<script" not in html.lower() and "data:image/png;base64" in html and "typed secret words" not in html and ".faint" in html,
                      "the page file should hold its styles and pictures, without scripts or typed text")
                check(e, problems, files["pdf"].read_bytes()[:5] == b"%PDF-", "the PDF should be a PDF")
                png = files["screenshot"].read_bytes()
                height = int.from_bytes(png[20:24], "big")
                check(e, problems, png[:8] == b"\x89PNG\r\n\x1a\n" and height > e["window"]["height"], "the screenshot should be the whole page")
                check(e, problems, "without alt text" in files["accessibility"].read_text(), "the accessibility summary should export")

            # N4: the bundle and Send to Lima.
            b = run(lima, BUNDLE, args)
            print(json.dumps(b, indent=1))
            names = [part["name"] for part in b["parts"]]
            for name in ["summary.txt", "network.har", "console.txt", "page-data.json", "accessibility.txt", "page.html", "page.pdf", "screenshot.png", "storage.json"]:
                check(b, problems, name in names, f"the bundle should list {name}")
            check(b, problems, all(part["checked"] and part["size"] for part in b["parts"]), "each part should show its size, ticked")
            check(b, problems, not b["sendDisabled"], "a small enough bundle should be sendable")
            if b.get("zip"):
                with zipfile.ZipFile(b["zip"]) as archive:
                    inside = archive.namelist()
                    check(b, problems, archive.testzip() is None and "README.txt" in inside and "network.har" in inside and "tables/table-1-prices.csv" in inside,
                          "the zip should read back with its parts")
                    check(b, problems, "screenshot.png" not in inside and "page.pdf" not in inside, "parts left unticked should be left out")
                    check(b, problems, SECRET.encode() not in b"".join(archive.read(name) for name in inside), "the zip should hold no cookie")
            else:
                problems.append("Save Zip should save the bundle")
            check(b, problems, b["attachment"] and b["attachment"]["name"].endswith(".zip"), "Send to Lima should leave the bundle for Report Issue")
            check(b, problems, b["firefoxWindow"], "Firefox Page Info should open from More")

            settings_tab(lima)
            p = run_script(lima.send, "content", SHEET, ["preview"])
            print(json.dumps(p, indent=1))
            check(p, problems, p.get("checked") and "Diagnostics bundle (127.0.0.1" in p.get("label", ""), "Report Issue should offer the bundle, ticked")
            check(p, problems, p.get("shown") and any(part.startswith("network.har") for part in p.get("parts", [])), "the preview should list the bundle's parts")
            sent = run_script(lima.send, "content", SHEET, ["send"])
            print(json.dumps(sent, indent=1))
            check(sent, problems, sent.get("reference"), "the report should be sent")
            stored = [json.loads(gzip.decompress(data)) for data in received.objects.values()]
            attached = stored and stored[0].get("attachment")
            check(stored, problems, attached and attached["type"] == "application/zip", "the report service should receive the bundle")
            if attached:
                with zipfile.ZipFile(io.BytesIO(base64.b64decode(attached["data"]))) as archive:
                    check(attached["name"], problems, "network.har" in archive.namelist(), "the sent zip should be the bundle")
        finally:
            lima.shut_down()
            site.shutdown()
            service.shutdown()
    if problems:
        print("\n".join(problems))
        sys.exit(1)
    print("Inspect Page opened from ⌘I, ⌘K and the site panel; every section answered; every export and the bundle were written; Send to Lima reached Report Issue.")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
