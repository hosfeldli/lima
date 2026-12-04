#!/usr/bin/env python3
"""Drive Lima's stdio MCP server (`lima-host mcp`) like an AI client would.

A scripted JSON-RPC client initializes, lists tools (checking every schema),
calls tools end to end, reads resources, gets prompts, pages through lists,
reads a long page in chunks, and checks that refusals and hard denials come
back as readable tool errors. It also checks one-click setup for AI apps in
a scratch home folder. With LIMA_SCREENSHOTS=<folder>, it saves the
Integrations settings in light and dark mode there."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import base64
import datetime
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import threading
import time

from lima_fixture import Lima, run_script
from mcp_access import answer_next_sheet, bridge, last_sheet, open_pages

# What the user does in Lima (apps can't): open a page in a new selected tab,
# or close the tab showing an address, in the regular window.
AS_USER = r"""
const done = arguments[arguments.length - 1];
const [action, url] = arguments;
(async () => {
  const { BrowserWindowTracker } = ChromeUtils.importESModule("resource:///modules/BrowserWindowTracker.sys.mjs");
  const win = BrowserWindowTracker.getOrderedWindows({ private: false })[0];
  const system = Services.scriptSecurityManager.getSystemPrincipal();
  if (action === "open") {
    win.gBrowser.selectedTab = win.gBrowser.addTab(url, { triggeringPrincipal: system });
  } else {
    const tab = [...win.gBrowser.tabs].find(item => item.linkedBrowser.currentURI?.spec === url);
    win.gBrowser.removeTab(tab);
  }
  return true;
})().then(done, error => done(String(error)));
"""

APP = "Fixture Server App"
NEEDLES = 9  # three paragraphs, each repeating the sentence three times
PREFIXES = {"browser", "tabs", "page", "folders", "cleanup", "notes", "canvas", "bookmarks", "history", "timeline", "clipboard", "utils"}


def article():
    paragraphs = []
    for index in range(60):
        words = "Lighthouses guided ships along rocky coasts for centuries, and their keepers wrote long logs about the weather. "
        if index % 20 == 5:
            words += "The needle of the compass swung wildly that night. "
        paragraphs.append(f"<p>{words * 3}</p>")
        if index % 15 == 0:
            paragraphs.append(f"<h2>Chapter {index // 15 + 1}</h2>")
    return ("<!doctype html><html><head><title>The Keepers' Logs</title></head><body><nav>Home · About</nav>"
            "<article><h1>The Keepers' Logs</h1><p class='byline'>By Ada Keeper</p>" + "".join(paragraphs) + "</article></body></html>")


class Pages(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        name = self.path.strip("/") or "home"
        body = (article() if name == "article" else f"<!doctype html><title>Page {name}</title><p>Text of page {name}</p>").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Client:
    """A scripted MCP client over `lima-host mcp`'s stdin and stdout."""

    def __init__(self, lima, version="2025-06-18", title=APP):
        self.process = subprocess.Popen([lima.app / "Contents/MacOS/lima-host", "mcp"], env=lima.environment,
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.next = 0
        self.init = self.request("initialize", {"protocolVersion": version, "capabilities": {},
                                                "clientInfo": {"name": "fixture", "title": title, "version": "1"}})["result"]
        self.notify("notifications/initialized")

    def notify(self, method, params=None):
        self.process.stdin.write(json.dumps({"jsonrpc": "2.0", "method": method, "params": params or {}}) + "\n")
        self.process.stdin.flush()

    def request(self, method, params=None):
        self.next += 1
        self.process.stdin.write(json.dumps({"jsonrpc": "2.0", "id": self.next, "method": method, "params": params or {}}) + "\n")
        self.process.stdin.flush()
        while True:
            line = self.process.stdout.readline()
            if not line:
                raise RuntimeError(f"lima-host mcp ended during {method}")
            message = json.loads(line)
            assert message.get("jsonrpc") == "2.0", message
            if message.get("id") == self.next:
                return message

    def call(self, name, **arguments):
        reply = self.request("tools/call", {"name": name, "arguments": arguments})
        assert "result" in reply, (name, reply)
        return reply["result"]

    def ok(self, name, **arguments):
        result = self.call(name, **arguments)
        assert not result.get("isError"), (name, result)
        return result

    def close(self):
        self.process.stdin.close()
        self.process.wait(timeout=20)


# A small JSON Schema checker: enough for the schemas Lima publishes.
TYPES = {"object": dict, "array": list, "string": str, "boolean": bool, "null": type(None)}


def is_type(value, name):
    if name == "integer":
        return isinstance(value, int) and not isinstance(value, bool) or isinstance(value, float) and value.is_integer()
    if name == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    return isinstance(value, TYPES[name])


def conforms(value, schema, path="$"):
    if "anyOf" in schema:
        errors = [conforms(value, option, path) for option in schema["anyOf"]]
        return [] if any(not error for error in errors) else [f"{path}: matches no anyOf option"]
    kinds = schema.get("type")
    kinds = kinds if isinstance(kinds, list) else [kinds] if kinds else []
    if kinds and not any(is_type(value, kind) for kind in kinds):
        return [f"{path}: {value!r:.60} isn't {kinds}"]
    if "enum" in schema and value not in schema["enum"]:
        return [f"{path}: {value!r} not in {schema['enum']}"]
    errors = []
    if isinstance(value, dict):
        for key in schema.get("required", []):
            if key not in value:
                errors.append(f"{path}.{key} is missing")
        for key, item in value.items():
            if key in schema.get("properties", {}):
                errors += conforms(item, schema["properties"][key], f"{path}.{key}")
            elif schema.get("additionalProperties") is False:
                errors.append(f"{path}.{key} isn't allowed")
    if isinstance(value, list) and "items" in schema:
        for index, item in enumerate(value):
            errors += conforms(item, schema["items"], f"{path}[{index}]")
    return errors


def check_schema(schema, where, input_schema):
    """A well-formed JSON Schema object; input properties all described."""
    assert schema.get("type") == "object" and isinstance(schema.get("properties"), dict), where
    assert isinstance(schema.get("required", []), list) and set(schema.get("required", [])) <= set(schema["properties"]), where
    known = set(TYPES) | {"integer", "number"}

    def walk(node, path):
        assert isinstance(node, dict), path
        kinds = node.get("type")
        for kind in kinds if isinstance(kinds, list) else [kinds] if kinds else []:
            assert kind in known, f"{path}: unknown type {kind}"
        if "enum" in node:
            assert isinstance(node["enum"], list) and node["enum"], path
        for key, child in node.get("properties", {}).items():
            walk(child, f"{path}.{key}")
        if "items" in node:
            walk(node["items"], f"{path}[]")
        for option in node.get("anyOf", []):
            walk(option, path)
    walk(schema, where)
    if input_schema:
        assert schema.get("additionalProperties") is False, where
        for key, prop in schema["properties"].items():
            assert prop.get("type") and prop.get("description"), f"{where}.{key} needs a type and description"
            if "default" in prop:
                assert not conforms(prop["default"], prop), f"{where}.{key} default"
            for example in prop.get("examples", []):
                assert not conforms(example, prop), f"{where}.{key} example"


def check_catalog(tools):
    names = [tool["name"] for tool in tools]
    assert len(names) == len(set(names)), names
    for tool in tools:
        name = tool["name"]
        assert re.fullmatch(r"[a-z]+(_[a-z]+)+", name) and name.split("_")[0] in PREFIXES, name
        assert tool.get("title") and 30 <= len(tool["description"]) <= 420, name
        check_schema(tool["inputSchema"], name, input_schema=True)
        annotations = tool["annotations"]
        assert {"readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint", "title"} <= set(annotations), name
        assert not (annotations["readOnlyHint"] and annotations["destructiveHint"]), name
        if "outputSchema" in tool:
            check_schema(tool["outputSchema"], name + " output", input_schema=False)
        else:
            assert name == "page_screenshot" or name.startswith("utils_"), f"{name} has no outputSchema"
    return {tool["name"]: tool for tool in tools}


def structured(client, catalog, name, **arguments):
    """Calls a tool and checks its structuredContent against its outputSchema."""
    result = client.ok(name, **arguments)
    data = result["structuredContent"]
    errors = conforms(data, catalog[name]["outputSchema"])
    assert not errors, (name, errors)
    assert result["content"][0]["type"] == "text" and result["content"][0]["text"], name
    return data


def error_text(result):
    assert result.get("isError") is True, result
    return result["content"][0]["text"]


def until(probe, seconds=15):
    deadline = time.time() + seconds
    while True:
        value = probe()
        if value or time.time() > deadline:
            return value
        time.sleep(0.3)


SETUP = r"""
const done = arguments[arguments.length - 1];
const home = arguments[0];
(async () => {
  const setup = ChromeUtils.importESModule("resource://lima/LimaMCPSetup.sys.mjs");
  const host = "/Applications/Lima.app/Contents/MacOS/lima-host";
  const desktop = PathUtils.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  const cursor = PathUtils.join(home, ".cursor", "mcp.json");
  const codex = PathUtils.join(home, ".codex", "config.toml");
  const opencode = PathUtils.join(home, ".config", "opencode", "opencode.json");
  const read = async path => JSON.parse(await IOUtils.readUTF8(path));
  const found = await setup.detect({ home, host });
  const ids = found.map(client => client.id).sort().join(",");
  if (ids !== "claude-desktop,codex,cursor,opencode") return "detected " + ids;
  if (found.some(client => client.connected)) return "nothing is connected yet";
  const original = await IOUtils.readUTF8(desktop);
  const plan = await setup.preview("claude-desktop", { home, host });
  if (plan.others !== 1 || plan.replacing || !plan.added.includes('"lima"')) return "preview " + JSON.stringify(plan);
  // A file that changed since the preview isn't overwritten.
  const stale = await setup.install("claude-desktop", { home, host, expect: "{}" }).then(() => "wrote", error => String(error));
  if (!stale.includes("changed since")) return "stale " + stale;
  const done1 = await setup.install("claude-desktop", { home, host, expect: plan.after });
  const after = await read(desktop);
  if (after.mcpServers.lima.command !== host || after.mcpServers.lima.args.join(" ") !== "mcp --app claude-desktop" || !after.mcpServers.other || after.theme !== "dark") return "merge " + JSON.stringify(after);
  if (await IOUtils.readUTF8(done1.backup) !== original) return "backup";
  if (!(await setup.detect({ home, host })).find(client => client.id === "claude-desktop").connected) return "connected";
  const removed = await setup.remove("claude-desktop", { home });
  if (!removed.removed || JSON.stringify(await read(desktop)) !== JSON.stringify(JSON.parse(original))) return "disconnect desktop";
  // Codex: a TOML table added after the user's own settings.
  const codexBefore = await IOUtils.readUTF8(codex);
  const codexPlan = await setup.preview("codex", { home, host });
  await setup.install("codex", { home, host, expect: codexPlan.after });
  const toml = await IOUtils.readUTF8(codex);
  if (!toml.startsWith(codexBefore.trimEnd()) || !toml.includes(`[mcp_servers.lima]\ncommand = "${host}"\nargs = ["mcp", "--app", "codex"]`)) return "codex " + toml;
  await setup.remove("codex", { home });
  if (await IOUtils.readUTF8(codex) !== codexBefore) return "disconnect codex";
  // OpenCode: mcp.servers.lima runs a local command.
  const openPlan = await setup.preview("opencode", { home, host });
  await setup.install("opencode", { home, host, expect: openPlan.after });
  const open = await read(opencode);
  if (open.mcp.servers.lima.type !== "local" || open.mcp.servers.lima.command.join(" ") !== host + " mcp --app opencode") return "opencode " + JSON.stringify(open);
  // Cursor's file doesn't exist yet: it's created.
  const cursorPlan = await setup.preview("cursor", { home, host });
  await setup.install("cursor", { home, host, expect: cursorPlan.after });
  if ((await read(cursor)).mcpServers.lima.command !== host) return "cursor";
  // A settings file that isn't JSON is left alone: Lima shows what to add.
  await IOUtils.writeUTF8(desktop, "{ not json");
  const broken = await setup.preview("claude-desktop", { home, host });
  if (!broken.manual || !broken.reason.includes("isn't valid JSON") || !broken.added.includes("lima")) return "broken " + JSON.stringify(broken);
  const refused = await setup.install("claude-desktop", { home, host }).then(() => "wrote", error => String(error));
  if (!refused.includes("isn't valid JSON") || await IOUtils.readUTF8(desktop) !== "{ not json") return "refused " + refused;
  return true;
})().then(done, error => done(String(error)));
"""

SETTINGS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 80; i++) {
    const other = document.querySelector(".mcp-access details.mcp-other");
    if (other) {
      if (document.querySelector(".mcp-access").textContent.includes("[object")) return "a list rendered as text";
      if ([...document.querySelectorAll(".mcp-apps > *")].some(node => node.localName !== "li")) return "the app list holds only rows";
      if (document.querySelector(".mcp-connections, select[aria-label='Transport']")) return "the form for other MCP servers is gone";
      const buttons = [...document.querySelectorAll(".mcp-apps button[data-client]")].map(button => button.textContent);
      const copy = [...other.querySelectorAll("button")].some(button => button.textContent === "Copy Configuration");
      const config = JSON.parse(other.querySelector("pre").textContent);
      const app = [...document.querySelectorAll(".mcp-app")].find(row => row.textContent.includes(arguments[0]));
      if (!app || !/Connected/.test(app.textContent)) return "the signed-off app shows as connected: " + app?.textContent;
      return copy && config.mcpServers.lima.args[0] === "mcp" && buttons.every(text => /^(Connect…|Disconnect)$/.test(text)) ? { buttons } : "setup";
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return "no setup section";
})().then(done, error => done(String(error)));
"""

# Builds a design with 16 items in one call, while the window is minimized.
BOARD_ITEMS = [
    {"type": "text", "ref": "title", "text": "# Lighthouse tour", "font_size": 32, "bold": True},
    {"type": "frame", "ref": "plan", "text": "Plan", "color": "blue"},
    {"type": "sticky", "ref": "s1", "text": "Book the ferry", "frame": "plan"},
    {"type": "sticky", "ref": "s2", "text": "Pack the logs", "frame": "plan", "color": "pink"},
    {"type": "sticky", "ref": "s3", "text": "Charge the camera", "frame": "plan", "color": "green"},
    {"type": "sticky", "ref": "s4", "text": "Check the tides", "frame": "plan", "color": "orange"},
    {"type": "shape", "ref": "start", "text": "Harbour", "shape": "pill", "color": "lime"},
    {"type": "shape", "ref": "fork", "text": "Calm sea?", "shape": "diamond", "color": "yellow"},
    {"type": "shape", "ref": "light", "text": "Lighthouse", "shape": "ellipse", "color": "teal"},
    {"type": "shape", "ref": "back", "text": "Wait a day", "shape": "rectangle", "color": "red"},
    {"type": "image", "ref": "pic", "image_data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "alt": "Map", "width": 160, "height": 96},
    {"type": "code", "text": "tide --at 06:00"},
    {"type": "card", "card": {"kind": "source", "title": "Keepers' logs", "url": "https://example.com/logs"}},
    {"type": "connector", "from": "start", "to": "fork"},
    {"type": "connector", "from": "fork", "to": "light", "label": "yes", "color": "green"},
    {"type": "connector", "from": "fork", "to": "back", "label": "no", "dashed": True, "color": "red"},
]

RENDERED = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 100; i++) {
    const blocks = document.querySelectorAll(".canvas-world .block");
    const links = document.querySelectorAll(".canvas-svg line[marker-end]");
    const img = document.querySelector(".canvas-world .block.image img");
    if (blocks.length >= 13 && links.length === 3 && img?.naturalWidth > 0) {
      return {
        blocks: blocks.length, links: links.length,
        stickies: document.querySelectorAll(".block.sticky[data-color]").length,
        diamond: !!document.querySelector(".block.shape[data-shape='diamond']"),
        frame: document.querySelector(".block.frame .frame-title")?.textContent,
        inFrame: document.querySelectorAll(".block.sticky[data-frame]").length,
        dashed: document.querySelectorAll(".canvas-svg line[stroke-dasharray]").length,
        fill: getComputedStyle(document.querySelector(".block.sticky[data-color='pink']")).backgroundColor,
      };
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return "the canvas didn't render: " + document.querySelectorAll(".canvas-world .block").length;
})().then(done, error => done(String(error)));
"""

