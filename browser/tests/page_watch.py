#!/usr/bin/env python3
"""Watch This Part (J7) against a local server whose value changes: the
picker and the sheet (how often, when to tell you), a hidden sandboxed
check in the page's container, history per watch, a toast and a
notification with the diff when the condition becomes true, nothing on low
battery, the schedule, a part that went missing, and Settings' list.

  python3 browser/tests/page_watch.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading
from urllib.parse import parse_qs, urlparse

from lima_fixture import Lima

STATE = {"price": "45", "show": True, "cookies": []}


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urlparse(self.path)
        query = parse_qs(url.query)
        headers = []
        if url.path == "/login":
            body = "<!doctype html><title>Signed in</title><p>Signed in"
            headers.append(("Set-Cookie", "who=Bo; Path=/"))
        elif url.path == "/set":
            STATE["price"] = query.get("price", [STATE["price"]])[0]
            STATE["show"] = query.get("show", ["1"])[0] == "1"
            body = "ok"
        elif url.path == "/item":
            STATE["cookies"].append(self.headers.get("Cookie", ""))
            product = (f"<div id='product'><h2>Price</h2><span class='value'>${STATE['price']}</span></div>"
                       if STATE["show"] else "<p>Sold out</p>")
            # Drawn by a script, as many shops do.
            body = (f"<!doctype html><title>Item</title><body style='margin:0;font:16px system-ui'><div style='height:200px'>Shop</div>"
                    f"<div id='root'></div><script>document.getElementById('root').innerHTML = {json.dumps(product)};</script>")
        else:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *_):
        pass


SCRIPT = r"""
const [base] = arguments;
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (test, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(100)) { const value = await test(); if (value) return value; } return test(); };
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const { actorOf } = ChromeUtils.importESModule("resource://lima/LimaPageParts.sys.mjs");
  const { LimaPageWatch } = ChromeUtils.importESModule("resource://lima/LimaPageWatch.sys.mjs");
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const { ContextualIdentityService } = ChromeUtils.importESModule("moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs");
  const result = {};
  setTimeout(() => done({ error: "timed out", partial: result, popouts: (globalThis.limaPopouts?.() ?? []) }), 110000);
  const set = query => fetch(`${base}/set?${query}`).then(response => response.text());
  await until(() => document.getElementById("lima-page-watch"));
  result.menu = document.getElementById("lima-page-watch")?.parentNode?.id === "lima-page-send-list";
  result.commands = ["watch-part", "watch-check", "watch-list"].filter(id => LimaCommands.get(id));
  const shop = ContextualIdentityService.create("Shop", "cart", "green").userContextId;
  const open = async url => {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), userContextId: shop });
    gBrowser.selectedTab = tab;
    await until(() => tab.linkedBrowser.currentURI.spec === url && !tab.linkedBrowser.webProgress?.isLoadingDocument && actorOf(tab.linkedBrowser));
    await wait(400);
    return tab;
  };
  gBrowser.removeTab(await open(`${base}/login`));
  const tab = await open(`${base}/item`);
  const browser = tab.linkedBrowser;

  // Pick the price, then the sheet: "below" needs a number.
  const watching = LimaPageWatch.watchFromPage(window, browser);
  await wait(300);
  const rect = (await actorOf(browser).sendQuery("part:locate", { part: { selector: "#product > span" } })).rect;
  const [x, y] = [rect.x + 5, rect.y + rect.height / 2];
  for (const type of ["mousemove", "mousedown", "mouseup"]) await actorOf(browser).sendQuery("test:mouse", { type, x, y });
  const sheet = await until(() => window.limaWatchSheet?.sheet?.isConnected && window.limaWatchSheet);
  const selects = sheet.sheet.querySelectorAll("select");
  const text = sheet.sheet.querySelector("input[type=text], input:not([type]), textarea");
  result.sheet = { selects: selects.length, text: !!text, note: sheet.sheet.textContent.includes("only while Lima is open") };
  selects[1].value = "below";
  selects[1].dispatchEvent(new Event("change"));
  sheet.submit();
  result.needsNumber = sheet.sheet.querySelector(".lima-watch-error").textContent;
  text.value = "40";
  text.dispatchEvent(new Event("input"));
  sheet.sheet.querySelector(".lima-watch-primary").click();
  const watch = await watching;
  result.saved = { selector: watch.part.selector, label: watch.part.label, container: watch.container, contextMatches: watch.userContextId === shop,
    interval: watch.interval, condition: watch.condition };
  result.createdToast = document.querySelector("#lima-action-notice")?.textContent ?? "";
  const fresh = async () => (await LimaBridge.request("watches.list")).find(item => item.id === watch.id);
  result.firstValue = (await fresh()).lastValue;

  // 45 → 42: changed, but not below 40, so it stays quiet.
  await set("price=42");
  const quiet = await LimaPageWatch.check(await fresh(), { force: true });
  result.quiet = { notify: quiet.notify, changed: quiet.changed, value: quiet.value, sandboxed: quiet.sandboxed, userContextId: quiet.userContextId === shop };
  // 42 → 38: below 40, so it tells you, with the diff.
  await set("price=38");
  const told = await LimaPageWatch.check(await fresh(), { force: true });
  result.told = { notify: told.notify, summary: told.summary };
  result.notices = LimaPageWatch.notices().map(notice => `${notice.title} · ${notice.detail}`);
  result.toast = document.querySelector("#lima-action-notice")?.textContent ?? "";

  // Low battery: no check at all.
  LimaPageWatch.setTestPower({ onBattery: true, lowPower: false, level: 12 });
  result.battery = (await LimaPageWatch.check(await fresh())).skipped;
  LimaPageWatch.setTestPower({ onBattery: false, lowPower: false, level: 100 });

  // The schedule: once its interval has passed, it's due and runs.
  const before = (await fresh()).history.length;
  const ran = await LimaPageWatch.runDue({ now: Date.now() + (watch.interval + 1) * 60_000 });
  result.scheduled = { ran: ran.length, grew: (await fresh()).history.length - before };

  // The part goes missing: recorded, and the last value kept.
  await set("price=38&show=0");
  result.missing = (await LimaPageWatch.check(await fresh(), { force: true })).skipped;
  result.keptValue = (await fresh()).lastValue;
  result.leftovers = await LimaPageWatch.leftovers();

  // Settings → Browsing → Watches.
  const settings = await LimaPageWatch.handle(window, {});
  const listed = settings.watches.find(item => item.id === watch.id);
  result.settings = { note: settings.note, history: listed.history.length, name: listed.name, condition: listed.conditionLabel };
  await LimaPageWatch.handle(window, { action: "pause", id: watch.id });
  result.paused = (await fresh()).paused;
  await LimaPageWatch.handle(window, { action: "delete", id: watch.id });
  result.deleted = !(await fresh());
  return result;
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""


