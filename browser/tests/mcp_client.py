#!/usr/bin/env python3
"""Exercise the optional MCP HTTP and stdio clients using synthetic servers."""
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


UI = r"""
const done = arguments[arguments.length - 1];
const config = arguments[0];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async query => {
    for (let i = 0; i < 80; i++) {
      const value = query();
      if (value) return value;
      await wait(100);
    }
    throw new Error("Timed out at " + (document.querySelector(".mcp-connections [role=status]")?.textContent || document.title));
  };
  const root = await until(() => document.querySelector(".mcp-connections"));
  const byText = value => [...root.querySelectorAll("button")].find(button => button.textContent === value);
  const label = (root, value) => [...root.querySelectorAll("label")].find(item => item.firstChild?.textContent === value);
  const enter = (root, key, value) => { label(root, key).querySelector("input,textarea").value = value; };
  // Tool forms come from schema-form: labels point at their controls.
  const fill = (root, key, value) => {
    const found = [...root.querySelectorAll("label.lima-form-label")].find(item => item.textContent.trim().toLowerCase() === key.toLowerCase());
    document.getElementById(found.htmlFor).value = value;
  };
  const form = root.querySelector("form");
  form.parentElement.open = true;
  enter(form, "Name", config.name);
  const transport = form.querySelector("select");
  transport.value = config.transport;
  transport.dispatchEvent(new Event("change", { bubbles: true }));
  if (config.transport === "stdio") {
    enter(form, "Executable", config.executable);
    enter(form, "Arguments", config.arguments.join("\n"));
  } else enter(form, "Endpoint", config.endpoint);
  byText("Add Connection").click();
  const row = await until(() => [...root.querySelectorAll(".mcp-connection-list .row")].find(item => item.firstChild?.textContent === config.name));
  row.querySelector("button").click();
  const tools = await until(() => root.querySelector("select[aria-label='MCP tool']"));
  tools.value = "double";
  tools.dispatchEvent(new Event("change", { bubbles: true }));
  const run = await until(() => byText("Run Tool"));
  byText("Pin Tool").click();
  await until(() => byText("Unpin Tool"));
  fill(run.form, "value", "21");
  run.click();
  await until(() => root.querySelector("pre:not([hidden])")?.textContent.includes("42"));
  const resource = await until(() => byText("Example"));
  resource.click();
  await until(() => root.querySelector("pre:not([hidden])")?.textContent.includes("Example resource"));
  if (config.transport === "http") {
    fill(run.form, "value", "99");
    run.click();
    const cancel = await until(() => {
      const button = byText("Cancel Request");
      return button && !button.hidden && button;
    });
    await wait(250);
    cancel.click();
    await until(() => cancel.hidden && /cancel/i.test(root.querySelector("[role=status]")?.textContent ?? ""));
  }
  return true;
})().then(done, error => done({ error: String(error), stack: error.stack }));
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
                    lima.send("Marionette:SetContext", {"value": "content"})
                    settings = "about:lima?view=integrations&section=integrations"
                    for config in (
                        {"transport": "http", "name": "HTTP fixture", "endpoint": f"http://127.0.0.1:{server.server_port}/mcp"},
                        {"transport": "stdio", "name": "Local fixture", "executable": sys.executable,
                         "arguments": [str(Path(__file__).resolve()), "--stdio"]},
                    ):
                        lima.send("WebDriver:Navigate", {"url": settings})
                        reply = run_script(lima.send, "content", UI, [config])
                        if reply is not True:
                            raise RuntimeError(f"{config['transport']} client: {reply}")
                    reply = lima.run(SEARCH)
                    if reply is not True:
                        raise RuntimeError(f"Connected MCP tools did not run from the command palette: {reply}")
                    if not FixtureServer.cancelled.is_set():
                        raise RuntimeError("The HTTP server did not receive a cancellation message.")
                    print("MCP discovery, forms, tools, resources, cancellation, and command palette tools passed.")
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
