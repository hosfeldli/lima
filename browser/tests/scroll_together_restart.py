#!/usr/bin/env python3
"""Scroll Together survives a restart: a split view that scrolled together
before Lima quit scrolls together again when its tabs come back, and one
that was turned off stays off.

  python3 browser/tests/scroll_together_restart.py build/Lima.app
"""
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script
from browser_parity import COMMON
from browsing_extras import Page, SETUP

SPLIT = COMMON + r"""
run(async () => {
  const { LimaSplitScroll } = ChromeUtils.importESModule("resource://lima/LimaSplitScroll.sys.mjs");
  const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");
  const left = await window.__open("left", "Left");
  const right = await window.__open("right", "Right", false);
  gZenViewSplitter.splitTabs([left, right], "vsep");
  await until(() => left.group?.hasAttribute("split-view-group"), 5000);
  // Pinned, so the split comes back after the restart whatever Zen's
  // setting for temporary tabs.
  for (const tab of [left, right]) gBrowser.pinTab(tab);
  await until(() => left.group?.hasAttribute("split-view-group"), 5000);
  const on = LimaSplitScroll.toggle(left);
  await wait(300);
  return { on, remembered: JSON.parse(Services.prefs.getStringPref("lima.splitScroll.together", "[]")).includes(left.group.id) };
});
"""

AFTER = COMMON + r"""
run(async () => {
  const { LimaSplitScroll } = ChromeUtils.importESModule("resource://lima/LimaSplitScroll.sys.mjs");
  const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");
  await SessionStore.promiseAllWindowsRestored;
  let left = null;
  await until(() => (left = gBrowser.tabs.find(tab => tab.label === "Left" || /\/left\?/.test(tab.linkedBrowser?.currentURI?.spec ?? "")
    || /\/left\?/.test(SessionStore.getLazyTabValue?.(tab, "url") ?? ""))) && LimaSplitScroll.splitOf(left), 10000).catch(() => {});
  await until(() => LimaSplitScroll.isOn(left), 5000).catch(() => {});
  const split = !!LimaSplitScroll.splitOf(left);
  const on = LimaSplitScroll.isOn(left);
  const attr = !!left?.group?.hasAttribute("lima-scroll-together");
  const off = split ? LimaSplitScroll.toggle(left, false) : null;
  return { found: !!left, split, on, off, attr,
    remembered: Services.prefs.getStringPref("lima.splitScroll.together", "[]") };
});
"""

STILL_OFF = COMMON + r"""
run(async () => {
  const { LimaSplitScroll } = ChromeUtils.importESModule("resource://lima/LimaSplitScroll.sys.mjs");
  const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");
  await SessionStore.promiseAllWindowsRestored;
  let left = null;
  await until(() => (left = gBrowser.tabs.find(tab => LimaSplitScroll.splitOf(tab))), 10000).catch(() => {});
  await wait(800);
  return { split: !!left, on: left ? LimaSplitScroll.isOn(left) : null };
});
"""


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-scroll-restart-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        root = Path(folder)
        lima = Lima(app, root)
        try:
            lima.start()
            run_script(lima.send, "chrome", SETUP, [origin])
            before = run_script(lima.send, "chrome", SPLIT, [origin])
            if before != {"on": True, "remembered": True}:
                raise RuntimeError(f"Scroll Together wasn't remembered: {before}")
            lima.quit()
            lima.start()
            after = run_script(lima.send, "chrome", AFTER, [origin])
            if not (after.get("split") and after.get("on") is True and after.get("attr") and after.get("off") is False and after.get("remembered") == "[]"):
                raise RuntimeError(f"Scroll Together didn't come back after a restart: {after}")
            lima.quit()
            lima.start()
            off = run_script(lima.send, "chrome", STILL_OFF, [origin])
            if off != {"split": True, "on": False}:
                raise RuntimeError(f"Scroll Together turned off came back on: {off}")
            print(json.dumps({"before": before, "after": after, "off": off}))
            print("Scroll Together is remembered across restarts.")
        except Exception:
            if (root / "browser.log").exists():
                sys.stderr.write((root / "browser.log").read_text(errors="replace")[-6000:])
            raise
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
