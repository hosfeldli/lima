#!/usr/bin/env python3
"""Check how apps connect to Lima over MCP, against the packaged browser.

Covers the opt-in switch, hard denials, the one sign-off per app (and that
nothing asks after it), read-and-create only (tools that controlled the
browser are refused and change nothing), private-window invisibility, the
activity log with filters and Undo, and turning an app off ending its live
sessions."""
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
  const app = await until(() => [...document.querySelectorAll(".mcp-app")].find(row => row.textContent.includes(arguments[0])));
  if (!app) return "no app row";
  const activity = [...app.querySelectorAll("details")].find(node => node.querySelector(".mcp-activity"));
  activity.open = true;
  activity.dispatchEvent(new Event("toggle"));
  const undone = await until(() => [...app.querySelectorAll(".mcp-activity li")].find(row => row.textContent.includes("Undone")));
  if (!undone) return "no activity";
  // Removed tools show as refused and "No longer offered"; reads and creates say which.
  const rows = [...app.querySelectorAll(".mcp-activity-list li")];
  if (!rows.some(row => row.dataset.kind === "removed" && row.textContent.includes("Not allowed"))) return "no refused removed tool";
  if (!rows.some(row => row.dataset.kind === "create")) return "no create row";
  // Filter to creates and edits only.
  const kind = app.querySelector(".mcp-activity-filters select[aria-label='Kind']");
  kind.value = "create";
  kind.dispatchEvent(new Event("change"));
  const filtered = await until(() => {
    const now = [...app.querySelectorAll(".mcp-activity-list li")];
    return now.length && now.every(row => row.dataset.kind === "create") ? now : null;
  });
  if (!filtered) return "kind filter didn't apply";
  if (!document.body.textContent.includes("can't open, close or move tabs")) return "no read-and-create promise";
  return app.querySelector("input[type=checkbox]").checked === true;
})().then(done, error => done(String(error)));
"""

PRIVACY = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 80; i++) {
    const rows = [...document.querySelectorAll(".mcp-grants li")];
    if (rows.length) return rows.some(row => row.textContent.includes(arguments[0]) && row.textContent.includes("Revoke"));
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return "no grants";
})().then(done, error => done(String(error)));
"""


