#!/usr/bin/env python3
"""Exercise connections Lima made to other MCP servers (HTTP and stdio) using
synthetic servers: they keep working from ⌘K after Lima 6.1 removed the
Settings form, and Integrations names them."""
import http.server
import json
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima
from source_smoke import run_script


TOOLS = {"tools": [{"name": "double", "description": "Double a number",
                    "inputSchema": {"type": "object", "properties": {"value": {"type": "number"}},
                                    "required": ["value"]}}]}
RESOURCES = {"resources": [{"name": "Example", "uri": "fixture://note", "mimeType": "text/plain"}]}


def result(message):
    method = message.get("method")
    if method == "initialize":
        return {"protocolVersion": "2025-11-25", "serverInfo": {"name": "Fixture", "version": "1"},
                "capabilities": {"tools": {}, "resources": {}}}
    if method == "tools/list":
        return TOOLS
    if method == "resources/list":
        return RESOURCES
    if method == "resources/read":
        return {"contents": [{"uri": "fixture://note", "text": "Example resource"}]}
    if method == "tools/call":
        if message["params"]["name"] != "double":
            raise ValueError("Unexpected tool")
        return {"structuredContent": {"value": message["params"]["arguments"]["value"] * 2}}
    raise ValueError(f"Unexpected method {method}")


def stdio():
    for line in sys.stdin:
        request = json.loads(line)
        if "id" in request:
            print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result(request)}), flush=True)


class FixtureServer(http.server.BaseHTTPRequestHandler):
    cancelled = threading.Event()

    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path == "/redirect":
            self.send_response(307)
            self.send_header("Location", "/mcp")
            self.end_headers()
            return
        message = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        initialize = message.get("method") == "initialize"
        if not initialize and (self.headers.get("MCP-Session-Id") != "fixture-session"
                               or self.headers.get("MCP-Protocol-Version") != "2025-11-25"):
            self.send_error(400)
            return
        if "id" not in message:
            if message.get("method") == "notifications/cancelled":
                self.cancelled.set()
            self.send_response(202)
            self.end_headers()
            return
        response = json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": result(message)})
        self.send_response(200)
        if initialize:
            self.send_header("MCP-Session-Id", "fixture-session")
        stream = message.get("method") == "tools/call"
        if stream and message["params"]["arguments"]["value"] == 99:
            time.sleep(4)
        self.send_header("Content-Type", "text/event-stream" if stream else "application/json")
        self.end_headers()
        try:
            self.wfile.write(("data: " + response + "\n\n" if stream else response).encode())
        except BrokenPipeError:
            pass

    def do_DELETE(self):
        self.send_response(204)
        self.end_headers()


# Lima 6.1 dropped the Settings form for adding connections to other MCP
# servers. Connections made before keep working: this drives them through
# the same runtime methods ⌘K and Automations use.
CONNECT = r"""
const done = arguments[arguments.length - 1];
const config = arguments[0];
(async () => {
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const request = (method, params) => LimaBridge.request(method, params);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const id = Services.uuid.generateUUID().toString().slice(1, -1);
  const params = config.transport === "stdio" ? { executable: config.executable, arguments: config.arguments } : { endpoint: config.endpoint };
  const connection = await request("mcp.connection.add", { name: config.name, transport: config.transport, ...params });
  const inspected = await request("mcp.connection.inspect", { id: connection.id, requestId: id });
  if (!inspected.tools.some(tool => tool.name === "double")) return "no tool";
  const pinned = await request("mcp.connection.pin", { id: connection.id, name: "double", pinned: true });
  if (!pinned.includes("double")) return "not pinned";
  const doubled = await request("mcp.connection.tool", { id: connection.id, name: "double", arguments: { value: 21 }, requestId: Services.uuid.generateUUID().toString().slice(1, -1) });
  if (!JSON.stringify(doubled).includes("42")) return "tool: " + JSON.stringify(doubled);
  const resource = await request("mcp.connection.resource", { id: connection.id, uri: "fixture://note", requestId: Services.uuid.generateUUID().toString().slice(1, -1) });
  if (!JSON.stringify(resource).includes("Example resource")) return "resource: " + JSON.stringify(resource);
  if (config.transport === "http") {
    const slow = Services.uuid.generateUUID().toString().slice(1, -1);
    const running = request("mcp.connection.tool", { id: connection.id, name: "double", arguments: { value: 99 }, requestId: slow }).then(() => "finished", error => String(error));
    await wait(500);
    await request("mcp.connection.cancel", { requestId: slow });
    const outcome = await running;
    if (!/cancel/i.test(outcome)) return "not cancelled: " + outcome;
  }
  return true;
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

OLDER = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 80; i++) {
    const older = document.querySelector(".mcp-older");
    if (older) return arguments[0].every(name => older.textContent.includes(name)) && older.textContent.includes("keep working")
      && !document.querySelector(".mcp-connections, select[aria-label='Transport']");
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return "no note about older connections";
})().then(done, error => done(String(error)));
"""

