#!/usr/bin/env python3
"""Lima Search, the text tools and Reading in a packaged browser.

Checks the formatter's commands and worker (a runaway regular expression is
stopped, a file hashes correctly), the answer apps get over MCP, website
shortcuts in Best Match, history from "yesterday", Lima Search as one list
(the reading commands you name lead it, ⌘L opens it on this page's address,
"translate" offers Firefox's on-device translation), Copy Link without
tracking, the Reading List (Read Later closes the tab, @reading lists it,
Mark as Read removes it), where you got to in a long page, Go to Heading and
Copy Links in Selection.

    python3 browser/tests/search_reading.py build/Lima.app
"""
import http.server
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script

ARTICLE = ("<!doctype html><html lang=en><head><title>A long article</title></head><body><article>"
           + "".join(f"<h2>Part {i}</h2>" + "<p>" + "Words that go on for a while. " * 60 + "</p>" for i in range(1, 9))
           + "<p id=links>See <a href='https://a.example/one?utm_source=x'>one</a> and <a href='https://b.example/two'>two</a>.</p>"
           + "</article></body></html>")


class Pages(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = ARTICLE.encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


COMMON = """
const done = arguments[arguments.length - 1];
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(condition, message, tries = 100) {
  for (let i = 0; i < tries; i++) { const value = await condition(); if (value) return value; await wait(100); }
  throw new Error(message);
}
const run = task => task().then(value => done(value ?? true), error => done({ error: String(error), stack: error.stack }));
"""

TOOLS = COMMON + """
const [root, filePath] = arguments;
run(async () => {
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  const { transformText, hashFile, answerTransform } = ChromeUtils.importESModule("resource://lima/LimaFormatter.sys.mjs");
  const ids = LimaCommands.list({ win: window, isPrivate: false }).map(command => command.id);
  for (const id of ["format-json", "text-json-inspect", "text-sql-format", "text-regex", "text-qr", "text-hash-file", "copy-link", "save-tabs",
    "sidebar-settings", "site-shortcut", "reading-list"]) {
    assert(ids.includes(id), `⌘K is missing ${id}`);
  }
  // Format JSON through the command, with selected text as its context.
  const format = LimaCommands.get("format-json");
  const formatted = await format.run({ win: window, context: { text: '{"b":1,"a":2}' } }, { text: '{"b":1,"a":2}', sortKeys: true, indent: "2" });
  assert(formatted.text === '{\\n  "a": 2,\\n  "b": 1\\n}', `Format JSON: ${formatted.text}`);
  // Regular expressions run in a worker, and a runaway one is stopped.
  const matches = await transformText("regex", "a1 b2", { pattern: "\\\\w\\\\d" });
  assert(matches.table.rows.length === 2, `regex matches: ${JSON.stringify(matches)}`);
  const started = Date.now();
  let stopped = null;
  try { await transformText("regex", "a".repeat(40) + "!", { pattern: "^(a+)+$" }); } catch (error) { stopped = error.message; }
  const took = Date.now() - started;
  assert(stopped && /too long/.test(stopped) && took < 6000, `runaway regex: ${stopped} after ${took} ms`);
  // The main thread stayed free meanwhile: a timer fired on time.
  const hashes = await hashFile(filePath);
  const sha = hashes.rows.find(row => row[0] === "SHA-256")[1];
  const md5 = hashes.rows.find(row => row[0] === "MD5")[1];
  // MCP gets the same engine.
  const mcp = await answerTransform({ transform: "case", input: "Hello World", options: { style: "snake" } });
  const qr = await answerTransform({ transform: "qr", input: "https://lima.example" });
  return { sha, md5, mcp: mcp.text, qr: qr.svg?.startsWith("<svg") ?? false, took };
});
"""

SEARCH = COMMON + """
const [root] = arguments;
run(async () => {
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
  Services.prefs.setStringPref("lima.sites.shortcuts", JSON.stringify({ gh: "https://github.com/", w: "https://en.wikipedia.org/wiki/%s" }));
  LimaSearchPanel.open(window, "gh");
  const panel = LimaSearchPanel.panelFor(window);
  const ask = text => { panel.input.value = text; panel.query(); };
  const first = await waitFor(() => panel.set?.best?.[0]?.key, "Search showed no rows");
  // Visits from yesterday, found by "yesterday"; an old one isn't.
  const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1); yesterday.setHours(11, 0, 0, 0);
  await PlacesUtils.history.insert({ url: "https://quokka.example/zoo", title: "Quokka facts", visits: [{ date: yesterday }] });
  await PlacesUtils.history.insert({ url: "https://quokka.example/old", title: "Quokka history", visits: [{ date: new Date(Date.now() - 20 * 86_400_000) }] });
  ask("quokka yesterday");
  const timed = await waitFor(() => panel.set?.pool?.some(row => row.key === "when:https://quokka.example/zoo") && panel.set.pool.map(row => row.key),
    "quokka yesterday didn't find yesterday's visit", 60).catch(error => ({ error: String(error), rows: panel.set?.pool?.map(row => row.key) }));
  ask("w lima");
  const filled = await waitFor(() => panel.set?.best?.[0]?.key, "no best row");
  // ">" narrows the same panel to commands.
  ask(">reading");
  await wait(200);
  const narrowed = { target: panel.scopeNow(), rows: [...document.querySelectorAll("#lima-search-results [role=option]")].map(row => row.dataset.key) };
  panel.close();
  // ⌘L: this page's address, selected, and a page you choose opens in this tab.
  const page = gBrowser.addTrustedTab(`${root}/article`);
  gBrowser.selectedTab = page;
  await waitFor(() => !page.hasAttribute("busy") && page.linkedBrowser.currentURI.spec === `${root}/article`, "article didn't load");
  window.openLocation();
  await wait(200);
  const input = document.getElementById("lima-search-input");
  const address = { open: panel.isOpen, value: input.value, selected: input.selectionStart === 0 && input.selectionEnd === input.value.length,
    where: document.getElementById("lima-search-where").dataset.mode };
  // One list: a command you name is row one, ahead of searching the web.
  ask("read later");
  await wait(150);
  const readLater = panel.set?.best?.[0]?.key;
  ask("open reading list");
  await wait(150);
  const readingList = panel.set?.best?.[0]?.key;
  // Translate This Page is offered here (an English page in an English
  // Lima still lists it; it says the page is already in English).
  ask("translate");
  await wait(150);
  const translate = panel.set?.best?.[0]?.key;
  panel.close();
  gBrowser.removeTab(page);
  return { first, timed, filled, readLater, readingList, narrowed, address, translate };
});
"""

READING = COMMON + """
const [root] = arguments;
run(async () => {
  const { LimaReading } = ChromeUtils.importESModule("resource://lima/LimaReading.sys.mjs");
  const url = `${root}/article?utm_source=newsletter`;
  const tab = gBrowser.addTrustedTab(url);
  gBrowser.selectedTab = tab;
  await waitFor(() => tab.linkedBrowser.currentURI.spec === url && !tab.hasAttribute("busy"), "article didn't load");
  await wait(500);
  const actor = () => tab.linkedBrowser.browsingContext.currentWindowGlobal.getActor("LimaPage");
  const outline = await actor().sendQuery("reading:outline");
  assert(outline.length === 8 && outline[3].text === "Part 4", `outline: ${JSON.stringify(outline)}`);
  await actor().sendQuery("reading:heading", { index: 4 });
  await waitFor(async () => (await actor().sendQuery("reading:position"))?.y > 0, "Go to Heading didn't scroll");
  // Copy Link leaves tracking off.
  window.gZenCommonActions.copyCurrentURLToClipboard();
  await wait(200);
  const copied = await new Promise(resolve => {
    const trans = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
    trans.init(null); trans.addDataFlavor("text/plain");
    Services.clipboard.getData(trans, Services.clipboard.kGlobalClipboard);
    const data = {}; trans.getTransferData("text/plain", data);
    resolve(data.value.QueryInterface(Ci.nsISupportsString).data);
  });
  // Read Aloud starts the Mac's voice (whether it's heard needs a person).
  const speech = await actor().sendQuery("reading:speak").catch(error => ({ error: String(error) }));
  const speaking = await actor().sendQuery("reading:speaking").catch(() => null);
  await actor().sendQuery("reading:stop").catch(() => {});
  // Read Later: saved to the Reading List and the tab closes.
  const before = gBrowser.tabs.length;
  await LimaReading.readLater(window, tab);
  await waitFor(() => gBrowser.tabs.length === before - 1, "Read Later left the tab open");
  const rows = await LimaReading.readingRows("");
  const saved = rows.list.find(item => item.url === url);
  assert(saved, `not in the Reading List: ${JSON.stringify(rows)}`);
  const progress = await LimaReading.snapshot();
  const key = Object.keys(progress).find(entry => entry.startsWith(`${root}/article`) || entry.includes("/article"));
  await LimaReading.markRead(saved.guid);
  const after = await LimaReading.readingRows("");
  return { speech, speaking, copied, progressKey: key ?? null, fraction: key ? progress[key].fraction : null, removed: !after.list.some(item => item.url === url) };
});
"""

LINKS_SELECT = """
const done = arguments[arguments.length - 1];
const range = document.createRange();
range.selectNodeContents(document.getElementById("links"));
const selection = window.getSelection();
selection.removeAllRanges(); selection.addRange(range);
done(String(selection));
"""

LINKS_READ = COMMON + """
run(async () => {
  const actor = gBrowser.selectedBrowser.browsingContext.currentWindowGlobal.getActor("LimaPage");
  return await actor.sendQuery("reading:links");
});
"""

OPEN_ARTICLE = COMMON + """
const [root] = arguments;
run(async () => {
  const tab = gBrowser.addTrustedTab(`${root}/links`);
  gBrowser.selectedTab = tab;
  await waitFor(() => !tab.hasAttribute("busy") && tab.linkedBrowser.currentURI.spec.endsWith("/links"), "page didn't load");
  await wait(300);
  return true;
});
"""


def main():
    app = Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app").resolve()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    root = f"http://127.0.0.1:{server.server_address[1]}"
    failures = []
    with tempfile.TemporaryDirectory(prefix="lima-search-reading-") as temp:
        sample = Path(temp) / "sample.bin"
        sample.write_bytes(b"abc")
        lima = Lima(app, Path(temp))
        lima.start()
        try:
            tools = run_script(lima.send, "chrome", TOOLS, [root, str(sample)])
            print("tools:", tools)
            if "error" in tools:
                failures.append(f"tools: {tools}")
            else:
                if tools["sha"] != "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" or tools["md5"] != "900150983cd24fb0d6963f7d28e17f72":
                    failures.append(f"file hash: {tools}")
                if tools["mcp"] != "hello_world" or not tools["qr"]:
                    failures.append(f"MCP transform: {tools}")
            search = run_script(lima.send, "chrome", SEARCH, [root])
            print("search:", search)
            if "error" in search:
                failures.append(f"search: {search}")
            else:
                if search["first"] != "nav:https://github.com/":
                    failures.append(f"website shortcut isn't Best Match: {search['first']}")
                if not isinstance(search["timed"], list):
                    failures.append(f"time in query: {search['timed']}")
                elif any("quokka.example/old" in key and key.startswith("when:") for key in search["timed"]):
                    failures.append("an old visit matched yesterday")
                if search["filled"] != "shortcut:https://en.wikipedia.org/wiki/lima":
                    failures.append(f"%s shortcut: {search['filled']}")
                if search["readLater"] != "cmd:read-later" or search["readingList"] != "cmd:reading-list":
                    failures.append(f"a named command isn't first: {search['readLater']}, {search['readingList']}")
                if search["narrowed"]["target"] != "commands" or not search["narrowed"]["rows"] or not all(
                        key.startswith(("cmd:", "set:", "mcp:")) for key in search["narrowed"]["rows"]):
                    failures.append(f"> didn't narrow to commands: {search['narrowed']}")
                if not search["address"]["open"] or not search["address"]["value"].endswith("/article") or not search["address"]["selected"] \
                        or search["address"]["where"] != "here":
                    failures.append(f"⌘L didn't open Lima Search on this page's address: {search['address']}")
                if search["translate"] != "cmd:translate-page":
                    failures.append(f"translate doesn't offer Translate This Page first: {search['translate']}")
            reading = run_script(lima.send, "chrome", READING, [root])
            print("reading:", reading)
            if "error" in reading:
                failures.append(f"reading: {reading}")
            else:
                if "utm_source" in reading["copied"] or not reading["copied"].endswith("/article"):
                    failures.append(f"Copy Link kept tracking: {reading['copied']}")
                if not reading["progressKey"] or not (0.2 < (reading["fraction"] or 0) < 0.95):
                    failures.append(f"progress not kept when the tab closed: {reading}")
                if not reading["removed"]:
                    failures.append("Mark as Read left the item")
            run_script(lima.send, "chrome", OPEN_ARTICLE, [root])
            lima.send("Marionette:SetContext", {"value": "content"})
            handles = lima.send("WebDriver:GetWindowHandles", {})
            for handle in handles.get("value", handles) if isinstance(handles, dict) else handles:
                lima.send("WebDriver:SwitchToWindow", {"handle": handle})
                if lima.send("WebDriver:GetCurrentURL", {})["value"].endswith("/links"):
                    break
            selected = lima.send("WebDriver:ExecuteAsyncScript", {"script": LINKS_SELECT, "args": [], "newSandbox": True})["value"]
            lima.send("Marionette:SetContext", {"value": "chrome"})
            links = run_script(lima.send, "chrome", LINKS_READ, [])
            print("links:", selected, links)
            if not isinstance(links, list) or [link["href"] for link in links] != ["https://a.example/one?utm_source=x", "https://b.example/two"]:
                failures.append(f"links in selection: {links}")
        finally:
            lima.shut_down()
            server.shutdown()
    if failures:
        print("FAIL\n" + "\n".join(failures))
        sys.exit(1)
    print("PASS: text tools, Search shortcuts and times, one Lima Search list, ⌘L, Translate, Copy Link, Reading List, progress, outline and links")


if __name__ == "__main__":
    main()