def settings_pages(lima):
    """Integrations lists the app with its activity; Privacy lists its grants."""
    lima.send("Marionette:SetContext", {"value": "content"})
    lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=integrations"})
    assert run_script(lima.send, "content", SETTINGS, [APP]) is True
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
            # Off until Settings → Integrations → Let apps connect to Lima.
            assert bridge(lima, "mcp.external") is False
            sock = Socket(path)
            assert code(sock.send("host.identify", origin="mcp", client=APP)) == "not_authorized"
            assert bridge(lima, "mcp.external", {"enabled": True}) is True
            assert code(sock.send("host.identify", origin="mcp", workspaceToken="retired")) == "not_authorized"
            assert sock.send("host.identify", origin="mcp", client=APP)["result"]["connection"] == APP
            assert sock.send("host.ping")["ok"]
            open_pages(lima, base)

            # Hard denials: refused outright, with no sheet, whatever is granted.
            for method, words in [("update.check", "updates"), ("storage.exportRecoveryKey", "passwords"),
                                  ("mcp.external", "Lima settings"), ("mcp.access.grants", "Lima settings"),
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

            # One sign-off per app says what it can and can never do.
            answer_next_sheet(lima, "deny")
            reply = sock.tool("tabs_list")
            assert code(reply) == "not_authorized" and "Settings → Integrations" in reply["error"]["message"], reply
            sheet = last_sheet(lima)
            assert sheet["text"].startswith(f"{APP} wants to use Lima."), sheet
            assert "See your open tabs" in sheet["text"] and "Read the pages in your tabs" in sheet["text"], sheet
            assert "passwords" in sheet["text"] and "private windows" in sheet["text"] and "shell commands" in sheet["text"], sheet
            # A raw socket isn't a signed app Lima can verify (MCPCaller), so
            # the sign-off lasts this session only and says so.
            assert sheet["buttons"] == ["Allow This Session", "Don’t Allow"], sheet
            assert "Lima can't tell which program is connecting" in sheet["text"], sheet
            answer_next_sheet(lima, "confirm")
            tabs = data(sock.tool("tabs_list"))["tabs"]
            # Private windows are invisible: no tabs, no pages.
            assert not any("secret" in tab["url"] for tab in tabs), tabs
            assert sum(tab["url"].startswith(base) for tab in tabs) == 10, tabs
            # After that nothing asks (a sheet would hold these calls up).
            assert data(sock.tool("tabs_list"))["tabs"] == tabs
            by_url = {tab["url"]: tab["id"] for tab in tabs}

            # A page can't be read in Lima's settings.
            reply = sock.tool("page_read", tab=by_url["about:preferences"])
            assert code(reply) == "not_authorized" and "Lima settings" in reply["error"]["message"], reply
            # Pages on any site read without asking. The private window is
            # frontmost, but "the current tab" is the regular window's.
            page = data(sock.tool("page_read", part="text"))
            assert "Text of page page0" in page["text"] and "secret" not in page["text"], page
            assert "page1" in data(sock.tool("page_read", tab=by_url[base + "page1"]))["text"]

            # Privacy lists what the sign-off allowed, everywhere, for this session.
            grants = bridge(lima, "mcp.access.grants")
            assert {(grant["label"], grant["scope"], grant["duration"]) for grant in grants} >= {
                ("See your open tabs and tab folders", "Everywhere", "session"), ("Read the pages in your tabs", "Everywhere", "session")}, grants
            # Another unverified connection for the same app asks again.
            other = Socket(path)
            assert other.send("host.identify", origin="mcp", client=APP)["ok"]
            answer_next_sheet(lima, "deny")
            assert code(other.tool("tabs_list")) == "not_authorized"
            assert last_sheet(lima)["buttons"] == ["Allow This Session", "Don’t Allow"]
            other.close()

            # After sign-off the removed tools still change nothing: every tab stays open.
            before = open_tab_count(lima, base)
            for name in ("tabs_close", "tabs_switch", "tabs_move", "timeline_reopen", "folders_create"):
                reply = sock.tool(name, ids=[by_url[base + "page1"]])
                assert (reply.get("error") or {}).get("message", "").startswith(f"removed tool {name}"), reply
            assert open_tab_count(lima, base) == before, "a removed tool changed the browser"
            # Read-only Cleanup describes without applying.
            assert "suggestions" in data(sock.tool("cleanup_preview"))
            assert open_tab_count(lima, base) == before

            # Creating a note works, and is logged with Undo.
            created = data(sock.tool("notes_create", title="From the fixture app", markdown="Hello"))
            assert created["id"], created
            connection = next(item for item in bridge(lima, "mcp.access.connections") if item["name"] == APP)
            log = bridge(lima, "mcp.access.activity", {"connection": connection["id"]})
            assert log[0]["tool"] == "notes_create" and log[0]["kind"] == "create" and log[0]["canUndo"], log[0]
            assert {"utils_calculate", "tabs_list", "page_read", "tabs_open"} <= {entry["tool"] for entry in log}
            assert all(entry["result"] == "denied" for entry in log if entry["kind"] == "removed"), log
            assert [entry["tool"] for entry in bridge(lima, "mcp.access.activity", {"connection": connection["id"], "kind": "create"})] == ["notes_create"]
            bridge(lima, "mcp.access.undo", {"id": log[0]["id"]})

            settings_pages(lima)

            # The stdio server names the app; its catalog stays on browsing.
            process, tools = mcp_process(lima)
            assert {"tabs_list", "page_read", "cleanup_preview", "notes_get", "bookmarks_search", "utils_calculate", "browser_context"} <= tools
            assert not tools & {"lima_screenshot_region", "automation_run", "briefing_get", "context_recent", "tabs_analyze",
                                "tabs_open", "tabs_close", "tabs_switch", "tabs_move", "tabs_navigate", "folders_create",
                                "folders_rename", "cleanup_apply", "bookmarks_add", "timeline_reopen"}

            # One switch revokes the app and ends its live sessions now.
            bridge(lima, "mcp.access.setEnabled", {"id": connection["id"], "enabled": False})
            assert process.wait(timeout=10) == 0, "the stdio session ended"
            assert sock.send("host.ping") is None, "the socket session ended"
            sock.close()
            sock = Socket(path)
            assert code(sock.send("host.identify", origin="mcp", client=APP)) == "not_authorized"
            assert not [grant for grant in bridge(lima, "mcp.access.grants") if grant["connection"] == connection["id"]]
            bridge(lima, "mcp.access.setEnabled", {"id": connection["id"], "enabled": True})
            assert sock.send("host.identify", origin="mcp", client=APP)["ok"]

            # Turning access off stops everyone.
            assert bridge(lima, "mcp.external", {"enabled": False}) is False
            reply = sock.send("host.ping")
            assert reply is None or code(reply) == "not_authorized", reply
            print("MCP opt-in, hard denials, one sign-off per app, read-and-create only, private windows, "
                  "activity and Undo, and revocation passed.")
        finally:
            if sock:
                sock.close()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
            server.shutdown()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
