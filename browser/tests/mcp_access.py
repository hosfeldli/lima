#!/usr/bin/env python3
"""Check how apps connect to Lima over MCP, against the packaged browser.

Covers the one switch (off by default, turned on from Settings through its
disclaimer, and nothing asks after it), hard denials, read-and-create only
(tools that controlled the browser are refused and change nothing),
private-window invisibility, the three-part Integrations page (the switch,
connected apps with their last 10 actions, activity by day with chips and
Undo) and Advanced, blocking and disconnecting an app, and the switch off
ending every session."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time

from lima_fixture import Lima, run_script

APP = "Fixture App"


class Pages(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        name = self.path.strip("/") or "home"
        body = f"<!doctype html><title>Page {name}</title><p>Text of page {name}</p>".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def bridge(lima, method, params=None):
    reply = run_script(lima.send, "chrome", """
        const done = arguments[arguments.length - 1];
        const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
        LimaBridge.request(arguments[0], arguments[1]).then(result => done({ result }), error => done({ error: String(error) }));
    """, [method, params or {}])
    if "error" in reply:
        raise RuntimeError(f"{method}: {reply['error']}")
    return reply.get("result")


def answer_next_sheet(lima, action):
    """Arms an answer for the next sheet: once (Allow), scope, remember, confirm or deny.
    The sheet's text is kept in the pref lima.test.lastSheet."""
    armed = run_script(lima.send, "chrome", """
      const done = arguments[arguments.length - 1];
      const action = arguments[0];
      Services.prefs.setStringPref("lima.test.lastSheet", "");
      Services.obs.addObserver(function answer(subject) {
        const text = subject.document.getElementById("infoBody")?.textContent ?? "";
        if (!text.includes("wants to")) return;
        Services.obs.removeObserver(answer, "common-dialog-loaded");
        const dialog = subject.document.getElementById("commonDialog");
        const buttons = ["accept", "cancel", "extra1"].map(name => dialog.getButton(name))
          .filter(button => button && !button.hidden).map(button => button.label);
        Services.prefs.setStringPref("lima.test.lastSheet", JSON.stringify({ title: subject.document.title, text, buttons }));
        if (action === "remember") subject.document.getElementById("checkbox").click();
        if (action === "scope" || action === "remember") dialog.getButton("extra1").click();
        else if (action === "once" || action === "confirm") dialog.acceptDialog();
        else dialog.cancelDialog();
      }, "common-dialog-loaded");
      done(true);
    """, [action])
    if armed is not True:
        raise RuntimeError("Could not observe the permission sheet")


def last_sheet(lima):
    text = run_script(lima.send, "chrome", """
      const done = arguments[arguments.length - 1];
      done(Services.prefs.getStringPref("lima.test.lastSheet", ""));
    """)
    return json.loads(text) if text else None


class Socket:
    """A raw runtime connection, as `lima-host mcp` makes for each call."""

    def __init__(self, path):
        self.connection = socket.socket(socket.AF_UNIX)
        self.connection.settimeout(60)
        self.connection.connect(path)
        self.stream = self.connection.makefile("rb")

    def send(self, method, **params):
        body = json.dumps({"v": 1, "id": method, "method": method, "params": params}).encode()
        try:
            self.connection.sendall(struct.pack("<I", len(body)) + body)
            header = self.stream.read(4)
        except (BrokenPipeError, ConnectionResetError):
            return None  # Lima ended this session.
        if len(header) < 4:
            return None
        length = struct.unpack("<I", header)[0]
        return json.loads(self.stream.read(length))

    def tool(self, name, **arguments):
        return self.send("mcp.tool", name=name, arguments=arguments)

    def close(self):
        self.stream.close()
        self.connection.close()


def text(reply):
    assert reply.get("ok"), reply
    return reply["result"]["content"][0]["text"]


def data(reply):
    """A tool's structuredContent."""
    assert reply.get("ok"), reply
    return reply["result"]["structuredContent"]


def code(reply):
    return (reply.get("error") or {}).get("code")


