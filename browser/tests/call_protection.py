#!/usr/bin/env python3
"""Keep a real Gecko camera and microphone stream through tab actions.

Ad blocking (uBlock Origin, on by default) runs throughout: the call starts
with it on, survives it restarting (as the site panel's switch does), and
the call services' own pages load everything they need (adblock_pages).
"""
from http.server import ThreadingHTTPServer
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima, run_script
from site_media import CHECK_RESULT, MediaPage, PROMPT, SETUP, STOP
import adblock_pages
from adblock_pages import ProviderPages, check_pages

ADBLOCK_RESTART = """
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaAdBlock } = ChromeUtils.importESModule("resource://lima/LimaAdBlock.sys.mjs");
  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  await LimaAdBlock.sync();
  await (await AddonManager.getAddonByID("uBlock0@raymondhill.net"))?.reload();
  return await LimaAdBlock.ready();
})().then(done, error => done({ error: String(error) }));
"""

PAUSE = """
const done = arguments[arguments.length - 1];
for (const track of window.wrappedJSObject.stream.getTracks()) {
  track.enabled = false;
}
done(true);
"""

COMMON = """
const { callProtection } = ChromeUtils.importESModule("resource://lima/LimaCallProtection.sys.mjs");
const { canUnload } = ChromeUtils.importESModule("resource://lima/LimaMemory.sys.mjs");
const { unloadTabs } = ChromeUtils.importESModule("resource://lima/LimaSidebarRows.sys.mjs");
const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
const { tabId } = ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs");
const done = arguments[arguments.length - 1];
const tab = gBrowser.selectedTab;
const assert = (condition, message) => { if (!condition) throw new Error(message); };
async function waitFor(condition, message) {
  for (let i = 0; i < 120 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert(condition(), message);
}
const run = task => task().then(() => done(true), error => done({ error: String(error), stack: error.stack }));
"""

ACTIVE = COMMON + """
run(async () => {
  await waitFor(() => tab.getAttribute("sharing"), "The active capture did not reach Gecko chrome");
  assert(callProtection(tab) === "active", "The running call should be protected");
  const parking = gBrowser.addTrustedTab("about:blank", { inBackground: true });
  try {
    assert(await gBrowser.explicitUnloadTabs([tab]) === false && gBrowser.selectedTab === tab,
      "An explicit unload disturbed the selected call");
    assert(await unloadTabs(window, [tab]) === false && gBrowser.selectedTab === tab,
      "The sidebar unload disturbed the selected call");
    gBrowser.selectedTab = parking;
    tab.updateLastAccessed(Date.now() - 3600_000);
    assert(!canUnload(tab, { after: 1 }), "LimaMemory would unload a call");
    window.limaMemorySweep();
    assert(tab.linkedPanel, "The LimaMemory sweep unloaded a call");
    assert(!gBrowser.discardBrowser(tab), "The Gecko discard path unloaded a call");
    assert(!gBrowser.discardBrowser(tab, { forceDiscard: true }), "A forced discard unloaded a call");
  } finally {
    gBrowser.selectedTab = tab;
    gBrowser.removeTab(parking);
  }
});
"""

PAUSED = COMMON + """
run(async () => {
  await waitFor(() => tab.linkedBrowser._sharingState?.webRTC?.paused && !tab.hasAttribute("sharing"),
    "Gecko did not move the muted capture into its paused state");
  assert(callProtection(tab) === "active", "The muted call should remain protected");
  const browsingContext = tab.linkedBrowser.browsingContext;
  const url = tab.linkedBrowser.currentURI.spec;
  const parking = gBrowser.addTrustedTab("about:blank", { inBackground: true });
  const duplicate = gBrowser.addTrustedTab(url, { createLazyBrowser: true, inBackground: true });
  const unrelated = gBrowser.addTrustedTab(url + "?other", { createLazyBrowser: true, inBackground: true });
  for (const page of [duplicate, unrelated]) {
    page.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
  }
  try {
    gBrowser.selectedTab = parking;
    tab.updateLastAccessed(Date.now() - 3600_000);
    assert(!canUnload(tab, { after: 1 }), "LimaMemory ignored the muted call");
    assert(!gBrowser.discardBrowser(tab, { forceDiscard: true }), "Forced discard ignored the muted call");
    const cleanup = await LimaTabCleanup.apply(window, [
      { tabId: tabId(tab), url, action: "unload" },
      { tabId: tabId(duplicate), url, action: "close" },
    ]);
    assert(!cleanup.unloaded && cleanup.closed === 1, "Cleanup did not keep only the call and unrelated tab");
    const swept = await LimaTabCleanup.clear(window);
    assert(swept.closed > 0 && (!unrelated.isConnected || unrelated.closing), "Clear All did not close the unrelated tab");
    // The fixture's call runs in Zen's start tab, which isn't a temporary
    // tab; anywhere else the toast says "1 call kept".
    if (!tab.hasAttribute("zen-empty-tab")) {
      assert(swept.calls === 1 && swept.keptTabs[0] === tab, "Clear All did not report the call it kept");
    }
    assert(tab.isConnected && !tab.closing && tab.linkedBrowser.browsingContext === browsingContext,
      "Cleanup or Clear All disturbed the muted call");
  } finally {
    if (tab.isConnected) gBrowser.selectedTab = tab;
    gBrowser.removeTab(parking);
  }
});
"""

