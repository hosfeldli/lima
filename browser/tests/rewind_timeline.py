#!/usr/bin/env python3
"""Browsing Rewind's timeline in the packaged browser, with an isolated profile.

Checks that a page's picture is taken once it has been on screen, kept when
its tab closes, still shown after a restart, that the timeline restores a
page and moves by keyboard, that clearing History deletes the pictures, and
measures how fast the timeline opens with 10,000 entries (budget: 150 ms on the reference Mac, scaled like perf_budgets.py).

    python3 browser/tests/rewind_timeline.py build/Lima.app [screenshot-dir]
"""
import base64
import http.server
import json
from pathlib import Path
import statistics
import sys
import tempfile
import threading

from lima_fixture import Lima
from perf_budgets import CALIBRATE, CHROME_REFERENCE_CALIBRATION_MS
from source_smoke import run_script

PAGES = {
    "harbor": ("Harbor Schedule", "#1f5f8b", "#f2c14e"),
    "garden": ("Garden Notes", "#2f6b3a", "#e8d9b0"),
    "orbit": ("Orbit Planner", "#4a2f6b", "#f08a5d"),
}


class Pages(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        name = self.path.strip("/").split("?")[0]
        title, ground, block = PAGES.get(name, ("Page", "#444", "#ccc"))
        body = (f"<!doctype html><title>{title}</title><body style='margin:0;background:{ground};font:48px sans-serif;color:white'>"
                f"<h1 style='margin:40px'>{title}</h1><div style='margin:40px;height:300px;background:{block}'></div></body>").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


CHROME = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const media = items => LimaBridge.request("browsing.media", { items });
(async () => {
  await gZenWorkspaces.promiseInitialized;
  for (let tries = 0; tries < 80 && !window.limaRewind; tries++) await wait(100);
  BODY
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

CAPTURE = """
// Pictures pause on battery (LimaPower); this check is about taking them,
// whatever the Mac running it is plugged into.
Services.prefs.setBoolPref("lima.power.saveOnBattery", false);
const principal = Services.scriptSecurityManager.getSystemPrincipal();
const opened = [];
for (const name of ["harbor", "garden", "orbit"]) {
  const tab = gBrowser.addTab(args.base + name, { triggeringPrincipal: principal });
  tab.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
  gBrowser.selectedTab = tab;
  for (let i = 0; i < 50 && (tab.hasAttribute("busy") || tabURL(tab) !== args.base + name); i++) await wait(100);
  // On screen for a few seconds: its picture is taken and kept for History.
  await wait(3800);
  opened.push(tab);
}
const pageUrl = args.base + "harbor";
const page = await media([{ key: "p", url: pageUrl }]);
const closing = opened[1];
const closedUrl = tabURL(closing);
gBrowser.removeTab(closing, { animate: false });
let entry = null;
for (let i = 0; i < 40 && !entry; i++) {
  await wait(150);
  entry = (await LimaBridge.request("browsing.list", { limit: 20 })).find(item => item.url === closedUrl);
}
const closed = entry ? await media([{ key: "c", id: entry.id }]) : {};
return { pageThumb: !!page.p?.thumbnail?.startsWith("data:image/webp"), id: entry?.id ?? null, closedUrl,
  closedThumb: closed.c?.thumbnail?.length ?? 0, inline: entry?.thumbnail ?? null };
"""

AFTER_RESTART = """
const closed = await media([{ key: "c", id: args.id }]);
return { closedThumb: closed.c?.thumbnail?.length ?? 0 };
"""

# 6,000 History visits and 4,000 Rewind records, over the last 25 days.
SEED = """
const now = Date.now(), span = 25 * 86400000;
const places = [];
for (let i = 0; i < 6000; i++) {
  const date = new Date(now - 60000 - Math.floor(i * span / 6000));
  places.push({ url: `https://site${i % 240}.example/page/${i}`, title: `History page ${i}`, visits: [{ date, transition: PlacesUtils.history.TRANSITIONS.LINK }] });
}
for (let i = 0; i < places.length; i += 1000) await PlacesUtils.history.insertMany(places.slice(i, i + 1000));
const reasons = ["closed", "clear", "archive", "closed", "folder"];
for (let batch = 0; batch < 20; batch++) {
  const entries = [];
  for (let j = 0; j < 200; j++) {
    const i = batch * 200 + j;
    entries.push({ id: `seed-${i}`, url: `https://closed${i % 180}.example/tab/${i}`, title: `Closed tab ${i}`, at: now - 90000 - Math.floor(i * span / 4000),
      reason: reasons[i % reasons.length], groupId: i % 5 === 1 ? `batch-${Math.floor(i / 25)}` : null, folder: i % 5 === 4 ? "Research" : null });
  }
  await LimaBridge.request("browsing.record", { entries });
}
const { LimaBrowsingRewind } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
const timings = {};
for (let round = 0; round < 4; round++) {
  let start = performance.now();
  const db = await PlacesUtils.promiseDBConnection();
  await db.executeCached("SELECT 1");
  start = performance.now();
  const all = await LimaBrowsingRewind.timeline(window, { limit: 10000 });
  timings.parentMs = Math.round(performance.now() - start);
  start = performance.now();
  await LimaBridge.request("browsing.timeline", { limit: 4000 });
  timings.runtimeMs = Math.round(performance.now() - start);
  timings.entries = all.entries.length;
}
return { records: (await LimaBridge.request("browsing.thumbnails.usage")).entries, timings };
"""

CLEAR_HISTORY = """
await PlacesUtils.history.clear();
let left = null, usage = null;
for (let i = 0; i < 40; i++) {
  await wait(150);
  left = (await LimaBridge.request("browsing.list", { limit: 10 })).length;
  usage = await LimaBridge.request("browsing.thumbnails.usage");
  if (!left && !usage.count) break;
}
const still = await media([{ key: "c", id: args.id }, { key: "p", url: args.pageUrl }]);
return { left, pictures: usage.count, closed: !!still.c?.thumbnail, page: !!still.p?.thumbnail };
"""

CONTENT = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const root = document.documentElement;
(async () => { BODY })().then(done, error => done({ error: String(error) }));
"""

WAIT_READY = """
for (let i = 0; i < 200 && root.dataset.rewind !== "complete" && root.dataset.rewind !== "error"; i++) await wait(25);
return { state: root.dataset.rewind, firstPaint: Number(root.dataset.rewindFirstPaint), fromLoad: Number(root.dataset.rewindFirstPaintFromLoad), loadedFromLoad: Number(root.dataset.rewindLoadedFromLoad),
  loaded: Number(root.dataset.rewindLoaded), entries: Number(root.dataset.rewindEntries), sessions: document.querySelectorAll(".rw-session").length };
"""

FIND_PICTURE = """
for (let i = 0; i < 80; i++) {
  const node = document.querySelector(`.rw-thumb[data-media="r${args.id}"] img`);
  if (node?.complete && node.naturalWidth) return { shown: true, width: node.naturalWidth };
  await wait(100);
}
return { shown: false, sessions: document.querySelectorAll(".rw-session").length, media: [...document.querySelectorAll("[data-media]")].slice(0, 8).map(node => node.dataset.media) };
"""

OPEN_FIRST = """
const toggle = document.querySelector(".rw-toggle");
toggle.focus();
toggle.click();
for (let i = 0; i < 40 && !document.querySelector(".rw-card"); i++) await wait(50);
for (let i = 0; i < 40 && document.querySelectorAll(".rw-card .rw-thumb.loaded").length < 2; i++) await wait(100);
await wait(300);
const card = document.querySelector(".rw-card"), thumb = card?.querySelector(".rw-thumb");
// The picture sits inside its card, above the title.
const inside = !!card && thumb.getBoundingClientRect().top >= card.getBoundingClientRect().top - 1 &&
  card.querySelector(".rw-card-text").getBoundingClientRect().top >= thumb.getBoundingClientRect().bottom;
return { cards: document.querySelectorAll(".rw-card").length, inside };
"""

FOCUS_STATE = """
await wait(80);
const active = document.activeElement;
return { card: active?.classList.contains("rw-card"), toggle: active?.classList.contains("rw-toggle"), label: active?.getAttribute("aria-label") };
"""

CLICK_CARD = """
const card = document.querySelector(`.rw-card [data-media="r${args.id}"]`)?.closest(".rw-card");
if (!card) return { clicked: false };
card.click();
return { clicked: true };
"""

# A Lima page's toast is the window's (LimaToast).
TOAST = """
for (let i = 0; i < 40 && !document.getElementById("lima-action-notice"); i++) await wait(50);
await wait(300);
return { toast: document.getElementById("lima-action-notice")?.textContent ?? null };
"""

TABS_WITH = """
for (let i = 0; i < 40; i++) {
  if ([...gBrowser.tabs].some(tab => tabURL(tab) === args.url && !tab.closing)) return { open: true };
  await wait(100);
}
return { open: false };
"""


def main(app, shots=None):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}/"
    failures = []

    def check(condition, message):
        if not condition:
            failures.append(message)

    with tempfile.TemporaryDirectory(prefix="lima-rewind-qa-", dir="/tmp") as directory:
        root = Path(directory)
        lima = Lima(app, root)

        def chrome(body, **args):
            result = run_script(lima.send, "chrome", CHROME.replace("BODY", body), [args])
            if isinstance(result, dict) and result.get("error"):
                raise RuntimeError(result)
            return result

        def content(body, **args):
            lima.send("Marionette:SetContext", {"value": "content"})
            result = lima.send("WebDriver:ExecuteAsyncScript", {"script": CONTENT.replace("BODY", body), "args": [args], "newSandbox": True})["value"]
            if isinstance(result, dict) and result.get("error"):
                raise RuntimeError(result)
            return result

        def navigate(url):
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": url})

        def keys(*names):
            codes = {"ArrowDown": "", "ArrowUp": "", "ArrowRight": "", "ArrowLeft": ""}
            actions = []
            for name in names:
                actions += [{"type": "keyDown", "value": codes[name]}, {"type": "keyUp", "value": codes[name]}]
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "keyboard", "actions": actions}]})
            lima.send("WebDriver:ReleaseActions", {})

        def theme(value):
            lima.run('const done = arguments[arguments.length - 1]; const value = arguments[0];'
                     'if (value) Services.prefs.setStringPref("lima.theme", value); else Services.prefs.clearUserPref("lima.theme"); done(true);'
                     .replace("arguments[0]", json.dumps(value)))

        def screenshot(name):
            if not shots:
                return
            lima.send("Marionette:SetContext", {"value": "content"})
            data = lima.send("WebDriver:TakeScreenshot", {"full": False, "hash": False})["value"]
            Path(shots).mkdir(parents=True, exist_ok=True)
            (Path(shots) / f"{name}.png").write_bytes(base64.b64decode(data))

        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 860})
            captured = chrome(CAPTURE, base=base)
            check(captured.get("pageThumb"), f"no History picture after the page was on screen: {captured}")
            check(captured.get("id") and captured.get("closedThumb", 0) > 1000, f"the closed tab kept no picture: {captured}")
            check(captured.get("inline") is None, "the record still carries its picture inline")

            lima.quit()
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 860})
            kept = chrome(AFTER_RESTART, id=captured.get("id"))
            check(kept.get("closedThumb", 0) > 1000, f"the picture didn't survive a restart: {kept}")
            navigate("about:lima?view=rewind")
            ready = content(WAIT_READY)
            check(ready.get("state") == "complete", f"the timeline didn't load: {ready}")
            shown = content(FIND_PICTURE, id=captured.get("id"))
            check(shown.get("shown"), f"the timeline didn't show the kept picture after a restart: {shown}")
            if shots:
                theme("light")
                navigate("about:lima?view=rewind")
                content(WAIT_READY)
                content(FIND_PICTURE, id=captured.get("id"))
                screenshot("rewind-light")
            opened = content(OPEN_FIRST)
            check(opened.get("cards", 0) >= 2 and opened.get("inside"), f"the session didn't open into cards: {opened}")
            screenshot("rewind-light-open")
            keys("ArrowDown")
            card = content(FOCUS_STATE)
            check(card.get("card"), f"↓ from a session didn't reach its first card: {card}")
            keys("ArrowUp")
            header = content(FOCUS_STATE)
            check(header.get("toggle"), f"↑ from the first card didn't return to the session: {header}")
            clicked = content(CLICK_CARD, id=captured.get("id"))
            clicked.update(chrome(TOAST))
            check(clicked.get("clicked") and "Restored" in (clicked.get("toast") or ""), f"restoring a card failed: {clicked}")
            reopened = chrome(TABS_WITH, url=captured.get("closedUrl"))
            check(reopened.get("open"), "the restored page didn't open")

            if shots:
                theme("dark")
                navigate("about:lima?view=rewind")
                content(WAIT_READY)
                content(FIND_PICTURE, id=captured.get("id"))
                screenshot("rewind-dark")
                content(OPEN_FIRST)
                screenshot("rewind-dark-open")
                theme(None)

            # Opening with 10,000 entries.
            seeded = chrome(SEED)
            samples = []
            for _ in range(6):
                navigate("about:blank")
                navigate("about:lima?view=rewind")
                samples.append(content(WAIT_READY))
            samples = samples[1:]
            if any(not isinstance(sample.get("firstPaint"), (int, float)) or not isinstance(sample.get("fromLoad"), (int, float)) for sample in samples):
                raise RuntimeError(f"The timeline didn't report its timings: {samples}")
            first = statistics.median(sample["firstPaint"] for sample in samples)
            loaded = statistics.median(sample["loaded"] for sample in samples)
            from_load = statistics.median(sample["fromLoad"] for sample in samples)
            loaded_from_load = statistics.median(sample["loadedFromLoad"] for sample in samples)
            benchmark = {"records": seeded.get("records"), "browserSide": seeded.get("timings"), "entries": samples[-1].get("entries"), "firstPaintMs": first,
                         "firstPaintFromNavigationMs": from_load, "allEntriesMs": loaded, "allEntriesFromNavigationMs": loaded_from_load, "samples": samples}
            if shots:
                for mode in ("light", "dark"):
                    theme(mode)
                    navigate("about:lima?view=rewind")
                    content(WAIT_READY)
                    content("await wait(400); return true;")
                    screenshot(f"rewind-busy-{mode}")
                    content(OPEN_FIRST)
                    screenshot(f"rewind-busy-{mode}-open")
                theme(None)
            check(samples[-1].get("entries", 0) >= 10_000, f"the timeline didn't load 10,000 entries: {benchmark}")
            # From the tab starting to load to every one of the 10,000 entries laid out.
            # 150 ms on the reference Mac, scaled like perf_budgets.py on a slower or busier one.
            scale = max(1.0, run_script(lima.send, "chrome", "const done = arguments[arguments.length - 1]; done((() => {" + CALIBRATE + "})());", [])
                        / CHROME_REFERENCE_CALIBRATION_MS)
            check(loaded_from_load < 150 * scale,
                  f"the timeline took {loaded_from_load} ms to open with 10,000 entries (budget {round(150 * scale)} ms)")

            cleared = chrome(CLEAR_HISTORY, id=captured.get("id"), pageUrl=base + "harbor")
            check(cleared == {"left": 0, "pictures": 0, "closed": False, "page": False}, f"Clear History left Rewind data: {cleared}")

            print(json.dumps({"captured": captured, "afterRestart": kept, "shown": shown, "benchmark": {k: v for k, v in benchmark.items() if k != "samples"},
                              "clearHistory": cleared}, indent=2))
            if failures:
                raise RuntimeError("\n".join(failures))
        except Exception:
            if (root / "browser.log").exists():
                sys.stderr.write((root / "browser.log").read_text(errors="replace")[-6000:])
            raise
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
