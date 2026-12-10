#!/usr/bin/env python3
"""Certificate memory (H2) in packaged Lima, against a local HTTPS server.

Two throwaway certificate authorities are trusted in the test profile only.
The check proves:

- the first visit is remembered quietly (issuer and key fingerprint, under a
  hashed name: the file doesn't contain the site's name);
- a routine renewal (a new key from the same issuer) stays quiet;
- a certificate from a different issuer while the old one is still valid is
  said in the site panel, with Details… and It's Expected, and It's
  Expected makes the new one known;
- a private window's visit isn't remembered;
- turning it off in Settings (lima.certMemory.enabled) stops it.

    python3 browser/tests/cert_memory.py build/Lima.app
"""
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima, run_script
from tls_fixture import Authority, HTTPSServer, trust_script

COMMON = r"""
const done = arguments[arguments.length - 1];
const [url, step] = arguments;
const win = Services.wm.getMostRecentWindow("navigator:browser");
const { LimaCertMemory } = ChromeUtils.importESModule("resource://lima/LimaCertMemory.sys.mjs");
const wait = async (test, ms = 15000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await new Promise(r => setTimeout(r, 100)); } return null; };
const fresh = () => { Services.obs.notifyObservers(null, "net:prune-all-connections"); Services.obs.notifyObservers(null, "net:cancel-all-connections"); };
const load = async (target, w = win) => {
  fresh();
  const tab = w.gBrowser.addTrustedTab(target);
  w.gBrowser.selectedTab = tab;
  await wait(() => tab.linkedBrowser.currentURI.spec === target && !tab.linkedBrowser.webProgress.isLoadingDocument && tab.linkedBrowser.contentTitle === "secure test");
  await new Promise(r => setTimeout(r, 300));
  return tab;
};
const host = new URL(url).host.replace(/:\d+$/, "");
const record = async () => (await LimaCertMemory.recordFor(new URL(url).hostname));
const panelText = async () => {
  const { LimaSitePanel } = ChromeUtils.importESModule("resource://lima/LimaSitePanel.sys.mjs");
  const opened = await LimaSitePanel.open(win);
  await new Promise(r => setTimeout(r, 300));
  const panel = { hidePopup: () => LimaSitePanel.close(win) };
  const box = win.document.getElementById("lima-site-cert");
  const state = win.document.getElementById("lima-site-connection-state");
  const out = { opened: !!opened, shown: !!box && !box.hidden, text: box?.textContent ?? "", tone: box?.dataset.tone ?? "",
    connection: state?.dataset.kind ?? null,
    buttons: [...(box?.querySelectorAll("button") ?? [])].map(b => b.textContent),
    links: [...win.document.querySelectorAll("#lima-site-panel :is(#lima-site-check-connection, #lima-site-fingerprint-reset)")].filter(b => !b.closest("[hidden]")).map(b => b.textContent) };
  return { panel, box, out };
};
"""