def main(app):
    server = ThreadingHTTPServer(("127.0.0.1", 0), Page)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    with tempfile.TemporaryDirectory(prefix="lima-watch-", dir="/tmp") as directory:
        root = Path(directory)
        lima = Lima(app, root)
        try:
            lima.start()
            result = lima.run_args(SCRIPT, base)
            if result.get("error"):
                raise RuntimeError(json.dumps(result, indent=2))
            problems = []
            if not result.get("menu") or len(result.get("commands", [])) != 3:
                problems.append("menu item and ⌘K commands")
            if result.get("sheet", {}).get("selects") != 2 or not result["sheet"].get("note"):
                problems.append("the sheet asks how often and when, and says it runs while Lima is open")
            if "number" not in result.get("needsNumber", ""):
                problems.append("a threshold needs a number")
            saved = result.get("saved", {})
            if saved.get("label") != "Price" or saved.get("container") != "Shop" or not saved.get("contextMatches"):
                problems.append("the watch keeps the part, its label and the container")
            if saved.get("condition") != {"kind": "below", "value": "40"}:
                problems.append("the condition from the sheet")
            if result.get("firstValue") != "$45":
                problems.append("the first value is what the part shows now")
            quiet = result.get("quiet", {})
            if quiet.get("notify") or not quiet.get("changed") or quiet.get("value") != "$42" or not quiet.get("sandboxed") or not quiet.get("userContextId"):
                problems.append("a sandboxed check in the container, quiet until the condition holds")
            if not result.get("told", {}).get("notify") or result["told"].get("summary") != "$42 → $38":
                problems.append("tells you with the diff")
            if not any("Price changed" in notice and "$38" in notice for notice in result.get("notices", [])) or "Price changed" not in result.get("toast", ""):
                problems.append("notification and toast")
            if result.get("battery") != "battery":
                problems.append("no checks on low battery")
            if result.get("scheduled", {}).get("ran") != 1 or result["scheduled"].get("grew") != 1:
                problems.append("a due watch runs on schedule")
            if result.get("missing") != "missing" or result.get("keptValue") != "$38":
                problems.append("a missing part is recorded and the last value kept")
            if result.get("leftovers") != 0:
                problems.append("the hidden browser is closed after each check")
            settings = result.get("settings", {})
            if "only while" not in settings.get("note", "") and "while it's open" not in settings.get("note", ""):
                problems.append("Settings says watches run only while Lima is open")
            if settings.get("history", 0) < 5 or not result.get("paused") or not result.get("deleted"):
                problems.append("Settings lists history, pauses and removes")
            cookies = STATE["cookies"]
            if len(cookies) < 4 or not all("who=Bo" in cookie for cookie in cookies):
                problems.append("checks load the page signed in (its container's cookies)")
            if problems:
                raise RuntimeError(f"{problems}: {json.dumps(result, indent=2)}")
            print(json.dumps(result, indent=2))
        except Exception:
            if (root / "browser.log").exists():
                sys.stderr.write((root / "browser.log").read_text(errors="replace")[-6000:])
            raise
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
            server.shutdown()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
