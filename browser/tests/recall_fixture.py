"""Shared pieces of the Remember what you read checks (read_memory.py,
tab_past.py, page_changes.py, tabs_text_search.py, image_text.py): a
loopback site with articles, a form, a page that changes between visits and
a page of pictures, and chrome helpers for packaged Lima."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import contextlib
import json
import tempfile
import threading

from lima_fixture import Lima, run_script  # noqa: F401  (re-exported)

VACUUM = ["PostgreSQL never overwrites a row in place. An UPDATE writes a new version of the row and marks the old one dead, "
          "and a DELETE only marks it. Those dead tuples stay in the table until VACUUM reclaims their space.",
          "Autovacuum runs in the background and decides when a table needs cleaning from the number of dead tuples. "
          "You can tune its thresholds per table with storage parameters.",
          "VACUUM FULL rewrites the whole table to give space back to the operating system, at the cost of an exclusive lock "
          "that blocks reads and writes until it finishes."]
PASTA = ["Simmer crushed tomatoes with garlic, olive oil and a pinch of chilli for twenty minutes while the water boils.",
         "Cook the spaghetti until just tender, keep a cup of the starchy water, and toss everything together with basil.",
         "It feeds four and takes half an hour, and the sauce keeps in the fridge for three days."]


def article(title, paragraphs, repeat=1, extra=""):
    body = "".join(f"<p>{text}</p>" for _ in range(repeat) for text in paragraphs)
    return (f"<!doctype html><html lang=en><meta charset=utf-8><title>{title}</title>"
            f"<body><main><article><h1>{title}</h1>{body}{extra}</article></main>"
            "<script>window.gaps=[];let last=performance.now();function f(t){gaps.push(t-last);last=t;requestAnimationFrame(f)}"
            "requestAnimationFrame(f)</script></body></html>")


class Site:
    """Pages by path. `news` changes when `version` does."""

    def __init__(self):
        self.version = 1
        self.stored = b""
        site = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                # The picture /slides drew, kept to be served to another origin.
                site.stored = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                self.send_response(204)
                self.end_headers()

            def do_GET(self):
                if self.path == "/stored.png" and site.stored:
                    self.send_response(200)
                    self.send_header("Content-Type", "image/png")
                    self.end_headers()
                    self.wfile.write(site.stored)
                    return
                page = site.page(self.path.split("?")[0])
                if page is None:
                    self.send_response(404)
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(page.encode())

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.port = self.server.server_port

    def url(self, path, host="127.0.0.1"):
        return f"http://{host}:{self.port}{path}"

    def page(self, path):
        if path == "/vacuum":
            return article("Postgres VACUUM explained", VACUUM, repeat=30,
                           extra="<p>The visibility map lets VACUUM skip every page whose tuples are all visible to all transactions.</p>")
        if path in ("/pasta", "/pasta-private", "/pasta-container", "/elsewhere"):
            return article("Weeknight tomato pasta", PASTA, repeat=6)
        if path == "/members":
            return article("Members area", VACUUM, repeat=4, extra="<form><input name=user><input type=password name=pw></form>")
        if path == "/news":
            paragraphs = ["The council met on Tuesday to discuss the new cycle lanes on the high street and the bus routes.",
                          "Residents raised concerns about parking and deliveries during the works, which last ten weeks.",
                          "Shops on the corner asked for loading bays to stay open in the mornings before ten.",
                          "A decision is expected next month after a public consultation closes on the fifth."]
            if self.version > 1:
                paragraphs[3] = "The council approved the lanes on Thursday evening, and the works start in June after a short consultation."
            return article("Cycle lanes on the high street", paragraphs)
        if path == "/form":
            body = "".join(f"<p id=p{i}>Paragraph {i} of a long page about tides, moons and the sea.</p>" for i in range(160))
            return ("<!doctype html><meta charset=utf-8><title>Long form</title><body>"
                    "<form><input id=name name=name><textarea id=notes name=notes></textarea></form>" + body + "</body>")
        if path == "/second":
            return article("Second page", PASTA)
        if path == "/live":
            return ("<!doctype html><meta charset=utf-8><title>Live page</title><body><h1>Live page</h1><p>Loading the timetable…</p>"
                    "<script>setTimeout(()=>{for(let i=0;i<90;i++){const p=document.createElement('p');"
                    "p.textContent=i===70?'The marmalade ferry leaves pier nine at half past four':'Row '+i+' of the timetable for the harbour';"
                    "document.body.append(p)}},1500)</script></body>")
        if path in ("/slides", "/slides-two"):
            # A picture drawn by the page, so it needs nothing beyond the standard library.
            return ("<!doctype html><meta charset=utf-8><title>Quarterly slides</title><body><h1>Quarterly slides</h1>"
                    "<p>The slides from this quarter's review are below, with the headline figure on the first one.</p>"
                    "<img id=slide width=900 height=220 alt=''>"
                    "<script>const c=document.createElement('canvas');c.width=900;c.height=220;const x=c.getContext('2d');"
                    "x.fillStyle='#fff';x.fillRect(0,0,900,220);x.fillStyle='#000';x.font='bold 72px Helvetica';"
                    "x.fillText('QUARTERLY MANGO',30,140);document.getElementById('slide').src=c.toDataURL('image/png');"
                    "c.toBlob(b=>fetch('/upload',{method:'POST',body:b}))</script></body>")
        if path == "/slides-cross":
            # The same picture from another origin, as most pictures come from a CDN.
            return ("<!doctype html><meta charset=utf-8><title>Slides elsewhere</title><body><h1>Slides elsewhere</h1>"
                    f"<p>The same slide, served from another site.</p><img width=900 height=220 alt='' src='http://127.0.0.1:{self.port}/stored.png'></body>")
        return None

    def close(self):
        self.server.shutdown()


COMMON = r"""
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(test, ms = 15000, step = 150) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(step)) { const value = await test(); if (value) return value; }
  return await test();
}
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const { LimaRecall } = ChromeUtils.importESModule("resource://lima/LimaRecall.sys.mjs");
const bridge = (method, params = {}) => LimaBridge.request(method, params);
const system = Services.scriptSecurityManager.getSystemPrincipal();
async function ready() {
  for (let i = 0; i < 120 && !window.limaAttached; i++) await wait(250);
  await gZenStartup.promiseInitialized;
}
async function open(url, { win = window, userContextId = 0, select = true } = {}) {
  const tab = win.gBrowser.addTab(url, { triggeringPrincipal: system, userContextId });
  if (select) win.gBrowser.selectedTab = tab;
  await until(() => tab.linkedBrowser.currentURI?.spec === url && tab.linkedBrowser.webProgress?.isLoadingDocument === false, 20000);
  return tab;
}
/** The settings the runtime enforces, once it has them. */
async function configured(check) {
  return until(async () => { const settings = await bridge("recall.configure", {}); return check(settings) && settings; }, 10000, 200);
}
const run = task => task().then(done, error => done({ error: String(error), stack: error.stack }));
"""


@contextlib.contextmanager
def lima_with_site(app, prefix, environment=None):
    """A packaged Lima with its own profile and the loopback site."""
    with tempfile.TemporaryDirectory(prefix=prefix, dir="/tmp") as folder:
        site = Site()
        lima = Lima(app, Path(folder))
        lima.environment.update(environment or {})
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1200, "height": 800})
            yield lima, site
        finally:
            site.close()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


def content(lima, handle, script, args=(), system=False):
    """Runs `script` in the tab whose handle (browserId) is `handle`."""
    lima.send("WebDriver:SwitchToWindow", {"handle": str(handle)})
    lima.send("Marionette:SetContext", {"value": "content"})
    try:
        return lima.send("WebDriver:ExecuteAsyncScript", {"script": script, "args": list(args), "newSandbox": True,
                                                         "sandbox": "system" if system else "default"})["value"]
    finally:
        lima.send("Marionette:SetContext", {"value": "chrome"})


def check(result, expectations):
    """Raises with every failed expectation: [(ok, message)]."""
    print(json.dumps(result, indent=1, default=str)[:6000])
    if isinstance(result, dict) and "error" in result:
        raise RuntimeError(f"{result['error']}\n{result.get('stack', '')}")
    problems = [message for ok, message in expectations if not ok]
    if problems:
        raise RuntimeError("\n".join(problems))