RECENT = COMMON + """
run(async () => {
  await waitFor(() => callProtection(tab) === "recent", "No grace period started when capture ended");
  const parking = gBrowser.addTrustedTab("about:blank", { inBackground: true });
  const url = tab.linkedBrowser.currentURI.spec;
  try {
    gBrowser.selectedTab = parking;
    assert(!gBrowser.discardBrowser(tab), "The recently stopped call was discarded");
    const action = await LimaTabCleanup.apply(window, [{ tabId: tabId(tab), url, action: "close" }]);
    assert(!action.closed && !tab.closing, "Cleanup ignored the grace period");
    const swept = await LimaTabCleanup.clear(window);
    assert(tab.isConnected && !tab.closing, "Clear All closed a call in its grace period");
    if (!tab.hasAttribute("zen-empty-tab")) assert(swept.calls === 1, "Clear All didn't count the recent call as kept");
    assert(callProtection(tab, Date.now() + 9 * 60_000) === "recent", "The grace period expired early");
    assert(callProtection(tab, Date.now() + 10 * 60_000) === null, "The grace period did not expire");
    assert(gBrowser.discardBrowser(tab), "Normal discard did not resume");
  } finally {
    gBrowser.removeTab(tab);
  }
});
"""


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-call-qa-", dir="/tmp") as directory:
        root = Path(directory)
        lima = Lima(app, root)
        with ThreadingHTTPServer(("127.0.0.1", 0), MediaPage) as server, ThreadingHTTPServer(("127.0.0.1", 0), ProviderPages) as providers:
            serving = threading.Thread(target=server.serve_forever, daemon=True)
            serving.start()
            threading.Thread(target=providers.serve_forever, daemon=True).start()
            try:
                lima.start()
                send = lima.send
                if lima.run(SETUP) is not True:
                    raise RuntimeError("Could not configure fake media")
                if run_script(send, "chrome", adblock_pages.SETUP, [adblock_pages.hosts("calls")]) is not True:
                    raise RuntimeError("Could not map the call services to loopback")
                ready = lima.run(adblock_pages.READY)
                if not isinstance(ready, dict) or "error" in ready:
                    raise RuntimeError(f"Ad blocking didn't start: {ready}")
                adblock_pages.fresh_tab(lima)
                send("Marionette:SetContext", {"value": "content"})
                origin = f"http://127.0.0.1:{server.server_port}"
                send("WebDriver:Navigate", {"url": origin})
                # Right after uBO starts it holds loads until its lists are
                # ready, so on a slow Mac the page can take a while.
                button = None
                for _ in range(300):
                    try:
                        button = send("WebDriver:FindElement", {"using": "css selector", "value": "#request"})["value"]
                        break
                    except RuntimeError:
                        time.sleep(.1)
                if button is None:
                    raise RuntimeError(f"The call page never loaded at {origin}")
                send("WebDriver:ElementClick", {"id": next(iter(button.values()))})
                prompt = run_script(send, "chrome", PROMPT, [True])
                if prompt != {"origin": origin}:
                    raise RuntimeError(f"Expected the site permission prompt, got {prompt}")
                result = run_script(send, "content", CHECK_RESULT, ["allowed"])
                if result != {"result": "allowed", "tracks": [["audio", "live"], ["video", "live"]]}:
                    raise RuntimeError(f"Expected live microphone and camera tracks, got {result}")
                for step, script, context in (
                    ("ad blocking restarts", ADBLOCK_RESTART, "chrome"),
                    ("still live", None, "content"),
                    ("active call", ACTIVE, "chrome"),
                    ("mute the call", PAUSE, "content"),
                    ("muted call", PAUSED, "chrome"),
                ):
                    if script is None:
                        result = run_script(send, "content", CHECK_RESULT, ["allowed"])
                        if result != {"result": "allowed", "tracks": [["audio", "live"], ["video", "live"]]}:
                            raise RuntimeError(f"{step}: {result}")
                        continue
                    result = run_script(send, context, script)
                    if result is not True:
                        raise RuntimeError(f"{step}: {result}")
                ended = run_script(send, "content", STOP)
                if ended != [["audio", "ended"], ["video", "ended"]]:
                    raise RuntimeError(f"Did not stop both tracks: {ended}")
                result = lima.run(RECENT)
                if result is not True:
                    raise RuntimeError(f"Grace period: {result}")
                calls = check_pages(lima, providers.server_port, "calls")
                print("Active and muted calls survive unloading, Cleanup, Clear All and ad blocking restarting. Post-call protection expires. "
                      f"With ad blocking on, {len(calls)} call services load everything they need.")
            except Exception:
                if (root / "browser.log").exists():
                    sys.stderr.write((root / "browser.log").read_text(errors="replace")[-6000:])
                raise
            finally:
                server.shutdown()
                providers.shutdown()
                serving.join()
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
