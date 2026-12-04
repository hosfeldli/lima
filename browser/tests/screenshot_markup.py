#!/usr/bin/env python3
"""Capture Full Page and screenshot markup.

Serves a 3,000-pixel-tall page, runs ⌘K's Capture Full Page and checks the
capture covers the whole page (not just the window) and opens in Lima's
capture view with Copy first. Then marks it up the way a person would, by
pointer: a redaction, a box, a numbered callout and a crop, and checks the
exported PNG is cropped and black under the redaction (the pixels are gone).
Copy puts an image on the clipboard. Screen captures (area, window,
display) use macOS's screencapture and need Screen Recording permission,
so they need a person.

    python3 browser/tests/screenshot_markup.py build/Lima.app [screenshot-folder]
"""
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from source_smoke import run_script  # noqa: E402

PAGE = b"""<!doctype html><meta charset="utf-8"><title>Tall page</title>
<style>body { margin: 0; } div { height: 1000px; } #a { background: #ff0000; } #b { background: #00ff00; } #c { background: #0000ff; }</style>
<div id="a"></div><div id="b"></div><div id="c"></div>"""


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *_):
        pass


CAPTURE = r"""
const [origin, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const tab = gBrowser.addTab(origin + "/", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = tab;
  for (let i = 0; i < 100 && (tab.linkedBrowser.webProgress?.isLoadingDocument || tab.label !== "Tall page"); i++) await wait(100);
  await wait(300);
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  await LimaCommands.get("capture-page").run({ win: window, context: {}, isPrivate: false, close() {}, openSearch() {} });
  for (let i = 0; i < 100 && !gBrowser.selectedBrowser.currentURI.spec.startsWith("about:lima?view=capture"); i++) await wait(100);
  for (let i = 0; i < 50 && gBrowser.selectedBrowser.webProgress?.isLoadingDocument; i++) await wait(100);
  await wait(800);
  return { url: gBrowser.selectedBrowser.currentURI.spec, scale: window.devicePixelRatio };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

MARK = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  let canvas;
  for (let i = 0; i < 50 && !(canvas = document.querySelector(".markup-canvas"))?.width; i++) await wait(100);
  const buttons = [...document.querySelectorAll(".result .row button")].map(button => button.textContent.trim());
  const size = { width: canvas.width, height: canvas.height };
  canvas.scrollIntoView();
  const box = canvas.getBoundingClientRect();
  const at = (x, y) => ({ clientX: box.left + x * box.width, clientY: box.top + y * box.height, pointerId: 1, bubbles: true, isPrimary: true });
  const drag = (tool, from, to) => {
    document.querySelector(`.markup-tool[data-tool="${tool}"]`).click();
    canvas.dispatchEvent(new PointerEvent("pointerdown", at(...from)));
    canvas.dispatchEvent(new PointerEvent("pointermove", at(...to)));
    canvas.dispatchEvent(new PointerEvent("pointerup", at(...to)));
  };
  // Redact the middle of the red band, box the green band, number it, then
  // crop to the top two thirds.
  drag("redact", [0.2, 0.1], [0.8, 0.2]);
  drag("box", [0.1, 0.4], [0.9, 0.6]);
  document.querySelector('.markup-tool[data-tool="number"]').click();
  canvas.dispatchEvent(new PointerEvent("pointerdown", at(0.5, 0.5)));
  drag("crop", [0, 0], [1, 0.6667]);
  const pressed = document.querySelector('.markup-tool[aria-pressed="true"]')?.dataset.tool;
  const png = await document.querySelector(".markup").wrappedJSObject.limaMarkup.exportPNG();
  const image = new Image();
  await new Promise(resolve => { image.onload = resolve; image.src = "data:image/png;base64," + png; });
  const probe = document.createElement("canvas");
  probe.width = image.width; probe.height = image.height;
  const ctx = probe.getContext("2d");
  ctx.drawImage(image, 0, 0);
  const pixel = (x, y) => [...ctx.getImageData(Math.floor(x * image.width), Math.floor(y * image.height), 1, 1).data].slice(0, 3);
  return { buttons, size, pressed, exported: { width: image.width, height: image.height },
           redacted: pixel(0.5, 0.225), red: pixel(0.05, 0.05), green: pixel(0.05, 0.75) };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

COPY = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  let button;
  for (let i = 0; i < 50 && !(button = [...document.querySelectorAll(".result .row button")].find(node => node.textContent.trim() === "Copy")); i++) await wait(100);
  if (!button) return { error: `no Copy button: ${document.querySelector(".result")?.textContent.slice(0, 200) ?? document.body.textContent.slice(0, 200)}` };
  button.click();
  await wait(1000);
  return true;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

CLIPBOARD = r"""
const done = arguments[arguments.length - 1];
done(Services.clipboard.hasDataMatchingFlavors(["image/png"], Ci.nsIClipboard.kGlobalClipboard));
"""

THEME = r"""
const [theme, done] = [arguments[0], arguments[arguments.length - 1]];
Services.prefs.setStringPref("lima.theme", theme);
setTimeout(() => done(true), 600);
"""


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-markup-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        lima = Lima(app, Path(folder))
        problems = []
        try:
            lima.start()
            send = lima.send
            send("WebDriver:SetWindowRect", {"width": 1100, "height": 800})

            def handles():
                found = send("WebDriver:GetWindowHandles", {})
                return set(found if isinstance(found, list) else found["value"])
            known = handles()
            captured = run_script(send, "chrome", CAPTURE, [f"http://127.0.0.1:{server.server_port}"])
            if captured.get("error"):
                raise RuntimeError(captured["error"])
            send("Marionette:SetContext", {"value": "content"})
            # The capture view's tab; the page's tab is new too.
            for handle in handles() - known:
                send("WebDriver:SwitchToWindow", {"handle": handle})
                url = send("WebDriver:GetCurrentURL", {})
                if (url["value"] if isinstance(url, dict) else url).startswith("about:lima?view=capture"):
                    break
            if shots:
                for theme in ("light", "dark"):
                    run_script(send, "chrome", THEME, [theme])
                    send("Marionette:SetContext", {"value": "content"})
                    (Path(shots) / f"screenshot-markup-{theme}.png").write_bytes(base64.b64decode(send("WebDriver:TakeScreenshot", {"full": False})["value"]))
                run_script(send, "chrome", THEME, ["system"])
                send("Marionette:SetContext", {"value": "content"})
            marked = run_script(send, "content", MARK)
            copy = run_script(send, "content", COPY)
            if isinstance(copy, dict) and copy.get("error"):
                raise RuntimeError(f"Copy: {copy['error']}")
            copied = run_script(send, "chrome", CLIPBOARD)
            print(json.dumps({"captured": captured, "marked": marked, "copied": copied}, indent=1))
            if marked.get("error"):
                raise RuntimeError(marked["error"])
            scale = captured["scale"]
            if "view=capture" not in captured["url"]:
                problems.append(f"the capture view should open: {captured}")
            if abs(marked["size"]["height"] - 3000 * scale) > 2 * scale:
                problems.append(f"the capture should cover the whole 3,000-pixel page: {marked['size']}")
            if marked["buttons"][:1] != ["Copy"]:
                problems.append(f"Copy should come first: {marked['buttons']}")
            if abs(marked["exported"]["height"] - marked["size"]["height"] * 2 / 3) > 4:
                problems.append(f"the crop should keep the top two thirds: {marked['exported']}")
            if max(marked["redacted"]) > 10:
                problems.append(f"the redaction should be solid black: {marked['redacted']}")
            if marked["red"][0] < 200 or marked["green"][1] < 200:
                problems.append(f"the rest of the page should be untouched: {marked}")
            if not copied:
                problems.append("Copy should put an image on the clipboard")
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
        if problems:
            raise RuntimeError("\n".join(problems))
        print("Capture Full Page took the whole page; redaction, box, callout and crop were drawn into the export; Copy put an image on the clipboard.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
