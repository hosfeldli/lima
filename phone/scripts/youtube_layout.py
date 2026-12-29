#!/usr/bin/env python3
"""Measures a video's page in Lima on a simulator, with the real YouTube:
phone/scripts/youtube_layout.py <simulator>. Build and install first (make phone).

YouTube's own top bar is hidden, so nothing may leave room for it: the video is at the
very top, and the filters over the list and the comments panel start where it ends. The
filters only show signed in, so a stand-in with YouTube's own names is measured.
"""
import json, pathlib, sys, time

sys.path.insert(0, str(pathlib.Path(__file__).parent))
from car_matrix import BUNNY, Phone

MEASURE = """(() => {
  const box = el => { const r = el.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; };
  const video = document.querySelector("#player-container-id"), out = {};
  let row = document.querySelector("#lima-test-row");
  if (!row) {
    const cloud = document.createElement("ytm-related-chip-cloud-renderer");
    cloud.className = "chips-visible chips-fixed-positioning";
    row = document.createElement("div");
    row.id = "lima-test-row";
    row.style.height = "48px";
    cloud.append(row);
    document.querySelector("ytm-watch").prepend(cloud);
  }
  const number = document.querySelector("[data-lima-number]");
  // The first numbered picture half under the video: what is drawn at its number's place?
  scrollTo(0, 0);
  scrollTo(0, number.getBoundingClientRect().top - box(video)[1] + 20);
  const at = number.getBoundingClientRect();
  out.over = !!document.elementFromPoint(at.left + 19, at.top + 15)?.closest("#player-container-id");
  out.level = getComputedStyle(number).isolation;
  out.video = box(video); out.pinned = getComputedStyle(video).position; out.filters = box(row);
  out.scrolled = Math.round(scrollY);
  return JSON.stringify(out);
})()"""
COMMENTS = """(() => { const el = [...document.querySelectorAll("button, [role=button], yt-video-metadata-carousel-view-model")]
  .find(el => /^\\s*comments/i.test(el.getAttribute("aria-label") || el.textContent)); el?.click(); return String(!!el); })()"""
PANEL = """JSON.stringify([...document.querySelectorAll("ytm-engagement-panel")].map(el => el.getBoundingClientRect())
  .filter(r => r.height > 100).map(r => Math.round(r.top)))"""


def main():
    phone, failed = Phone(sys.argv[1]), []
    def check(ok, words):
        print("ok  " if ok else "FAIL", words)
        if not ok: failed.append(words)
    phone.close(); phone.launch(); phone.do("choose", BUNNY); phone.plays(BUNNY); time.sleep(3)
    phone.js(MEASURE); time.sleep(0.5)
    page = json.loads(phone.js(MEASURE)["result"])
    top, bottom = page["video"]
    check(page["scrolled"] > 100, f"the page scrolled ({page['scrolled']})")
    check(top == 0 and bottom > 150, f"the video is at the top: {top} to {bottom}")
    check(page["pinned"] == "sticky", f"it's stuck there, not fixed: {page['pinned']}")
    check(page["filters"][0] == bottom, f"the filters start where it ends: {page['filters'][0]}")
    check(page["over"] and page["level"] == "isolate", "a video's number stays under it")
    phone.js("document.querySelector('#lima-test-row').parentElement.remove(); scrollTo(0, 0); 1")
    phone.js(COMMENTS)
    for _ in range(20):
        panels = json.loads(phone.js(PANEL).get("result") or "[]")
        if panels: break
        time.sleep(0.5)
    check(panels == [bottom], f"comments open where it ends: {panels}")
    phone.close()
    sys.exit(1 if failed else 0)


if __name__ == "__main__": main()
