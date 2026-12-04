#!/usr/bin/env python3
"""Browser parity for downloads, extensions, media and error pages.

Lima is Zen with an overlay, so these must behave exactly as in Zen:
  - downloads: start, progress in Lima's Downloads button and panel, a
    failed download says so and Retry finishes it, Show in Finder reveals it;
  - extensions: a local test add-on installs, runs its content script on a
    page and uninstalls;
  - media: a page's audio plays and pauses (the tab shows and drops its
    sound indicator, mute works), and a video opens Picture-in-Picture;
  - error pages: offline, a name that doesn't resolve, a refused connection
    and an untrusted certificate each show Firefox's own error page.

Everything runs against loopback servers; nothing leaves the Mac.

  python3 browser/tests/browser_features.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import math
from pathlib import Path
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import time
import zipfile

from lima_fixture import Lima

DOWNLOAD_BYTES = 1_500_000
attempts = {"flaky": 0}


def wav(seconds=6, rate=8000):
    frames = b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * i / rate))) for i in range(seconds * rate))
    return (b"RIFF" + struct.pack("<I", 36 + len(frames)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16)
            + b"data" + struct.pack("<I", len(frames)) + frames)


AUDIO = wav()
PAGES = {
    "/page": b"<title>Plain</title><p id=text>Plain page</p>",
    "/media": (b"<title>Media</title><audio id=audio src=/tone.wav loop></audio>"
               b"<canvas id=canvas width=640 height=360></canvas><video id=video width=640 height=360 muted></video>"),
}


class Server(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def handle(self):
        try:
            super().handle()
        except (BrokenPipeError, ConnectionResetError):
            pass  # the broken-off download, or a tab closed mid-request

    def do_GET(self):
        if self.path.startswith("/file.bin") or self.path.startswith("/flaky.bin"):
            flaky = self.path.startswith("/flaky.bin")
            if flaky:
                attempts["flaky"] += 1
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Disposition", f'attachment; filename="{"flaky" if flaky else "lima-test"}.bin"')
            self.send_header("Content-Length", str(DOWNLOAD_BYTES))
            self.end_headers()
            chunk = b"x" * 50_000
            try:
                for index in range(DOWNLOAD_BYTES // len(chunk)):
                    if flaky and attempts["flaky"] == 1 and index == 5:
                        self.connection.shutdown(socket.SHUT_RDWR)  # the first try breaks off partway
                        return
                    self.wfile.write(chunk)
                    self.wfile.flush()
                    time.sleep(0.04)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return
        body = AUDIO if self.path == "/tone.wav" else PAGES.get(self.path)
        if body is None:
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav" if self.path.endswith(".wav") else "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def serve(handler, tls=None):
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    if tls:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(*tls)
        server.socket = context.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def addon(path):
    manifest = {"manifest_version": 2, "name": "Lima test add-on", "version": "1.0",
                "browser_specific_settings": {"gecko": {"id": "lima-test@example.com"}},
                "content_scripts": [{"matches": ["http://127.0.0.1/*"], "js": ["mark.js"], "run_at": "document_end"}]}
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("manifest.json", json.dumps(manifest))
        archive.writestr("mark.js", 'document.documentElement.dataset.limaAddon = "ran";')
    path.write_bytes(buffer.getvalue())


COMMON = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
async function until(test, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) { const value = await test(); if (value) return value; }
  return await test();
}
const principal = Services.scriptSecurityManager.getSystemPrincipal();
const open = url => { const tab = gBrowser.addTab(url, { triggeringPrincipal: principal }); gBrowser.selectedTab = tab; return tab; };
// Evaluates an expression in the page (a frame script; awaits a promise it returns).
let calls = 0;
const spawn = (browser, source) => new Promise((resolve, reject) => {
  const id = `${Date.now()}-${calls++}`;
  const mm = browser.messageManager;
  const listener = message => {
    if (message.data.id !== id) return;
    mm.removeMessageListener("lima-test:result", listener);
    if (message.data.error) reject(new Error(message.data.error)); else resolve(message.data.value);
  };
  mm.addMessageListener("lima-test:result", listener);
  const script = `(async () => { try { const value = await content.wrappedJSObject.eval(${JSON.stringify(source)});
    sendAsyncMessage("lima-test:result", { id: ${JSON.stringify(id)}, value: JSON.parse(JSON.stringify(value ?? null)) }); }
    catch (error) { sendAsyncMessage("lima-test:result", { id: ${JSON.stringify(id)}, error: String(error) }); } })();`;
  mm.loadFrameScript("data:application/javascript;charset=utf-8," + encodeURIComponent(script), false);
});
(async () => {
  for (let i = 0; i < 160 && !(window.limaAttached && document.getElementById("lima-downloads")); i++) await wait(100);
  await gZenWorkspaces.promiseInitialized;
  BODY
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

DOWNLOADS = r"""
const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
Services.prefs.setIntPref("browser.download.folderList", 2);
Services.prefs.setStringPref("browser.download.dir", args.dir);
Services.prefs.setBoolPref("browser.download.useDownloadDir", true);
Services.prefs.setBoolPref("browser.download.always_ask_before_handling_new_types", false);
const list = await Downloads.getList(Downloads.PUBLIC);
const button = document.getElementById("lima-downloads");
const panel = document.querySelector(".lima-downloads-panel");
const find = name => list.getAll().then(all => all.find(item => item.target?.path?.endsWith(name)));
// Start, with progress in the button and the panel.
open(args.base + "/file.bin");
const download = await until(() => find("lima-test.bin"));
if (!download) throw new Error("the download never started");
const ringShown = await until(() => button.hasAttribute("data-active") && !button.querySelector(".lima-download-ring").hidden, 8000);
button.click();
const progressRow = await until(() => {
  const row = [...panel.querySelectorAll(".lima-download")].find(node => node.querySelector(".lima-download-name")?.textContent === "lima-test.bin");
  return row?.dataset.state === "running" && row.querySelector("progress")?.value > 0 ? row : null;
}, 8000);
const progressSeen = Boolean(progressRow);
await until(() => download.succeeded, 30000);
const finished = download.succeeded && (await IOUtils.stat(download.target.path)).size === args.bytes;
// Show in Finder reveals the file (caught, so Finder doesn't open).
let revealed = null;
download.showContainingDirectory = async function () { revealed = this.target.path; };
await until(() => [...panel.querySelectorAll(".lima-download")].some(node => node.dataset.state === "done"));
const doneRow = [...panel.querySelectorAll(".lima-download")].find(node => node.querySelector(".lima-download-name")?.textContent === "lima-test.bin");
doneRow?.querySelector('[aria-label="Show in Finder"]')?.click();
await until(() => revealed, 3000);
// A download that breaks off says so; Retry finishes it.
open(args.base + "/flaky.bin");
const flaky = await until(() => find("flaky.bin"));
await until(() => flaky?.stopped, 30000);
const failedRow = await until(() => [...panel.querySelectorAll(".lima-download")].find(node =>
  node.querySelector(".lima-download-name")?.textContent === "flaky.bin" && node.dataset.state === "failed"), 8000);
