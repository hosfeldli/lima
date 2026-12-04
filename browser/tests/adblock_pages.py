"""Calls, sign-in and payment pages keep working with ad blocking on.

A loopback server stands in for the real hosts (network.dns.localDomains),
so uBlock Origin's real filter lists judge real host names and paths. Each
page loads the scripts and frames its provider really needs; every one must
reach the server and run. Shared by browser_parity.py (sign-in, payment),
call_protection.py (calls) and ad_blocking.py.
"""
from http.server import BaseHTTPRequestHandler
import json
import threading

from lima_fixture import run_script

# name → (page host, page path, [(host, path, kind)]); kind is script or frame.
PAGES = {
    "signin": {
        "Google sign-in": ("accounts.google.com", "/v3/signin/identifier", [
            ("accounts.google.com", "/gsi/client", "script"),
            ("www.gstatic.com", "/recaptcha/releases/lima/recaptcha__en.js", "script"),
            ("www.google.com", "/recaptcha/api.js", "script"),
            ("www.google.com", "/recaptcha/api2/anchor", "frame")]),
        "Sign in with Apple": ("appleid.apple.com", "/auth/authorize", [
            ("appleid.cdn-apple.com", "/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js", "script"),
            ("idmsa.apple.com", "/appleauth/auth/signin", "frame")]),
        "Microsoft sign-in": ("login.microsoftonline.com", "/common/oauth2/v2.0/authorize", [
            ("aadcdn.msauth.net", "/shared/1.0/content/js/ConvergedLogin_PCore.js", "script"),
            ("login.live.com", "/Me.htm", "frame")]),
        "GitHub sign-in": ("github.com", "/login", [
            ("github.githubassets.com", "/assets/sessions.js", "script")]),
        "Captchas": ("www.example-shop.com", "/signin", [
            ("js.hcaptcha.com", "/1/api.js", "script"),
            ("challenges.cloudflare.com", "/turnstile/v0/api.js", "script")]),
    },
    "payment": {
        "Stripe Checkout": ("checkout.stripe.com", "/c/pay/cs_test_lima", [
            ("js.stripe.com", "/v3/", "script"),
            ("m.stripe.network", "/inner.html", "frame")]),
        "Stripe Elements": ("www.example-shop.com", "/checkout", [
            ("js.stripe.com", "/v3/", "script"),
            ("js.stripe.com", "/v3/elements-inner-card.html", "frame")]),
        "PayPal": ("www.paypal.com", "/checkoutnow", [
            ("www.paypal.com", "/sdk/js", "script"),
            ("www.paypalobjects.com", "/api/checkout.js", "script")]),
        "Google Pay": ("pay.google.com", "/gp/p/ui/pay", [
            ("pay.google.com", "/gp/p/js/pay.js", "script")]),
        "Apple Pay": ("www.example-shop.com", "/applepay", [
            ("applepay.cdn-apple.com", "/jsapi/v1/apple-pay-sdk.js", "script")]),
        "Shop payments": ("www.example-shop.com", "/pay", [
            ("js.braintreegateway.com", "/web/3.97.0/js/client.min.js", "script"),
            ("x.klarnacdn.net", "/kp/lib/v1/api.js", "script"),
            ("checkoutshopper-live.adyen.com", "/checkoutshopper/sdk/5.0.0/adyen.js", "script")]),
    },
    "calls": {
        "Google Meet": ("meet.google.com", "/lima-test", [
            ("apis.google.com", "/js/api.js", "script"),
            ("www.gstatic.com", "/meet/meet_client.js", "script")]),
        "Zoom": ("app.zoom.us", "/wc/join/123", [
            ("source.zoom.us", "/3.1.0/lib/vendor/react.min.js", "script"),
            ("zoom.us", "/web_client/js/webclient.js", "script")]),
        "Microsoft Teams": ("teams.microsoft.com", "/v2/", [
            ("statics.teams.cdn.office.net", "/hashed/app.js", "script")]),
        "Slack huddles": ("app.slack.com", "/huddle/T1/C1", [
            ("a.slack-edge.com", "/bv1-13/client-boot.js", "script")]),
        "Discord": ("discord.com", "/channels/1/2", [
            ("discord.com", "/assets/web.js", "script")]),
        "Whereby": ("whereby.com", "/lima", [
            ("cdn.srv.whereby.com", "/assets/room.js", "script")]),
        "Webex": ("web.webex.com", "/meet/lima", [
            ("web.webex.com", "/static/webex.js", "script")]),
    },
}


def hosts(*groups):
    names = set()
    for group in groups:
        for host, _path, needs in PAGES[group].values():
            names.add(host)
            names.update(item[0] for item in needs)
    return sorted(names)