WINDOW = r"""
const done = arguments[arguments.length - 1];
const action = arguments[0];
(async () => {
  if (action === "minimize") {
    const discard = gBrowser.tabs.find(tab => tab.linkedBrowser.currentURI?.spec.endsWith("/page5"));
    gBrowser.discardBrowser(discard);
    window.minimize();
    for (let i = 0; i < 50 && window.windowState !== window.STATE_MINIMIZED; i++) await new Promise(r => setTimeout(r, 100));
  }
  if (action === "restore") {
    window.restore();
    for (let i = 0; i < 50 && window.windowState === window.STATE_MINIMIZED; i++) await new Promise(r => setTimeout(r, 100));
  }
  const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
  done({ minimized: window.windowState === window.STATE_MINIMIZED, selected: tabURL(gBrowser.selectedTab) });
})().catch(error => done(String(error)));
"""


def screenshots(lima, folder, board=None):
    folder.mkdir(parents=True, exist_ok=True)
    lima.send("Marionette:SetContext", {"value": "chrome"})
    lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 900})
    for theme in ("light", "dark"):
        run_script(lima.send, "chrome", """
          const done = arguments[arguments.length - 1];
          Services.prefs.setStringPref("lima.theme", arguments[0]);
          done(true);
        """, [theme])
        lima.send("Marionette:SetContext", {"value": "content"})
        lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=integrations"})
        run_script(lima.send, "content", """
          const done = arguments[arguments.length - 1];
          (async () => {
            for (let i = 0; i < 80 && !document.querySelector(".mcp-other"); i++) await new Promise(r => setTimeout(r, 100));
            const first = [...document.querySelectorAll(".mcp-apps button[data-client]")].find(button => button.textContent === "Connect…");
            first?.click();
            await new Promise(r => setTimeout(r, 600));
            (document.querySelector(".mcp-client-panel:not([hidden])") ?? document.querySelector(".mcp-access"))?.scrollIntoView({ block: "center" });
            done(true);
          })();
        """)
        shot = lima.send("WebDriver:TakeScreenshot", {"full": False})
        shot = shot.get("value", shot) if isinstance(shot, dict) else shot
        (folder / f"mcp-setup-{theme}.png").write_bytes(base64.b64decode(shot))
        if board:
            lima.send("WebDriver:Navigate", {"url": f"about:lima?note={board}"})
            run_script(lima.send, "content", RENDERED)
            shot = lima.send("WebDriver:TakeScreenshot", {"full": False})
            shot = shot.get("value", shot) if isinstance(shot, dict) else shot
            (folder / f"mcp-canvas-{theme}.png").write_bytes(base64.b64decode(shot))
    lima.send("Marionette:SetContext", {"value": "chrome"})


