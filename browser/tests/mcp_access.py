#!/usr/bin/env python3
"""Check external MCP access and revocation against the packaged runtime."""
import json
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile

from lima_fixture import Lima


def settings(lima, enabled):
    return lima.run("""
        const done = arguments[arguments.length - 1];
        const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
        LimaBridge.request("mcp.external", %s).then(done, error => done(String(error)));
    """ % json.dumps({} if enabled is None else {"enabled": enabled}))


def request(connection, stream, method, **params):
    body = json.dumps({"v": 1, "id": method, "method": method, "params": params}).encode()
    connection.sendall(struct.pack("<I", len(body)) + body)
    length = struct.unpack("<I", stream.read(4))[0]
    return json.loads(stream.read(length))


def answer_next_permission(lima, approve):
    armed = lima.run("""
      const done = arguments[arguments.length - 1];
      const approve = %s;
      Services.obs.addObserver(function answer(subject) {
        const dialog = subject.document.getElementById("commonDialog");
        if (!subject.document.getElementById("infoBody")?.textContent.match(/MCP connection/i)) return;
        Services.obs.removeObserver(answer, "common-dialog-loaded");
        if (approve) dialog.acceptDialog();
        else dialog.cancelDialog();
      }, "common-dialog-loaded");
      done(true);
    """ % json.dumps(approve))
    if armed is not True:
        raise RuntimeError("Could not observe the MCP permission prompt")


def catalog(lima):
    host = lima.app / "Contents/MacOS/lima-host"
    reply = subprocess.run([host, "mcp"], env=lima.environment, capture_output=True, text=True, check=True,
                           input='{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n', timeout=20)
    return {tool["name"] for tool in json.loads(reply.stdout)["result"]["tools"]}


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-mcp-", dir="/tmp") as folder:
        root = Path(folder)
        lima = Lima(app, root)
        try:
            lima.start()
            assert settings(lima, None) is False
            with socket.socket(socket.AF_UNIX) as connection:
                connection.settimeout(10)
                connection.connect(str(root / "runtime/run/runtime.sock"))
                with connection.makefile("rb") as stream:
                    send = lambda method, **params: request(connection, stream, method, **params)
                    assert send("host.identify", origin="mcp")["error"]["code"] == "not_authorized"
                    assert settings(lima, True) is True
                    assert send("host.identify", origin="mcp", workspaceToken="retired")["error"]["code"] == "not_authorized"
                    assert send("host.identify", origin="mcp")["ok"]
                    assert send("host.ping")["ok"]
                    answer_next_permission(lima, False)
                    denied = send("capabilities.run", id="calc", input="6*7")
                    assert denied["error"]["code"] == "not_authorized", denied
                    answer_next_permission(lima, True)
                    calculated = send("capabilities.run", id="calc", input="6*7")
                    assert calculated["result"]["text"] == "42", calculated
                    answer_next_permission(lima, True)
                    tabs = send("tabs.analyze")
                    assert isinstance(tabs["result"]["total"], int) and "space" not in tabs["result"], tabs
                    assert send("capabilities.run", id="screenshot.region")["error"]["code"] == "not_authorized"
                    for method in ("chat.list", "workspace.list", "context.recent", "automation.run", "fs.read"):
                        assert send(method)["error"]["code"] == "not_authorized", method
                    names = catalog(lima)
                    assert {"lima_calc", "notes_get", "tabs_analyze"} <= names
                    assert not names.intersection({"briefing_get", "automation_run", "context_recent", "lima_screenshot_region"})
                    assert settings(lima, False) is False
                    assert send("host.ping")["error"]["code"] == "not_authorized"
            print("External MCP opt-in, confirmation, capability boundaries, tool catalog, and live revocation passed.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