def open_pages(lima, base):
    """Ten regular tabs and one about:preferences tab, plus a private
    window showing its own page. The first regular page is selected."""
    reply = run_script(lima.send, "chrome", """
      const done = arguments[arguments.length - 1];
      const base = arguments[0];
      (async () => {
        const system = Services.scriptSecurityManager.getSystemPrincipal();
        const tabs = [];
        for (let i = 0; i < 10; i++) tabs.push(gBrowser.addTab(base + "page" + i, { triggeringPrincipal: system, inBackground: true }));
        gBrowser.addTab("about:preferences", { triggeringPrincipal: system, inBackground: true });
        gBrowser.selectedTab = tabs[0];
        const loaded = tab => tab.linkedBrowser.currentURI?.spec.startsWith(base) && !tab.hasAttribute("busy");
        for (let i = 0; i < 200 && !tabs.every(loaded); i++) await new Promise(resolve => setTimeout(resolve, 100));
        const privateWindow = OpenBrowserWindow({ private: true });
        await new Promise(resolve => privateWindow.addEventListener("load", resolve, { once: true }));
        await privateWindow.delayedStartupPromise;
        const hidden = privateWindow.gBrowser.addTab(base + "secret", { triggeringPrincipal: system });
        privateWindow.gBrowser.selectedTab = hidden;
        const secret = () => hidden.linkedBrowser.currentURI?.spec === base + "secret";
        for (let i = 0; i < 100 && !secret(); i++) await new Promise(resolve => setTimeout(resolve, 100));
        privateWindow.focus();
        return tabs.every(loaded) && secret() || { tabs: tabs.map(tab => [tab.linkedBrowser.currentURI?.spec, tab.hasAttribute("busy"), !!tab.linkedPanel]), secret: hidden.linkedBrowser.currentURI?.spec };
      })().then(done, error => done(String(error)));
    """, [base])
    if reply is not True:
        raise RuntimeError(f"Could not open the test pages: {reply}")


def open_tab_count(lima, base):
    return run_script(lima.send, "chrome", """
      const done = arguments[arguments.length - 1];
      const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
      done([...gBrowser.tabs].filter(tab => !tab.closing && tabURL(tab).startsWith(arguments[0])).length);
    """, [base])


