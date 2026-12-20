#!/usr/bin/env python3
"""Last-seen tab pictures (LimaTabPreview): leaving a tab keeps a small
picture of it, an unloaded tab's preview uses it without loading the tab,
sensitive pages and private windows get none, and closing the tab drops it."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import html
import sys
import tempfile
import threading
from urllib.parse import parse_qs, urlsplit

from lima_fixture import Lima


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        title = parse_qs(urlsplit(self.path).query).get("t", ["Page"])[0]
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(f"<!doctype html><title>{html.escape(title)}</title><body style='background:#2a7'><h1>{html.escape(title)}</h1>".encode())

    def log_message(self, *_):
        pass


SCRIPT = r"""
const [ORIGIN, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const until = async (test, ms = 8000) => { for (let i = 0; i < ms / 100; i++) { const value = test(); if (value) return value; await wait(100); } return null; };
  const { LimaTabPreview, cachedPicture } = ChromeUtils.importESModule("resource://lima/LimaTabPreview.sys.mjs");
  // Rewind's own pictures off: last-seen pictures don't depend on them.
  Services.prefs.setBoolPref("lima.rewind.thumbnails", false);
  const system = Services.scriptSecurityManager.getSystemPrincipal();
  const open = async (path, title) => {
    const tab = gBrowser.addTab(`${ORIGIN}/${path}?t=${encodeURIComponent(title)}`, { triggeringPrincipal: system });
    gBrowser.selectedTab = tab;
    await until(() => tab.linkedBrowser.contentTitle === title);
    await wait(400);
    return tab;
  };
  const out = {};
  const plain = await open("article", "Plain article");
  const signin = await open("login", "Sign in");
  await open("other", "Somewhere else");
  const picture = await until(() => LimaTabPreview.pictureFor(plain));
  out.kept = !!picture && picture.startsWith("data:image/webp");
  out.small = !!picture && picture.length < 40_000;
  out.sensitive = LimaTabPreview.pictureFor(signin) === null;
  // Unloaded, the preview still has it and nothing loads.
  gBrowser.discardBrowser(plain);
  await until(() => plain.hasAttribute("pending"), 3000);
  out.unloaded = (await cachedPicture(window, plain)) === picture && plain.hasAttribute("pending");
  const stats = LimaTabPreview.stats();
  out.capped = stats.pictures >= 1 && stats.bytes <= stats.budget && stats.max <= 400;
  // Closing the tab drops its picture.
  const before = LimaTabPreview.stats().pictures;
  gBrowser.removeTab(plain);
  await wait(200);
  out.dropped = LimaTabPreview.stats().pictures === before - 1;
  // A private window keeps none.
  const priv = OpenBrowserWindow({ private: true });
  await new Promise(resolve => priv.addEventListener("load", resolve, { once: true }));
  await until(() => priv.gBrowser?.tabs?.length);
  const ptab = priv.gBrowser.addTab(`${ORIGIN}/secret?t=Private`, { triggeringPrincipal: system });
  priv.gBrowser.selectedTab = ptab;
  await until(() => ptab.linkedBrowser.contentTitle === "Private");
  await LimaTabPreview.keep(priv, ptab);
  out.private = LimaTabPreview.pictureFor(ptab) === null;
  priv.close();
  Services.prefs.clearUserPref("lima.rewind.thumbnails");
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


def main(app):
    server = ThreadingHTTPServer(("127.0.0.1", 0), Page)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_address[1]}"
    with tempfile.TemporaryDirectory(prefix="lima-preview-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            result = lima.run_args(SCRIPT, origin)
            expected = {"kept", "small", "sensitive", "unloaded", "capped", "dropped", "private"}
            if result.keys() != expected or not all(result.values()):
                raise RuntimeError(result)
            print("Last-seen tab pictures: kept on leaving, small and capped, used for unloaded tabs, none for sensitive pages or private windows, dropped on close.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
            server.shutdown()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
