#!/usr/bin/env python3
"""Text in pictures (J5) in packaged Lima.

With only "Read text in pictures" on, a page you read sends its larger
picture (scaled down) to the runtime, which reads it with macOS text
recognition when the Mac is idle on power. The test stands in for "idle on
power" with LIMA_RECALL_GATE=open; the native tests check the gate itself.
The picture's words become searchable and point back to the page, with Lima
Search showing the row with a picture icon. With the switch off, nothing is
queued.

    python3 browser/tests/image_text.py build/Lima.app
"""
from pathlib import Path
import sys

from recall_fixture import COMMON, check, lima_with_site, run_script

SCRIPT = COMMON + r"""
const [slides, slidesTwo, cross] = arguments;
run(async () => {
  await ready();
  const out = {};
  Services.prefs.setIntPref("lima.recall.readSeconds", 2);
  Services.prefs.setBoolPref("lima.recall.images", true);
  out.configured = !!(await configured(settings => settings.images === true && settings.read === false));
  await open(slides);
  const hit = await until(async () => (await bridge("recall.search", { query: "mango" })).find(item => item.url === slides), 45000, 500);
  out.hit = hit ? { image: hit.image, title: hit.title, snippet: hit.snippet } : null;
  out.status = await bridge("recall.status", {});
  // The page's own text isn't kept: only "Read text in pictures" is on.
  out.pageText = (await bridge("recall.search", { query: "headline figure" })).length;
  // Lima Search shows it with a picture icon.
  const rows = await LimaRecall.searchRows({ win: window, openURL: () => {} }, "quarterly mango");
  out.row = rows.find(row => row.url === slides);
  out.row = out.row ? { icon: out.row.icon, subtitle: out.row.subtitle } : null;
  // A picture from another origin is read too.
  await open(cross);
  out.cross = !!(await until(async () => (await bridge("recall.search", { query: "mango" })).find(item => item.url === cross), 45000, 500));
  // Off: nothing more is queued.
  Services.prefs.setBoolPref("lima.recall.images", false);
  await configured(settings => settings.images === false);
  await open(slidesTwo);
  await wait(4000);
  out.queuedOff = (await bridge("recall.status", {})).queued;
  out.slidesTwo = (await bridge("recall.search", { query: "mango" })).filter(item => item.url === slidesTwo).length;
  return out;
});
"""


def main(app):
    with lima_with_site(app, "lima-image-text-", {"LIMA_RECALL_GATE": "open"}) as (lima, site):
        slides = site.url("/slides")
        result = run_script(lima.send, "chrome", SCRIPT, [slides, site.url("/slides-two"), site.url("/slides-cross", "localhost")])
        hit = result.get("hit") or {}
        check(result, [
            (result.get("configured"), "the runtime never had Read text in pictures on"),
            (hit.get("image") is True and "MANGO" in (hit.get("snippet") or "").upper(), f"the picture's text wasn't found: {hit}"),
            ((result.get("status") or {}).get("images", 0) >= 1, "no picture text was kept"),
            (result.get("pageText") == 0, "the page's own text was kept with only pictures on"),
            ((result.get("row") or {}).get("icon") == "image" and "Text in a picture" in (result.get("row") or {}).get("subtitle", ""),
             f"Lima Search didn't show the picture row: {result.get('row')}"),
            (result.get("cross"), "a picture from another origin wasn't read"),
            (result.get("queuedOff") == 0 and result.get("slidesTwo") == 0, "pictures were read with the switch off"),
        ])
        print("Text in pictures was read on the Mac and found in Lima Search, pointing back to the page; nothing ran with it off.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