TURN_ON = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const until = async query => {
    for (let i = 0; i < 80; i++) {
      const value = query();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return null;
  };
  const toggle = await until(() => document.getElementById("mcp-switch"));
  if (!toggle) return "no switch";
  if (toggle.checked) return "the switch started on";
  if (!document.body.textContent.includes("Apps can read and create. They can't control your browser.")) return "no line under the switch";
  // Cancel leaves it off.
  toggle.click();
  let sheet = await until(() => document.querySelector("dialog.mcp-disclaimer[open]"));
  if (!sheet) return "no disclaimer";
  const words = sheet.textContent;
  for (const part of ["Any connected app can", "No app can ever", "See your open tabs and tab folders", "See what a page holds", "Create and edit notes, canvases and research boards",
                      "Control your browser", "files on your Mac", "passwords", "cookies", "private windows"]) {
    if (!words.includes(part)) return `disclaimer misses ${part}`;
  }
  const buttons = [...sheet.querySelectorAll("button")].map(button => button.textContent);
  if (JSON.stringify(buttons) !== JSON.stringify(["Cancel", "Turn On"])) return `buttons ${buttons}`;
  sheet.querySelector("button.ghost").click();
  await until(() => !document.querySelector("dialog.mcp-disclaimer"));
  if (toggle.checked) return "Cancel turned it on";
  // Turn On turns it on.
  toggle.click();
  sheet = await until(() => document.querySelector("dialog.mcp-disclaimer[open]"));
  sheet.querySelector("button.primary").click();
  return (await until(() => toggle.checked)) === true;
})().then(done, error => done(String(error)));
"""

SETTINGS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const until = async query => {
    for (let i = 0; i < 80; i++) {
      const value = query();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return null;
  };
  // Four parts, top to bottom (Arranging: its own switches), then Advanced.
  const pane = await until(() => document.querySelector(".settings-pane:not([hidden])"));
  const titles = [...pane.querySelectorAll(":scope > .card > h2, :scope > details > summary")].map(node => node.textContent);
  if (JSON.stringify(titles.slice(0, 5)) !== JSON.stringify(["AI apps", "Connected apps", "Arranging", "Activity", "Advanced"])) return `parts ${titles}`;
  // Connected apps: a row with its mark, name, when it was last used and Disconnect.
  const app = await until(() => [...document.querySelectorAll(".mcp-app")].find(row => row.textContent.includes(arguments[0])));
  if (!app) return "no app row";
  if (!document.getElementById("mcp-switch").checked) return "switch off";
  if (!/Connected now|Last used/.test(app.textContent) || !app.querySelector(".mcp-avatar") || !app.querySelector("[data-disconnect]")) return `row ${app.textContent}`;
  // Clicking the row expands its last 10 actions in place.
  app.querySelector(".mcp-app-main").click();
  const recent = await until(() => app.querySelectorAll(".mcp-recent li").length ? [...app.querySelectorAll(".mcp-recent li")] : null);
  if (!recent || recent.length > 10) return `recent ${recent?.length}`;
  if (!recent.some(row => row.textContent.includes("Undone"))) return "no Undone in the row";
  if (!app.querySelector(".mcp-app-detail").textContent.includes(`Block ${arguments[0]}`)) return "no Block";
  // One-click Install for the five apps, and the setup for any other.
  const installs = [...document.querySelectorAll("[data-install]")].map(node => node.dataset.install);
  if (JSON.stringify(installs) !== JSON.stringify(["claude-desktop", "claude-code", "codex", "opencode", "cursor"])) return `installs ${installs}`;
  if (![...document.querySelectorAll("button.link")].some(button => button.textContent === "Copy setup for another app")) return "no Copy setup";
  // Activity: grouped by day, chips for the app, Read, Created and Edited.
  const chips = [...document.querySelectorAll(".mcp-chip")].map(chip => chip.textContent);
  // The fixture connects over a raw socket, so it is an unverified app.
  for (const chip of [`${arguments[0]} (unverified)`, "Read", "Created", "Edited"]) if (!chips.includes(chip)) return `chips ${chips}`;
  if (!document.querySelector(".mcp-day h3")?.textContent.includes("Today")) return "no day heading";
  const rows = () => [...document.querySelectorAll(".mcp-days .mcp-activity-row")];
  if (!rows().some(row => row.dataset.change === "denied" && row.textContent.includes("Not allowed"))) return "no refused removed tool";
  [...document.querySelectorAll(".mcp-chip")].find(chip => chip.textContent === "Created").click();
  const created = await until(() => rows().length && rows().every(row => row.dataset.change === "created") ? rows() : null);
  if (!created) return "Created didn't filter";
  [...document.querySelectorAll(".mcp-chip")].find(chip => chip.textContent === "Created").click();
  await until(() => rows().some(row => row.dataset.change === "read"));
  // Advanced: what the app may do, and who signed it.
  const limits = document.querySelector(`.mcp-advanced .mcp-kinds-panel[data-app]`);
  if (!limits || !limits.textContent.includes("Create and edit")) return "no limits under Advanced";
  // The fixture's raw socket can't be verified: its row says so, and
  // Advanced offers to block unverified apps.
  if (!app.querySelector(".mcp-app-words small")?.textContent.includes("unverified")) return "no unverified label";
  if (!document.querySelector(".mcp-advanced .mcp-unverified input[type=checkbox]")) return "no Block apps Lima can't verify";
  // "What apps can do" opens the disclaimer again, with Done.
  [...document.querySelectorAll("button.link")].find(button => button.textContent === "What apps can do").click();
  const sheet = await until(() => document.querySelector("dialog.mcp-disclaimer[open]"));
  if (!sheet || sheet.querySelector("button.primary").textContent !== "Done") return "no disclaimer to read";
  sheet.querySelector("button.primary").click();
  return true;
})().then(done, error => done(String(error)));
"""