FIRST = COMMON + r"""
(async () => {
  const tab = await load(url);
  const out = { title: tab.linkedBrowser.contentTitle };
  out.record = await record();
  out.pending = LimaCertMemory.pendingFor(new URL(url).hostname);
  await LimaCertMemory.flush();
  out.file = await IOUtils.readUTF8(PathUtils.join(PathUtils.profileDir, "lima-cert-memory.json"));
  win.gBrowser.removeTab(tab);
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

AGAIN = COMMON + r"""
(async () => {
  const tab = await load(url);
  const out = { title: tab.linkedBrowser.contentTitle, record: await record(), pending: LimaCertMemory.pendingFor(new URL(url).hostname) };
  const { panel, out: seen } = await panelText();
  out.panel = seen;
  if (step === "changed" && seen.shown) {
    // It's Expected: the new certificate becomes the known one.
    win.document.getElementById("lima-site-cert-accept").click();
    await wait(() => !LimaCertMemory.pendingFor(new URL(url).hostname), 3000);
    out.afterAccept = { pending: LimaCertMemory.pendingFor(new URL(url).hostname), record: await record() };
    out.details = LimaCertMemory.detailsURL({ chain: ["AAAA"] });
  }
  panel.hidePopup();
  win.gBrowser.removeTab(tab);
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

PRIVATE = COMMON + r"""
(async () => {
  await LimaCertMemory.forget(new URL(url).hostname);
  const priv = OpenBrowserWindow({ private: true });
  await wait(() => priv.gBrowser?.selectedBrowser && priv.document.readyState === "complete");
  await new Promise(r => setTimeout(r, 800));
  const tab = await load(url, priv);
  const out = { title: tab.linkedBrowser.contentTitle, record: await record() };
  priv.close();
  // Off in Settings: nothing is remembered.
  Services.prefs.setBoolPref("lima.certMemory.enabled", false);
  const regular = await load(url);
  out.offRecord = await record();
  Services.prefs.clearUserPref("lima.certMemory.enabled");
  win.gBrowser.removeTab(regular);
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""


def check(result, problems, test, message):
    if not test:
        problems.append(f"{message}: {json.dumps(result)[:1500]}")


def step(lima, script, url, name):
    result = run_script(lima.send, "chrome", script, [url, name])
    print(name, json.dumps(result, indent=1)[:2500])
    if "error" in result:
        raise RuntimeError(result["error"])
    return result


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-cert-memory-", dir="/tmp") as folder:
        root = Path(folder)
        one, two = Authority(root / "ca", "Lima Test CA One"), Authority(root / "ca", "Lima Test CA Two")
        first, renewal, other = one.issue("localhost", "127.0.0.1"), one.issue("localhost", "127.0.0.1"), two.issue("localhost", "127.0.0.1")
        server = HTTPSServer(*first)
        url = f"https://localhost:{server.port}/"
        lima = Lima(app, root)
        problems = []
        try:
            lima.start()
            run_script(lima.send, "chrome", trust_script(), [[one.base64(), two.base64()]])
            r = step(lima, FIRST, url, "first")
            seen = (r["record"] or {}).get("seen", [])
            check(r, problems, r["title"] == "secure test", "the page should load over HTTPS")
            check(r, problems, len(seen) == 1 and seen[0]["issuer"] == "Lima Test CA One" and len(seen[0]["spki"]) > 20, "the first visit should be remembered")
            check(r, problems, seen and seen[0]["publicRoot"] is False, "a test root isn't a public one")
            check(r, problems, r["pending"] is None, "the first visit should stay quiet")
            check(r, problems, "localhost" not in r["file"] and "Lima Test CA One" in r["file"], "the file should hold no site names")

            server.use(*renewal)
            r = step(lima, AGAIN, url, "renewed")
            check(r, problems, r["pending"] is None and not r["panel"]["shown"], "a renewal from the same issuer should stay quiet")
            check(r, problems, len((r["record"] or {}).get("seen", [])) == 2, "the renewal should be remembered")
            check(r, problems, "Check Connection" in r["panel"]["links"] and "Reset Fingerprint Noise" in r["panel"]["links"],
                  "the site panel should offer Check Connection and Reset Fingerprint Noise")

            server.use(*other)
            r = step(lima, AGAIN, url, "changed")
            panel = r["panel"]
            check(r, problems, (r["pending"] or {}).get("change", {}).get("kind") == "issuer", "a new issuer before expiry should be noted")
            check(r, problems, panel["shown"] and "changed unexpectedly" in panel["text"] and "Lima Test CA One" in panel["text"]
                  and "Lima Test CA Two" in panel["text"], "the site panel should say what changed")
            check(r, problems, panel["buttons"] == ["Details…", "It's Expected"], "the panel should offer Details and It's Expected")
            check(r, problems, panel.get("connection") == "changed", "the panel's header should say the certificate changed")
            accepted = r.get("afterAccept") or {}
            check(r, problems, accepted.get("pending") is None and [s["issuer"] for s in (accepted.get("record") or {}).get("seen", [])] == ["Lima Test CA Two"],
                  "It's Expected should make the new certificate the known one")
            check(r, problems, (r.get("details") or "").startswith("about:certificate?cert="), "Details should open Firefox's certificate viewer")

            r = step(lima, PRIVATE, url, "private")
            check(r, problems, r["title"] == "secure test" and r["record"] is None, "a private window's visit should not be remembered")
            check(r, problems, r["offRecord"] is None, "turned off, nothing should be remembered")
        finally:
            lima.shut_down()
            server.close()
        if problems:
            print("\n".join(problems))
            return 1
        print("cert_memory: ok")
        return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app")))
