#!/usr/bin/env python3
"""The download visual (round 8, D1) in a packaged Lima, against a local
HTTP server that sends files slowly:

- while a file comes in, the Downloads button wears a progress ring whose
  arc follows the bytes, with the percentage inside in tabular numerals;
- ⌘J opens Lima's Downloads panel (not the Library window): each row has the
  file's own icon, its name (cut in the middle so the extension stays), one
  line of size, speed and time left, and Cancel; a finished row has Open,
  Show in Finder and Remove, and drags out as the file itself;
- when the last file finishes, the ring closes, a lime tick takes the
  arrow's place, and the arrow comes back aimed toward where the file went;
  a canceled file never shows the tick, and its row offers Retry;
- the button takes the form of its place: moved to the toolbar it is the
  toolbar's button size, and its finished arrow aims down toward the dock;
- under Reduce Motion the states change with nothing moving, spinning or
  scaling.

Screenshots of the ring, the panel and the tick in light and dark go to
build/downloads-visual/ for a person to look at.

  python3 browser/tests/downloads_visual.py build/Lima.app
"""
import base64
import http.server
import json
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima, run_script
from browser_parity import COMMON

ROOT = Path(__file__).resolve().parents[2]
SHOTS = ROOT / "build" / "downloads-visual"


class Files(http.server.BaseHTTPRequestHandler):
    """/slow/<bytes>/<name> sends 16 KB every 40 ms; /fast/<bytes>/<name> at once."""

    def do_GET(self):
        parts = self.path.split("/")
        if len(parts) < 4 or parts[1] not in ("slow", "fast"):
            self.send_response(404)
            self.end_headers()
            return
        size, name = int(parts[2]), parts[3]
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(size))
        self.send_header("Content-Disposition", f'attachment; filename="{name}"')
        self.end_headers()
        sent, chunk = 0, b"l" * 16384
        try:
            while sent < size:
                part = chunk[:min(len(chunk), size - sent)]
                self.wfile.write(part)
                sent += len(part)
                if parts[1] == "slow":
                    time.sleep(0.04)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, *_):
        pass


PRELUDE = COMMON + r"""
const args = arguments[0];
const T = (window.limaTest ??= {});
const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
const { LimaCustomizeDrag } = ChromeUtils.importESModule("resource://lima/LimaCustomizeDrag.sys.mjs");
const listed = Downloads.getList(Downloads.PUBLIC);
const button = () => document.getElementById("lima-downloads");
const panel = document.querySelector(".lima-downloads-panel");
const get = async (kind, bytes, name) => {
  const download = await Downloads.createDownload({ source: `${args.base}/${kind}/${bytes}/${name}`, target: PathUtils.join(args.dir, name) });
  await (await listed).add(download);
  download.start().catch(() => {});
  return download;
};
const style = (node, prop) => node ? getComputedStyle(node).getPropertyValue(prop) : null;
const row = () => [...panel.querySelectorAll(".lima-download")].find(node => node.querySelector(".lima-download-name").dataset.name?.startsWith("Quarterly"));
"""

