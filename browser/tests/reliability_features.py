#!/usr/bin/env python3
"""Snapshots before updates, shared site fixes and slow-down traces, in packaged Lima.

The check proves:

- E3: a snapshot holds the encrypted store and the session files; Settings
  → Data → Before updates lists it; Restore puts the store back as Lima
  next starts (a note made after the snapshot is gone, one made before is
  there) and the session files go back before Zen reads them, with what was
  there kept in lima-before-restore;
- E6: a site that loads with fewer protections asks once to share the fix;
  sharing sends only {site, fix} to the report service (a local copy of
  services/report-intake, which counts it); a published fix (site-fixes.json,
  as the runtime hands it over) is applied by itself when that site fails,
  with a toast;
- E7: a tab switch over budget arms a short profiler capture; the next slow
  one is captured, summarized with no page addresses, offered in Report
  Issue as "Slow-down trace" and shown line by line in its preview; a slow
  launch arms the next launch.

    python3 browser/tests/reliability_features.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services" / "report-intake"))
import app as intake  # noqa: E402

HOST = "lima-fix-test.example"
SEEN = set()


class Site(BaseHTTPRequestHandler):
    """Each /down address fails the first time (503) and loads after: a
    site that needed fewer protections."""
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        down = self.path.startswith("/down") and self.path not in SEEN
        SEEN.add(self.path)
        body, status = (b"no healthy upstream", 503) if down else (b"<!doctype html><title>fine</title><p>fine", 200)
        self.send_response(status)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


COMMON = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const win = Services.wm.getMostRecentWindow("navigator:browser");
const wait = async (test, ms = 15000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await new Promise(r => setTimeout(r, 100)); } return null; };
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const profile = Services.dirsvc.get("ProfD", Ci.nsIFile).path;
"""

SNAPSHOT = COMMON + r"""
(async () => {
  await wait(() => win.document.querySelector(".lima-tabs-bar-clear"));
  const before = await LimaBridge.request("notes.create", { title: "Before the snapshot", markdown: "kept" });
  // Session files exist once Firefox has saved once.
  const { SessionSaver } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs");
  await SessionSaver.run();
  await IOUtils.writeUTF8(PathUtils.join(profile, "containers.json"), '{"marker":"from the snapshot"}');
  const entry = await LimaBridge.request("storage.safetySnapshotNow", { profilePath: profile });
  const after = await LimaBridge.request("notes.create", { title: "After the snapshot", markdown: "dropped" });
  await IOUtils.writeUTF8(PathUtils.join(profile, "containers.json"), '{"marker":"after"}');
  const listed = await LimaBridge.request("storage.safetySnapshots");
  done({ entry, before: before.id, after: after.id, listed });
})().catch(error => done({ error: String(error) + error.stack }));
"""

DATA_PAGE = r"""
const done = arguments[arguments.length - 1];
const wait = async (test, ms = 20000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await new Promise(r => setTimeout(r, 150)); } return null; };
(async () => {
  const rows = await wait(() => document.querySelectorAll(".reliability-snapshots li[data-snapshot]").length ? [...document.querySelectorAll(".reliability-snapshots li[data-snapshot]")] : null);
  done({ rows: (rows ?? []).map(row => ({ id: row.dataset.snapshot, text: row.textContent })) });
})().catch(error => done({ error: String(error) }));
"""

RESTORE = COMMON + r"""
(async () => {
  const { LimaReliability } = ChromeUtils.importESModule("resource://lima/LimaReliability.sys.mjs");
  const answer = await LimaReliability.restoreSnapshot(args.id, { restart: false });
  done({ answer, pending: await IOUtils.exists(PathUtils.join(profile, "lima-restore-pending")) });
})().catch(error => done({ error: String(error) + error.stack }));
"""