const failedText = failedRow?.querySelector(".lima-download-status")?.textContent ?? "";
const retry = failedRow?.querySelector('[aria-label="Retry"]');
retry?.click();
await until(() => !flaky.stopped, 5000);
await until(() => flaky.stopped, 40000);
button.click();
for (const tab of [...gBrowser.tabs].slice(1)) gBrowser.removeTab(tab);
return { started: true, ringShown: Boolean(ringShown), progressSeen, finished, revealed: revealed === download.target.path,
  failedShown: Boolean(failedRow), failedText, retryButton: Boolean(retry), retried: flaky.succeeded && (await IOUtils.stat(flaky.target.path)).size === args.bytes,
  retryState: { succeeded: flaky.succeeded, error: String(flaky.error?.message ?? flaky.error ?? ""), bytes: flaky.currentBytes } };
"""

EXTENSION = r"""
const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
const installed = await AddonManager.installTemporaryAddon(new FileUtils.File(args.xpi));
const tab = open(args.base + "/page");
await until(() => tab.linkedBrowser.currentURI.spec.endsWith("/page") && !tab.hasAttribute("busy"));
const ran = await until(() => spawn(tab.linkedBrowser, `document.documentElement.dataset.limaAddon === "ran"`).catch(() => false), 10000);
const listed = (await AddonManager.getAddonsByTypes(["extension"])).some(item => item.id === "lima-test@example.com" && item.isActive);
await installed.uninstall();
const gone = !(await AddonManager.getAddonByID("lima-test@example.com"));
gBrowser.removeTab(tab);
return { installed: installed.id === "lima-test@example.com", ran: Boolean(ran), listed, uninstalled: gone };
"""

MEDIA = r"""
Services.prefs.setIntPref("media.autoplay.default", 0);
Services.prefs.setBoolPref("media.videocontrols.picture-in-picture.enabled", true);
const tab = open(args.base + "/media");
await until(() => tab.linkedBrowser.currentURI.spec.endsWith("/media") && !tab.hasAttribute("busy"));
const run = code => spawn(tab.linkedBrowser, code);
await run(`document.getElementById("audio").play().then(() => true)`);
const playing = await until(() => run(`!document.getElementById("audio").paused && document.getElementById("audio").currentTime > 0.2`), 10000);
const indicator = await until(() => tab.hasAttribute("soundplaying"), 6000);
tab.toggleMuteAudio();
const muted = tab.hasAttribute("muted") && await run(`true`);
tab.toggleMuteAudio();
await run(`document.getElementById("audio").pause(), true`);
const paused = await until(() => run(`document.getElementById("audio").paused`), 5000);
const quiet = await until(() => !tab.hasAttribute("soundplaying"), 8000);
// A playing video opens Picture-in-Picture from the View menu's command.
await run(`(() => { const canvas = document.getElementById("canvas"), g = canvas.getContext("2d"); let n = 0;
  setInterval(() => { g.fillStyle = n++ % 2 ? "#3a3" : "#33a"; g.fillRect(0, 0, 640, 360); }, 50);
  const video = document.getElementById("video"); video.srcObject = canvas.captureStream(20); return video.play().then(() => true); })()`);