# Each phase is one chrome script; the screenshot named with it is taken
# just before it runs (so it shows what the phase before left on screen).
PHASES = [
    (None, r"""
run(async () => {
  await ready();
  const out = {};
  await IOUtils.makeDirectory(args.dir, { createAncestors: true });
  Services.prefs.setIntPref("browser.download.folderList", 2);
  Services.prefs.setStringPref("browser.download.dir", args.dir);
  Services.prefs.setBoolPref("browser.download.useDownloadDir", true);
  Services.prefs.setIntPref("ui.prefersReducedMotion", 0);
  const search = document.getElementById("lima-search-input");
  if (search?.checkVisibility?.()) search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  // The empty panel: the "l." mark and one line.
  window.limaDownloads.toggle(true);
  await wait(300);
  const empty = panel.querySelector(".lima-downloads-empty");
  out.empty = { shown: !empty.hidden, mark: style(empty.querySelector(".lima-empty-glyph"), "mask-image").includes("icons/lima.svg"), text: empty.textContent };
  window.limaDownloads.toggle(false);
  // A slow file: the ring and the percentage.
  T.slow = await get("slow", 3_000_000, "Quarterly-report-for-the-board-final-version-2.pdf");
  const b = button();
  await until(() => b.dataset.state === "counting" && /^\d+$/.test(b.querySelector(".lima-download-percent").textContent), 10000);
  const bar = b.querySelector(".lima-download-ring-bar");
  const arc = () => Number(bar.getAttribute("stroke-dasharray").split(" ")[0]);
  const firstArc = arc();
  await until(() => arc() > firstArc + 2, 8000);
  const percent = b.querySelector(".lima-download-percent");
  out.ring = { state: b.dataset.state, ringShown: !b.querySelector(".lima-download-ring").hidden, firstArc, laterArc: arc(),
    percent: percent.textContent, tabular: style(percent, "font-variant-numeric"), opacity: style(percent, "opacity"),
    arrowHidden: style(b.querySelector(".lima-download-arrow"), "opacity") === "0", label: b.getAttribute("aria-label") };
  await wait(150);
  return out;
});
"""),
    ("ring", r"""
run(async () => {
  const out = {};
  // ⌘J opens Lima's panel.
  press("j", ["meta"]);
  await until(() => window.limaDownloads.open, 3000);
  await until(() => /left|B\/s/.test(row()?.querySelector(".lima-download-status").textContent ?? ""), 8000);
  await wait(500);
  const running = row();
  const name = running.querySelector(".lima-download-name");
  out.panel = { opened: window.limaDownloads.open, library: Services.wm.getMostRecentWindow("Places:Organizer") !== null,
    icon: running.querySelector(".lima-download-file")?.src ?? "", name: name.textContent, fullName: name.dataset.name,
    fits: name.scrollWidth <= name.clientWidth, status: running.querySelector(".lima-download-status").textContent, left: running.querySelector(".lima-download-left").textContent,
    tabular: style(running.querySelector(".lima-download-status"), "font-variant-numeric"),
    actions: [...running.querySelectorAll(".lima-download-action")].map(node => node.getAttribute("aria-label")),
    summary: panel.querySelector(".lima-downloads-summary").textContent };
  return out;
});
"""),
    ("panel", r"""
run(async () => {
  const out = {};
  const b = button();
  window.limaDownloads.toggle(false);
  // Done: the ring closes, the tick, then the arrow aimed at the file.
  await until(() => T.slow.succeeded, 60000);
  await until(() => b.dataset.state === "done", 3000);
  await wait(500);
  const tick = b.querySelector(".lima-download-tick");
  out.done = { state: b.dataset.state, tick: style(tick, "opacity"), arrow: style(b.querySelector(".lima-download-arrow"), "opacity") };
  return out;
});
"""),
    ("done", r"""
run(async () => {
  const out = {};
  const b = button();
  await until(() => b.dataset.state === "aimed", 3000);
  await wait(250);
  out.aimed = { state: b.dataset.state, arrow: style(b.querySelector(".lima-download-arrow"), "opacity") };
  window.limaDownloads.toggle(true);
  await wait(400);
  const finished = row();
  out.finished = { state: finished.dataset.state, actions: [...finished.querySelectorAll(".lima-download-action")].map(node => node.getAttribute("aria-label")),
    icon: finished.querySelector(".lima-download-file")?.src ?? "" };
  // Dragged out, it's the file itself.
  const transfer = new DataTransfer();
  finished.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  out.dragOut = { types: [...transfer.types], uri: transfer.getData("text/uri-list"), lifted: finished.hasAttribute("lima-lifted") };
  finished.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: transfer }));
  window.limaDownloads.toggle(false);
  // A canceled file stops without the tick.
  await until(() => b.dataset.state === "idle", 4000);
  const canceled = await get("slow", 3_000_000, "canceled.bin");
  await until(() => b.hasAttribute("data-active"), 5000);
  await wait(300);
  await canceled.cancel();
  await wait(300);
  out.canceled = { state: b.dataset.state };
  // Its row offers Retry, which picks up where it stopped.
  window.limaDownloads.toggle(true);
  await wait(400);
  const stopped = [...panel.querySelectorAll(".lima-download")].find(node => node.querySelector(".lima-download-name").dataset.name?.startsWith("canceled"));
  out.canceled.actions = stopped ? [...stopped.querySelectorAll(".lima-download-action")].map(node => node.getAttribute("aria-label")) : [];
  window.limaDownloads.toggle(false);
  await wait(300);
  // In the toolbar it's a toolbar button, and the finished arrow aims at the
  // dock. (At 1x, so the toolbar has room and nothing overflows.)
  Services.prefs.setCharPref("layout.css.devPixelsPerPx", "1");
  await wait(300);
  LimaCustomizeDrag.move(window, "downloads", "toolbar");
  await until(() => button()?.closest("#nav-bar"), 3000);
  const moved = button();
  out.toolbar = { inToolbar: Boolean(moved.closest("#nav-bar")), width: moved.getBoundingClientRect().width,
    radius: style(moved, "border-radius"), glyph: moved.querySelector(".lima-download-arrow").getBoundingClientRect().width };
  const quick = await get("slow", 600_000, "toolbar.txt");
  await until(() => quick.succeeded, 30000);
  await until(() => moved.dataset.state === "aimed", 5000);
  out.toolbar.aim = moved.style.getPropertyValue("--lima-download-aim");
  out.toolbar.rotate = style(moved.querySelector(".lima-download-arrow"), "rotate");
  LimaCustomizeDrag.move(window, "downloads", "bar");
  await until(() => button()?.closest(".lima-dock-rail"), 3000);
  Services.prefs.setCharPref("layout.css.devPixelsPerPx", "2");
  // Reduce Motion: nothing in the button moves.
  Services.prefs.setIntPref("ui.prefersReducedMotion", 1);
  await wait(300);
  const still = button();
  const moving = new Set();
  const sample = () => {
    for (const animation of still.getAnimations({ subtree: true })) {
      const keys = animation.transitionProperty ? [animation.transitionProperty]
        : (animation.effect?.getKeyframes?.() ?? []).flatMap(frame => Object.keys(frame));
      if (keys.some(key => /^(transform|translate|scale|rotate)/.test(key)) && (animation.effect?.getComputedTiming().duration ?? 0) > 20) moving.add(keys.join(","));
    }
  };
  const calm = await get("slow", 600_000, "calm.txt");
  for (const end = Date.now() + 25000; Date.now() < end && !(calm.succeeded && still.dataset.state === "aimed"); await wait(16)) sample();
  out.reduced = { moving: [...moving], reachedDone: calm.succeeded, state: still.dataset.state,
    spinning: style(still.querySelector(".lima-download-ring-svg"), "animation-name") };
  Services.prefs.setIntPref("ui.prefersReducedMotion", 0);
  return out;
});
"""),
]