PRIVACY = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 80; i++) {
    const line = document.querySelector(".mcp-privacy-line")?.textContent ?? "";
    if (line.includes("On.")) return line.includes("1 app connected") && line.includes("can't control your browser") || line;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return "no AI apps line";
})().then(done, error => done(String(error)));
"""


def turn_on_from_settings(lima):
    """The switch in Settings shows the disclaimer; Turn On turns it on."""
    lima.send("Marionette:SetContext", {"value": "content"})
    lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=integrations"})
    result = run_script(lima.send, "content", TURN_ON)
    assert result is True, result


def settings_pages(lima):
    """Integrations shows its four parts and Advanced; Privacy says AI apps are on."""
    lima.send("Marionette:SetContext", {"value": "content"})
    lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=integrations"})
    shown = run_script(lima.send, "content", SETTINGS, [APP])
    assert shown is True, shown
    lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=privacy"})
    assert run_script(lima.send, "content", PRIVACY, [APP]) is True


def mcp_process(lima):
    host = lima.app / "Contents/MacOS/lima-host"
    process = subprocess.Popen([host, "mcp"], env=lima.environment, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    process.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                                    "params": {"protocolVersion": "2025-06-18", "clientInfo": {"name": "fixture", "title": APP}}}) + "\n")
    process.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}) + "\n")
    process.stdin.flush()
    assert json.loads(process.stdout.readline())["result"]["serverInfo"]["name"] == "lima"
    tools = {tool["name"] for tool in json.loads(process.stdout.readline())["result"]["tools"]}
    return process, tools


def main(app):
    with ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server, \
            tempfile.TemporaryDirectory(prefix="lima-mcp-", dir="/tmp") as folder:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}/"
        root = Path(folder)
        lima = Lima(app, root)
        sock = None
        try:
            lima.start()
            path = str(root / "runtime/run/runtime.sock")
            # Off until Settings → Integrations → Let AI apps use Lima.
            assert bridge(lima, "mcp.external") is False
            sock = Socket(path)
            assert code(sock.send("host.identify", origin="mcp", client=APP)) == "not_authorized"
            turn_on_from_settings(lima)
            assert bridge(lima, "mcp.external") is True
            assert code(sock.send("host.identify", origin="mcp", workspaceToken="retired")) == "not_authorized"
            assert sock.send("host.identify", origin="mcp", client=APP)["result"]["connection"] == APP
            assert sock.send("host.ping")["ok"]
            open_pages(lima, base)

            # Hard denials: refused outright, with no sheet, whatever is granted.
            for method, words in [("update.check", "updates"), ("storage.exportRecoveryKey", "passwords"),
                                  ("mcp.external", "Lima settings"), ("mcp.access.disconnect", "Lima settings"),
                                  ("notes.list", "MCP tools"), ("browsing.list", "MCP tools")]:
                reply = sock.send(method)
                assert code(reply) == "not_authorized" and words in reply["error"]["message"], (method, reply)
            # Tools that controlled the browser are gone: refused with why, and nothing asks.
            for name, arguments in [("tabs_open", {"url": "https://example.com"}), ("tabs_navigate", {"action": "reload"}),
                                    ("bookmarks_add", {"url": "https://example.com"}), ("cleanup_apply", {"keys": ["k"]})]:
                reply = sock.tool(name, **arguments)
                message = (reply.get("error") or {}).get("message", "")
                assert message.startswith(f"removed tool {name}") and "can't control the browser" in message, (name, reply)

            # Utilities are allowed by default.
            assert text(sock.tool("utils_calculate", input="6*7")) == "42"

            # The switch covers every app: no sheet, even for a raw socket
            # Lima can't tie to a signed program.
            answer_next_sheet(lima, "deny")
            tabs = data(sock.tool("tabs_list"))["tabs"]
            assert last_sheet(lima) is None, "a sheet appeared"
            # Private windows are invisible: no tabs, no pages.
            assert not any("secret" in tab["url"] for tab in tabs), tabs
            assert sum(tab["url"].startswith(base) for tab in tabs) == 10, tabs
            by_url = {tab["url"]: tab["id"] for tab in tabs}

            # No app sees what a page holds: the page tools are gone, and
            # browser_context gives the active tab's title and address only.
            for name in ("page_read", "page_find", "page_screenshot"):
                reply = sock.tool(name, tab=by_url[base + "page1"], query="Text")
                assert "doesn't share what a page holds" in (reply.get("error") or {}).get("message", ""), reply
            context = data(sock.tool("browser_context"))
            assert "selection" not in context and "Text of page" not in json.dumps(context), context
            # The private window is frontmost, but "the current tab" is the regular window's.
            assert "secret" not in json.dumps(context) and context["activeTab"]["url"].startswith(base), context

            # Another connection for the same app works at once too.
            other = Socket(path)
            assert other.send("host.identify", origin="mcp", client=APP)["ok"]
            assert data(other.tool("tabs_list"))["tabs"]
            other.close()
            assert last_sheet(lima) is None, "a sheet appeared"

            # The removed tools still change nothing: every tab stays open.
            before = open_tab_count(lima, base)
            for name in ("tabs_close", "tabs_switch", "timeline_reopen"):
                reply = sock.tool(name, ids=[by_url[base + "page1"]])
                assert (reply.get("error") or {}).get("message", "").startswith(f"removed tool {name}"), reply
            # Arranging (moving tabs, making folders) has its own switch, off
            # until the user turns it on in Settings: refused, nothing changes.
            for name, args in (("tabs_move", {"tab": by_url[base + "page1"], "folder": "none"}), ("folders_create", {"name": "Fixture"})):
                reply = sock.send("mcp.tool", name=name, arguments=args)
                assert "hasn't let apps arrange" in (reply.get("error") or {}).get("message", ""), reply
            assert open_tab_count(lima, base) == before, "a refused tool changed the browser"
            # Read-only Cleanup describes without applying.
            assert "suggestions" in data(sock.tool("cleanup_preview"))
            assert open_tab_count(lima, base) == before

            # Creating a note works, and is logged with Undo.
            created = data(sock.tool("notes_create", title="From the fixture app", markdown="Hello"))
            assert created["id"], created
            connection = next(item for item in bridge(lima, "mcp.access.connections") if item["name"] == APP)
            assert connection["verified"] is False and connection["id"].startswith("unverified-"), connection
            log = bridge(lima, "mcp.access.activity", {"connection": connection["id"]})
            assert log[0]["tool"] == "notes_create" and log[0]["kind"] == "create" and log[0]["canUndo"], log[0]
            assert {"utils_calculate", "tabs_list", "page_read", "tabs_open", "browser_context"} <= {entry["tool"] for entry in log}
            # Integrations activity names the app's access and the site it saw.
            seen = next(entry for entry in log if entry["tool"] == "browser_context")
            assert "127.0.0.1" in seen["target"], seen
            assert all(entry["result"] == "denied" for entry in log if entry["tool"].startswith("page_")), log
            assert all(entry["result"] == "denied" for entry in log if entry["kind"] == "removed"), log
            assert [entry["tool"] for entry in bridge(lima, "mcp.access.activity", {"connection": connection["id"], "kind": "create"})] == ["notes_create"]
            bridge(lima, "mcp.access.undo", {"id": log[0]["id"]})

            settings_pages(lima)

            # The stdio server names the app; its catalog stays on browsing.
            process, tools = mcp_process(lima)
            assert {"tabs_list", "cleanup_preview", "notes_get", "bookmarks_search", "utils_calculate", "browser_context"} <= tools
            assert not tools & {"page_read", "page_find", "page_screenshot", "lima_screenshot_region", "automation_run", "briefing_get", "context_recent", "tabs_analyze",
                                "tabs_open", "tabs_close", "tabs_switch", "tabs_navigate",
                                "cleanup_apply", "bookmarks_add", "timeline_reopen"}
            # Arranging's tools are listed, and refused until its switch is on (checked above).
            assert {"tabs_move", "folders_create", "folders_rename", "files_move", "files_trash", "pages_summary"} <= tools

            # Blocking the app ends its live sessions now and keeps it out.
            bridge(lima, "mcp.access.setEnabled", {"id": connection["id"], "enabled": False})
            assert process.wait(timeout=10) == 0, "the stdio session ended"
            assert sock.send("host.ping") is None, "the socket session ended"
            sock.close()
            sock = Socket(path)
            assert code(sock.send("host.identify", origin="mcp", client=APP)) == "not_authorized"
            bridge(lima, "mcp.access.setEnabled", {"id": connection["id"], "enabled": True})
            assert sock.send("host.identify", origin="mcp", client=APP)["ok"]
            # Disconnect ends its session and takes it off the list; it can come back.
            bridge(lima, "mcp.access.disconnect", {"id": connection["id"]})
            assert sock.send("host.ping") is None, "disconnect ended the session"
            assert not [item for item in bridge(lima, "mcp.access.connections") if item["id"] == connection["id"]]
            sock.close()
            sock = Socket(path)
            assert sock.send("host.identify", origin="mcp", client=APP)["ok"]

            # Turning the switch off ends every session at once.
            assert bridge(lima, "mcp.external", {"enabled": False}) is False
            reply = sock.send("host.ping")
            assert reply is None or code(reply) == "not_authorized", reply
            assert last_sheet(lima) is None, "a sheet appeared"
            print("MCP: one switch with its disclaimer, no sheets, hard denials, read-and-create only, private windows, "
                  "the three-part Integrations page, activity and Undo, block, disconnect and switch off passed.")
        finally:
            if sock:
                sock.close()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
            server.shutdown()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