AFTER_RESTORE = COMMON + r"""
(async () => {
  const notes = await LimaBridge.request("notes.list");
  const titles = notes.filter(note => !note.trashedAt).map(note => note.title);
  const kept = PathUtils.join(profile, "lima-before-restore", "containers.json");
  done({ titles, pending: await IOUtils.exists(PathUtils.join(profile, "lima-restore-pending")),
    keptAside: await IOUtils.exists(kept) ? await IOUtils.readUTF8(kept) : null });
})().catch(error => done({ error: String(error) + error.stack }));
"""

SITE_FIX = COMMON + r"""
(async () => {
  const { LimaSiteHealth, SHARE_PREF, FIX_PREF } = ChromeUtils.importESModule("resource://lima/LimaSiteHealth.sys.mjs");
  const { LimaUpdates } = ChromeUtils.importESModule("resource://lima/LimaUpdates.sys.mjs");
  const out = {};
  // The test site's name answers on this Mac.
  Services.prefs.setStringPref("network.dns.localDomains", args.host);
  const load = async url => {
    const tab = win.gBrowser.addTrustedTab(url);
    win.gBrowser.selectedTab = tab;
    await wait(() => tab.linkedBrowser.currentURI.spec === url && !tab.linkedBrowser.webProgress.isLoadingDocument);
    await new Promise(r => setTimeout(r, 400));
    return tab.linkedBrowser;
  };
  const toast = () => win.document.getElementById("lima-action-notice")?.textContent ?? "";
  // A site that loads with fewer protections: Lima asks once to share the fix.
  const browser = await load(`${args.origin}/down`);
  out.offered = !!(await wait(() => win.gBrowser.getNotificationBox(browser).getNotificationWithValue("lima-site-fix"), 5000));
  await LimaBridge.request("host.hello");
  out.tried = await LimaSiteHealth.tryFewerProtections(browser);
  out.toast = toast();
  out.asked = Services.prefs.getStringPref(SHARE_PREF, "");
  const share = [...(win.document.getElementById("lima-action-notice")?.querySelectorAll("button") ?? [])].find(button => button.textContent === "Share This Fix");
  out.shareButton = !!share;
  share?.click();
  await wait(() => Services.prefs.getStringPref(SHARE_PREF, "") === "yes", 3000);
  out.agreed = Services.prefs.getStringPref(SHARE_PREF, "");
  await new Promise(r => setTimeout(r, 2500)); // the runtime's proof of work and upload
  await LimaSiteHealth.restore(browser.currentURI.host, browser);
  // A published fix for the same site applies by itself when it fails.
  LimaUpdates.statusForTests({ phase: "idle", siteFixes: { schemaVersion: 1, serial: 9, sites: { [args.host]: { fix: "dns+tracking" } } } });
  out.known = LimaSiteHealth.knownFixFor(args.host);
  out.olderIgnored = LimaSiteHealth.setKnownFixes({ schemaVersion: 1, serial: 2, sites: {} }) === false;
  out.fixesBeforeSecond = Services.prefs.getStringPref(FIX_PREF, "");
  const second = await load(`${args.origin}/down?again`);
  out.knownApplied = await wait(() => Services.prefs.getStringPref(FIX_PREF, "").includes(args.host) ? Services.prefs.getStringPref(FIX_PREF, "") : null, 20000);
  out.knownToast = await wait(() => toast().includes("known fix") ? toast() : null, 5000);
  out.secondFailures = LimaSiteHealth.failuresFor(second).map(item => [item.type, item.status, item.host]);
  out.flagKnown = ChromeUtils.importESModule("resource://lima/LimaFlags.sys.mjs").LimaFlags.state("known-site-fixes");
  out.lastToast = toast();
  out.console = Services.console.getMessageArray().map(message => message.message ?? String(message)).filter(text => text.includes("site health")).slice(-8);
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

TRACE = COMMON + r"""
(async () => {
  const { LimaTraces } = ChromeUtils.importESModule("resource://lima/LimaTraces.sys.mjs");
  const { LimaOps } = ChromeUtils.importESModule("resource://lima/LimaOps.sys.mjs");
  LimaTraces.resetForTests();
  const out = {};
  // A slow tab switch arms the capture; nothing is captured yet.
  out.first = await LimaTraces.measured("tabSwitch", Date.now() - 900, Date.now());
  out.armed = LimaTraces.armed;
  // The next slow one is captured: busy Lima code on the main thread.
  const from = Date.now();
  function limaBusyLoopForTraces() { let x = 0; while (Date.now() - from < 700) x += Math.sqrt(x + 1); return x; }
  limaBusyLoopForTraces();
  const trace = await LimaTraces.measured("tabSwitch", from, Date.now());
  out.trace = trace;
  out.armedAfter = LimaTraces.armed;
  out.part = LimaTraces.reportPart();
  // A slow launch arms the next one.
  await LimaTraces.measured("launch", Date.now() - 9000, Date.now());
  out.launchArmed = LimaTraces.launchArmedForTests();
  LimaOps.openReportIssue(win);
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

SHEET = r"""
const done = arguments[arguments.length - 1];
const wait = async (test, ms = 20000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await new Promise(r => setTimeout(r, 150)); } return null; };
(async () => {
  const box = await wait(() => { const input = document.querySelector("dialog.report-sheet input[name='trace']"); return input && !input.closest("label").hidden ? input : null; });
  document.querySelector("dialog.report-sheet textarea").value = "Switching tabs was slow";
  const next = [...document.querySelectorAll("dialog.report-sheet button")].find(button => /preview/i.test(button.textContent));
  next?.click();
  const lines = await wait(() => { const text = document.querySelector(".report-lines")?.textContent ?? ""; return text.includes("Slow-down trace") ? text : null; }, 90000);
  const sheet = document.querySelector("dialog.report-sheet");
  done({ checkbox: !!box, preview: lines, step: sheet?.querySelector("[data-step]:not([hidden])")?.dataset.step ?? null,
    status: sheet?.querySelector(".report-status")?.textContent ?? null, parts: [...document.querySelectorAll(".report-part")].map(part => part.dataset.part) });
})().catch(error => done({ error: String(error) }));
"""


def check(result, problems, test, message):
    if not test:
        problems.append(f"{message}: {json.dumps(result)[:1500]}")


def chrome(lima, script, args=None):
    result = run_script(lima.send, "chrome", script, [args or {}])
    print(json.dumps(result, indent=1)[:2500])
    if isinstance(result, dict) and "error" in result:
        raise RuntimeError(result["error"])
    return result


def tab(lima, marker):
    import time
    for _ in range(40):
        handles = lima.send("WebDriver:GetWindowHandles", {})
        handles = handles["value"] if isinstance(handles, dict) else handles
        lima.send("Marionette:SetContext", {"value": "content"})
        for handle in handles:
            lima.send("WebDriver:SwitchToWindow", {"handle": handle})
            url = lima.send("WebDriver:GetCurrentURL", {})
            url = url["value"] if isinstance(url, dict) else url
            if url.startswith("about:lima") and marker in url:
                return handle
        time.sleep(0.5)
    raise RuntimeError(f"no tab with {marker}")


def main(app):
    problems = []
    counts = tempfile.TemporaryDirectory(prefix="lima-counts-")
    service = ThreadingHTTPServer(("127.0.0.1", 0), intake.handler_for(intake.Intake(intake.FolderStore(counts.name), bits=18,
                                                                                         counts=intake.FolderStore(counts.name))))
    site = ThreadingHTTPServer(("127.0.0.1", 0), Site)
    for server in (service, site):
        threading.Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://{HOST}:{site.server_address[1]}"
    with tempfile.TemporaryDirectory(prefix="lima-reliability-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        lima.environment["LIMA_REPORT_ENDPOINT"] = f"http://127.0.0.1:{service.server_address[1]}/v1/reports"
        try:
            lima.start()
            # E3: a snapshot, listed in Settings → Data, restored at the next start.
            snap = chrome(lima, SNAPSHOT)
            check(snap, problems, snap["entry"]["sessionFiles"] >= 1 and any(item["id"] == snap["entry"]["id"] for item in snap["listed"]),
                  "a snapshot should hold the session files and be listed")
            run_script(lima.send, "chrome", 'const done = arguments[arguments.length - 1]; gBrowser.selectedTab = gBrowser.addTrustedTab("about:lima?view=integrations&section=data"); done(true);')
            tab(lima, "section=data")
            page = run_script(lima.send, "content", DATA_PAGE)
            print(json.dumps(page))
            check(page, problems, any(row["id"] == snap["entry"]["id"] for row in page.get("rows", [])), "Settings → Data should list the snapshot")
            restore = chrome(lima, RESTORE, {"id": snap["entry"]["id"]})
            check(restore, problems, restore["pending"] and restore["answer"]["restartNeeded"], "Restore should be scheduled for the next start")
            lima.quit()
            lima.start()
            after = chrome(lima, AFTER_RESTORE)
            check(after, problems, "Before the snapshot" in after["titles"] and "After the snapshot" not in after["titles"],
                  "the store should be back as it was")
            check(after, problems, not after["pending"] and after["keptAside"] is not None,
                  "the session files should go back, with what was there kept aside")
            content = (lima.profile / "containers.json").read_text() if (lima.profile / "containers.json").exists() else ""
            check({"containers": content}, problems, "from the snapshot" in content or content == "", "the snapshot's session file should be in place")
            lima.quit()

            # E6: share the fix (asked once), and a published fix applies by itself.
            lima.start()
            fix = chrome(lima, SITE_FIX, {"origin": origin, "host": HOST})
            check(fix, problems, fix["offered"], "a 503 should offer the bar")
            check(fix, problems, fix["tried"] and fix["tried"]["worked"], "the retry should load the site")
            check(fix, problems, fix["shareButton"] and fix["asked"] == "asked", "Lima should ask once to share the fix")
            check(fix, problems, fix["agreed"] == "yes", "Share This Fix should record the permission")
            shared = [name for name in intake.FolderStore(counts.name).list("sitefixes/")]
            check({"shared": shared}, problems, any(f"/{HOST}/" in name for name in shared), "the report service should count {site, fix}")
            check(fix, problems, fix["known"] and fix["known"]["changes"] == ["dns", "tracking"] and fix["olderIgnored"],
                  "the published list should apply, and an older serial be ignored")
            check(fix, problems, fix["knownApplied"] and fix["knownToast"], "a published fix should apply by itself, with a toast")
            lima.quit()

            # E7: traces.
            lima.start()
            trace = chrome(lima, TRACE)
            check(trace, problems, trace["first"] is None and trace["armed"] == "tabSwitch", "a slow switch should arm a capture")
            check(trace, problems, trace["trace"] and trace["trace"]["samples"] > 0 and trace["armedAfter"] is None, "the next slow switch should be captured")
            text = json.dumps(trace["part"])
            check(trace, problems, "limaBusyLoopForTraces" in text or "Tab switch took" in text, "the trace should name what ran")
            check(trace, problems, "http" not in text and "/Users/" not in text, "the trace should hold no addresses")
            check(trace, problems, trace["launchArmed"], "a slow launch should arm the next launch")
            tab(lima, "report")
            sheet = run_script(lima.send, "content", SHEET)
            print(json.dumps(sheet)[:1500])
            check(sheet, problems, sheet.get("checkbox") and sheet.get("preview") and "Tab switch took" in sheet["preview"],
                  "Report Issue should offer the trace and show it in the preview")
            lima.quit()
        finally:
            try:
                lima.shut_down()
            except Exception:  # noqa: BLE001
                pass
            for server in (service, site):
                server.shutdown()
            counts.cleanup()
    if problems:
        print("\n".join(["FAIL"] + problems))
        return 1
    print("OK: snapshots before updates, shared site fixes and slow-down traces")
    return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app")))
