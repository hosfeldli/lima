#!/usr/bin/env python3
"""Exercise site camera and microphone permission through packaged Lima.

Loopback is a trustworthy web origin. Only the media sources are fake, so
Gecko's actual site permission UI still needs to grant or deny the request.
The fixture does not exercise macOS TCC or capture a physical display.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import time
import threading

from lima_fixture import Lima, run_script


PAGE = Path(__file__).with_name("media_hardware.html").read_bytes()


class MediaPage(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(PAGE)))
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *_):
        pass


SETUP = """
const done = arguments[arguments.length - 1];
Services.prefs.setBoolPref("media.navigator.streams.fake", true);
Services.prefs.setBoolPref("media.navigator.permission.fake", true);
Services.prefs.setBoolPref("media.navigator.permission.disabled", false);
Services.prefs.setIntPref("security.notification_enable_delay", 0);
done(true);
"""

PROMPT = """
const [allow, done] = arguments;
(async () => {
  const panel = PopupNotifications.panel;
  const browser = gBrowser.selectedBrowser;
  const id = "webRTC-shareDevices";
  for (let attempt = 0; attempt < 160; attempt++) {
    const prompt = document.getElementById(id + "-notification");
    if (PopupNotifications.getNotification(id, browser) &&
        panel.state === "open" && prompt && !prompt.hidden) {
      const camera = document.getElementById("webRTC-selectCamera-menulist");
      const microphone = document.getElementById("webRTC-selectMicrophone-menulist");
      if (!camera.value || camera.value === "-1" || !microphone.value || microphone.value === "-1") {
        return { error: "Missing camera or microphone selection" };
      }
      const action = allow ? prompt.button : prompt.secondaryButton;
      action.buttonEl.click();
      return { origin: browser.currentURI.prePath };
    }
    await new Promise(resolve => window.setTimeout(resolve, 100));
  }
  return { error: "Gecko site permission panel did not open" };
})().then(done, error => done({ error: String(error) }));
"""

CHECK_RESULT = """
const [expected, done] = arguments;
(async () => {
  let result;
  for (let attempt = 0; attempt < 160; attempt++) {
    result = document.body.dataset.result;
    if (result === "allowed" && expected === "allowed" &&
        document.querySelector("video").readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      await new Promise(resolve => setTimeout(resolve, 100));
      continue;
    }
    if (result && result !== "pending") {
      return { result, tracks: window.wrappedJSObject.stream?.getTracks().map(track => [track.kind, track.readyState]).sort() ?? [] };
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return { error: "The media request did not produce the expected outcome", expected, result };
})().then(done, error => done({ error: String(error) }));
"""

STOP = """
const done = arguments[arguments.length - 1];
const tracks = window.wrappedJSObject.stream.getTracks();
for (const track of tracks) {
  track.stop();
}
done(tracks.map(track => [track.kind, track.readyState]).sort());
"""



def find_when_loaded(send, selector, tries=300):
    """The element once the page has it: a slow Mac, or ad blocking holding
    loads while its lists start, can take a while after Navigate returns."""
    for _ in range(tries):
        try:
            return send("WebDriver:FindElement", {"using": "css selector", "value": selector})["value"]
        except RuntimeError:
            time.sleep(.1)
    raise RuntimeError(f"{selector} never appeared")

def request_media(lima, origin, allow):
    send = lima.send
    send("Marionette:SetContext", {"value": "content"})
    send("WebDriver:Navigate", {"url": origin})
    secure = send("WebDriver:ExecuteScript", {"script": "return window.isSecureContext", "args": []})["value"]
    if not secure:
        raise RuntimeError("Expected a trustworthy loopback web origin")
    button = find_when_loaded(send, "#request")
    send("WebDriver:ElementClick", {"id": next(iter(button.values()))})

    prompt = run_script(send, "chrome", PROMPT, [allow])
    if prompt != {"origin": origin}:
        raise RuntimeError(f"Expected the site camera and microphone prompt, got {prompt}")
    expected = "allowed" if allow else "NotAllowedError"
    result = run_script(send, "content", CHECK_RESULT, [expected])
    tracks = [["audio", "live"], ["video", "live"]] if allow else []
    if result != {"result": expected, "tracks": tracks}:
        raise RuntimeError(f"Unexpected site media outcome: {result}")
    if allow:
        ended = run_script(send, "content", STOP)
        if ended != [["audio", "ended"], ["video", "ended"]]:
            raise RuntimeError(f"Tracks did not stop: {ended}")
        result["stopped"] = ended
    return result


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-site-media-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        with ThreadingHTTPServer(("127.0.0.1", 0), MediaPage) as server:
            serving = threading.Thread(target=server.serve_forever, daemon=True)
            serving.start()
            port = server.server_address[1]
            try:
                lima.start()
                lima.run(SETUP)
                denied = request_media(lima, f"http://127.0.0.1:{port}", False)
                allowed = request_media(lima, f"http://localhost:{port}", True)
                print(json.dumps({"denied": denied, "allowed": allowed}, indent=2))
            except Exception:
                if (Path(folder) / "browser.log").exists():
                    print((Path(folder) / "browser.log").read_text(errors="replace")[-6000:], file=sys.stderr)
                raise
            finally:
                server.shutdown()
                serving.join()
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