def check(failures, ok, message):
    print(("ok   " if ok else "FAIL ") + message)
    if not ok:
        failures.append(message)




def run_theme(app, theme, base, folder):
    root = Path(folder) / theme
    root.mkdir()
    lima = Lima(app, root)
    try:
        lima.start()
        lima.run(f'const d = arguments[arguments.length - 1]; Services.prefs.setStringPref("lima.theme", "{theme}"); '
                 'Services.prefs.setCharPref("layout.css.devPixelsPerPx", "2"); d(true);')
        SHOTS.mkdir(parents=True, exist_ok=True)
        out = {}
        for shot, body in PHASES:
            if shot:
                png = lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
                (SHOTS / f"{shot}-{theme}.png").write_bytes(base64.b64decode(png))
            part = run_script(lima.send, "chrome", PRELUDE + body, [{"base": base, "dir": str(root / "downloads")}])
            print(json.dumps(part, indent=2))
            if not isinstance(part, dict) or "error" in part:
                raise RuntimeError(part)
            out.update(part)
        return out
    finally:
        if getattr(lima, "process", None) is not None:
            lima.shut_down()


def main(app):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Files)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    failures = []
    with tempfile.TemporaryDirectory(prefix="lima-downloads-visual-", dir="/tmp") as folder:
        for theme in ("light", "dark"):
            out = run_theme(app, theme, base, folder)
            tag = f"[{theme}] "
            check(failures, out["empty"]["shown"] and out["empty"]["mark"], tag + "an empty panel shows the l. mark and one line")
            ring = out["ring"]
            check(failures, ring["state"] == "counting" and ring["ringShown"], tag + "a file coming in shows the progress ring")
            check(failures, ring["laterArc"] > ring["firstArc"], tag + f"the ring's arc grows with the bytes ({ring['firstArc']} → {ring['laterArc']})")
            check(failures, ring["percent"].isdigit() and "tabular-nums" in ring["tabular"] and ring["opacity"] == "1" and ring["arrowHidden"],
                  tag + f"the percentage sits inside the ring in tabular numerals ({ring['percent']}, {ring['tabular']})")
            check(failures, "%" in ring["label"], tag + f"the button says how far along it is ({ring['label']})")
            panel = out["panel"]
            check(failures, panel["opened"] and not panel["library"], tag + "⌘J opens Lima's Downloads panel, not the Library")
            check(failures, panel["icon"].startswith("moz-icon://"), tag + "each row shows the file's icon")
            check(failures, panel["fits"] and panel["name"].endswith(".pdf") and "…" in panel["name"],
                  tag + f"a long name is cut in the middle and keeps its extension ({panel['name']})")
            check(failures, "/" in panel["status"] and "B/s" in panel["status"] and ("left" in panel["left"] or "Almost" in panel["left"])
                  and "tabular-nums" in panel["tabular"], tag + f"a running row shows size, speed and time left ({panel['status']})")
            check(failures, "Cancel" in panel["actions"], tag + "a running row can be canceled")
            check(failures, "file" in panel["summary"] and "B/s" in panel["summary"], tag + f"the panel's header sums up what's coming in ({panel['summary']})")
            done = out["done"]
            check(failures, done["state"] == "done" and done["tick"] == "1" and done["arrow"] == "0", tag + "a finished file shows the tick in the arrow's place")
            check(failures, out["aimed"]["state"] == "aimed" and out["aimed"]["arrow"] == "1", tag + "then the arrow comes back")
            finished = out["finished"]
            check(failures, finished["state"] == "done" and {"Open", "Show in Finder", "Remove from list"} <= set(finished["actions"]),
                  tag + f"a finished row can be opened, shown in Finder and removed ({finished['actions']})")
            check(failures, finished["icon"].startswith("moz-icon:") and "file:" in finished["icon"], tag + "a finished row shows the file's own icon from disk")
            drag = out["dragOut"]
            check(failures, "Files" in drag["types"] and drag["uri"].startswith("file:") and drag["lifted"],
                  tag + "a finished row drags out as the file itself")
            check(failures, out["canceled"]["state"] == "idle", tag + f"a canceled file stops without the tick ({out['canceled']})")
            check(failures, "Retry" in out["canceled"].get("actions", []), tag + f"a canceled file's row offers Retry ({out['canceled']})")
            toolbar = out["toolbar"]
            check(failures, toolbar["inToolbar"] and toolbar["width"] >= 28 and toolbar["glyph"] == 16,
                  tag + f"in the toolbar the button takes the toolbar's form ({toolbar})")
            check(failures, toolbar["aim"].endswith("deg") and int(float(toolbar["aim"][:-3])) > 0,
                  tag + f"in the toolbar the finished arrow aims down toward the dock ({toolbar['aim']})")
            reduced = out["reduced"]
            check(failures, reduced["reachedDone"] and not reduced["moving"] and reduced["spinning"] in ("none", ""),
                  tag + f"under Reduce Motion nothing in the button moves ({reduced})")
    server.shutdown()
    print(f"screenshots: {SHOTS}")
    if failures:
        print("\n".join(["", "Failed:"] + failures))
        sys.exit(1)
    print("downloads visual: all checks passed")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
