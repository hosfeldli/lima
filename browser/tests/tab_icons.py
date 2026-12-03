#!/usr/bin/env python3
"""Tab icons follow Lima's theme without a reload, and reloads show on the button.

Serves a page with separate light and dark icons, switches Lima between light
and dark, and checks the tab shows the matching icon each time. Then checks
that ⌘R turns the reload button once and ⌘⇧R shows the two-arrow hard reload.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima

LIGHT = "/light.png"
DARK = "/dark.png"
import base64
import struct
import zlib


def png(rgb):
    """A 1×1 PNG of one colour."""
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(b"\x00" + bytes(rgb))) + chunk(b"IEND", b""))


ICONS = {LIGHT: png((250, 250, 250)), DARK: png((20, 20, 20))}
DATA = {path: "data:image/png;base64," + base64.b64encode(body).decode() for path, body in ICONS.items()}
PAGE = f"""<!doctype html><meta charset="utf-8"><title>Icons</title>
<link rel="icon" href="{LIGHT}" media="(prefers-color-scheme: light)">
<link rel="icon" href="{DARK}" media="(prefers-color-scheme: dark)">
<body>Two icons.""".encode()


class Pages(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        body, kind = (PAGE, "text/html") if path == "/" else (ICONS[path], "image/png") if path in ICONS else (b"", "text/plain")
        self.send_response(200 if body else 404)
        self.send_header("Content-Type", kind)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


SCRIPT = r"""
const done = arguments[arguments.length - 1];
const origin = ORIGIN;
const [LIGHT, DARK] = ICON_DATA;
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (test, ms = 6000) => { const end = Date.now() + ms; while (Date.now() < end) { if (test()) return true; await wait(100); } return test(); };
  const result = {};
  Services.prefs.setStringPref("lima.theme", "light");
  const tab = gBrowser.addTab(origin + "/", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = tab;
  const icon = () => tab.getAttribute("image") ?? "";
  result.lightAtLoad = await until(() => icon() === LIGHT) || icon();
  Services.prefs.setStringPref("lima.theme", "dark");
  result.darkLive = await until(() => icon() === DARK) || icon();
  Services.prefs.setStringPref("lima.theme", "light");
  result.lightLive = await until(() => icon() === LIGHT) || icon();

  const button = document.getElementById("stop-reload-button");
  const seen = new Set();
  const watch = new MutationObserver(() => { const kind = button.getAttribute("lima-spin"); if (kind) seen.add(kind); });
  watch.observe(button, { attributes: true, attributeFilter: ["lima-spin"] });
  BrowserCommands.reload();
  await wait(100);
  BrowserCommands.reloadSkipCache();
  await wait(100);
  watch.disconnect();
  result.spin = (seen.has("soft") && seen.has("hard")) || [...seen];
  result.settles = await until(() => !button.hasAttribute("lima-spin"), 2000);
  Services.prefs.clearUserPref("lima.theme");
  return result;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-tab-icons-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            result = lima.run(SCRIPT.replace("ORIGIN", json.dumps(f"http://127.0.0.1:{server.server_address[1]}"))
                                .replace("ICON_DATA", json.dumps([DATA[LIGHT], DATA[DARK]])))
            if not isinstance(result, dict) or result.get("error") or not all(value is True for value in result.values()):
                raise RuntimeError(json.dumps(result, indent=2))
            print("Tab icons switch with Lima's theme without a reload; ⌘R and ⌘⇧R show on the reload button.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app").resolve())