def main(app):
    with ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server, \
            tempfile.TemporaryDirectory(prefix="lima-mcp-server-", dir="/tmp") as folder:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}/"
        root = Path(folder)
        lima = Lima(app, root)
        client = None
        try:
            lima.start()
            assert bridge(lima, "mcp.external", {"enabled": True}) is True
            open_pages(lima, base)
            client = Client(lima)

            # initialize: the newest version, every capability, instructions.
            assert client.init["protocolVersion"] == "2025-06-18", client.init
            assert {"tools", "resources", "prompts"} <= set(client.init["capabilities"]), client.init
            assert client.init["serverInfo"]["name"] == "lima" and "browser_context" in client.init["instructions"]
            assert "result" in client.request("ping")

            # tools/list: every tool's schemas, descriptions and annotations.
            catalog = check_catalog(client.request("tools/list")["result"]["tools"])
            assert {"browser_context", "tabs_search", "page_find", "timeline_search", "cleanup_preview", "notes_search"} <= set(catalog)

            # Utilities need no sheet.
            assert client.ok("utils_calculate", input="6*7")["content"][0]["text"] == "42"

            # One sign-off for the app, listing what it can and can never do.
            answer_next_sheet(lima, "confirm")
            listed = structured(client, catalog, "tabs_list", limit=4)
            sheet = last_sheet(lima)
            assert sheet["text"].startswith(f"{APP} wants to use Lima.") and "It will be able to:" in sheet["text"], sheet
            assert "passwords" in sheet["text"] and "private windows" in sheet["text"], sheet
            # The test's Python started lima-host mcp: Allow when it carries a
            # Developer ID (any team counts for an app Lima doesn't know), else
            # for this session only (MCPCaller).
            assert sheet["buttons"] in (["Allow", "Don’t Allow"], ["Allow This Session", "Don’t Allow"]), sheet
            # Lists page with a cursor; ids are stable and complete.
            total, seen, cursor = listed["total"], [tab["id"] for tab in listed["tabs"]], listed["nextCursor"]
            assert total >= 11 and len(seen) == 4 and cursor, listed
            while cursor:
                page = structured(client, catalog, "tabs_list", limit=4, cursor=cursor)
                seen += [tab["id"] for tab in page["tabs"]]
                cursor = page["nextCursor"]
            assert len(seen) == total == len(set(seen)), seen
            tabs = structured(client, catalog, "tabs_list", limit=200)["tabs"]
            assert not any("secret" in tab["url"] for tab in tabs), "private windows are invisible"
            by_url = {tab["url"]: tab["id"] for tab in tabs}
            found = structured(client, catalog, "tabs_search", query="page3")["tabs"]
            assert [tab["id"] for tab in found] == [by_url[base + "page3"]], found
            assert "without a cursor" in error_text(client.call("tabs_list", cursor="9999"))

            # After the sign-off nothing asks: the active page, other sites, notes.
            context = structured(client, catalog, "browser_context")
            assert context["activeTab"]["url"] == base + "page0" and context["tabCount"] == total, context

            # You open a long article; the app reads it in chunks with its outline.
            assert run_script(lima.send, "chrome", AS_USER, ["open", base + "article"]) is True
            article_tab = until(lambda: next(iter(structured(client, catalog, "tabs_search", query="article")["tabs"]), None))["id"]
            first = until(lambda: (lambda result: not result.get("isError") and "Lighthouses" in result["structuredContent"]["text"] and result)(
                client.call("page_read", tab=article_tab, max_chars=2000)))
            assert first, "the article loaded"
            data = first["structuredContent"]
            assert not conforms(data, catalog["page_read"]["outputSchema"])
            assert data["part"] == "article" and data["title"] == "The Keepers' Logs", data["title"]
            assert any(heading["text"] == "Chapter 2" and heading["level"] == 2 for heading in data["headings"]), data["headings"]
            assert "Home · About" not in data["text"], "the article leaves out navigation"
            assert data["length"] > 10_000 and len(data["text"]) == 2000 and data["nextOffset"] == 2000, (data["length"], data["nextOffset"])
            text, offset = data["text"], data["nextOffset"]
            while offset is not None:
                chunk = structured(client, catalog, "page_read", tab=article_tab, offset=offset, max_chars=20_000)
                text += chunk["text"]
                offset = chunk["nextOffset"]
            assert len(text) == data["length"], (len(text), data["length"])
            assert first["content"][0]["text"].startswith("“The Keepers' Logs”")
            found = structured(client, catalog, "page_find", tab=article_tab, query="NEEDLE of the compass")
            assert found["total"] == NEEDLES and all("needle" in match["snippet"].lower() for match in found["matches"]), found

            # Another app hasn't been signed off. A refusal is a readable tool
            # error, not a protocol error.
            other = Client(lima, title="Other App")
            answer_next_sheet(lima, "deny")
            refused = error_text(other.call("folders_list"))
            assert refused.startswith("Not allowed: The user didn't allow you to use Lima."), refused

            # Hard denials hold, whatever is granted.
            assert "Lima settings" in error_text(client.call("page_read", tab=by_url["about:preferences"]))
            # Apps never control the browser: tools that did are refused as removed.
            for name in ("tabs_open", "tabs_close", "tabs_switch", "tabs_navigate", "cleanup_apply", "timeline_reopen"):
                removed = client.request("tools/call", {"name": name, "arguments": {}})["error"]
                assert removed["code"] == -32602 and removed["data"]["removed"] is True, removed
                assert "can't control the browser" in removed["message"], removed
            # Bad arguments say what's wrong; an unknown tool is a protocol error.
            assert "missing required argument 'query'" in error_text(client.call("tabs_search"))
            assert "must be one of" in error_text(client.call("page_read", part="everything"))
            assert "No tab with id nope" in error_text(client.call("page_read", tab="nope"))
            assert client.request("tools/call", {"name": "passwords_list", "arguments": {}})["error"]["code"] == -32602

            # Resources read through the same gate.
            resources = {item["uri"]: item for item in client.request("resources/list")["result"]["resources"]}
            assert set(resources) == {"lima://tabs", "lima://page/current", "lima://folders"}, resources
            templates = client.request("resources/templates/list")["result"]["resourceTemplates"]
            assert [item["uriTemplate"] for item in templates] == ["lima://notes/{id}"]
            content = client.request("resources/read", {"uri": "lima://tabs"})["result"]["contents"][0]
            assert content["mimeType"] == "application/json" and json.loads(content["text"])["total"] == total + 1
            page = client.request("resources/read", {"uri": "lima://page/current"})["result"]["contents"][0]
            assert page["mimeType"] == "text/markdown" and "## Chapter 2" in page["text"], page["text"][:200]
            answer_next_sheet(lima, "deny")
            denied = other.request("resources/read", {"uri": "lima://folders"})
            assert "Not allowed" in denied["error"]["message"], denied
            other.close()
            assert client.request("resources/read", {"uri": "lima://cookies"})["error"]["code"] == -32002

            # Notes take Markdown and read back as a resource.
            note = structured(client, catalog, "notes_create", title="Keepers", markdown="## Summary\n\n- Lighthouse logs\n- A compass needle")
            read = client.request("resources/read", {"uri": f"lima://notes/{note['id']}"})["result"]["contents"][0]
            assert read["text"] == "## Summary\n\n- Lighthouse logs\n- A compass needle", read
            hits = until(lambda: structured(client, catalog, "notes_search", query="compass")["notes"])
            assert hits and hits[0]["id"] == note["id"] and "compass" in hits[0]["snippet"].lower(), hits
            structured(client, catalog, "notes_append", id=note["id"], markdown="- [ ] Visit")
            got = structured(client, catalog, "notes_get", id=note["id"])
            assert got["markdown"].endswith("- [ ] Visit") and got["nextOffset"] is None, got

            # The timeline finds a tab you closed (apps can't reopen it).
            assert run_script(lima.send, "chrome", AS_USER, ["close", base + "page7"]) is True
            closed = until(lambda: structured(client, catalog, "timeline_search", query="page7")["pages"])
            assert closed and closed[0]["url"] == base + "page7", closed
            today = datetime.date.today().isoformat()
            visits = structured(client, catalog, "history_search", query="page", since=today, limit=5)
            assert visits["visits"] and visits["total"] >= 5 and all(base in visit["url"] for visit in visits["visits"]), visits
            assert structured(client, catalog, "history_search", query="page", until="2001-01-01")["total"] == 0

            # Prompts.
            prompts = {item["name"]: item for item in client.request("prompts/list")["result"]["prompts"]}
            assert [prompts[name]["title"] for name in ("summarize_page_to_note", "organize_tabs", "find_closed_page")] == [
                "Summarize this page into a note", "Plan how to organize my tabs", "Find that page I closed"]
            message = client.request("prompts/get", {"name": "summarize_page_to_note", "arguments": {"folder": "Reading"}})["result"]["messages"][0]
            assert message["role"] == "user" and "page_read" in message["content"]["text"] and "Reading" in message["content"]["text"]
            assert client.request("prompts/get", {"name": "find_closed_page", "arguments": {}})["error"]["code"] == -32602
            closed_prompt = client.request("prompts/get", {"name": "find_closed_page", "arguments": {"description": "keepers"}})
            assert "timeline_search" in closed_prompt["result"]["messages"][0]["content"]["text"]

            # An older client gets what its protocol version knows.
            old = Client(lima, version="2024-11-05", title=APP)
            assert old.init["protocolVersion"] == "2024-11-05" and "instructions" not in old.init
            old_tools = old.request("tools/list")["result"]["tools"]
            assert all("annotations" not in tool and "outputSchema" not in tool for tool in old_tools)
            assert "structuredContent" not in old.ok("utils_calculate", input="1+1")
            old.close()
            future = Client(lima, version="2099-01-01", title=APP)
            assert future.init["protocolVersion"] == "2025-11-25"
            future.close()

            # Nobody watching: with the window minimized, reading a page in a
            # background tab (one Lima unloaded), picturing it and building a
            # whole canvas work, and nothing is focused, raised or selected.
            state = run_script(lima.send, "chrome", WINDOW, ["minimize"])
            assert state["minimized"], state
            selected = state["selected"]
            unloaded = structured(client, catalog, "page_read", tab=by_url[base + "page5"])
            assert "Text of page page5" in unloaded["text"], unloaded
            picture = client.call("page_screenshot", tab=by_url[base + "page6"])
            assert picture["content"][0]["type"] == "image" and len(picture["content"][0]["data"]) > 200, picture["content"][0].get("type")
            board = structured(client, catalog, "canvas_create", title="Lighthouse tour")
            added = structured(client, catalog, "canvas_add", id=board["id"], items=BOARD_ITEMS)
            assert len(added["created"]) == 16, added
            shape = structured(client, catalog, "canvas_read", id=board["id"])
            assert len(shape["items"]) == 13 and len(shape["connectors"]) == 3, shape
            structured(client, catalog, "canvas_arrange", id=board["id"], layout="grid", frame=next(item["id"] for item in added["created"] if item["ref"] == "plan"), columns=2)
            state = run_script(lima.send, "chrome", WINDOW, ["check"])
            assert state["minimized"] and state["selected"] == selected, state
            run_script(lima.send, "chrome", WINDOW, ["restore"])
            # The board renders in the Notebook.
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": f"about:lima?note={board['id']}"})
            rendered = run_script(lima.send, "content", RENDERED)
            assert isinstance(rendered, dict), rendered
            assert rendered["stickies"] == 4 and rendered["inFrame"] == 4 and rendered["diamond"] and rendered["frame"] == "Plan", rendered
            assert rendered["dashed"] == 1 and rendered["fill"] not in ("", "rgba(0, 0, 0, 0)"), rendered
            lima.send("Marionette:SetContext", {"value": "chrome"})

            # One-click setup for AI apps, in a scratch home folder.
            home = root / "home"
            (home / "Library/Application Support/Claude").mkdir(parents=True)
            (home / ".cursor").mkdir()
            (home / ".codex").mkdir()
            (home / ".codex/config.toml").write_text('model = "gpt-5-codex"\n\n[mcp_servers.docs]\ncommand = "docs-mcp"\n')
            (home / ".config/opencode").mkdir(parents=True)
            (home / ".config/opencode/opencode.json").write_text(json.dumps({"theme": "system"}))
            (home / "Library/Application Support/Claude/claude_desktop_config.json").write_text(
                json.dumps({"mcpServers": {"other": {"command": "/bin/echo"}}, "theme": "dark"}, indent=4))
            reply = run_script(lima.send, "chrome", SETUP, [str(home)])
            assert reply is True, reply
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=integrations"})
            shown = run_script(lima.send, "content", SETTINGS, [APP])
            assert isinstance(shown, dict), shown
            lima.send("Marionette:SetContext", {"value": "chrome"})
            if os.environ.get("LIMA_SCREENSHOTS"):
                screenshots(lima, Path(os.environ["LIMA_SCREENSHOTS"]), board["id"])

            client.close()
            client = None
            print("MCP server: initialize and versions, tool schemas and annotations, structured results, pagination, "
                  "chunked page reading, find, one sign-off, refusals and hard denials, resources, prompts, timeline, "
                  "working minimized, a 16-item canvas rendered in the Notebook, and one-click Connect passed.")
        finally:
            if client:
                client.process.kill()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
            server.shutdown()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
