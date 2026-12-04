#!/usr/bin/env python3
"""Lima's animated mark on the pages that show it.

Welcome, What's New and Settings → About show the animated mark (the bar
draws in, the lime wheel drops into the dot, bounces and rolls once). The
Dock has no flourish: Gecko lets Lima draw only in the tile's top-right
badge corner, and the mark's lime sits bottom right.
"""
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima, run_script

MARK = """
const done = arguments[arguments.length - 1];
(async () => {
  for (let attempt = 0; attempt < 100; attempt++) {
    const mark = document.querySelector("img.lima-mark");
    if (mark?.complete && mark.naturalWidth > 0) return { src: mark.getAttribute("src").split("?")[0], width: mark.width };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return { error: "no animated mark", html: document.body.innerHTML.slice(0, 400) };
})().then(done);
"""


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-brand-motion-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            results = {}
            for name, url in (("welcome", "about:lima?view=welcome"), ("about", "about:lima?view=integrations&section=about"),
                              ("whatsNew", "about:lima?view=whats-new")):
                lima.send("Marionette:SetContext", {"value": "content"})
                lima.send("WebDriver:Navigate", {"url": url})
                mark = run_script(lima.send, "content", MARK)
                if mark.get("src") != "resource://lima-ui/marks/lima-mark-animated.svg":
                    raise RuntimeError(f"{name}: {mark}")
                results[name] = mark
            print(json.dumps(results, indent=2))
        except Exception:
            if (Path(folder) / "browser.log").exists():
                print((Path(folder) / "browser.log").read_text(errors="replace")[-6000:], file=sys.stderr)
            raise
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
