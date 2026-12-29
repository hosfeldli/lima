#!/usr/bin/env python3
"""Markdown files on the web, in packaged Lima: shown formatted, with View and
Source; the file's own HTML and scripts never run, links and pictures only go
to web addresses, and an ordinary text file or web page is left alone.

    python3 browser/tests/web_markdown.py build/Lima.app [screenshot-folder]
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import base64
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script
from reading_focus import png
from site_permissions import navigate, use_new_tab

README = """# Lime trees

A **small** guide with `code`, a [next page](next.md) and [a bad one](javascript:window.ran=1).

<script>window.ran = 1</script><img src="/tree.png" alt="A tree" onerror="window.ran=1">

## Watering

- [x] Morning
- [ ] Evening
  1. If it is hot

| Month | Litres |
|:--|--:|
| July | 4 |

```sh
water --all
```

> Patience matters most.
"""

KINDS = {"/README.md": ("text/plain; charset=utf-8", None), "/typed": ("text/markdown; charset=utf-8", None),
         "/locked.md": ("text/plain; charset=utf-8", "default-src 'none'; style-src 'unsafe-inline'; sandbox"),
         "/notes.txt": ("text/plain; charset=utf-8", None), "/page.md": ("text/html; charset=utf-8", None)}


class Files(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        kind, policy = KINDS.get(path, ("image/png", None))
        body = png() if kind == "image/png" else README.encode()
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        if policy:
            self.send_header("Content-Security-Policy", policy)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


READ = """
const page = document.getElementById("lima-markdown"), q = name => page?.querySelector(name);
const source = document.querySelector("body > pre");
return { formatted: !!page && !page.hidden && page.getBoundingClientRect().height > 100, sourceShown: !!source && source.getBoundingClientRect().height > 0,
  title: document.title, h1: q("h1")?.textContent, h1Size: page && parseFloat(getComputedStyle(q("h1")).fontSize), strong: q("strong")?.textContent, heading: q("#watering")?.textContent,
  ticks: [...page?.querySelectorAll("input") ?? []].map(box => box.checked), nested: q("li ol li")?.textContent, cell: q("td[data-align=right]")?.textContent, code: q("pre code")?.textContent,
  quote: q("blockquote")?.textContent, links: [...page?.querySelectorAll("a") ?? []].map(link => link.getAttribute("href")), scripts: document.scripts.length, ran: window.wrappedJSObject?.ran ?? window.ran ?? null,
  font: page && getComputedStyle(page).fontFamily, back: getComputedStyle(document.documentElement).backgroundColor, codeBack: page && getComputedStyle(q("pre")).backgroundColor,
  width: page && getComputedStyle(page).maxWidth, words: page?.textContent.includes("window.ran"), picture: q("img")?.naturalWidth ?? null, buttons: [...document.querySelectorAll("#lima-markdown-bar button")].map(button => [button.textContent, button.getAttribute("aria-pressed")]) };
"""


def main(app, shots=None):
    problems = []

    def check(ok, message):
        if not ok:
            problems.append(message)

    with tempfile.TemporaryDirectory(prefix="lima-md-", dir="/tmp") as folder, ThreadingHTTPServer(("127.0.0.1", 0), Files) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        lima = Lima(app, Path(folder))

        def read(path):
            navigate(lima, origin + path)
            lima.send("Marionette:SetContext", {"value": "content"})
            run_script(lima.send, "content", "const done = arguments[arguments.length - 1], end = Date.now() + 5000, address = arguments[0]; (function poll() { if (Date.now() < end && (location.href !== address || document.readyState !== 'complete')) return setTimeout(poll, 50); const img = document.querySelector('#lima-markdown img'); if (img?.complete || Date.now() > end || !document.getElementById('lima-markdown')) return done(1); setTimeout(poll, 50); })();", [origin + path])
            return lima.send("WebDriver:ExecuteScript", {"script": READ, "args": []})["value"]

        def press(name):
            button = lima.send("WebDriver:FindElement", {"using": "xpath", "value": f"//*[@id='lima-markdown-bar']/*[text()='{name}']"})["value"]
            lima.send("WebDriver:ElementClick", {"id": next(iter(button.values()))})
            return lima.send("WebDriver:ExecuteScript", {"script": READ, "args": []})["value"]

        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1100, "height": 800})
            use_new_tab(lima)
            for path in ("/README.md", "/typed", "/locked.md"):
                got = read(path)
                check(got["formatted"] and not got["sourceShown"] and got["h1"] == "Lime trees" and got["h1Size"] > 20 and got["strong"] == "small" and got["heading"] == "Watering", f"{path}: formatted: {got}")
                check(got["ticks"] == [True, False] and got["nested"] == "If it is hot" and got["cell"] == "4" and got["code"] == "water --all" and got["quote"] == "Patience matters most.", f"{path}: its lists, table, code and quote: {got}")
                check(got["links"] == [f"{origin}/next.md"] and got["scripts"] == 0 and got["ran"] is None, f"{path}: no script runs, and only web links are links: {got}")
                check("system" in (got["font"] or "") and got["back"] != "rgba(0, 0, 0, 0)" and got["codeBack"] not in ("rgba(0, 0, 0, 0)", got["back"]) and not got["words"], f"{path}: Lima's look, and no script text: {got}")
                check(got["buttons"] == [["View", "true"], ["Source", "false"]], f"{path}: View and Source: {got['buttons']}")
            check(read("/README.md")["picture"] == 40, "its pictures load")
            if shots:
                Path(shots).mkdir(parents=True, exist_ok=True)
                (Path(shots) / "markdown.png").write_bytes(base64.b64decode(lima.send("WebDriver:TakeScreenshot", {"full": False, "hash": False})["value"]))
            got = press("Source")
            check(got["sourceShown"] and not got["formatted"] and got["buttons"] == [["View", "false"], ["Source", "true"]], f"Source shows the file as it is: {got}")
            got = press("View")
            check(got["formatted"] and not got["sourceShown"], f"View goes back: {got}")
            for path in ("/notes.txt", "/page.md"):
                got = read(path)
                check(not got["formatted"] and not got["buttons"], f"{path} is left alone: {got}")
        finally:
            lima.quit()
    if problems:
        raise SystemExit("web markdown:\n  " + "\n  ".join(problems))
    print("web markdown: files on the web open formatted, with their source a click away, and none of their scripts run")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