class ProviderPages(BaseHTTPRequestHandler):
    """Serves every provider page and resource, and records each request."""
    seen = set()
    lock = threading.Lock()

    def do_GET(self):
        host = (self.headers.get("Host") or "").split(":")[0]
        path = self.path.split("?")[0]
        with self.lock:
            self.seen.add((host, path))
        port = self.server.server_port
        body, kind = None, "text/html; charset=utf-8"
        for group in PAGES.values():
            for page_host, page_path, needs in group.values():
                if (host, path) == (page_host, page_path):
                    tags = "".join(
                        f'<script src="http://{h}:{port}{p}"></script>' if k == "script"
                        else f'<iframe src="http://{h}:{port}{p}" width="40" height="40"></iframe>'
                        for h, p, k in needs)
                    body = ("<!doctype html><meta charset=utf-8><title>Provider page</title>"
                            "<script>window.loaded = [];</script>" + tags +
                            "<p id=ready>Ready</p>")
                for h, p, k in needs:
                    if (host, path) == (h, p):
                        if k == "script":
                            body, kind = f"window.loaded && window.loaded.push({json.dumps(h + p)});", "text/javascript"
                        else:
                            body = "<!doctype html><title>frame</title><p>frame</p>"
        if body is None:
            body = "<!doctype html><title>Page</title><p>Page</p>"
        data = body.encode()
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_):
        pass


SETUP = """
const [names, done] = arguments;
Services.prefs.setStringPref("network.dns.localDomains", names.join(","));
Services.prefs.setBoolPref("dom.security.https_first", false);
Services.prefs.setBoolPref("dom.security.https_first_schemeless", false);
Services.prefs.setBoolPref("dom.security.https_only_mode", false);
Services.prefs.setBoolPref("network.stricttransportsecurity.preloadlist", false);
done(true);
"""

# Waits until uBlock Origin runs with its lists loaded (on by default).
READY = """
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaAdBlock } = ChromeUtils.importESModule("resource://lima/LimaAdBlock.sys.mjs");
  const { UBO_ID } = ChromeUtils.importESModule("resource://lima/ui/adblock.sys.mjs");
  await LimaAdBlock.sync();
  if (!await LimaAdBlock.ready(90000)) return { error: "uBlock Origin did not start" };
  const status = await LimaAdBlock.status();
  if (!status.enabled || !status.active) return { error: `Ad blocking is not on: ${JSON.stringify(status)}` };
  // uBO answers once its filtering engine is ready; give it time to load its lists.
  await new Promise(resolve => setTimeout(resolve, 2500));
  return { version: status.version, id: UBO_ID };
})().then(done, error => done({ error: String(error) }));
"""


# Zen's empty start tab isn't an extension "tab" (ext-browser skips
# zen-empty-tab), so uBO would treat its page as behind-the-scene. Pages
# under test load in a fresh tab, as they would after ⌘T and an address.
FRESH_TAB = """
const done = arguments[arguments.length - 1];
const tab = gBrowser.addTab("about:blank", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
gBrowser.selectedTab = tab;
const { NavigableManager } = ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs");
done(NavigableManager.getIdForBrowser(tab.linkedBrowser));
"""


def fresh_tab(lima):
    send = lima.send
    send("Marionette:SetContext", {"value": "chrome"})
    handle = run_script(send, "chrome", FRESH_TAB)
    send("Marionette:SetContext", {"value": "content"})
    send("WebDriver:SwitchToWindow", {"handle": handle})
    send("Marionette:SetContext", {"value": "chrome"})
    return handle


# Waits in chrome until the selected tab shows `url` and has finished
# loading: right after uBO restarts it holds requests until its lists load.
SETTLED = """
const [url, done] = arguments;
(async () => {
  const browser = gBrowser.selectedBrowser;
  for (let i = 0; i < 600; i++) {
    if (browser.currentURI.spec === url && !browser.webProgress.isLoadingDocument) return true;
    await new Promise(r => setTimeout(r, 100));
  }
  return { error: `Still on ${browser.currentURI.spec}` };
})().then(done);
"""


def load(lima, url, script):
    """Opens `url` in the current tab and runs a content script once it has loaded."""
    send = lima.send
    send("Marionette:SetContext", {"value": "content"})
    send("WebDriver:Navigate", {"url": url})
    for _ in range(3):
        settled = run_script(send, "chrome", SETTLED, [url])
        if settled is not True:
            raise RuntimeError(f"{url} didn't load: {settled}")
        value = run_script(send, "content", script)
        if value is not None:
            send("Marionette:SetContext", {"value": "chrome"})
            return value
    raise RuntimeError(f"{url} kept navigating")


def check_pages(lima, port, *groups):
    """Loads each provider page with ad blocking on; every resource must load and run."""
    send = lima.send
    fresh_tab(lima)
    checked = []
    for group in groups:
        for name, (host, path, needs) in PAGES[group].items():
            with ProviderPages.lock:
                ProviderPages.seen.clear()
            page = load(lima, f"http://{host}:{port}{path}", """
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 300 && document.readyState !== "complete"; i++) await new Promise(r => setTimeout(r, 100));
  return { loaded: window.wrappedJSObject.loaded ?? null, url: location.href, state: document.readyState };
})().then(done);
""")
            scripts = {h + p for h, p, k in needs if k == "script"}
            missing_scripts = sorted(scripts - set(page.get("loaded") or []))
            with ProviderPages.lock:
                missing = [f"{h}{p}" for h, p, _k in needs if (h, p) not in ProviderPages.seen]
            if missing or missing_scripts:
                raise RuntimeError(f"Ad blocking broke {name} ({group}): blocked {missing or missing_scripts} ({page})")
            checked.append(name)
    send("Marionette:SetContext", {"value": "chrome"})
    return checked