await until(() => run(`document.getElementById("video").currentTime > 0.3`), 8000);
const command = document.getElementById("View:PictureInPicture");
if (command) command.doCommand(); else gBrowser.selectedBrowser.browsingContext.currentWindowGlobal.getActor("PictureInPictureLauncher").sendAsyncMessage("PictureInPicture:KeyToggle");
const pip = await until(() => [...Services.wm.getEnumerator("Toolkit:PictureInPicture")][0], 10000);
const pipOpened = Boolean(pip);
const pipAttribute = await until(() => tab.hasAttribute("pictureinpicture"), 5000);
pip?.close();
gBrowser.removeTab(tab);
return { playing: Boolean(playing), indicator: Boolean(indicator), muted, paused: Boolean(paused), quiet: Boolean(quiet),
  pipOpened, pipAttribute: Boolean(pipAttribute), pipCommand: Boolean(command) };
"""

ERRORS = r"""
Services.prefs.setBoolPref("network.manage-offline-status", false);
async function errorFor(url, prepare = () => {}, restore = () => {}) {
  prepare();
  const tab = open(url);
  const uri = await until(() => {
    const spec = tab.linkedBrowser.documentURI?.spec ?? "";
    return /^about:(neterror|certerror)/.test(spec) ? spec : null;
  }, 20000);
  restore();
  gBrowser.removeTab(tab);
  return { uri: uri?.split("&")[0] ?? null };
}
const offline = await errorFor("http://lima-offline-test.example/", () => { Services.io.offline = true; }, () => { Services.io.offline = false; });
const dns = await errorFor("http://lima-parity-test.invalid/");
const refused = await errorFor(`http://127.0.0.1:${args.closedPort}/`);
const cert = await errorFor(args.tls + "/page");
return { offline, dns, refused, cert };
"""


def main(app):
    failures = []
    results = {}
    with tempfile.TemporaryDirectory(prefix="lima-features-", dir="/tmp") as folder:
        root = Path(folder)
        downloads = root / "Downloads"
        downloads.mkdir()
        xpi = root / "lima-test.xpi"
        addon(xpi)
        key, cert = root / "key.pem", root / "cert.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", str(key), "-out", str(cert),
                        "-days", "2", "-subj", "/CN=127.0.0.1"], check=True, capture_output=True)
        plain = serve(Server)
        tls = serve(Server, (str(cert), str(key)))
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            closed_port = probe.getsockname()[1]
        base = f"http://127.0.0.1:{plain.server_address[1]}"
        lima = Lima(app, root)
        try:
            lima.start()

            def run(name, body, **args):
                value = lima.run_args(COMMON.replace("BODY", body), args)
                if isinstance(value, dict) and value.get("error"):
                    raise RuntimeError(f"{name}: {value}")
                results[name] = value
                print(f"{name}: {json.dumps(value)}", flush=True)
                return value

            d = run("downloads", DOWNLOADS, base=base, dir=str(downloads), bytes=DOWNLOAD_BYTES)
            for key_name in ("ringShown", "progressSeen", "finished", "revealed", "failedShown", "retried"):
                if not d.get(key_name):
                    failures.append(f"downloads: {key_name} failed")
            if attempts["flaky"] < 2:
                failures.append("downloads: Retry didn't request the file again")
            e = run("extensions", EXTENSION, base=base, xpi=str(xpi))
            for key_name in ("installed", "ran", "listed", "uninstalled"):
                if not e.get(key_name):
                    failures.append(f"extensions: {key_name} failed")
            m = run("media", MEDIA, base=base)
            for key_name in ("playing", "muted", "paused", "pipOpened"):
                if not m.get(key_name):
                    failures.append(f"media: {key_name} failed")
            if m.get("indicator") != m.get("quiet"):
                failures.append("media: the sound indicator didn't come and go")
            r = run("errors", ERRORS, base=base, tls=f"https://127.0.0.1:{tls.server_address[1]}", closedPort=closed_port)
            expected = {"offline": "about:neterror?e=netOffline", "dns": "about:neterror?e=dnsNotFound",
                        "refused": "about:neterror?e=connectionFailure", "cert": "about:certerror"}
            for name, prefix in expected.items():
                if not (r[name]["uri"] or "").startswith(prefix):
                    failures.append(f"errors: {name} showed {r[name]['uri']}, not {prefix}")
        except Exception:
            if (root / "browser.log").exists():
                sys.stderr.write((root / "browser.log").read_text(errors="replace")[-6000:])
            raise
        finally:
            plain.shutdown()
            tls.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    if failures:
        raise SystemExit("Browser feature parity failed:\n  " + "\n  ".join(failures))
    print("Downloads, extensions, media and error pages behave as in Zen.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