SEARCH = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  LimaSearchPanel.open(window, "double", { target: "commands" });
  const rows = () => [...document.querySelectorAll('#lima-search-results [data-key^="mcp:"]')];
  for (let i = 0; i < 80 && rows().length < 2; i++) await wait(100);
  const listed = rows().length === 2 && rows().every(row => /double/i.test(row.textContent) && /fixture/i.test(row.textContent));
  if (!listed) return { listed, rows: rows().map(row => row.textContent) };
  // Run one from its generated form: Return opens it, Return runs it.
  const input = document.getElementById("lima-search-input");
  const key = rows()[0].dataset.key;
  while (document.querySelector('#lima-search-results [aria-selected="true"]')?.dataset.key !== key) {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    await wait(20);
  }
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  for (let i = 0; i < 40 && !document.querySelector("#lima-search .lima-s-inline input"); i++) await wait(100);
  const field = document.querySelector("#lima-search .lima-s-inline input");
  if (!field) return "no form";
  field.value = "21";
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  for (let i = 0; i < 100 && !document.querySelector("#lima-search .lima-s-result"); i++) await wait(100);
  const result = document.querySelector("#lima-search .lima-s-result")?.textContent ?? "";
  LimaSearchPanel.toggle(window);
  return /42/.test(result) || { result };
})().then(done, error => done(String(error)));
"""


def main(app):
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), FixtureServer) as server:
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            with tempfile.TemporaryDirectory(prefix="lima-mcp-client-", dir="/tmp") as directory:
                lima = Lima(app, Path(directory))
                try:
                    lima.start()
                    names = []
                    for config in (
                        {"transport": "http", "name": "HTTP fixture", "endpoint": f"http://127.0.0.1:{server.server_port}/mcp"},
                        {"transport": "stdio", "name": "Local fixture", "executable": sys.executable,
                         "arguments": [str(Path(__file__).resolve()), "--stdio"]},
                    ):
                        reply = run_script(lima.send, "chrome", CONNECT, [config])
                        if reply is not True:
                            raise RuntimeError(f"{config['transport']} client: {reply}")
                        names.append(config["name"])
                    # Integrations has no form for new ones; it names the older ones.
                    bridge_on = run_script(lima.send, "chrome", """
                      const done = arguments[arguments.length - 1];
                      const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
                      LimaBridge.request("mcp.external", { enabled: true }).then(() => done(true), error => done(String(error)));
                    """)
                    assert bridge_on is True, bridge_on
                    lima.send("Marionette:SetContext", {"value": "content"})
                    lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=integrations"})
                    reply = run_script(lima.send, "content", OLDER, [names])
                    if reply is not True:
                        raise RuntimeError(f"Integrations: {reply}")
                    reply = lima.run(SEARCH)
                    if reply is not True:
                        raise RuntimeError(f"Connected MCP tools did not run from the command palette: {reply}")
                    if not FixtureServer.cancelled.is_set():
                        raise RuntimeError("The HTTP server did not receive a cancellation message.")
                    print("Older MCP connections: discovery, tools, resources, cancellation, the Integrations note and command palette tools passed.")
                finally:
                    if getattr(lima, "process", None) is not None:
                        lima.shut_down()
        finally:
            server.shutdown()
            worker.join()


if __name__ == "__main__":
    if sys.argv[1] == "--stdio":
        stdio()
    else:
        main(Path(sys.argv[1]).resolve())
