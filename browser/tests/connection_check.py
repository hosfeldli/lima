#!/usr/bin/env python3
"""Check Connection (H3) in packaged Lima.

Everything is local: a DNS-over-HTTPS server and an HTTPS site on
127.0.0.1 with certificates from a throwaway authority trusted only in the
test profile, and a stand-in for the Mac's resolver (Gecko's native DNS
override) that knows `intranet.lima.test`, as company DNS would, while the
encrypted DNS doesn't. The check proves:

- ⌘K Check Connection opens the site panel with plain sentences: "Your
  network's DNS knows this site; Lima's encrypted DNS doesn't.", the
  certificate (a non-public root), HTTP/1.1, the route, uBlock Origin,
  tracking protection and the container;
- the DNS line's fix leaves the site out of encrypted DNS through
  LimaSiteHealth's site fix (listed with Restore), the page then loads, and
  Undo puts it back;
- a name both resolvers know reads as agreeing;
- a proxy is named; a container tab says which container.

    python3 browser/tests/connection_check.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler
import base64
import json
from pathlib import Path
import struct
import sys
import tempfile

from lima_fixture import Lima, run_script
from tls_fixture import Authority, HTTPSServer, trust_script

KNOWN = {"both.lima.test"}


def dns_answer(query: bytes) -> bytes:
    ident, flags, qd = struct.unpack(">HHH", query[:6])
    i, labels = 12, []
    while query[i]:
        labels.append(query[i + 1:i + 1 + query[i]].decode())
        i += 1 + query[i]
    qtype, _ = struct.unpack(">HH", query[i + 1:i + 5])
    question = query[12:i + 5]
    name = ".".join(labels).lower()
    if name not in KNOWN:
        return struct.pack(">HHHHHH", ident, 0x8183, 1, 0, 0, 0) + question  # NXDOMAIN
    if qtype != 1:
        return struct.pack(">HHHHHH", ident, 0x8180, 1, 0, 0, 0) + question
    answer = b"\xc0\x0c" + struct.pack(">HHIH", 1, 1, 60, 4) + bytes([127, 0, 0, 1])
    return struct.pack(">HHHHHH", ident, 0x8180, 1, 1, 0, 0) + question + answer


class DoH(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def reply(self, query):
        body = dns_answer(query)
        self.send_response(200)
        self.send_header("Content-Type", "application/dns-message")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        self.reply(self.rfile.read(int(self.headers.get("Content-Length", 0))))

    def do_GET(self):
        value = self.path.split("dns=", 1)[1].split("&")[0]
        self.reply(base64.urlsafe_b64decode(value + "=" * (-len(value) % 4)))

    def log_message(self, *_):
        pass


SETUP = r"""
const done = arguments[arguments.length - 1];
const [doh] = arguments;
const override = Cc["@mozilla.org/network/native-dns-override;1"].getService(Ci.nsINativeDNSResolverOverride);
override.addIPOverride("intranet.lima.test", "127.0.0.1");
override.addIPOverride("both.lima.test", "127.0.0.1");
Services.prefs.setStringPref("network.trr.uri", doh);
Services.prefs.setStringPref("network.trr.confirmationNS", "skip");
Services.prefs.setStringPref("network.trr.bootstrapAddr", "127.0.0.1");
Services.prefs.setBoolPref("network.trr.allow-rfc1918", true);
Services.prefs.setStringPref("network.trr.excluded-domains", "");
Services.prefs.setIntPref("network.trr.mode", 3);
Services.dns.clearCache(true);
done(true);
"""

COMMON = r"""
const done = arguments[arguments.length - 1];
const [port] = arguments;
const win = Services.wm.getMostRecentWindow("navigator:browser");
const { LimaConnectionCheck, proxyFor } = ChromeUtils.importESModule("resource://lima/LimaConnectionCheck.sys.mjs");
const { LimaSiteSecurity } = ChromeUtils.importESModule("resource://lima/LimaSiteSecurity.sys.mjs");
const { LimaSiteHealth } = ChromeUtils.importESModule("resource://lima/LimaSiteHealth.sys.mjs");
const wait = async (test, ms = 15000) => { const s = Date.now(); while (Date.now() - s < ms) { const v = await test(); if (v) return v; await new Promise(r => setTimeout(r, 100)); } return null; };
const open = async (url, userContextId = 0) => {
  const tab = win.gBrowser.addTrustedTab(url, { userContextId });
  win.gBrowser.selectedTab = tab;
  await wait(() => !tab.linkedBrowser.webProgress.isLoadingDocument && tab.linkedBrowser.currentURI.spec === url, 15000);
  await new Promise(r => setTimeout(r, 500));
  return tab;
};
const texts = result => (result?.lines ?? []).map(line => line.text);
"""

MAIN = COMMON + r"""
(async () => {
  const out = {};
  const url = `https://intranet.lima.test:${port}/`;
  const tab = await open(url);
  out.loadedBefore = tab.linkedBrowser.contentTitle === "secure test";
  out.documentBefore = tab.linkedBrowser.documentURI?.spec?.slice(0, 40);
  // ⌘K Check Connection: the panel opens with the sentences.
  const command = LimaSiteSecurity.commands().find(item => item.id === "check-connection");
  out.available = command.available({ win });
  await command.run({ win });
  const box = win.document.getElementById("lima-site-connection");
  out.panel = [...(box?.querySelectorAll("li") ?? [])].map(li => ({ id: li.dataset.id, tone: li.dataset.tone, text: li.firstChild?.textContent ?? "" }));
  const fix = box?.querySelector(".lima-site-connection-fix");
  out.fixLabel = fix?.textContent ?? null;
  // The fix: this site uses the network's DNS, kept as a site fix, with Undo.
  const undo = await LimaConnectionCheck.applyFix(win, "intranet.lima.test", "exclude");
  out.toast = win.document.getElementById("lima-action-notice")?.textContent ?? "";
  out.excluded = Services.prefs.getStringPref("network.trr.excluded-domains", "");
  out.siteFix = LimaSiteHealth.fixFor("intranet.lima.test");
  out.loadedAfter = !!(await wait(() => tab.linkedBrowser.contentTitle === "secure test", 15000));
  await ChromeUtils.importESModule("resource://lima/LimaSitePanel.sys.mjs").LimaSitePanel.close(win);
  const after = await LimaConnectionCheck.check(tab.linkedBrowser);
  out.after = texts(after);
  undo();
  out.undone = { excluded: Services.prefs.getStringPref("network.trr.excluded-domains", ""), siteFix: LimaSiteHealth.fixFor("intranet.lima.test") };
  win.gBrowser.removeTab(tab);
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

MORE = COMMON + r"""
(async () => {
  const out = {};
  const both = await open(`https://both.lima.test:${port}/`);
  out.bothLoaded = both.linkedBrowser.contentTitle === "secure test";
  out.both = texts(await LimaConnectionCheck.check(both.linkedBrowser));
  Services.prefs.setBoolPref("privacy.trackingprotection.enabled", true);
  out.trackingOn = texts(await LimaConnectionCheck.check(both.linkedBrowser)).filter(text => /^Tracking/.test(text));
  Services.prefs.clearUserPref("privacy.trackingprotection.enabled");
  win.gBrowser.removeTab(both);
  const { ContextualIdentityService } = ChromeUtils.importESModule("moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs");
  const work = ContextualIdentityService.create("Lima Test Work", "briefcase", "blue");
  const contained = await open(`https://both.lima.test:${port}/`, work.userContextId);
  out.container = texts(await LimaConnectionCheck.check(contained.linkedBrowser)).filter(text => /container/.test(text));
  win.gBrowser.removeTab(contained);
  Services.prefs.setIntPref("network.proxy.type", 1);
  Services.prefs.setStringPref("network.proxy.ssl", "127.0.0.1");
  Services.prefs.setIntPref("network.proxy.ssl_port", 9);
  out.proxy = await proxyFor("https://example.com/");
  for (const name of ["network.proxy.type", "network.proxy.ssl", "network.proxy.ssl_port"]) Services.prefs.clearUserPref(name);
  out.direct = await proxyFor("https://example.com/");
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""


def check(result, problems, test, message):
    if not test:
        problems.append(f"{message}: {json.dumps(result)[:2000]}")


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-connection-", dir="/tmp") as folder:
        root = Path(folder)
        ca = Authority(root / "ca", "Lima Test Company CA")
        doh = HTTPSServer(*ca.issue("localhost", "127.0.0.1"), handler=DoH)
        site = HTTPSServer(*ca.issue("intranet.lima.test", "both.lima.test"))
        lima = Lima(app, root)
        problems = []
        try:
            lima.start()
            run_script(lima.send, "chrome", trust_script(), [[ca.base64()]])
            run_script(lima.send, "chrome", SETUP, [f"https://localhost:{doh.port}/dns-query"])
            r = run_script(lima.send, "chrome", MAIN, [site.port])
            print(json.dumps(r, indent=1))
            if "error" in r:
                raise RuntimeError(r["error"])
            lines = {line["id"]: line["text"] for line in r["panel"]}
            check(r, problems, not r["loadedBefore"] and r["available"], "with encrypted DNS only, the intranet site shouldn't load")
            check(r, problems, lines.get("dns") == "Your network's DNS knows this site; Lima's encrypted DNS doesn't.", "the DNS line should say who knows the site")
            check(r, problems, r["fixLabel"] == "Use Network DNS for This Site", "the DNS line should offer the fix")
            check(r, problems, "intranet.lima.test" in r["excluded"] and "dns" in (r["siteFix"] or {}).get("changes", []), "the fix should be a kept site fix")
            check(r, problems, "network's DNS" in r["toast"] and "Undo" in r["toast"], "the fix should have a toast with Undo")
            check(r, problems, r["loadedAfter"], "the page should load with the network's DNS")
            after = " | ".join(r["after"])
            for words, message in [("because you chose that", "the DNS line should say the site uses the network's DNS"),
                                   ("Lima Test Company CA that this Mac or your network trusts but that isn't public", "the certificate line should name a non-public root"),
                                   ("HTTP/1.1", "the HTTP version should be said"), ("uBlock Origin", "uBlock Origin should be covered"),
                                   ("Firefox's tracker blocking is off", "tracking protection should be covered"), ("isn't in a container", "the container should be covered")]:
                check(r, problems, words in after, message)
            check(r, problems, any(("proxy or VPN" in text) or ("VPN is on" in text) for text in r["after"]), "the route (proxy or VPN) should be said")
            check(r, problems, "intranet.lima.test" not in r["undone"]["excluded"] and r["undone"]["siteFix"] is None, "Undo should put encrypted DNS back")

            m = run_script(lima.send, "chrome", MORE, [site.port])
            print(json.dumps(m, indent=1))
            if "error" in m:
                raise RuntimeError(m["error"])
            check(m, problems, m["bothLoaded"] and "Lima's encrypted DNS and your network's DNS agree on where this site is." in m["both"],
                  "a name both resolvers know should agree")
            check(m, problems, m["trackingOn"] and m["trackingOn"][0].startswith("Tracking protection is on and blocked"), "Firefox's tracker blocking should be counted when on")
            check(m, problems, m["container"] == ["This tab is in your Lima Test Work container, so the site sees only that container's cookies."], "a container tab should name it")
            check(m, problems, m["proxy"]["type"] == "http" and m["proxy"]["host"] == "127.0.0.1:9" and m["direct"]["type"] == "direct", "a proxy should be named")
        finally:
            lima.shut_down()
            site.close()
            doh.close()
        if problems:
            print("\n".join(problems))
            return 1
        print("connection_check: ok")
        return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app")))
