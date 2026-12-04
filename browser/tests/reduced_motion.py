#!/usr/bin/env python3
"""Reduce Motion: with macOS's Reduce Motion on, nothing in Lima's chrome
moves, spins or scales while you use it. Fades are allowed.

The test turns Reduce Motion on (ui.prefersReducedMotion), then opens tabs,
uses Clear All and its Undo, Cleanup, a toast, Lima Search, the downloads
panel and a folder, and samples every running animation and transition in
the window. Any that changes transform, translate, scale, rotate or a
position or size and lasts longer than a frame fails. With Reduce Motion off,
the same actions must animate (so the check can see motion at all).

  python3 browser/tests/reduced_motion.py build/Lima.app
"""
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima, run_script
from browser_parity import COMMON

SCENARIO = COMMON + r"""
const [REDUCE] = arguments;
run(async () => {
  await ready();
  Services.prefs.setIntPref("ui.prefersReducedMotion", REDUCE ? 1 : 0);
  await wait(400);
  const MOVING = /^(transform|translate|scale|rotate|left|right|top|bottom|inset|margin|width|height|block-size|inline-size|max-height|grid-template-rows|offset)/;
  const moving = new Map();
  const sample = () => {
    for (const animation of document.getAnimations()) {
      const timing = animation.effect?.getComputedTiming?.() ?? {};
      if (!(timing.duration > 20)) continue;
      const target = animation.effect?.target;
      // Page content and Zen's own startup aren't Lima's chrome.
      if (!target || target.closest?.("browser, #tabbrowser-tabpanels")) continue;
      let props = [];
      if (animation.transitionProperty) props = [animation.transitionProperty];
      else props = (animation.effect.getKeyframes?.() ?? []).flatMap(frame => Object.keys(frame)).filter(key => !["offset", "easing", "composite", "computedOffset"].includes(key));
      const bad = props.filter(prop => MOVING.test(prop.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)));
      if (!bad.length) continue;
      const where = target.id ? `#${target.id}` : `${target.localName}.${[...target.classList ?? []].slice(0, 2).join(".")}`;
      moving.set(`${phase}: ${where} ${animation.animationName ?? animation.transitionProperty ?? ""} ${bad.join(",")}`, timing.duration);
    }
  };
  let phase = "tabs";
  const watch = async ms => { for (const end = Date.now() + ms; Date.now() < end; await wait(16)) sample(); };
  const space = gZenWorkspaces.activeWorkspace;
  const open = url => { const tab = gBrowser.addTrustedTab(url); tab.setAttribute("zen-workspace-id", space); return tab; };
  const tabs = ["about:robots", "about:mozilla", "about:license", "about:robots#2", "about:mozilla#2"].map(open);
  await watch(800);
  // Clear All, then Undo.
  phase = "clear all"; window.limaClearTemporaryTabs?.();
  await watch(1200);
  phase = "undo"; document.querySelector("#lima-toasts .lima-toast-undo")?.click();
  await watch(1200);
  // Cleanup.
  phase = "cleanup"; window.limaCleanUpTabs?.();
  await watch(1200);
  for (const node of document.querySelectorAll("#lima-toasts > .lima-toast")) node.remove();
  // A toast.
  const { showToast } = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
  phase = "toast"; showToast(window, { title: "Saved", detail: "to Notebook", undo: () => {} });
  await watch(900);
  // Lima Search.
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  phase = "search"; LimaSearchPanel.open(window, "");
  await watch(900);
  press("Escape");
  await watch(600);
  // Downloads panel.
  document.getElementById("lima-downloads")?.click();
  await watch(700);
  document.getElementById("lima-downloads")?.click();
  // A folder that opens and closes.
  phase = "new folder"; const folder = gZenFolders.createFolder([open("about:license#f")], { label: "Motion", workspaceId: space });
  await watch(700);
  phase = "collapse"; folder.collapsed = true;
  await watch(700);
  phase = "expand"; folder.collapsed = false;
  await watch(700);
  Services.prefs.clearUserPref("ui.prefersReducedMotion");
  return Object.fromEntries(moving);
});
"""


def main(app):
    results = {}
    for reduce in (True, False):
        with tempfile.TemporaryDirectory(prefix="lima-reduced-motion-", dir="/tmp") as folder:
            lima = Lima(app, Path(folder))
            try:
                lima.start()
                lima.send("WebDriver:SetWindowRect", {"width": 1200, "height": 800})
                results["reduce" if reduce else "normal"] = run_script(lima.send, "chrome", SCENARIO, [reduce])
            finally:
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()
    print(json.dumps(results, indent=1))
    if not isinstance(results["normal"], dict) or "error" in results["normal"] or not results["normal"]:
        raise RuntimeError(f"no motion seen with Reduce Motion off, so the check can't see any: {results['normal']}")
    if results["reduce"]:
        raise RuntimeError(f"things moved with Reduce Motion on: {results['reduce']}")
    print(f"Nothing moved with Reduce Motion on ({len(results['normal'])} kinds of motion seen with it off).")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
